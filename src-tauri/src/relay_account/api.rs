//! 登录后的账户接口：首页统计、Key、分组、按 Key 的花费、兑换码。

use std::collections::{BTreeSet, HashMap, HashSet};

use serde::Deserialize;
use serde_json::{json, Value};

use super::client::{normalize_idempotency_key, ApiRequest};
use super::error::{RelayError, RelayErrorKind};
use super::key_rules::{
    check_allowed_models, check_concurrency_limit, check_ip_rules, check_spend_limit,
    clean_allowed_models, clean_ip_rules,
};
use super::types::{
    CreateKeyInput, DashboardStats, KeyUsage, Paginated, RedeemResult, RelayApiKey, RelayGroup,
    UsageTrend,
};
use super::RelayAccount;

/// Key 列表每页条数（网关上限 1000，这里一页 100 条足够）
const KEY_PAGE_SIZE: usize = 100;
/// 最多取这么多页（1000 把 Key）
const MAX_KEY_PAGES: usize = 10;
/// 网关一次最多查 100 把 Key 的花费
const USAGE_BATCH: usize = 100;
const MAX_USAGE_IDS: usize = 1000;
const MAX_KEY_NAME_CHARS: usize = 100;
const MAX_EXPIRES_IN_DAYS: u32 = 3650;
/// 额度和 5h/1d/7d 花费上限最多填多少（美元）：网关不设上限，这里挡住明显填错的大数（提示文案
/// 里写明了这个数，改的话 `src/i18n/luchikeyClient.ts` 的 `keyLimitInvalid` 也要改）
const MAX_QUOTA_USD: f64 = 1_000_000.0;
/// 一把 Key 最多几个分组（网关的 `maxAPIKeyGroups`，含主分组）
const MAX_KEY_GROUPS: usize = 20;
const MAX_REDEEM_CODE_LEN: usize = 128;
/// 自定义 Key：网关的 `ValidateCustomKey` 要至少 16 位、只有字母数字和 `_`、`-`；
/// 最长 128 是数据库列宽
const MIN_CUSTOM_KEY_LEN: usize = 16;
const MAX_CUSTOM_KEY_LEN: usize = 128;
/// 按天的花费。只带 `granularity=day`：不带日期时网关给截至它的「今天」的近 8 天；也不带
/// `timezone`，日子按网关自己的时区切，和首页统计的「今日花费」对得上。
const TREND_PATH: &str = "/usage/dashboard/trend";
const TREND_GRANULARITY: &str = "day";

#[derive(Debug, Deserialize)]
struct UsageStats {
    #[serde(default)]
    stats: HashMap<String, KeyUsage>,
}

/// 自定义 Key：和网关的 `ValidateCustomKey` 同样的顺序、同样的原因码。先看长度（按字节，
/// 不到 16 是 `API_KEY_TOO_SHORT`），再看字符（只能有字母、数字、`_`、`-`，否则是
/// `API_KEY_INVALID_CHARS`）。和网关一样不裁空白：带空格的算字符不对。超过 128（数据库列宽）
/// 网关没有对应的原因码，这里报不带原因码的「输入不对」
fn check_custom_key(key: &str) -> Result<(), RelayError> {
    let refuse = |reason: &str, message: &str| {
        RelayError::with_reason(RelayErrorKind::InvalidRequest, reason, message)
    };
    if key.len() < MIN_CUSTOM_KEY_LEN {
        return Err(refuse(
            "API_KEY_TOO_SHORT",
            "custom key under the minimum length",
        ));
    }
    if !key
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(refuse(
            "API_KEY_INVALID_CHARS",
            "invalid custom key characters",
        ));
    }
    if key.len() > MAX_CUSTOM_KEY_LEN {
        return Err(RelayError::invalid_input("custom key too long"));
    }
    Ok(())
}

impl CreateKeyInput {
    /// 自定义的 Key；空串和网关一样当没给
    fn chosen_key(&self) -> Option<&str> {
        self.custom_key.as_deref().filter(|key| !key.is_empty())
    }

    /// 精确过期时间；空串或纯空白当没给
    fn chosen_expires_at(&self) -> Option<&str> {
        self.expires_at
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
    }

