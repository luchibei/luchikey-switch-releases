//! 网关返回的数据（只取本应用用得到的字段）。
//!
//! 字段名照网关的 snake_case 读进来，发给前端时换成 camelCase；网关以后多了字段不影响，
//! 少了的可选字段按默认值处理（网关随上游升级时字段会变）。

use serde::{Deserialize, Deserializer, Serialize};

/// 网关给 `null` 时按默认值算（Go 的空切片会序列化成 `null`）。
fn null_as_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: Default + Deserialize<'de>,
{
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}

/// 登录、两步验证、刷新返回的令牌。网关的 Redis 出问题时可能不给 `refresh_token` 和
/// `expires_in`，这种会话只能用到访问令牌过期为止。`Debug` 不打印令牌。
#[derive(Clone, Deserialize)]
pub struct AuthTokens {
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub expires_in: Option<u64>,
    #[serde(default)]
    pub user: Option<AccountUser>,
}

impl std::fmt::Debug for AuthTokens {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AuthTokens")
            .field("access_token", &"<redacted>")
            .field("has_refresh_token", &self.refresh_token.is_some())
            .field("expires_in", &self.expires_in)
            .field("user", &self.user)
            .finish()
    }
}

/// 开了两步验证的账号，密码对了之后返回这个。`Debug` 不打印临时令牌。
#[derive(Clone, Deserialize)]
pub struct TwoFactorChallenge {
    pub temp_token: String,
    #[serde(default)]
    pub user_email_masked: String,
}

impl std::fmt::Debug for TwoFactorChallenge {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TwoFactorChallenge")
            .field("temp_token", &"<redacted>")
            .field("user_email_masked", &self.user_email_masked)
            .finish()
    }
}

/// 图形验证码（一次性，5 分钟内有效）。
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct CaptchaChallenge {
    pub captcha_id: String,
    pub image_data_url: String,
    #[serde(default)]
    pub expires_in: u64,
}

/// 当前账号（`/auth/me`）。余额以首页统计里的「可用余额」为准，这里不取。`Debug` 不打印邮箱。
#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct AccountUser {
    pub id: i64,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub username: String,
}

impl std::fmt::Debug for AccountUser {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AccountUser")
            .field("id", &self.id)
            .field("email", &"<redacted>")
            .field("username", &self.username)
            .finish()
    }
}

/// 首页统计（`/usage/dashboard/stats`）。
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct DashboardStats {
    #[serde(default)]
    pub balance: f64,
    #[serde(default)]
    pub available_balance: f64,
    /// 还没过期的签到赠送余额
    #[serde(default)]
    pub active_temporary_balance: f64,
    #[serde(default)]
    pub temporary_balance_expires_at: Option<String>,
    #[serde(default)]
    pub total_api_keys: i64,
    #[serde(default)]
    pub active_api_keys: i64,
    #[serde(default)]
    pub today_requests: i64,
    #[serde(default)]
    pub today_actual_cost: f64,
    #[serde(default)]
    pub total_actual_cost: f64,
    // 以下是和网页控制台首页对齐的字段；旧网关不给时都是 0 / 空
    #[serde(default)]
    pub total_requests: i64,
    /// 按标准价算的花费（`*_actual_cost` 是实际扣的）
    #[serde(default)]
    pub today_cost: f64,
    #[serde(default)]
    pub total_cost: f64,
    #[serde(default)]
    pub today_input_tokens: i64,
    #[serde(default)]
    pub today_output_tokens: i64,
    #[serde(default)]
    pub today_cache_creation_tokens: i64,
    #[serde(default)]
    pub today_cache_read_tokens: i64,
    #[serde(default)]
    pub today_tokens: i64,
    #[serde(default)]
    pub total_input_tokens: i64,
    #[serde(default)]
    pub total_output_tokens: i64,
    #[serde(default)]
    pub total_cache_creation_tokens: i64,
    #[serde(default)]
    pub total_cache_read_tokens: i64,
    #[serde(default)]
    pub total_tokens: i64,
    #[serde(default)]
    pub average_duration_ms: f64,
    /// 近 5 分钟平均每分钟请求数
    #[serde(default)]
    pub rpm: i64,
    /// 近 5 分钟平均每分钟 Token 数
    #[serde(default)]
    pub tpm: i64,
    /// 按平台拆分（没有用量的平台网关不给）
    #[serde(default, deserialize_with = "null_as_default")]
    pub by_platform: Vec<PlatformStats>,
    /// 昨日阶梯用量折扣排名（仅已发布快照时网关返回）
    #[serde(
        default,
        deserialize_with = "null_as_default",
        skip_serializing_if = "Vec::is_empty"
    )]
    pub usage_discount_ranks: Vec<PrivateUsageRank>,
    /// 昨日个人全站消费排名（仅已发布快照时网关返回）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub yesterday_site_rank: Option<PersonalSiteRank>,
}

