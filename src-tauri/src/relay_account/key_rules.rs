//! 新建 Key 时的并发上限、花费上限和 IP 名单：和网关新建 Key 的校验对齐（334db3191 的
//! `handler/api_key_handler.go`、`service/api_key_service.go`、`pkg/ip/ip.go`）。
//!
//! 不合规的在本机拦下，不发请求，带原因码，前端照原因码给提示：
//! - `INVALID_IP_PATTERN`：网关的接口遇到写错的名单也回这个码（service 层查），提示一样。
//! - `INVALID_CONCURRENCY_LIMIT`、`API_KEY_LIMIT_INVALID`：取自网关 service 层的同名码，但只有
//!   应用自己在用。网关的接口在 handler 层就拦下负数，回的是不带原因码的 400，service 层带码
//!   的检查走不到。所以编辑 Key（不经这里）不能指望网关给这两个码，要先在界面上查。

use std::collections::HashSet;
use std::net::IpAddr;

use super::error::{RelayError, RelayErrorKind};

/// 并发上限最多填多少：网关只要求不小于 0，这里挡住明显填错的大数（提示文案里写明了这个数，
/// 改的话 `src/i18n/luchikeyClient.ts` 的 `keyConcurrencyInvalid` 也要改）
pub(super) const MAX_CONCURRENCY_LIMIT: i64 = 1_000_000;
/// 一份 IP 名单最多几条、每条最长几个字符（和编辑框 `editKeyForm.ts` 一样）
pub(super) const MAX_IP_RULES: usize = 100;
pub(super) const MAX_IP_RULE_CHARS: usize = 64;
/// 允许模型白名单上限：与线上网关 `api_key_allowed_models.go` 对齐（最多 100 条，每条最多 200 UTF-8 字节）
pub(super) const MAX_ALLOWED_MODELS: usize = 100;
pub(super) const MAX_ALLOWED_MODEL_BYTES: usize = 200;

const IP_PATTERN_INVALID: &str = "INVALID_IP_PATTERN";
const CONCURRENCY_INVALID: &str = "INVALID_CONCURRENCY_LIMIT";
const LIMIT_INVALID: &str = "API_KEY_LIMIT_INVALID";
const ALLOWED_MODELS_INVALID: &str = "INVALID_ALLOWED_MODELS";

fn refuse(reason: &str, message: &str) -> RelayError {
    RelayError::with_reason(RelayErrorKind::InvalidRequest, reason, message)
}

/// 一条规则是不是 IP 或网段。和网关的 `ip.ValidateIPPattern`（Go 的 `net.ParseIP` /
/// `net.ParseCIDR`）一样：不认带区域的 IPv6（`fe80::1%eth0`）和带前导零的 IPv4 段；
/// 网段的前缀只能是数字，IPv4 不超过 32，IPv6 不超过 128。
fn is_ip_or_cidr(rule: &str) -> bool {
    match rule.split_once('/') {
        None => rule.parse::<IpAddr>().is_ok(),
        Some((addr, prefix)) => {
            let Ok(addr) = addr.parse::<IpAddr>() else {
                return false;
            };
            let max_bits = if addr.is_ipv4() { 32 } else { 128 };
            !prefix.is_empty()
                && prefix.bytes().all(|b| b.is_ascii_digit())
                && prefix.parse::<u32>().is_ok_and(|bits| bits <= max_bits)
        }
    }
}

/// 名单的每一行去掉首尾空白，再去掉空行和重复的（保持原来的顺序）。没给就是空列表。
pub(super) fn clean_ip_rules(rules: Option<&[String]>) -> Vec<String> {
    let mut seen: HashSet<&str> = HashSet::new();
    rules
        .unwrap_or_default()
        .iter()
        .map(|rule| rule.trim())
        .filter(|rule| !rule.is_empty() && seen.insert(*rule))
        .map(str::to_string)
        .collect()
}

/// 清理过的名单：最多 [`MAX_IP_RULES`] 条；每条不超过 [`MAX_IP_RULE_CHARS`] 个字符，
/// 并且是 IP 或网段
pub(super) fn check_ip_rules(rules: &[String]) -> Result<(), RelayError> {
    if rules.len() > MAX_IP_RULES {
        return Err(RelayError::invalid_input("too many ip rules"));
    }
    let valid = rules
        .iter()
        .all(|rule| rule.chars().count() <= MAX_IP_RULE_CHARS && is_ip_or_cidr(rule));
    if valid {
        Ok(())
    } else {
        Err(refuse(IP_PATTERN_INVALID, "invalid ip rules"))
    }
}