    fn validate(&self) -> Result<(), RelayError> {
        self.validate_limits()?;
        self.validate_key_rules()?;
        self.validate_service_tier()?;
        self.chosen_key().map_or(Ok(()), check_custom_key)
    }

    fn validate_limits(&self) -> Result<(), RelayError> {
        let name = self.name.trim();
        if name.is_empty()
            || name.chars().count() > MAX_KEY_NAME_CHARS
            || name.chars().any(char::is_control)
        {
            return Err(RelayError::invalid_input("invalid key name"));
        }
        if self.group_id.is_some_and(|id| id <= 0) {
            return Err(RelayError::invalid_input("invalid group"));
        }
        if let Some(ids) = &self.group_ids {
            // 和网关一样：正整数、不重复、最多 20 个、第一个就是主分组
            let unique: HashSet<i64> = ids.iter().copied().collect();
            let primary_first = ids.is_empty() || self.group_id == ids.first().copied();
            if ids.len() > MAX_KEY_GROUPS
                || unique.len() != ids.len()
                || ids.iter().any(|id| *id <= 0)
                || !primary_first
            {
                return Err(RelayError::invalid_input("invalid groups"));
            }
        }
        check_spend_limit(self.quota, MAX_QUOTA_USD, "invalid quota")?;
        if self
            .expires_in_days
            .is_some_and(|d| d == 0 || d > MAX_EXPIRES_IN_DAYS)
        {
            return Err(RelayError::invalid_input("invalid expiry"));
        }
        if let Some(raw) = self.chosen_expires_at() {
            if raw.len() > 64 || raw.chars().any(char::is_control) {
                return Err(RelayError::invalid_input("invalid expires_at"));
            }
            let parsed = chrono::DateTime::parse_from_rfc3339(raw)
                .map_err(|_| RelayError::invalid_input("invalid expires_at"))?
                .with_timezone(&chrono::Utc);
            let now = chrono::Utc::now();
            // 与网关 parseCreateAPIKeyExpiresAt 对齐：必须是未来时间且不超过 10 年（含闰年余量）
            let max_allowed = now + chrono::Duration::days((MAX_EXPIRES_IN_DAYS as i64) + 3);
            if parsed <= now || parsed > max_allowed {
                return Err(RelayError::invalid_input("invalid expires_at"));
            }
        }
        Ok(())
    }

    /// 并发上限、5h/1d/7d 花费上限、IP 名单：在本机按网关的规则查，原因码见 `key_rules`
    /// （限额的两个是应用自己用的，网关的接口对同样的输入回不带原因码的 400）
    fn validate_key_rules(&self) -> Result<(), RelayError> {
        check_concurrency_limit(self.concurrency_limit)?;
        for limit in [self.rate_limit_5h, self.rate_limit_1d, self.rate_limit_7d] {
            check_spend_limit(limit, MAX_QUOTA_USD, "invalid rate limit")?;
        }
        check_ip_rules(&clean_ip_rules(self.ip_whitelist.as_deref()))?;
        check_ip_rules(&clean_ip_rules(self.ip_blacklist.as_deref()))?;
        check_allowed_models(&clean_allowed_models(self.allowed_models.as_deref()))
    }

    fn validate_service_tier(&self) -> Result<(), RelayError> {
        if let Some(tier) = self.openai_default_service_tier.as_deref() {
            if !matches!(tier, "default" | "priority" | "ultrafast") {
                return Err(RelayError::invalid_input("invalid service tier"));
            }
            if let Some(fast) = self.openai_default_fast_mode {
                if fast != (tier != "default") {
                    return Err(RelayError::invalid_input(
                        "fast mode and service tier must agree",
                    ));
                }
            }
        }
        Ok(())
    }