/// 阶梯用量折扣排名迷你分布图（对齐 `usagestats.PrivateRankChart`）
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct PrivateRankChart {
    #[serde(default)]
    pub top_percent: i64,
    #[serde(default)]
    pub own_bin: i64,
    #[serde(default, deserialize_with = "null_as_default")]
    pub bars: Vec<i64>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub points: Vec<i64>,
}

/// 单个分组的昨日用量折扣排名（对齐 `usagestats.PrivateUsageRank`）
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct PrivateUsageRank {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chart: Option<PrivateRankChart>,
    #[serde(default)]
    pub group_id: i64,
    #[serde(default)]
    pub day: String,
    #[serde(default)]
    pub rank: i64,
}

/// 昨日个人全站消费排名（对齐 `usagestats.PersonalSiteRank`）
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct PersonalSiteRank {
    #[serde(default)]
    pub day: String,
    #[serde(default)]
    pub rank: i64,
}

/// 首页统计里一个平台的用量（`by_platform` 的一行）。
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct PlatformStats {
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub total_requests: i64,
    #[serde(default)]
    pub total_tokens: i64,
    #[serde(default)]
    pub total_actual_cost: f64,
    #[serde(default)]
    pub today_requests: i64,
    #[serde(default)]
    pub today_tokens: i64,
    #[serde(default)]
    pub today_actual_cost: f64,
}

/// 一天的花费：`/usage/dashboard/trend` 的一行（首页「近 7 天花费」图只用这几项）。
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct UsageTrendDay {
    /// `YYYY-MM-DD`，按网关的时区（和首页统计的「今日」是同一个时区）
    #[serde(default)]
    pub date: String,
    #[serde(default)]
    pub requests: i64,
    #[serde(default)]
    pub actual_cost: f64,
}

/// 按天的花费（`/usage/dashboard/trend?granularity=day`）。网关不给没有用量的日子；
/// 补齐成连续的几天由前端从 `end_date` 往前数。
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct UsageTrend {
    #[serde(default, rename(deserialize = "trend"))]
    pub days: Vec<UsageTrendDay>,
    /// 网关的「今天」（`YYYY-MM-DD`）
    #[serde(default)]
    pub end_date: String,
}

/// 分组：决定一把 Key 能接哪些工具（`platform`、`claude_code_only`、`allow_messages_dispatch`）。
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct RelayGroup {
    pub id: i64,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub rate_multiplier: f64,
    #[serde(default)]
    pub subscription_type: String,
    #[serde(default)]
    pub claude_code_only: bool,
    #[serde(default)]
    pub allow_messages_dispatch: bool,
    // 以下是和网页控制台分组卡片对齐的字段；旧网关不给时按「没有这个限制」算
    /// 高峰时段倍率开没开；开了的话每天 `peak_start`–`peak_end`（`HH:MM`，含头不含尾）
    /// 在 `rate_multiplier` 上再乘 `peak_rate_multiplier`
    #[serde(default)]
    pub peak_rate_enabled: bool,
    #[serde(default)]
    pub peak_start: String,
    #[serde(default)]
    pub peak_end: String,
    #[serde(default)]
    pub peak_rate_multiplier: f64,
    #[serde(default)]
    pub allow_image_generation: bool,
    #[serde(default)]
    pub image_count_billing: bool,
    #[serde(default)]
    pub image_price_1k: Option<f64>,
    /// 快速模式的倍率；网关没配时不给
    #[serde(default)]
    pub fast_multiplier: Option<f64>,
    /// 每分钟请求数上限，0 = 不限
    #[serde(default)]
    pub rpm_limit: i64,
    /// 思考强度上限（`low`、`medium`、`high`……），空 = 不限
    #[serde(default)]
    pub max_reasoning_effort: String,
}