/// 并发上限：0 到 [`MAX_CONCURRENCY_LIMIT`]；0 和不给一样是不额外限制
pub(super) fn check_concurrency_limit(limit: Option<i64>) -> Result<(), RelayError> {
    if limit.is_some_and(|n| !(0..=MAX_CONCURRENCY_LIMIT).contains(&n)) {
        return Err(refuse(CONCURRENCY_INVALID, "invalid concurrency limit"));
    }
    Ok(())
}

/// 额度、花费上限（美元）：有限数，0 到 `max`；0 和不给一样是不限。`what` 只进错误的
/// `message`（日志用），说的是哪一项
pub(super) fn check_spend_limit(
    limit: Option<f64>,
    max: f64,
    what: &str,
) -> Result<(), RelayError> {
    if limit.is_some_and(|v| !v.is_finite() || !(0.0..=max).contains(&v)) {
        return Err(refuse(LIMIT_INVALID, what));
    }
    Ok(())
}

/// 清理允许模型白名单：去掉首尾空白、空项，并按大小写不敏感去重（保留首次出现的原始写法与顺序），
/// 与线上网关 `NormalizeAPIKeyAllowedModels` 对齐。支持 `*` 通配符模式（如 `claude-sonnet-*`）。
pub(super) fn clean_allowed_models(models: Option<&[String]>) -> Vec<String> {
    let mut seen: HashSet<String> = HashSet::new();
    models
        .unwrap_or_default()
        .iter()
        .map(|model| model.trim())
        .filter(|model| !model.is_empty() && seen.insert(model.to_lowercase()))
        .map(str::to_string)
        .collect()
}

