//! 登录后的账户接口：首页统计、Key、分组、按 Key 的花费、兑换码。

use std::collections::{BTreeSet, HashMap, HashSet};

use serde::Deserialize;
use serde_json::{json, Value};

use super::client::{normalize_idempotency_key, ApiRequest};
use super::error::RelayError;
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

/// 和网关一样不裁空白：带空格的直接算不合规
fn is_valid_custom_key(key: &str) -> bool {
    (MIN_CUSTOM_KEY_LEN..=MAX_CUSTOM_KEY_LEN).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

impl CreateKeyInput {
    /// 自定义的 Key；空串和网关一样当没给
    fn chosen_key(&self) -> Option<&str> {
        self.custom_key.as_deref().filter(|key| !key.is_empty())
    }

    fn validate(&self) -> Result<(), RelayError> {
        self.validate_limits()?;
        self.validate_service_tier()?;
        if self
            .chosen_key()
            .is_some_and(|key| !is_valid_custom_key(key))
        {
            return Err(RelayError::invalid_input("invalid custom key"));
        }
        Ok(())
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
        if self
            .quota
            .is_some_and(|q| !q.is_finite() || !(0.0..=MAX_QUOTA_USD).contains(&q))
        {
            return Err(RelayError::invalid_input("invalid quota"));
        }
        if self
            .expires_in_days
            .is_some_and(|d| d == 0 || d > MAX_EXPIRES_IN_DAYS)
        {
            return Err(RelayError::invalid_input("invalid expiry"));
        }
        Ok(())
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
        if let Some(tier) = self.openai_default_service_tier.as_deref() {
            body["openai_default_service_tier"] = json!(tier);
        }
        if let Some(fast) = self.openai_default_fast_mode {
            body["openai_default_fast_mode"] = json!(fast);
        }
        if let Some(key) = self.chosen_key() {
            body["custom_key"] = json!(key);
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
        self.authed(ApiRequest::get("/usage/dashboard/stats")).await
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
        let mut keys: Vec<RelayApiKey> = Vec::new();
        for page in 1..=MAX_KEY_PAGES {
            let request = ApiRequest::get("/keys")
                .with_query("page", page)
                .with_query("page_size", KEY_PAGE_SIZE);
            let batch: Paginated<RelayApiKey> = self.authed(request).await?;
            let fetched = batch.items.len();
            keys.extend(batch.items);
            if fetched < KEY_PAGE_SIZE || keys.len() as i64 >= batch.total {
                break;
            }
        }
        Ok(keys)
    }

    /// 每把 Key 今天和近 30 天的花费（按网关所在时区算「今天」）。
    pub async fn keys_usage(&self, ids: &[i64]) -> Result<Vec<KeyUsage>, RelayError> {
        let ids: BTreeSet<i64> = ids.iter().copied().collect();
        if ids.len() > MAX_USAGE_IDS || ids.iter().any(|id| *id <= 0) {
            return Err(RelayError::invalid_input("invalid key ids"));
        }
        let ids: Vec<i64> = ids.into_iter().collect();
        let mut usage: Vec<KeyUsage> = Vec::with_capacity(ids.len());
        for chunk in ids.chunks(USAGE_BATCH) {
            let request = ApiRequest::post(
                "/usage/dashboard/api-keys-usage",
                json!({ "api_key_ids": chunk }),
            );
            let batch: UsageStats = self.authed(request).await?;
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
    use super::*;

    fn key_input(name: &str) -> CreateKeyInput {
        CreateKeyInput {
            name: name.into(),
            group_id: Some(3),
            group_ids: None,
            quota: None,
            expires_in_days: None,
            request_id: None,
            openai_default_service_tier: None,
            openai_default_fast_mode: None,
            custom_key: None,
        }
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
        for bad in [
            too_short.as_str(),
            too_long.as_str(),
            " sk-my_own-KEY-0001",
            "sk-my_own-KEY-0001 ",
            "sk.my.own.key.00001",
            "sk-my-own-key-密钥-0001",
            "sk-my-own-key\n0001",
        ] {
            assert!(custom(bad).validate().is_err(), "{} chars", bad.len());
        }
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
    fn redeem_codes_are_trimmed_and_checked() {
        assert_eq!(normalize_redeem_code("  LK-ABC123 ").unwrap(), "LK-ABC123");
        assert!(normalize_redeem_code("").is_err());
        assert!(normalize_redeem_code("has space").is_err());
        assert!(normalize_redeem_code(&"A".repeat(MAX_REDEEM_CODE_LEN + 1)).is_err());
        assert!(check_key_id(0).is_err());
        assert!(check_key_id(12).is_ok());
    }
}