/// 一把 API Key。`key` 是完整的 Key：用于工具时要写进配置，界面上只显示打码的。
/// `Debug` 不打印 Key。
#[derive(Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct RelayApiKey {
    pub id: i64,
    pub key: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub group_id: Option<i64>,
    #[serde(default)]
    pub group_ids: Option<Vec<i64>>,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub quota: f64,
    #[serde(default)]
    pub quota_used: f64,
    #[serde(default)]
    pub expires_at: Option<String>,
    #[serde(default)]
    pub rate_limit_5h: f64,
    #[serde(default)]
    pub usage_5h: f64,
    #[serde(default)]
    pub reset_5h_at: Option<String>,
    #[serde(default)]
    pub rate_limit_1d: f64,
    #[serde(default)]
    pub usage_1d: f64,
    #[serde(default)]
    pub rate_limit_7d: f64,
    #[serde(default)]
    pub usage_7d: f64,
    /// 按 Key 的 OpenAI 默认档位：网关已退役（处理请求时不看，见网关
    /// `service/api_key_fast_default.go`），只为读得出老 Key 才留着，前端不再发
    #[serde(default)]
    pub openai_default_service_tier: Option<String>,
    #[serde(default)]
    pub openai_default_fast_mode: bool,
    #[serde(default)]
    pub group: Option<RelayGroup>,
    // 以下是和网页控制台 Key 列表对齐的字段；旧网关不给时是 `None`
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub last_used_at: Option<String>,
    #[serde(default)]
    pub last_used_ip: Option<String>,
    /// 1 天、7 天限额窗口什么时候重置（窗口还没开始时网关不给）
    #[serde(default)]
    pub reset_1d_at: Option<String>,
    #[serde(default)]
    pub reset_7d_at: Option<String>,
    /// IP 白名单 / 黑名单（IP 或网段；网关没设时给 null，旧网关不给，都按空列表）
    #[serde(default, deserialize_with = "null_as_default")]
    pub ip_whitelist: Vec<String>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub ip_blacklist: Vec<String>,
    /// 这把 Key 的并发上限，0 = 不额外限制（旧网关不给时也是 0）
    #[serde(default, deserialize_with = "null_as_default")]
    pub concurrency_limit: i64,
    /// 允许使用的模型白名单（为空表示不限模型；网关没设时给 null，旧网关不给，都按空列表）
    #[serde(default, deserialize_with = "null_as_default")]
    pub allowed_models: Vec<String>,
}

impl std::fmt::Debug for RelayApiKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RelayApiKey")
            .field("id", &self.id)
            .field("key", &"<redacted>")
            .field("name", &self.name)
            .field("status", &self.status)
            .finish_non_exhaustive()
    }
}

/// 网关的分页结果。
#[derive(Debug, Clone, Deserialize)]
pub struct Paginated<T> {
    #[serde(default = "Vec::new")]
    pub items: Vec<T>,
    #[serde(default)]
    pub total: i64,
}

/// 一把 Key 的花费（`/usage/dashboard/api-keys-usage`，按网关所在时区算「今天」）。
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct KeyUsage {
    pub api_key_id: i64,
    #[serde(default)]
    pub today_actual_cost: f64,
    #[serde(default)]
    pub total_actual_cost: f64,
}