    fn body(&self) -> Value {
        let mut body = json!({ "name": self.name.trim() });
        if let Some(group_id) = self.group_id {
            body["group_id"] = json!(group_id);
        }
        // 只有主分组时不用发（网关会当成只有 group_id 一个）
        if let Some(ids) = self.group_ids.as_ref().filter(|ids| ids.len() > 1) {
            body["group_ids"] = json!(ids);
        }
        // 0 = 不限额，和不填一样
        if let Some(quota) = self.quota.filter(|q| *q > 0.0) {
            body["quota"] = json!(quota);
        }
        if let Some(days) = self.expires_in_days {
            body["expires_in_days"] = json!(days);
        }
        if let Some(expires_at) = self.chosen_expires_at() {
            body["expires_at"] = json!(expires_at);
        }
        if let Some(tier) = self.openai_default_service_tier.as_deref() {
            body["openai_default_service_tier"] = json!(tier);
        }
        if let Some(fast) = self.openai_default_fast_mode {
            body["openai_default_fast_mode"] = json!(fast);
        }
        if let Some(key) = self.chosen_key() {
            body["custom_key"] = json!(key);
        }
        // 限额只发大于 0 的：0 = 不限，和不填一样
        if let Some(limit) = self.concurrency_limit.filter(|n| *n > 0) {
            body["concurrency_limit"] = json!(limit);
        }
        for (field, limit) in [
            ("rate_limit_5h", self.rate_limit_5h),
            ("rate_limit_1d", self.rate_limit_1d),
            ("rate_limit_7d", self.rate_limit_7d),
        ] {
            if let Some(limit) = limit.filter(|v| *v > 0.0) {
                body[field] = json!(limit);
            }
        }
        // IP 名单：去掉空行和重复以后还有内容才发
        for (field, rules) in [
            ("ip_whitelist", &self.ip_whitelist),
            ("ip_blacklist", &self.ip_blacklist),
        ] {
            let rules = clean_ip_rules(rules.as_deref());
            if !rules.is_empty() {
                body[field] = json!(rules);
            }
        }
        let allowed_models = clean_allowed_models(self.allowed_models.as_deref());
        if !allowed_models.is_empty() {
            body["allowed_models"] = json!(allowed_models);
        }
        body
    }
}

/// 前端给的幂等键必须是 UUID（36 位，十六进制和连字符），否则这次新生成一个
fn idempotency_key(request_id: Option<&str>) -> String {
    request_id
        .and_then(normalize_idempotency_key)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string())
}

pub(super) fn check_key_id(id: i64) -> Result<(), RelayError> {
    if id > 0 {
        Ok(())
    } else {
        Err(RelayError::invalid_input("invalid key id"))
    }
}

fn normalize_redeem_code(code: &str) -> Result<String, RelayError> {
    let code = code.trim();
    let ok = !code.is_empty()
        && code.len() <= MAX_REDEEM_CODE_LEN
        && code.chars().all(|c| c.is_ascii_graphic());
    if ok {
        Ok(code.to_string())
    } else {
        Err(RelayError::invalid_input("invalid redeem code"))
    }
}

impl RelayAccount {
    /// 首页统计：可用余额、签到赠送、今日花费与请求……
    pub async fn dashboard(&self) -> Result<DashboardStats, RelayError> {
        let (stats, session_id): (DashboardStats, u64) = self
            .authed_with_session(ApiRequest::get("/usage/dashboard/stats"))
            .await?;
        {
            let state = self.state.lock().await;
            if state.session.as_ref().is_some_and(|s| s.id() == session_id) {
                crate::tray::update_luchikey_summary(true, None, Some(stats.available_balance));
            }
        }
        Ok(stats)
    }

    /// 托盘只读软鉴权版首页统计：遇到 401 / 刷新被拒时绝不静默清除主应用会话，
    /// 仅返回结构化 401 错误供托盘展示重登/重试提示。
    pub async fn dashboard_read_only_no_logout(&self) -> Result<DashboardStats, RelayError> {
        let (stats, session_id): (DashboardStats, u64) = self
            .authed_read_only_no_logout_with_session(ApiRequest::get("/usage/dashboard/stats"))
            .await?;
        {
            let state = self.state.lock().await;
            if state.session.as_ref().is_some_and(|s| s.id() == session_id) {
                crate::tray::update_luchikey_summary(true, None, Some(stats.available_balance));
            }
        }
        Ok(stats)
    }

