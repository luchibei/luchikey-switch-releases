//! 网关返回的数据（只取本应用用得到的字段）。
//!
//! 字段名照网关的 snake_case 读进来，发给前端时换成 camelCase；网关以后多了字段不影响，
//! 少了的可选字段按默认值处理（网关随上游升级时字段会变）。

use serde::{Deserialize, Serialize};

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

/// 当前账号（`/auth/me`）。余额以首页统计里的「可用余额」为准，这里不取。
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct AccountUser {
    pub id: i64,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub username: String,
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
    #[serde(default)]
    pub openai_default_service_tier: Option<String>,
    #[serde(default)]
    pub openai_default_fast_mode: bool,
    #[serde(default)]
    pub group: Option<RelayGroup>,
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
    /// Markdown 原文；前端按纯文本显示，不当 HTML 渲染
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

/// 新建 Key 的参数（前端传来的，camelCase）。
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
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
    /// 这一次新建的幂等键（UUID）：同一份表单重试时前端给同一个，网关不会建两把
    #[serde(default)]
    pub request_id: Option<String>,
    /// OpenAI 默认服务等级：`default` / `priority` / `ultrafast`
    #[serde(default)]
    pub openai_default_service_tier: Option<String>,
    #[serde(default)]
    pub openai_default_fast_mode: Option<bool>,
}