/// 网关公开设置（`/settings/public`）里登录协议的部分。
#[derive(Debug, Clone, Default, Deserialize)]
pub struct PublicSettings {
    #[serde(default)]
    pub login_agreement_enabled: bool,
    #[serde(default)]
    pub login_agreement_mode: String,
    #[serde(default)]
    pub login_agreement_revision: String,
    #[serde(default)]
    pub login_agreement_updated_at: String,
    #[serde(default)]
    pub login_agreement_documents: Vec<AgreementDocument>,
}

/// 登录前要勾选同意的协议（和网页版登录页同一份，按 `revision` 记住同意过哪一版）。
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LoginAgreement {
    pub enabled: bool,
    /// 网关目前只有 `checkbox`（勾选后才能登录）
    pub mode: String,
    pub revision: String,
    pub updated_at: String,
    pub documents: Vec<AgreementDocument>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct AgreementDocument {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub title: String,
    /// Markdown 原文：前端用 NoticeMarkdown 安全渲染，不当 HTML 插入
    #[serde(default)]
    pub content_md: String,
}

/// 兑换码兑换的结果（网关原样返回兑换码记录，这里只取要显示的）。
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct RedeemResult {
    /// `balance`（余额）、`concurrency`（并发）、`subscription`（订阅）等
    #[serde(rename(serialize = "type", deserialize = "type"), default)]
    pub kind: String,
    #[serde(default)]
    pub value: f64,
    /// 订阅类兑换码的天数
    #[serde(default)]
    pub validity_days: i64,
    #[serde(default)]
    pub group: Option<RedeemGroup>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
pub struct RedeemGroup {
    #[serde(default)]
    pub name: String,
}

/// 新建 Key 的参数（前端传来的，camelCase）。`Debug` 不打印自定义的 Key 和 IP 名单里的地址。
#[derive(Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CreateKeyInput {
    pub name: String,
    #[serde(default)]
    pub group_id: Option<i64>,
    /// 「同时使用其他分组」：全部分组，主分组排第一；不给就是只有 `group_id` 一个
    #[serde(default)]
    pub group_ids: Option<Vec<i64>>,
    /// 额度上限（美元），不给是不限
    #[serde(default)]
    pub quota: Option<f64>,
    /// 多少天后过期，不给是长期有效
    #[serde(default)]
    pub expires_in_days: Option<u32>,
    /// 精确过期时间（RFC3339 UTC，未来 10 年内），与 `expires_in_days` 互补；不给或空串 = 不设
    #[serde(default)]
    pub expires_at: Option<String>,
    /// 这一次新建的幂等键（UUID）：同一份表单重试时前端给同一个，网关不会建两把
    #[serde(default)]
    pub request_id: Option<String>,
    /// OpenAI 默认服务等级：`default` / `priority` / `ultrafast`。按 Key 的档位网关已退役
    /// （处理请求时不看），前端不再发；字段留着，老版本前端发来也照旧校验后转给网关
    #[serde(default)]
    pub openai_default_service_tier: Option<String>,
    #[serde(default)]
    pub openai_default_fast_mode: Option<bool>,
    /// 自己定的 Key 值（至少 16 位，只能有字母、数字、`_`、`-`）；不给或空串是让网关生成
    #[serde(default)]
    pub custom_key: Option<String>,
    /// 并发上限，0 或不给 = 不额外限制
    #[serde(default)]
    pub concurrency_limit: Option<i64>,
    /// 5 小时 / 1 天 / 7 天花费上限（美元），0 或不给 = 不限
    #[serde(default)]
    pub rate_limit_5h: Option<f64>,
    #[serde(default)]
    pub rate_limit_1d: Option<f64>,
    #[serde(default)]
    pub rate_limit_7d: Option<f64>,
    /// IP 白名单 / 黑名单（一条一个 IP 或网段），不给或空 = 不限
    #[serde(default)]
    pub ip_whitelist: Option<Vec<String>>,
    #[serde(default)]
    pub ip_blacklist: Option<Vec<String>>,
    /// 允许使用的模型白名单，不给或空 = 不限
    #[serde(default)]
    pub allowed_models: Option<Vec<String>>,
}

impl std::fmt::Debug for CreateKeyInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let rule_count = |rules: Option<&Vec<String>>| rules.map_or(0, Vec::len);
        f.debug_struct("CreateKeyInput")
            .field("name", &self.name)
            .field("group_id", &self.group_id)
            .field("group_ids", &self.group_ids)
            .field("quota", &self.quota)
            .field("expires_in_days", &self.expires_in_days)
            .field("expires_at", &self.expires_at)
            .field("has_request_id", &self.request_id.is_some())
            .field(
                "openai_default_service_tier",
                &self.openai_default_service_tier,
            )
            .field("openai_default_fast_mode", &self.openai_default_fast_mode)
            .field("has_custom_key", &self.custom_key.is_some())
            .field("concurrency_limit", &self.concurrency_limit)
            .field(
                "rate_limits",
                &(self.rate_limit_5h, self.rate_limit_1d, self.rate_limit_7d),
            )
            // 只记条数：IP 是用户的数据，不进日志
            .field(
                "ip_rule_counts",
                &(
                    rule_count(self.ip_whitelist.as_ref()),
                    rule_count(self.ip_blacklist.as_ref()),
                ),
            )
            .field(
                "allowed_model_count",
                &rule_count(self.allowed_models.as_ref()),
            )
            .finish()
    }
}