    /// 近几天按天的花费（首页「近 7 天花费」图）
    pub async fn usage_trend(&self) -> Result<UsageTrend, RelayError> {
        self.authed(ApiRequest::get(TREND_PATH).with_query("granularity", TREND_GRANULARITY))
            .await
    }

    /// 当前账号能用的分组（新建 Key 时选；也决定一把 Key 能接哪些工具）
    pub async fn groups(&self) -> Result<Vec<RelayGroup>, RelayError> {
        self.authed(ApiRequest::get("/groups/available")).await
    }

    /// 全部 Key（新建的在前）
    pub async fn keys(&self) -> Result<Vec<RelayApiKey>, RelayError> {
        use futures::stream::{self, StreamExt};

        let first_req = ApiRequest::get("/keys")
            .with_query("page", 1usize)
            .with_query("page_size", KEY_PAGE_SIZE);
        let (first, session_id): (Paginated<RelayApiKey>, u64) =
            self.authed_with_session(first_req).await?;
        let fetched = first.items.len();
        let total = usize::try_from(first.total.max(0)).unwrap_or(0);
        if fetched < KEY_PAGE_SIZE || fetched >= total {
            return Ok(first.items);
        }
        let last_page = total.div_ceil(KEY_PAGE_SIZE).min(MAX_KEY_PAGES);
        let mut pages: Vec<(usize, Vec<RelayApiKey>)> = stream::iter(2..=last_page)
            .map(|page| async move {
                let request = ApiRequest::get("/keys")
                    .with_query("page", page)
                    .with_query("page_size", KEY_PAGE_SIZE);
                let batch: Paginated<RelayApiKey> =
                    self.authed_for_session(session_id, request).await?;
                Ok::<_, RelayError>((page, batch.items))
            })
            .buffer_unordered(4)
            .collect::<Vec<_>>()
            .await
            .into_iter()
            .collect::<Result<Vec<_>, _>>()?;
        pages.sort_by_key(|(page, _)| *page);

        let mut keys = first.items;
        for (_, items) in pages {
            keys.extend(items);
        }
        Ok(keys)
    }

    /// 每把 Key 今天和近 30 天的花费（按网关所在时区算「今天」）。
    pub async fn keys_usage(&self, ids: &[i64]) -> Result<Vec<KeyUsage>, RelayError> {
        use futures::stream::{self, StreamExt};

        let ids: BTreeSet<i64> = ids.iter().copied().collect();
        if ids.len() > MAX_USAGE_IDS || ids.iter().any(|id| *id <= 0) {
            return Err(RelayError::invalid_input("invalid key ids"));
        }
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let session_id = self.current_session_id().await?;
        let ids: Vec<i64> = ids.into_iter().collect();
        let chunks: Vec<Vec<i64>> = ids.chunks(USAGE_BATCH).map(|c| c.to_vec()).collect();
        let batches: Vec<UsageStats> = stream::iter(chunks)
            .map(|chunk| async move {
                let request = ApiRequest::post(
                    "/usage/dashboard/api-keys-usage",
                    json!({ "api_key_ids": chunk }),
                );
                self.authed_for_session::<UsageStats>(session_id, request)
                    .await
            })
            .buffer_unordered(4)
            .collect::<Vec<_>>()
            .await
            .into_iter()
            .collect::<Result<Vec<_>, _>>()?;
        let mut usage: Vec<KeyUsage> = Vec::with_capacity(ids.len());
        for batch in batches {
            usage.extend(batch.stats.into_values());
        }
        usage.sort_by_key(|u| u.api_key_id);
        Ok(usage)
    }

    /// 新建 Key。带幂等键：因 401 重试、或用户在超时后再点一次（前端给同一个键）时，
    /// 网关都不会建两把。
    pub async fn create_key(&self, input: &CreateKeyInput) -> Result<RelayApiKey, RelayError> {
        input.validate()?;
        let request = ApiRequest::post("/keys", input.body())
            .with_idempotency_key(idempotency_key(input.request_id.as_deref()));
        self.authed(request).await
    }

    pub async fn delete_key(&self, id: i64) -> Result<(), RelayError> {
        check_key_id(id)?;
        let _: Value = self
            .authed(ApiRequest::delete(format!("/keys/{id}")))
            .await?;
        Ok(())
    }