/// 校验清理后的允许模型白名单：最多 [`MAX_ALLOWED_MODELS`]（100）条，每条不超过
/// [`MAX_ALLOWED_MODEL_BYTES`]（200）UTF-8 字节，允许 `*` 通配符，拒绝空项、空白或控制字符。
pub(super) fn check_allowed_models(models: &[String]) -> Result<(), RelayError> {
    if models.len() > MAX_ALLOWED_MODELS {
        return Err(refuse(ALLOWED_MODELS_INVALID, "too many allowed models"));
    }
    let valid = models.iter().all(|model| {
        !model.is_empty()
            && model.len() <= MAX_ALLOWED_MODEL_BYTES
            && !model.chars().any(|c| c.is_control() || c.is_whitespace())
    });
    if valid {
        Ok(())
    } else {
        Err(refuse(ALLOWED_MODELS_INVALID, "invalid allowed models"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| item.to_string()).collect()
    }

    #[test]
    fn ip_rules_follow_the_gateway_parser() {
        for good in [
            "203.0.113.8",
            "0.0.0.0",
            "10.0.0.0/24",
            "10.0.0.1/32",
            "0.0.0.0/0",
            // Go 的 ParseCIDR 也认前缀里的前导零
            "10.0.0.0/024",
            "::1",
            "2001:db8::1",
            "2001:DB8::/32",
            "::ffff:192.0.2.1",
            "::ffff:192.0.2.0/120",
            "2001:db8::/128",
        ] {
            assert!(is_ip_or_cidr(good), "{good} should be accepted");
        }
        for bad in [
            "",
            "abc",
            "localhost",
            "999.1.1.1",
            "10.0.0",
            "01.2.3.4",
            "1.2.3.4 ",
            " 1.2.3.4",
            "10.0.0.0/33",
            "2001:db8::/129",
            "10.0.0.0/",
            "/24",
            "10.0.0.0/+8",
            "10.0.0.0/-8",
            "10.0.0.0/ 8",
            "10.0.0.0/8/8",
            "10.0.0.0/99999999999",
            "fe80::1%eth0",
            "[::1]",
            "2001:db8:::1",
            "1.2.3.4\n5.6.7.8",
        ] {
            assert!(!is_ip_or_cidr(bad), "{bad:?} should be refused");
        }
    }

    #[test]
    fn cleaning_trims_and_drops_blank_lines_and_repeats_in_order() {
        let raw = rules(&[
            " 10.0.0.0/24 ",
            "",
            "203.0.113.8",
            "  ",
            "10.0.0.0/24",
            "::1",
        ]);
        assert_eq!(
            clean_ip_rules(Some(&raw)),
            rules(&["10.0.0.0/24", "203.0.113.8", "::1"])
        );
        assert!(clean_ip_rules(None).is_empty());
        assert!(clean_ip_rules(Some(&rules(&["", " \t "]))).is_empty());
    }

    #[test]
    fn ip_rules_are_capped_and_explain_bad_lines_like_the_gateway() {
        let hundred: Vec<String> = (0..MAX_IP_RULES)
            .map(|i| format!("10.0.{}.{}", i / 256, i % 256))
            .collect();
        assert!(check_ip_rules(&hundred).is_ok());
        assert!(check_ip_rules(&[]).is_ok());

        let too_many = [hundred, rules(&["10.1.0.0"])].concat();
        let error = check_ip_rules(&too_many).unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::InvalidRequest);
        assert_eq!(error.reason, None);

        let too_long = format!("10.0.0.0/{}", "0".repeat(MAX_IP_RULE_CHARS));
        for bad in [rules(&["10.0.0.1", "999.1.1.1"]), vec![too_long]] {
            let error = check_ip_rules(&bad).unwrap_err();
            assert_eq!(error.kind, RelayErrorKind::InvalidRequest);
            assert_eq!(error.reason.as_deref(), Some("INVALID_IP_PATTERN"));
            // 错误里不带地址（日志里也不会有）
            assert!(!error.message.contains("999.1.1.1"), "{error}");
        }
    }

    #[test]
    fn limits_must_be_finite_and_not_negative() {
        for ok in [None, Some(0), Some(1), Some(MAX_CONCURRENCY_LIMIT)] {
            assert!(check_concurrency_limit(ok).is_ok(), "{ok:?}");
        }
        for bad in [Some(-1), Some(MAX_CONCURRENCY_LIMIT + 1), Some(i64::MIN)] {
            let error = check_concurrency_limit(bad).unwrap_err();
            assert_eq!(error.reason.as_deref(), Some("INVALID_CONCURRENCY_LIMIT"));
        }

        let max = 1_000_000.0;
        for ok in [None, Some(0.0), Some(0.01), Some(max)] {
            assert!(check_spend_limit(ok, max, "rate").is_ok(), "{ok:?}");
        }
        for bad in [
            Some(-0.01),
            Some(max + 0.01),
            Some(f64::NAN),
            Some(f64::INFINITY),
            Some(f64::NEG_INFINITY),
        ] {
            let error = check_spend_limit(bad, max, "invalid rate limit").unwrap_err();
            assert_eq!(error.kind, RelayErrorKind::InvalidRequest);
            assert_eq!(error.reason.as_deref(), Some("API_KEY_LIMIT_INVALID"));
            assert_eq!(error.message, "invalid rate limit");
        }
    }

    #[test]
    fn allowed_models_match_live_gateway_limits_and_wildcards() {
        // 清理：裁空白、丢空串、大小写不敏感去重并保留首次写法，支持 `*` 通配符
        let raw = rules(&[
            " claude-sonnet-* ",
            "",
            "CLAUDE-SONNET-*",
            "gpt-6.*",
            "  ",
            "*image*",
            "*",
            "GPT-6.*",
        ]);
        let cleaned = clean_allowed_models(Some(&raw));
        assert_eq!(
            cleaned,
            rules(&["claude-sonnet-*", "gpt-6.*", "*image*", "*"])
        );
        assert!(check_allowed_models(&cleaned).is_ok());

        // 上限 100 条放行，101 条拒绝（带 INVALID_ALLOWED_MODELS）
        let hundred: Vec<String> = (0..MAX_ALLOWED_MODELS)
            .map(|i| format!("model-{i:03}"))
            .collect();
        assert_eq!(hundred.len(), 100);
        assert!(check_allowed_models(&hundred).is_ok());

        let too_many = [hundred, rules(&["model-100"])].concat();
        let err = check_allowed_models(&too_many).unwrap_err();
        assert_eq!(err.kind, RelayErrorKind::InvalidRequest);
        assert_eq!(err.reason.as_deref(), Some("INVALID_ALLOWED_MODELS"));

        // 单条上限按 UTF-8 字节计（最多 200 字节）
        let ascii_200 = "a".repeat(MAX_ALLOWED_MODEL_BYTES);
        assert!(check_allowed_models(&[ascii_200]).is_ok());
        let ascii_201 = "a".repeat(MAX_ALLOWED_MODEL_BYTES + 1);
        let utf8_201 = format!("{}a", "模".repeat(66)); // 66*3 + 1 = 199 bytes -> ok
        assert_eq!(utf8_201.len(), 199);
        assert!(check_allowed_models(&[utf8_201]).is_ok());
        let utf8_over = "模".repeat(67); // 67*3 = 201 UTF-8 bytes > 200 even though 67 chars
        assert_eq!(utf8_over.len(), 201);

        for bad in [
            rules(&[""]),
            rules(&["claude sonnet"]),
            rules(&["claude\tsonnet"]),
            rules(&["claude\nsonnet"]),
            rules(&["claude\x00sonnet"]),
            vec![ascii_201],
            vec![utf8_over],
        ] {
            let err = check_allowed_models(&bad).unwrap_err();
            assert_eq!(err.kind, RelayErrorKind::InvalidRequest, "{bad:?}");
            assert_eq!(
                err.reason.as_deref(),
                Some("INVALID_ALLOWED_MODELS"),
                "{bad:?}"
            );
        }
    }
}