/// 一把 Key 连不连得通（`relay_key_test`）：只有结果，不带 Key。
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KeyTestResult {
    /// 网关认这把 Key，并回了模型列表。不代表余额、额度够用：要模型列表时网关不查这两样
    pub ok: bool,
    /// HTTP 状态码（连上了网关才有）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    pub latency_ms: u64,
    /// 这把 Key 能用的模型数（`ok` 时才有）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_count: Option<usize>,
    /// 这把 Key 实际发现的模型 ID 列表（已去重并限制上限，仅 `ok` 时返回）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub models: Option<Vec<String>>,
    /// 没通的话是哪一类（`ok` 时没有）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_kind: Option<KeyTestErrorKind>,
    /// 网关的原因码（如 `INVALID_API_KEY`、`API_KEY_DISABLED`、`API_KEY_EXPIRED`），给了才有
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum KeyTestErrorKind {
    /// 连不上网关
    Network,
    Timeout,
    /// 401：Key 不对、已停用，或账号有问题（如 `USER_NOT_FOUND`）
    Unauthorized,
    /// 402：余额不足或需要付费
    PaymentRequired,
    /// 403：Key 过期、分组停用/删除、IP 不在白名单……（看 `reason`）
    Forbidden,
    /// 429：被限流或 Key 额度耗尽
    RateLimited,
    /// 499：客户端取消请求（`CLIENT_CLOSED_REQUEST`）
    ClientCancelled,
    /// 网关出错（5xx，如 `MODEL_LISTING_UNAVAILABLE`）
    Server,
    /// 回了看不懂的内容（包括别的 4xx）
    UnexpectedResponse,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_user_debug_redacts_email_but_keeps_json_serialization() {
        let user = AccountUser {
            id: 42,
            email: "private-user@example.com".to_string(),
            username: "alice".to_string(),
        };
        let debug_str = format!("{user:?}");
        assert!(
            !debug_str.contains("private-user@example.com"),
            "{debug_str}"
        );
        assert!(debug_str.contains("<redacted>"), "{debug_str}");
        assert!(debug_str.contains("42"), "{debug_str}");
        assert!(debug_str.contains("alice"), "{debug_str}");

        let tokens = AuthTokens {
            access_token: "at-secret".to_string(),
            refresh_token: Some("rt-secret".to_string()),
            expires_in: Some(3600),
            user: Some(user.clone()),
        };
        let tokens_dbg = format!("{tokens:?}");
        assert!(
            !tokens_dbg.contains("private-user@example.com"),
            "{tokens_dbg}"
        );
        assert!(!tokens_dbg.contains("at-secret"), "{tokens_dbg}");
        assert!(!tokens_dbg.contains("rt-secret"), "{tokens_dbg}");

        let serialized = serde_json::to_value(&user).expect("serialize AccountUser");
        assert_eq!(serialized["email"], "private-user@example.com");
    }
}