    /// 兑换码充值
    pub async fn redeem(&self, code: &str) -> Result<RedeemResult, RelayError> {
        let code = normalize_redeem_code(code)?;
        self.authed(ApiRequest::post("/redeem", json!({ "code": code })))
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::super::key_rules::{MAX_CONCURRENCY_LIMIT, MAX_IP_RULES};
    use super::*;

    fn key_input(name: &str) -> CreateKeyInput {
        CreateKeyInput {
            name: name.into(),
            group_id: Some(3),
            ..CreateKeyInput::default()
        }
    }

    fn ip_rules(items: &[&str]) -> Option<Vec<String>> {
        Some(items.iter().map(|item| item.to_string()).collect())
    }

    #[test]
    fn idempotency_keys_come_from_the_form_when_valid() {
        let id = "0F8FAD5B-D9CB-469F-A165-70867728950E";
        assert_eq!(idempotency_key(Some(id)), id.to_ascii_lowercase());
        for bad in [
            "",
            "not-a-uuid",
            "0f8fad5b-d9cb-469f-a165-70867728950e
",
        ] {
            let generated = idempotency_key(Some(bad));
            assert_eq!(generated.len(), 36);
            assert_ne!(generated, bad);
        }
        assert_eq!(idempotency_key(None).len(), 36);
    }

    #[test]
    fn create_key_input_is_checked() {
        assert!(key_input(" 我的 Key ").validate().is_ok());
        assert!(key_input("").validate().is_err());
        assert!(key_input(&"x".repeat(MAX_KEY_NAME_CHARS + 1))
            .validate()
            .is_err());
        assert!(key_input("tab\tname").validate().is_err());
        let bad = [
            CreateKeyInput {
                group_id: Some(0),
                ..key_input("k")
            },
            CreateKeyInput {
                quota: Some(f64::NAN),
                ..key_input("k")
            },
            CreateKeyInput {
                quota: Some(-1.0),
                ..key_input("k")
            },
            CreateKeyInput {
                expires_in_days: Some(0),
                ..key_input("k")
            },
            CreateKeyInput {
                expires_in_days: Some(MAX_EXPIRES_IN_DAYS + 1),
                ..key_input("k")
            },
            // 其余分组：主分组要排第一、不能重复、不能是 0、最多 20 个
            CreateKeyInput {
                group_ids: Some(vec![9, 3]),
                ..key_input("k")
            },
            CreateKeyInput {
                group_ids: Some(vec![3, 9, 9]),
                ..key_input("k")
            },
            CreateKeyInput {
                group_ids: Some(vec![3, 0]),
                ..key_input("k")
            },
            CreateKeyInput {
                group_ids: Some((3..3 + MAX_KEY_GROUPS as i64 + 1).collect()),
                ..key_input("k")
            },
            CreateKeyInput {
                group_id: None,
                group_ids: Some(vec![3, 9]),
                ..key_input("k")
            },
        ];
        assert!(CreateKeyInput {
            group_ids: Some((3..3 + MAX_KEY_GROUPS as i64).collect()),
            ..key_input("k")
        }
        .validate()
        .is_ok());
        for input in bad {
            assert!(input.validate().is_err(), "{input:?} should be refused");
        }
    }

    #[test]
    fn create_key_body_matches_the_gateway() {
        let body = CreateKeyInput {
            name: " Codex ".into(),
            group_id: Some(7),
            group_ids: None,
            quota: Some(20.0),
            expires_in_days: Some(30),
            request_id: Some("0f8fad5b-d9cb-469f-a165-70867728950e".into()),
            openai_default_service_tier: None,
            openai_default_fast_mode: None,
            custom_key: None,
            ..CreateKeyInput::default()
        }
        .body();
        assert_eq!(
            body,
            json!({"name": "Codex", "group_id": 7, "quota": 20.0, "expires_in_days": 30})
        );
        let unlimited = CreateKeyInput {
            group_id: None,
            quota: Some(0.0),
            ..key_input("k")
        }
        .body();
        assert_eq!(unlimited, json!({"name": "k"}));
        let multi = CreateKeyInput {
            group_ids: Some(vec![3, 9]),
            ..key_input("k")
        }
        .body();
        assert_eq!(
            multi,
            json!({"name": "k", "group_id": 3, "group_ids": [3, 9]})
        );
        // 只有主分组：照旧只发 group_id
        let single = CreateKeyInput {
            group_ids: Some(vec![3]),
            ..key_input("k")
        }
        .body();
        assert_eq!(single, json!({"name": "k", "group_id": 3}));
    }

    #[test]
    fn custom_keys_follow_the_gateway_rule() {
        let custom = |key: &str| CreateKeyInput {
            custom_key: Some(key.into()),
            ..key_input("k")
        };
        let shortest = "a".repeat(MIN_CUSTOM_KEY_LEN);
        let longest = "Z9_-".repeat(MAX_CUSTOM_KEY_LEN / 4);
        for good in ["sk-my_own-KEY-0001", shortest.as_str(), longest.as_str()] {
            let input = custom(good);
            assert!(input.validate().is_ok(), "{} chars", good.len());
            assert_eq!(input.body()["custom_key"], json!(good));
        }
        // 空串和网关一样当没给：不报错，也不发 custom_key
        let empty = custom("");
        assert!(empty.validate().is_ok());
        assert_eq!(empty.body(), json!({"name": "k", "group_id": 3}));
        let too_short = "a".repeat(MIN_CUSTOM_KEY_LEN - 1);
        let too_long = "a".repeat(MAX_CUSTOM_KEY_LEN + 1);
        // 原因码和网关一样，顺序也一样：先看长度（按字节），再看字符；超长网关没有对应的码
        for (bad, reason) in [
            (too_short.as_str(), Some("API_KEY_TOO_SHORT")),
            ("a.b", Some("API_KEY_TOO_SHORT")),
            ("密钥密钥", Some("API_KEY_TOO_SHORT")),
            (" sk-my_own-KEY-0001", Some("API_KEY_INVALID_CHARS")),
            ("sk-my_own-KEY-0001 ", Some("API_KEY_INVALID_CHARS")),
            ("sk.my.own.key.00001", Some("API_KEY_INVALID_CHARS")),
            ("sk-my-own-key-密钥-0001", Some("API_KEY_INVALID_CHARS")),
            ("sk-my-own-key\n0001", Some("API_KEY_INVALID_CHARS")),
            (too_long.as_str(), None),
        ] {
            let error = custom(bad).validate().unwrap_err();
            assert_eq!(error.kind, RelayErrorKind::InvalidRequest, "{bad:?}");
            assert_eq!(error.reason.as_deref(), reason, "{bad:?}");
            assert!(!error.message.contains(bad), "{error}");
        }
    }

    #[test]
    fn create_key_input_reads_the_fields_the_frontend_sends() {
        // 和 relayAccount.test.ts 里 createKey 交给 invoke 的参数一字不差：两边的字段名锁在一起，
        // 哪边改了名，这里就读不到值（CreateKeyInput 不拒绝多余的字段，改名会被悄悄丢掉）
        let sent = json!({
            "name": "k", "groupId": 3, "groupIds": null, "quota": null,
            "expiresInDays": null, "requestId": null,
            "concurrencyLimit": 4, "rateLimit5h": 1.5, "rateLimit1d": 2, "rateLimit7d": 3,
            "ipWhitelist": ["203.0.113.8"], "ipBlacklist": ["10.0.0.0/8"],
        });
        let input: CreateKeyInput = serde_json::from_value(sent).unwrap();
        assert!(input.validate().is_ok());
        assert_eq!(
            input.body(),
            json!({
                "name": "k", "group_id": 3, "concurrency_limit": 4,
                "rate_limit_5h": 1.5, "rate_limit_1d": 2.0, "rate_limit_7d": 3.0,
                "ip_whitelist": ["203.0.113.8"], "ip_blacklist": ["10.0.0.0/8"],
            })
        );
    }

    #[test]
    fn create_key_input_debug_never_prints_the_custom_key() {
        let input = CreateKeyInput {
            custom_key: Some("sk-my_own-KEY-0001".into()),
            request_id: Some("0f8fad5b-d9cb-469f-a165-70867728950e".into()),
            ..key_input("visible-name")
        };
        let printed = format!("{input:?}");
        assert!(!printed.contains("sk-my_own-KEY-0001"));
        assert!(!printed.contains("0f8fad5b"));
        assert!(printed.contains("visible-name"));
        assert!(printed.contains("has_custom_key: true"));
    }

    #[test]
    fn create_key_body_carries_limits_and_ip_rules() {
        let input = CreateKeyInput {
            concurrency_limit: Some(4),
            rate_limit_5h: Some(1.5),
            rate_limit_1d: Some(10.0),
            rate_limit_7d: Some(50.0),
            ip_whitelist: ip_rules(&[" 203.0.113.8 ", "", "10.0.0.0/24", "203.0.113.8"]),
            ip_blacklist: ip_rules(&["2001:db8::/32"]),
            ..key_input("k")
        };
        assert!(input.validate().is_ok());
        assert_eq!(
            input.body(),
            json!({
                "name": "k", "group_id": 3, "concurrency_limit": 4,
                "rate_limit_5h": 1.5, "rate_limit_1d": 10.0, "rate_limit_7d": 50.0,
                // 去掉首尾空白、空行和重复，顺序不变
                "ip_whitelist": ["203.0.113.8", "10.0.0.0/24"],
                "ip_blacklist": ["2001:db8::/32"],
            })
        );
        // 0、空列表、只有空行：和不填一样，不发
        let unset = CreateKeyInput {
            concurrency_limit: Some(0),
            rate_limit_5h: Some(0.0),
            rate_limit_7d: Some(0.0),
            ip_whitelist: Some(Vec::new()),
            ip_blacklist: ip_rules(&["", "  "]),
            ..key_input("k")
        };
        assert!(unset.validate().is_ok());
        assert_eq!(unset.body(), json!({"name": "k", "group_id": 3}));
    }

    #[test]
    fn create_key_input_refuses_bad_limits_and_ip_rules() {
        let concurrency = |n: i64| CreateKeyInput {
            concurrency_limit: Some(n),
            ..key_input("k")
        };
        let whitelist = |items: &[&str]| CreateKeyInput {
            ip_whitelist: ip_rules(items),
            ..key_input("k")
        };
        let blacklist = |items: &[&str]| CreateKeyInput {
            ip_blacklist: ip_rules(items),
            ..key_input("k")
        };
        let too_many: Vec<String> = (0..=MAX_IP_RULES).map(|i| format!("10.0.0.{i}")).collect();
        let cases = [
            (concurrency(-1), Some("INVALID_CONCURRENCY_LIMIT")),
            (
                concurrency(MAX_CONCURRENCY_LIMIT + 1),
                Some("INVALID_CONCURRENCY_LIMIT"),
            ),
            (
                CreateKeyInput {
                    rate_limit_5h: Some(-0.5),
                    ..key_input("k")
                },
                Some("API_KEY_LIMIT_INVALID"),
            ),
            (
                CreateKeyInput {
                    rate_limit_1d: Some(f64::NAN),
                    ..key_input("k")
                },
                Some("API_KEY_LIMIT_INVALID"),
            ),
            (
                CreateKeyInput {
                    rate_limit_7d: Some(MAX_QUOTA_USD + 1.0),
                    ..key_input("k")
                },
                Some("API_KEY_LIMIT_INVALID"),
            ),
            (
                CreateKeyInput {
                    quota: Some(f64::INFINITY),
                    ..key_input("k")
                },
                Some("API_KEY_LIMIT_INVALID"),
            ),
            // 超过上限（网关不设上限，应用挡住明显填错的大数）：提示里写明了 0 到 1,000,000
            (
                CreateKeyInput {
                    quota: Some(2_000_000.0),
                    ..key_input("k")
                },
                Some("API_KEY_LIMIT_INVALID"),
            ),
            (
                whitelist(&["10.0.0.1", "999.1.1.1"]),
                Some("INVALID_IP_PATTERN"),
            ),
            (blacklist(&["10.0.0.0/33"]), Some("INVALID_IP_PATTERN")),
            (blacklist(&["fe80::1%eth0"]), Some("INVALID_IP_PATTERN")),
            (
                CreateKeyInput {
                    ip_whitelist: Some(too_many),
                    ..key_input("k")
                },
                None,
            ),
        ];
        for (input, reason) in cases {
            let error = input.validate().unwrap_err();
            assert_eq!(error.kind, RelayErrorKind::InvalidRequest, "{input:?}");
            assert_eq!(error.reason.as_deref(), reason, "{input:?}");
        }
    }

    #[test]
    fn create_key_input_debug_hides_ip_addresses() {
        let input = CreateKeyInput {
            concurrency_limit: Some(4),
            rate_limit_5h: Some(1.5),
            ip_whitelist: ip_rules(&["203.0.113.8", "10.0.0.0/24"]),
            ip_blacklist: ip_rules(&["198.51.100.7"]),
            ..key_input("visible-name")
        };
        let printed = format!("{input:?}");
        for address in ["203.0.113.8", "10.0.0.0/24", "198.51.100.7"] {
            assert!(!printed.contains(address), "{printed}");
        }
        assert!(printed.contains("ip_rule_counts: (2, 1)"), "{printed}");
        assert!(printed.contains("concurrency_limit: Some(4)"), "{printed}");
        assert!(
            printed.contains("rate_limits: (Some(1.5), None, None)"),
            "{printed}"
        );
        assert!(printed.contains("visible-name"));
    }

    #[test]
    fn redeem_codes_are_trimmed_and_checked() {
        assert_eq!(normalize_redeem_code("  LK-ABC123 ").unwrap(), "LK-ABC123");
        assert!(normalize_redeem_code("").is_err());
        assert!(normalize_redeem_code("has space").is_err());
        assert!(normalize_redeem_code(&"A".repeat(MAX_REDEEM_CODE_LEN + 1)).is_err());
        assert!(check_key_id(0).is_err());
        assert!(check_key_id(12).is_ok());
    }

    #[test]
    fn create_key_allowed_models_are_cleaned_and_validated() {
        let input = CreateKeyInput {
            allowed_models: Some(vec![
                " claude-sonnet-4-5 ".to_string(),
                "".to_string(),
                "claude-sonnet-4-5".to_string(),
                "gpt-5".to_string(),
            ]),
            ..key_input("models-key")
        };
        assert!(input.validate().is_ok());
        assert_eq!(
            input.body()["allowed_models"],
            json!(["claude-sonnet-4-5", "gpt-5"])
        );

        let bad_whitespace = CreateKeyInput {
            allowed_models: Some(vec!["bad model".to_string()]),
            ..key_input("bad-models")
        };
        assert_eq!(
            bad_whitespace.validate().unwrap_err().kind,
            RelayErrorKind::InvalidRequest
        );
    }

    #[test]
    fn create_key_expires_at_validates_rfc3339_future_and_serializes() {
        let future = (chrono::Utc::now() + chrono::Duration::days(30)).to_rfc3339();
        let sent = json!({
            "name": "exact-expiry",
            "groupId": 3,
            "expiresAt": future,
        });
        let input: CreateKeyInput = serde_json::from_value(sent).unwrap();
        assert!(input.validate().is_ok());
        assert_eq!(input.body()["expires_at"], json!(future));

        // 空串按未设置处理
        let empty = CreateKeyInput {
            expires_at: Some("   ".into()),
            ..key_input("k")
        };
        assert!(empty.validate().is_ok());
        assert!(empty.body().get("expires_at").is_none());

        let past = (chrono::Utc::now() - chrono::Duration::hours(1)).to_rfc3339();
        let too_far = (chrono::Utc::now() + chrono::Duration::days(3660)).to_rfc3339();
        for bad in ["not-a-date", "2026-12-20", past.as_str(), too_far.as_str()] {
            let invalid = CreateKeyInput {
                expires_at: Some(bad.into()),
                ..key_input("k")
            };
            assert_eq!(
                invalid.validate().unwrap_err().kind,
                RelayErrorKind::InvalidRequest,
                "{bad}"
            );
        }
    }
}
