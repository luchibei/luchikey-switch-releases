//! 网页控制台里普通用户能做的事，在软件里原生做（签到、充值、订单、改 Key……）。
//!
//! 除了 `api.rs` 里有类型的那几个接口，其余的用户接口都走这张白名单：前端只能按名字调用这里
//! 列出的接口；路径参数、查询参数、请求体都在这里检查，不合规的请求不发出去；访问令牌照旧
//! 只在 Rust 里。回应是网关信封里的 `data`（原样的 JSON），由前端按各接口的格式校验。
//! 新接口加在 [`ENDPOINTS`] 里（第 6 批起按批分文件，见 `endpoints/batch6.rs`），并在模拟网关上
//! 测一遍（`tests.rs`、`tests_parity.rs`）。

use std::collections::{BTreeMap, HashMap};

use reqwest::Method;
use serde::Deserialize;
use serde_json::Value;

use super::client::{normalize_idempotency_key, ApiRequest};
use super::error::{RelayError, RelayErrorKind};
use super::RelayAccount;

mod batch6;
mod batch7_invoices;
#[cfg(test)]
mod tests_idempotency;

/// 查询参数值默认最长多少字
const MAX_QUERY_VALUE_CHARS: usize = 200;
/// 流量统计的翻页游标、Key 搜索词（网关上限 256）
const MAX_TRAFFIC_TEXT_CHARS: usize = 256;
/// `keys.concurrency` `ids` 最多 100 个整数 ID 逗号拼接，放宽字符上限
const MAX_CONCURRENCY_IDS: usize = 100;
const MAX_CONCURRENCY_IDS_CHARS: usize = 2000;
/// `monitor.v2*` 多选筛选（model / group_id / platform）上限
const MAX_MONITOR_MULTI_FILTER_CHARS: usize = 1024;
/// 请求体最大多少字节（网页控制台最大的请求是改 Key，带 IP 名单也远小于这个）
const MAX_BODY_BYTES: usize = 32 * 1024;
/// 订单号这类路径参数最长多少字
const MAX_TOKEN_CHARS: usize = 64;

/// 要不要登录
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Access {
    /// 不带令牌（公开的设置）
    Public,
    /// 可选登录：已登录时带访问令牌（识别专属分组/个人倍率及 `require_auth` 开关），未登录时匿名访问
    OptionalUser,
    /// 带访问令牌；401 时刷新一次再试
    User,
}

/// 带不带请求体
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Body {
    None,
    /// 一个 JSON 对象
    Json,
}

/// 收不收幂等键（`Idempotency-Key` 头）。键由前端给：同一次操作重试时给同一个，网关不会做两遍。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Idempotency {
    /// 不收：给了就拒绝
    None,
    /// 可带可不带（下单）
    Optional,
    /// 必须带（抽奖：没有这个头网关直接回 400）
    Required,
}

/// 白名单里的一个接口。`path` 里可以有 `{id}`（正整数）和 `{trade}`（订单号：字母、数字、`_`、`-`）。
#[derive(Debug)]
struct Endpoint {
    name: &'static str,
    method: Method,
    path: &'static str,
    query: &'static [&'static str],
    body: Body,
    access: Access,
    /// 大响应接口（价格表、通道监控全量矩阵等）的响应体上限；`None` 用默认 4 MiB
    max_body_bytes: Option<usize>,
    idempotency: Idempotency,
}

const fn endpoint(
    name: &'static str,
    method: Method,
    path: &'static str,
    query: &'static [&'static str],
    body: Body,
    access: Access,
) -> Endpoint {
    Endpoint {
        name,
        method,
        path,
        query,
        body,
        access,
        max_body_bytes: None,
        idempotency: Idempotency::None,
    }
}

/// 收幂等键的接口
const fn keyed_endpoint(
    name: &'static str,
    method: Method,
    path: &'static str,
    query: &'static [&'static str],
    body: Body,
    access: Access,
    idempotency: Idempotency,
) -> Endpoint {
    Endpoint {
        name,
        method,
        path,
        query,
        body,
        access,
        max_body_bytes: None,
        idempotency,
    }
}

/// 第 5 批大响应白名单上限（16 MiB）
const LARGE_RESPONSE_BYTES: usize = 16 * 1024 * 1024;

const fn large_endpoint(
    name: &'static str,
    method: Method,
    path: &'static str,
    query: &'static [&'static str],
    body: Body,
    access: Access,
    max_body_bytes: usize,
) -> Endpoint {
    Endpoint {
        name,
        method,
        path,
        query,
        body,
        access,
        max_body_bytes: Some(max_body_bytes),
        idempotency: Idempotency::None,
    }
}

const NO_QUERY: &[&str] = &[];
const MONITOR_V1_DEGRADATION_CHECKS_QUERY: &[&str] = &["summary", "limit", "ids"];
const MONITOR_V3_STATUS_QUERY: &[&str] = &["end"];
const MONITOR_V3_INCIDENTS_QUERY: &[&str] = &["page", "page_size"];
const MONITOR_V2_MATRIX_QUERY: &[&str] = &[
    "range",
    "group_by",
    "recent_samples",
    "platform",
    "group_id",
    "model",
];
const MONITOR_V2_SNAPSHOT_QUERY: &[&str] = &["range", "platform", "group_id", "model"];
const KEY_CONCURRENCY_QUERY: &[&str] = &["ids"];
const ORDER_LIST_QUERY: &[&str] = &[
    "page",
    "page_size",
    "status",
    "order_type",
    "payment_type",
    "keyword",
];
/// 代理商分销结算流水查询参数（对齐 `user_handler.go` `GetMyAgentSettlements` 与 `ParseAgentLedgerFilter`）
const AGENT_SETTLEMENTS_QUERY: &[&str] = &[
    "limit",
    "before_id",
    "user_id",
    "group_id",
    "start_at",
    "end_at",
];
/// 用量的时间段和筛选（网关的 `parseUserUsageFilters`）：日期按 `timezone` 解释，结束日包含当天
const USAGE_STATS_QUERY: &[&str] = &[
    "start_date",
    "end_date",
    "timezone",
    "api_key_id",
    "group_id",
    "model",
    "request_type",
    "billing_type",
    "billing_mode",
    "native_compaction_v2",
];
/// 用量明细：筛选 + 分页（每页最多 1000）+ 排序（含 `actual_cost`）+ 稳定游标导出（`export_by_id` / `export_before_id`）
const USAGE_LIST_QUERY: &[&str] = &[
    "start_date",
    "end_date",
    "timezone",
    "api_key_id",
    "group_id",
    "model",
    "request_type",
    "billing_type",
    "billing_mode",
    "native_compaction_v2",
    "page",
    "page_size",
    "sort_by",
    "sort_order",
    "export_by_id",
    "export_before_id",
];
/// 趋势、模型和分组分布一次取回（省一次限流额度）
const USAGE_SNAPSHOT_QUERY: &[&str] = &[
    "start_date",
    "end_date",
    "timezone",
    "api_key_id",
    "group_id",
    "model",
    "request_type",
    "billing_type",
    "billing_mode",
    "native_compaction_v2",
    "granularity",
    "include_trend",
    "include_model_stats",
    "include_group_stats",
];
/// 错误请求（每页最多 100）
const USAGE_ERRORS_QUERY: &[&str] = &[
    "start_date",
    "end_date",
    "timezone",
    "api_key_id",
    "model",
    "category",
    "status_code",
    "page",
    "page_size",
    "sort_by",
    "sort_order",
];
/// 一把 Key 近几天按天的用量（1–90 天）
const KEY_DAILY_QUERY: &[&str] = &["days", "timezone"];
/// 公告：只看未读（`1` / `true`）
const ANNOUNCEMENTS_QUERY: &[&str] = &["unread_only"];
/// 工单列表：状态筛选 + 分页（每页最多 100）
const TICKET_LIST_QUERY: &[&str] = &["status", "page", "page_size"];
/// Key 风险提醒：按事件号往前翻（`before` = 上一页最后一条的事件号，0 = 第一页）
const KEY_RISK_QUERY: &[&str] = &["before"];
/// 兑换记录：总是带分页（不带时网关回旧格式的最近 25 条）
const REDEEM_HISTORY_QUERY: &[&str] = &["page", "page_size"];
/// 安全记录：每页最多 100 条
const SECURITY_EVENTS_QUERY: &[&str] = &["page", "page_size"];
/// 余额变动流水：分页 + 类型筛选
const BALANCE_EVENTS_QUERY: &[&str] = &["page", "page_size", "type"];
/// 自动信用额抵扣流水：游标翻页
const AUTO_CREDIT_QUERY: &[&str] = &["before_id"];
/// 模型广场 V2 分组 24h 性能指标
const PRICING_PERFORMANCE_QUERY: &[&str] = &["group_id", "platform", "model"];

/// 白名单。名字是前端用的；路径是 `/api/v1` 之后的部分，照线上网关（7fc980909）的路由。
static ENDPOINTS: &[Endpoint] = &[
    // 账号
    endpoint(
        "account.me",
        Method::GET,
        "/auth/me",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "settings.public",
        Method::GET,
        "/settings/public",
        NO_QUERY,
        Body::None,
        Access::Public,
    ),
    // 每日签到（转盘）
    endpoint(
        "checkin.status",
        Method::GET,
        "/user/check-in",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "checkin.do",
        Method::POST,
        "/user/check-in",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    // 充值与订单
    endpoint(
        "payment.checkoutInfo",
        Method::GET,
        "/payment/checkout-info",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "payment.config",
        Method::GET,
        "/payment/config",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    // 带幂等键时，同一张表单重试（超时后再点一次）网关回原来那一单，不会下两单
    keyed_endpoint(
        "payment.createOrder",
        Method::POST,
        "/payment/orders",
        NO_QUERY,
        Body::Json,
        Access::User,
        Idempotency::Optional,
    ),
    endpoint(
        "payment.order",
        Method::GET,
        "/payment/orders/{id}",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "payment.verify",
        Method::POST,
        "/payment/orders/verify",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    endpoint(
        "payment.cancel",
        Method::POST,
        "/payment/orders/{id}/cancel",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "payment.verifyTransaction",
        Method::POST,
        "/payment/orders/{id}/verify-transaction",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    // Binance Pay UID 转账回执单号认领（对齐 `payment.go:63`）
    endpoint(
        "payment.binanceClaim",
        Method::POST,
        "/payment/orders/{id}/binance-claim",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    endpoint(
        "payment.crypto",
        Method::GET,
        "/payment/crypto/{trade}",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "payment.myOrders",
        Method::GET,
        "/payment/orders/my",
        ORDER_LIST_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "payment.refundProviders",
        Method::GET,
        "/payment/orders/refund-eligible-providers",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "payment.requestRefund",
        Method::POST,
        "/payment/orders/{id}/refund-request",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    // 用量（网关这一组接口共用每分钟约 60 次的限流）
    endpoint(
        "usage.list",
        Method::GET,
        "/usage",
        USAGE_LIST_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "usage.stats",
        Method::GET,
        "/usage/stats",
        USAGE_STATS_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "usage.snapshot",
        Method::GET,
        "/usage/dashboard/snapshot-v2",
        USAGE_SNAPSHOT_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "usage.errors",
        Method::GET,
        "/usage/errors",
        USAGE_ERRORS_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "usage.errorDetail",
        Method::GET,
        "/usage/errors/{id}",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "keys.dailyUsage",
        Method::GET,
        "/user/api-keys/{id}/usage/daily",
        KEY_DAILY_QUERY,
        Body::None,
        Access::User,
    ),
    // API Key
    endpoint(
        "keys.get",
        Method::GET,
        "/keys/{id}",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "keys.update",
        Method::PUT,
        "/keys/{id}",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    // 第 3 批（照线上网关 eac24a9d4 的路由）：公告
    endpoint(
        "announcements.list",
        Method::GET,
        "/announcements",
        ANNOUNCEMENTS_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "announcements.read",
        Method::POST,
        "/announcements/{id}/read",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    // 工单（网关关了工单时都回 403 SUPPORT_TICKET_DISABLED）
    endpoint(
        "tickets.summary",
        Method::GET,
        "/support-tickets/summary",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "tickets.list",
        Method::GET,
        "/support-tickets",
        TICKET_LIST_QUERY,
        Body::None,
        Access::User,
    ),
    keyed_endpoint(
        "tickets.create",
        Method::POST,
        "/support-tickets",
        NO_QUERY,
        Body::Json,
        Access::User,
        Idempotency::Optional,
    ),
    endpoint(
        "tickets.get",
        Method::GET,
        "/support-tickets/{id}",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    keyed_endpoint(
        "tickets.reply",
        Method::POST,
        "/support-tickets/{id}/messages",
        NO_QUERY,
        Body::Json,
        Access::User,
        Idempotency::Optional,
    ),
    endpoint(
        "tickets.close",
        Method::POST,
        "/support-tickets/{id}/close",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "tickets.reopen",
        Method::POST,
        "/support-tickets/{id}/reopen",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    // Key 风险提醒（同一把 Key 短时间里从多个 IP 来；只能「知晓」，不会自动解除）
    endpoint(
        "keyRisk.list",
        Method::GET,
        "/user/key-risks",
        KEY_RISK_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "keyRisk.acknowledge",
        Method::POST,
        "/user/key-risks/{id}/acknowledge",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    // 邀请返利与代理商分销（对齐 `routes/user.go:73-78`）
    endpoint(
        "affiliate.detail",
        Method::GET,
        "/user/aff",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "affiliate.transfer",
        Method::POST,
        "/user/aff/transfer",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "affiliate.agentGroups",
        Method::GET,
        "/user/aff/agent/groups",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "affiliate.agentUpdateRate",
        Method::PUT,
        "/user/aff/agent/groups/{id}/rate",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    endpoint(
        "affiliate.agentSettlements",
        Method::GET,
        "/user/aff/agent/settlements",
        AGENT_SETTLEMENTS_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "affiliate.agentTotals",
        Method::GET,
        "/user/aff/agent/totals",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    // 兑换记录
    endpoint(
        "redeem.history",
        Method::GET,
        "/redeem/history",
        REDEEM_HISTORY_QUERY,
        Body::None,
        Access::User,
    ),
    // 第 4 批：账号与安全。改密码、退出所有设备、换邮箱、删通行密钥、注册、重设密码走
    // `security.rs` 里有类型的命令（带密码，或者成功后要马上忘掉本机的会话），不在这里。
    // 个人资料（用户名）和余额提醒（开关、阈值）
    endpoint(
        "profile.get",
        Method::GET,
        "/user/profile",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "profile.update",
        Method::PUT,
        "/user",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    // 余额提醒的通知邮箱（最多 3 个，每个要验证）
    endpoint(
        "notifyEmail.sendCode",
        Method::POST,
        "/user/notify-email/send-code",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    endpoint(
        "notifyEmail.verify",
        Method::POST,
        "/user/notify-email/verify",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    endpoint(
        "notifyEmail.toggle",
        Method::PUT,
        "/user/notify-email/toggle",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    endpoint(
        "notifyEmail.remove",
        Method::DELETE,
        "/user/notify-email",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    // 两步验证（开启时的密钥和恢复码只在回应里，前端不缓存、不记日志）
    endpoint(
        "totp.status",
        Method::GET,
        "/user/totp/status",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "totp.method",
        Method::GET,
        "/user/totp/verification-method",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "totp.sendCode",
        Method::POST,
        "/user/totp/send-code",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "totp.setup",
        Method::POST,
        "/user/totp/setup",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    endpoint(
        "totp.enable",
        Method::POST,
        "/user/totp/enable",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    endpoint(
        "totp.disable",
        Method::POST,
        "/user/totp/disable",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    endpoint(
        "totp.regenerate",
        Method::POST,
        "/user/totp/recovery-codes/regenerate",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    // 通行密钥：列表和改名（新增、用通行密钥登录要 WebAuthn，只能在浏览器里）
    endpoint(
        "passkeys.list",
        Method::GET,
        "/user/passkeys",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "passkeys.rename",
        Method::PATCH,
        "/user/passkeys/{id}",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    // 绑定 / 更换登录邮箱：先给新邮箱发验证码
    endpoint(
        "emailBinding.sendCode",
        Method::POST,
        "/user/account-bindings/email/send-code",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    // 登录页（不用登录）：注册的邮件验证码、忘记密码、检查邀请码和优惠码
    endpoint(
        "auth.sendVerifyCode",
        Method::POST,
        "/auth/send-verify-code",
        NO_QUERY,
        Body::Json,
        Access::Public,
    ),
    endpoint(
        "auth.forgotPassword",
        Method::POST,
        "/auth/forgot-password",
        NO_QUERY,
        Body::Json,
        Access::Public,
    ),
    endpoint(
        "auth.validateInvitation",
        Method::POST,
        "/auth/validate-invitation-code",
        NO_QUERY,
        Body::Json,
        Access::Public,
    ),
    endpoint(
        "auth.validatePromo",
        Method::POST,
        "/auth/validate-promo-code",
        NO_QUERY,
        Body::Json,
        Access::Public,
    ),
    // 安全记录：模型请求有没有被限制、为什么、到什么时候，以及触发审核的那条提示词（只有本人看得到）
    endpoint(
        "security.summary",
        Method::GET,
        "/user/security/summary",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "security.events",
        Method::GET,
        "/user/security/events",
        SECURITY_EVENTS_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "security.event",
        Method::GET,
        "/user/security/events/{id}",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    // QQ 群账号绑定：生成绑定码（在群里发「绑定 码」），再核对、确认群里认领的那个 QQ 身份
    endpoint(
        "qqbot.binding",
        Method::GET,
        "/user/qqbot/binding",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "qqbot.createCode",
        Method::POST,
        "/user/qqbot/binding-code",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "qqbot.confirm",
        Method::POST,
        "/user/qqbot/binding-confirm",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    // 第 5 批：模型价格 & 个人分组倍率
    large_endpoint(
        "pricing.list",
        Method::GET,
        "/model-pricing",
        NO_QUERY,
        Body::None,
        Access::User,
        LARGE_RESPONSE_BYTES,
    ),
    // 注：`pricing.plaza` 对齐线上 `routes/model_plaza.go` 的 `OptionalJWT`：
    // 已登录时附带令牌以读取 `require_auth=true` 场景的广场说明与专属倍率，未登录时匿名访问。
    large_endpoint(
        "pricing.plaza",
        Method::GET,
        "/model-plaza",
        NO_QUERY,
        Body::None,
        Access::OptionalUser,
        LARGE_RESPONSE_BYTES,
    ),
    large_endpoint(
        "groups.rates",
        Method::GET,
        "/groups/rates",
        NO_QUERY,
        Body::None,
        Access::User,
        LARGE_RESPONSE_BYTES,
    ),
    // 第 5 批：渠道 / 服务状态监控（V2 矩阵 / V3 看板 / V1 列表）与鹈鹕作品列表
    large_endpoint(
        "monitor.v2Matrix",
        Method::GET,
        "/channel-monitor-v2/matrix",
        MONITOR_V2_MATRIX_QUERY,
        Body::None,
        Access::User,
        LARGE_RESPONSE_BYTES,
    ),
    large_endpoint(
        "monitor.v2Snapshot",
        Method::GET,
        "/channel-monitor-v2/snapshot",
        MONITOR_V2_SNAPSHOT_QUERY,
        Body::None,
        Access::User,
        LARGE_RESPONSE_BYTES,
    ),
    large_endpoint(
        "monitor.v3Status",
        Method::GET,
        "/channel-monitor-v3/status",
        MONITOR_V3_STATUS_QUERY,
        Body::None,
        Access::User,
        LARGE_RESPONSE_BYTES,
    ),
    endpoint(
        "monitor.v3Incidents",
        Method::GET,
        "/channel-monitor-v3/incidents",
        MONITOR_V3_INCIDENTS_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "monitor.v1List",
        Method::GET,
        "/channel-monitors",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "monitor.v1Detail",
        Method::GET,
        "/channel-monitors/{id}/status",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "pelican.list",
        Method::GET,
        "/pelican-showcase",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    // 第 5 批：订阅中心
    endpoint(
        "subscriptions.list",
        Method::GET,
        "/subscriptions",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    // 第 5 批：MCP 接入配置与 OAuth 授权管理（预览与批准走 mcp.rs 强类型命令）
    endpoint(
        "mcp.config",
        Method::GET,
        "/user/mcp/config",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "mcp.grants",
        Method::GET,
        "/user/mcp/grants",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "mcp.revokeGrant",
        Method::DELETE,
        "/user/mcp/grants/{grant}",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    // 第 5 批 / gaps.md S 级：平台限额与 Key 实时并发排队
    endpoint(
        "user.platformQuotas",
        Method::GET,
        "/user/platform-quotas",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "keys.concurrency",
        Method::GET,
        "/keys/concurrency",
        KEY_CONCURRENCY_QUERY,
        Body::None,
        Access::User,
    ),
    // Wave 2/3 接口铺路
    endpoint(
        "groups.models",
        Method::GET,
        "/groups/{id}/models",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "channels.available",
        Method::GET,
        "/channels/available",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "usage.timing",
        Method::GET,
        "/usage/{id}/timing",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "usage.dashboardModels",
        Method::GET,
        "/usage/dashboard/models",
        USAGE_STATS_QUERY,
        Body::None,
        Access::User,
    ),
    large_endpoint(
        "monitor.v1DegradationChecks",
        Method::GET,
        "/channel-monitors/{id}/degradation-checks",
        MONITOR_V1_DEGRADATION_CHECKS_QUERY,
        Body::None,
        Access::User,
        LARGE_RESPONSE_BYTES,
    ),
    endpoint(
        "account.unbindIdentity",
        Method::DELETE,
        "/user/account-bindings/{provider}",
        NO_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "account.startIdentityBinding",
        Method::POST,
        "/user/auth-identities/bind/start",
        NO_QUERY,
        Body::Json,
        Access::User,
    ),
    // Wave 7（v1.0.54）：余额流水、自动信用额、模型广场 V2 性能指标、地区推荐端点
    endpoint(
        "user.balanceEvents",
        Method::GET,
        "/user/balance-events",
        BALANCE_EVENTS_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "user.autoCredit",
        Method::GET,
        "/user/auto-credit",
        AUTO_CREDIT_QUERY,
        Body::None,
        Access::User,
    ),
    endpoint(
        "pricing.performance",
        Method::GET,
        "/model-plaza/performance",
        PRICING_PERFORMANCE_QUERY,
        Body::None,
        Access::OptionalUser,
    ),
    endpoint(
        "network.preferredEndpoint",
        Method::GET,
        "/network/preferred-endpoint",
        NO_QUERY,
        Body::None,
        Access::Public,
    ),
];

/// 前端给的参数：路径参数、查询参数、请求体、幂等键。
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CallArgs {
    #[serde(default)]
    pub path: HashMap<String, String>,
    #[serde(default)]
    pub query: BTreeMap<String, String>,
    #[serde(default)]
    pub body: Option<Value>,
    /// 幂等键（UUID）；只有白名单里标了收的接口能带
    #[serde(default)]
    pub idempotency_key: Option<String>,
}

/// 不打印 `body` 里的值（TOTP 等白名单接口会在这里带密码、验证码或 setup_token）
impl std::fmt::Debug for CallArgs {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let body_summary: Option<String> = self.body.as_ref().map(|v| match v {
            Value::Object(map) => {
                let keys: Vec<&str> = map.keys().map(String::as_str).collect();
                format!("<redacted keys={keys:?}>")
            }
            _ => "<redacted>".to_string(),
        });
        f.debug_struct("CallArgs")
            .field("path", &self.path)
            .field("query_keys", &self.query.keys().collect::<Vec<_>>())
            .field("body", &body_summary)
            .field("has_idempotency_key", &self.idempotency_key.is_some())
            .finish()
    }
}

/// 白名单里的全部接口（各批合在一起）
fn all_endpoints() -> impl Iterator<Item = &'static Endpoint> {
    ENDPOINTS
        .iter()
        .chain(batch6::ENDPOINTS.iter())
        .chain(batch7_invoices::ENDPOINTS.iter())
}

fn find(name: &str) -> Result<&'static Endpoint, RelayError> {
    all_endpoints()
        .find(|endpoint| endpoint.name == name)
        .ok_or_else(|| RelayError::invalid_input("unknown endpoint"))
}

fn is_valid_positive_int_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 19
        && !value.starts_with('0')
        && value.bytes().all(|b| b.is_ascii_digit())
        && value.parse::<u64>().is_ok()
}

fn is_valid_concurrency_ids(value: &str) -> bool {
    if value.is_empty() || value.len() > MAX_CONCURRENCY_IDS_CHARS {
        return false;
    }
    if !value.bytes().all(|b| b.is_ascii_digit() || b == b',') {
        return false;
    }
    let mut count = 0usize;
    for part in value.split(',') {
        count += 1;
        if count > MAX_CONCURRENCY_IDS || !is_valid_positive_int_id(part) {
            return false;
        }
    }
    true
}

/// 路径参数：`{id}` 是不以 0 开头的正整数，`{trade}` 是订单号，`{grant}` 是 43 位 base64url 授权 ID
fn path_value(placeholder: &str, value: &str) -> Result<String, RelayError> {
    let bad = || RelayError::invalid_input(format!("invalid path parameter {placeholder}"));
    match placeholder {
        "id" => {
            if is_valid_positive_int_id(value) {
                Ok(value.to_string())
            } else {
                Err(bad())
            }
        }
        "trade" => {
            let token = !value.is_empty()
                && value.chars().count() <= MAX_TOKEN_CHARS
                && value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
            if token {
                Ok(value.to_string())
            } else {
                Err(bad())
            }
        }
        "grant" => {
            let valid = value.len() == 43
                && value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
            if valid {
                Ok(value.to_string())
            } else {
                Err(bad())
            }
        }
        "provider" => {
            let valid = !value.is_empty()
                && value.len() <= 32
                && value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
            if valid {
                Ok(value.to_string())
            } else {
                Err(bad())
            }
        }
        _ => Err(bad()),
    }
}

/// 把模板里的 `{名字}` 换成检查过的值；参数要一个不多一个不少
fn fill_path(template: &str, params: &HashMap<String, String>) -> Result<String, RelayError> {
    let mut path = String::with_capacity(template.len());
    let mut used = 0usize;
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        let close = rest[open..]
            .find('}')
            .map(|offset| open + offset)
            .ok_or_else(|| RelayError::invalid_input("bad endpoint template"))?;
        let placeholder = &rest[open + 1..close];
        let value = params.get(placeholder).ok_or_else(|| {
            RelayError::invalid_input(format!("missing path parameter {placeholder}"))
        })?;
        path.push_str(&rest[..open]);
        path.push_str(&path_value(placeholder, value)?);
        used += 1;
        rest = &rest[close + 1..];
    }
    path.push_str(rest);
    if used != params.len() {
        return Err(RelayError::invalid_input("unexpected path parameter"));
    }
    Ok(path)
}

/// 一个查询参数的值最长多少字：通道监控 V2 的多选筛选、流量统计的游标和搜索词比默认的长
fn query_value_limit(endpoint: &str, key: &str) -> usize {
    let monitor_v2 = matches!(
        endpoint,
        "monitor.v2Matrix"
            | "monitor.v2Snapshot"
            | "monitor.v2Dimensions"
            | "monitor.v2Models"
            | "monitor.v2Errors"
            | "monitor.v2Users"
    );
    match (endpoint, key) {
        (_, "model" | "group_id" | "platform") if monitor_v2 => MAX_MONITOR_MULTI_FILTER_CHARS,
        ("usage.traffic", "cursor") | ("usage.trafficKeys", "q") => MAX_TRAFFIC_TEXT_CHARS,
        _ => MAX_QUERY_VALUE_CHARS,
    }
}

fn check_query(
    endpoint: &Endpoint,
    query: &BTreeMap<String, String>,
) -> Result<Vec<(String, String)>, RelayError> {
    query
        .iter()
        .map(|(key, value)| {
            if !endpoint.query.contains(&key.as_str()) {
                return Err(RelayError::invalid_input(format!(
                    "unexpected query parameter {key}"
                )));
            }
            let invalid = || RelayError::invalid_input(format!("invalid query parameter {key}"));
            if value.chars().any(char::is_control) {
                return Err(invalid());
            }
            if matches!(endpoint.name, "keys.concurrency" | "invoices.orders") && key == "ids" {
                if !is_valid_concurrency_ids(value) {
                    return Err(invalid());
                }
                return Ok((key.clone(), value.clone()));
            }
            if endpoint.name == "usage.list" {
                match key.as_str() {
                    "export_by_id" => {
                        let normalized = value.trim();
                        if !matches!(normalized, "true" | "false") {
                            return Err(invalid());
                        }
                        return Ok((key.clone(), normalized.to_string()));
                    }
                    "export_before_id" => {
                        let normalized = value.trim();
                        if !is_valid_positive_int_id(normalized) {
                            return Err(invalid());
                        }
                        return Ok((key.clone(), normalized.to_string()));
                    }
                    _ => {}
                }
            }
            if endpoint.name == "affiliate.agentSettlements" {
                match key.as_str() {
                    "limit" => {
                        let normalized = value.trim();
                        let ok = normalized
                            .parse::<u32>()
                            .is_ok_and(|n| (1..=500).contains(&n));
                        if !ok {
                            return Err(invalid());
                        }
                        return Ok((key.clone(), normalized.to_string()));
                    }
                    "before_id" | "user_id" | "group_id" => {
                        let normalized = value.trim();
                        let ok = !normalized.is_empty()
                            && normalized.len() <= 19
                            && normalized.bytes().all(|b| b.is_ascii_digit())
                            && normalized.parse::<i64>().is_ok_and(|n| n >= 0);
                        if !ok {
                            return Err(invalid());
                        }
                        return Ok((key.clone(), normalized.to_string()));
                    }
                    _ => {}
                }
            }
            if endpoint.name == "monitor.v1DegradationChecks" {
                match key.as_str() {
                    "summary" => {
                        let normalized = value.trim();
                        if !matches!(normalized, "0" | "1" | "true" | "false") {
                            return Err(invalid());
                        }
                        return Ok((key.clone(), normalized.to_string()));
                    }
                    "limit" => {
                        let ok = value
                            .trim()
                            .parse::<u32>()
                            .is_ok_and(|n| (1..=50).contains(&n));
                        if !ok {
                            return Err(invalid());
                        }
                        return Ok((key.clone(), value.trim().to_string()));
                    }
                    "ids" => {
                        let count = value.split(',').count();
                        if count > 50 || !is_valid_concurrency_ids(value) {
                            return Err(invalid());
                        }
                        return Ok((key.clone(), value.clone()));
                    }
                    _ => {}
                }
            }
            if value.chars().count() <= query_value_limit(endpoint.name, key) {
                Ok((key.clone(), value.clone()))
            } else {
                Err(invalid())
            }
        })
        .collect()
}

fn check_body(rule: Body, body: Option<Value>) -> Result<Option<Value>, RelayError> {
    match (rule, body) {
        (Body::None, None) => Ok(None),
        (Body::None, Some(_)) => Err(RelayError::invalid_input("this endpoint takes no body")),
        (Body::Json, None) => Ok(Some(Value::Object(serde_json::Map::new()))),
        (Body::Json, Some(body @ Value::Object(_))) => {
            let size = serde_json::to_vec(&body)
                .map(|bytes| bytes.len())
                .unwrap_or(usize::MAX);
            if size <= MAX_BODY_BYTES {
                Ok(Some(body))
            } else {
                Err(RelayError::invalid_input("request body is too large"))
            }
        }
        (Body::Json, Some(_)) => Err(RelayError::invalid_input("request body must be an object")),
    }
}

/// 幂等键：不收的接口给了、必须带的接口没给、写法不是 UUID，都不发请求（`reason` 说是哪一种）。
/// 写法的规则和新建 Key 用的是同一条（[`normalize_idempotency_key`]）。
fn check_idempotency(rule: Idempotency, key: Option<&str>) -> Result<Option<String>, RelayError> {
    let refuse = |reason: &str, message: &str| {
        RelayError::with_reason(RelayErrorKind::InvalidRequest, reason, message)
    };
    match (rule, key) {
        (Idempotency::None | Idempotency::Optional, None) => Ok(None),
        (Idempotency::Required, None) => Err(refuse(
            "IDEMPOTENCY_KEY_REQUIRED",
            "this endpoint needs an idempotency key",
        )),
        (Idempotency::None, Some(_)) => Err(refuse(
            "IDEMPOTENCY_KEY_NOT_ALLOWED",
            "this endpoint takes no idempotency key",
        )),
        (Idempotency::Optional | Idempotency::Required, Some(raw)) => {
            normalize_idempotency_key(raw)
                .map(Some)
                .ok_or_else(|| refuse("IDEMPOTENCY_KEY_INVALID", "idempotency key must be a UUID"))
        }
    }
}

/// 白名单里的接口加上检查过的参数，组成一次请求；不合规时不发请求，直接报 `InvalidRequest`。
fn build_request(endpoint: &Endpoint, args: CallArgs) -> Result<ApiRequest, RelayError> {
    let path = fill_path(endpoint.path, &args.path)?;
    let query = check_query(endpoint, &args.query)?;
    let idempotency_key = check_idempotency(endpoint.idempotency, args.idempotency_key.as_deref())?;
    let body = check_body(endpoint.body, args.body)?;
    let request = ApiRequest::new(endpoint.method.clone(), path, body);
    let request = match endpoint.max_body_bytes {
        Some(limit) => request.with_max_body_bytes(limit),
        None => request,
    };
    let request = match idempotency_key {
        Some(key) => request.with_idempotency_key(key),
        None => request,
    };
    Ok(query.into_iter().fold(request, |request, (key, value)| {
        request.with_query(&key, value)
    }))
}

/// 校验 `GET /api/v1/usage/export` 的查询参数（复用 [`USAGE_STATS_QUERY`] 白名单）。
pub(crate) fn validate_usage_export_query(
    query: &BTreeMap<String, String>,
) -> Result<Vec<(String, String)>, RelayError> {
    static USAGE_EXPORT_SPEC: Endpoint = endpoint(
        "usage.export",
        Method::GET,
        "/usage/export",
        USAGE_STATS_QUERY,
        Body::None,
        Access::User,
    );
    check_query(&USAGE_EXPORT_SPEC, query)
}

impl RelayAccount {
    /// 按名字调用白名单里的一个用户接口，回网关信封里的 `data`。
    pub async fn call(&self, name: &str, args: CallArgs) -> Result<Value, RelayError> {
        let endpoint = find(name)?;
        let mut request = build_request(endpoint, args)?;
        if matches!(endpoint.name, "checkin.status" | "checkin.do") {
            request = request.with_checkin_device_id(self.checkin_device_id().await);
        }
        match endpoint.access {
            Access::Public => self.client.send(&request, None).await,
            Access::OptionalUser => self.optional_authed(request).await,
            Access::User => self.authed(request).await,
        }
    }

    /// 供托盘后台轮询使用的只读软鉴权调用：仅放行 GET 接口，且 401 / 刷新被拒时
    /// 绝不静默清除或吊销主应用的已保存会话，只返回结构化 401 `SessionExpired` 错误。
    pub async fn call_read_only_soft_auth(
        &self,
        name: &str,
        args: CallArgs,
    ) -> Result<Value, RelayError> {
        let endpoint = find(name)?;
        if endpoint.method != Method::GET {
            return Err(RelayError::invalid_input(
                "soft-auth read-only call requires a GET endpoint",
            ));
        }
        let mut request = build_request(endpoint, args)?;
        if endpoint.name == "checkin.status" {
            request = request.with_checkin_device_id(self.checkin_device_id().await);
        }
        match endpoint.access {
            Access::Public => self.client.send(&request, None).await,
            Access::OptionalUser => self.optional_authed_read_only_no_logout(request).await,
            Access::User => self.authed_read_only_no_logout(request).await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    pub(super) fn args(
        path: &[(&str, &str)],
        query: &[(&str, &str)],
        body: Option<Value>,
    ) -> CallArgs {
        CallArgs {
            path: path
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            query: query
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            body,
            idempotency_key: None,
        }
    }

    pub(super) fn build(name: &str, call: CallArgs) -> Result<ApiRequest, RelayError> {
        build_request(find(name)?, call)
    }

    pub(super) fn refused(result: Result<ApiRequest, RelayError>) {
        let error = result.unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::InvalidRequest, "{error}");
    }

    #[test]
    fn every_endpoint_is_unique_and_well_formed() {
        let total = all_endpoints().count();
        let mut names: Vec<&str> = all_endpoints().map(|e| e.name).collect();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), total, "duplicate endpoint names");
        for endpoint in all_endpoints() {
            assert!(endpoint.path.starts_with('/'), "{}", endpoint.name);
            assert!(!endpoint.path.contains("/admin"), "{}", endpoint.name);
            // GET 不带请求体，也不收幂等键
            if endpoint.method == Method::GET {
                assert_eq!(endpoint.body, Body::None, "{}", endpoint.name);
                assert_eq!(endpoint.idempotency, Idempotency::None, "{}", endpoint.name);
            }
        }
    }

    #[test]
    fn usage_calls_take_their_filters_and_nothing_else() {
        let request = build(
            "usage.list",
            args(
                &[],
                &[
                    ("start_date", "2026-11-18"),
                    ("end_date", "2026-11-24"),
                    ("timezone", "Asia/Shanghai"),
                    ("api_key_id", "5"),
                    ("model", "claude-sonnet-4-5"),
                    ("page", "2"),
                    ("page_size", "50"),
                ],
                None,
            ),
        )
        .unwrap();
        assert_eq!(request.path, "/usage");
        // 明细的分页参数不能拿去调统计，错误请求也没有分组筛选
        refused(build("usage.stats", args(&[], &[("page", "1")], None)));
        refused(build("usage.errors", args(&[], &[("group_id", "3")], None)));
        let detail = build("usage.errorDetail", args(&[("id", "77")], &[], None)).unwrap();
        assert_eq!(detail.path, "/usage/errors/77");
        let daily = build(
            "keys.dailyUsage",
            args(&[("id", "5")], &[("days", "30")], None),
        )
        .unwrap();
        assert_eq!(daily.path, "/user/api-keys/5/usage/daily");
        refused(build(
            "keys.dailyUsage",
            args(&[("id", "../5")], &[("days", "30")], None),
        ));
    }

    #[test]
    fn support_calls_take_their_parameters_and_nothing_else() {
        let list = build("tickets.list", args(&[], &[("status", "open")], None)).unwrap();
        assert_eq!(list.path, "/support-tickets");
        let reply = build(
            "tickets.reply",
            args(&[("id", "12")], &[], Some(json!({ "body": "还是不行" }))),
        )
        .unwrap();
        assert_eq!(reply.method, Method::POST);
        assert_eq!(reply.path, "/support-tickets/12/messages");
        // 关闭、重开、标记已读、转入余额都不收请求体
        refused(build(
            "tickets.close",
            args(&[("id", "12")], &[], Some(json!({}))),
        ));
        refused(build(
            "affiliate.transfer",
            args(&[], &[], Some(json!({ "amount": 5 }))),
        ));
        let read = build("announcements.read", args(&[("id", "7")], &[], None)).unwrap();
        assert_eq!(read.path, "/announcements/7/read");
        refused(build(
            "announcements.list",
            args(&[], &[("status", "all")], None),
        ));
        let ack = build(
            "keyRisk.acknowledge",
            args(
                &[("id", "88")],
                &[],
                Some(json!({ "generation": 2, "confirm": true })),
            ),
        )
        .unwrap();
        assert_eq!(ack.path, "/user/key-risks/88/acknowledge");
        refused(build("keyRisk.list", args(&[], &[("page", "1")], None)));
        let history = build(
            "redeem.history",
            args(&[], &[("page", "1"), ("page_size", "20")], None),
        )
        .unwrap();
        assert_eq!(history.path, "/redeem/history");
        // 工单号是正整数
        refused(build("tickets.get", args(&[("id", "summary")], &[], None)));
    }

    #[test]
    fn account_calls_take_their_parameters_and_nothing_else() {
        let update = build(
            "profile.update",
            args(&[], &[], Some(json!({ "username": "小明" }))),
        )
        .unwrap();
        assert_eq!(update.method, Method::PUT);
        assert_eq!(update.path, "/user");
        // 删除通知邮箱是带请求体的 DELETE
        let remove = build(
            "notifyEmail.remove",
            args(&[], &[], Some(json!({ "email": "a@b.co" }))),
        )
        .unwrap();
        assert_eq!(remove.method, Method::DELETE);
        assert_eq!(remove.body, Some(json!({ "email": "a@b.co" })));
        let rename = build(
            "passkeys.rename",
            args(&[("id", "3")], &[], Some(json!({ "name": "笔记本" }))),
        )
        .unwrap();
        assert_eq!(rename.method, Method::PATCH);
        assert_eq!(rename.path, "/user/passkeys/3");
        // 发两步验证的邮件验证码不收请求体；查状态不收查询参数
        refused(build("totp.sendCode", args(&[], &[], Some(json!({})))));
        refused(build("totp.status", args(&[], &[("x", "1")], None)));
        let regenerate = build(
            "totp.regenerate",
            args(&[], &[], Some(json!({ "password": "pw" }))),
        )
        .unwrap();
        assert_eq!(regenerate.path, "/user/totp/recovery-codes/regenerate");
        // 改密码、换邮箱、删通行密钥这类带密码或会作废登录的，不在通用白名单里
        for name in [
            "auth.register",
            "auth.resetPassword",
            "user.password",
            "passkeys.delete",
            "emailBinding.bind",
            "auth.revokeAllSessions",
        ] {
            refused(build(name, CallArgs::default()));
        }
        let forgot = build(
            "auth.forgotPassword",
            args(&[], &[], Some(json!({ "email": "a@b.co" }))),
        )
        .unwrap();
        assert_eq!(forgot.path, "/auth/forgot-password");
    }

    #[test]
    fn security_records_and_qq_binding_take_their_parameters_and_nothing_else() {
        let events = build(
            "security.events",
            args(&[], &[("page", "2"), ("page_size", "10")], None),
        )
        .unwrap();
        assert_eq!(events.path, "/user/security/events");
        refused(build(
            "security.events",
            args(&[], &[("user_id", "7")], None),
        ));
        let event = build("security.event", args(&[("id", "15")], &[], None)).unwrap();
        assert_eq!(event.path, "/user/security/events/15");
        refused(build("security.event", args(&[("id", "x")], &[], None)));
        // 生成绑定码是不带请求体的 POST；确认要带 member_id
        refused(build("qqbot.createCode", args(&[], &[], Some(json!({})))));
        let confirm = build(
            "qqbot.confirm",
            args(&[], &[], Some(json!({ "member_id": "ABC" }))),
        )
        .unwrap();
        assert_eq!(confirm.method, Method::POST);
        assert_eq!(confirm.path, "/user/qqbot/binding-confirm");
    }

    #[test]
    fn fills_checked_path_parameters() {
        let request = build("payment.order", args(&[("id", "42")], &[], None)).unwrap();
        assert_eq!(request.method, Method::GET);
        assert_eq!(request.path, "/payment/orders/42");
        let request = build(
            "payment.crypto",
            args(&[("trade", "LK_2026-11-24_abc")], &[], None),
        )
        .unwrap();
        assert_eq!(request.path, "/payment/crypto/LK_2026-11-24_abc");
    }

    #[test]
    fn refuses_bad_path_parameters() {
        for id in [
            "",
            "0",
            "042",
            "-1",
            "1.5",
            "abc",
            "12/../admin",
            "99999999999999999999",
        ] {
            refused(build("payment.order", args(&[("id", id)], &[], None)));
        }
        let too_long = "x".repeat(MAX_TOKEN_CHARS + 1);
        for trade in ["", "a/b", "a b", "a?b", too_long.as_str()] {
            refused(build(
                "payment.crypto",
                args(&[("trade", trade)], &[], None),
            ));
        }
        // 少给、多给、给错名字
        refused(build("payment.order", args(&[], &[], None)));
        refused(build(
            "payment.order",
            args(&[("id", "1"), ("extra", "2")], &[], None),
        ));
        refused(build("payment.order", args(&[("trade", "1")], &[], None)));
        refused(build("account.me", args(&[("id", "1")], &[], None)));
    }

    #[test]
    fn passes_only_listed_query_parameters() {
        let request = build(
            "payment.myOrders",
            args(&[], &[("page", "2"), ("status", "PENDING")], None),
        )
        .unwrap();
        assert_eq!(
            request.query,
            vec![
                ("page".to_string(), "2".to_string()),
                ("status".to_string(), "PENDING".to_string()),
            ]
        );
        refused(build(
            "payment.myOrders",
            args(&[], &[("user_id", "1")], None),
        ));
        refused(build("account.me", args(&[], &[("page", "1")], None)));
        refused(build(
            "payment.myOrders",
            args(&[], &[("status", "a\nb")], None),
        ));
        let long = "x".repeat(MAX_QUERY_VALUE_CHARS + 1);
        refused(build(
            "payment.myOrders",
            args(&[], &[("status", &long)], None),
        ));
    }

    #[test]
    fn checks_the_body() {
        let body = json!({"amount": 100, "payment_type": "alipay"});
        let request = build("payment.createOrder", args(&[], &[], Some(body.clone()))).unwrap();
        assert_eq!(request.method, Method::POST);
        assert_eq!(request.body, Some(body));
        // 要请求体的接口没给就发一个空对象
        let request = build("payment.verify", CallArgs::default()).unwrap();
        assert_eq!(request.body, Some(json!({})));
        // 不要请求体的接口给了、请求体不是对象、太大
        refused(build("checkin.do", args(&[], &[], Some(json!({})))));
        refused(build(
            "payment.createOrder",
            args(&[], &[], Some(json!([1, 2]))),
        ));
        let huge = json!({"note": "x".repeat(MAX_BODY_BYTES)});
        refused(build("payment.createOrder", args(&[], &[], Some(huge))));
        // PUT 改 Key
        let request = build(
            "keys.update",
            args(&[("id", "7")], &[], Some(json!({"status": "inactive"}))),
        )
        .unwrap();
        assert_eq!(
            (request.method, request.path.as_str()),
            (Method::PUT, "/keys/7")
        );
    }

    #[test]
    fn refuses_unknown_endpoints() {
        refused(build("admin.users", CallArgs::default()));
        refused(build("", CallArgs::default()));
    }

    #[test]
    fn call_args_debug_never_prints_secret_body_values() {
        let call = args(
            &[],
            &[],
            Some(json!({
                "password": "pw-secret-value",
                "totp_code": "123456",
                "setup_token": "tok-secret-value",
            })),
        );
        let printed = format!("{call:?}");
        assert!(!printed.contains("pw-secret-value"));
        assert!(!printed.contains("123456"));
        assert!(!printed.contains("tok-secret-value"));
        assert!(printed.contains("password"));
    }

    #[test]
    fn grant_path_param_requires_43_base64url_chars_and_large_cap() {
        let valid_grant = "aB3_-67890123456789012345678901234567890123";
        assert_eq!(valid_grant.len(), 43);
        let req = build(
            "mcp.revokeGrant",
            args(&[("grant", valid_grant)], &[], None),
        )
        .unwrap();
        assert_eq!(
            (req.method, req.path.as_str()),
            (
                Method::DELETE,
                format!("/user/mcp/grants/{valid_grant}").as_str()
            )
        );
        refused(build(
            "mcp.revokeGrant",
            args(&[("grant", valid_grant)], &[], Some(json!({}))),
        ));
        for bad in [
            "a".repeat(42),
            "a".repeat(44),
            "../x".to_string(),
            format!("{}%2F", "a".repeat(40)),
        ] {
            refused(build(
                "mcp.revokeGrant",
                args(&[("grant", &bad)], &[], None),
            ));
        }

        let pricing = build("pricing.list", CallArgs::default()).unwrap();
        assert_eq!(pricing.max_body_bytes, Some(LARGE_RESPONSE_BYTES));
        let plaza = build("pricing.plaza", CallArgs::default()).unwrap();
        assert_eq!(plaza.max_body_bytes, Some(LARGE_RESPONSE_BYTES));
        refused(build("pricing.list", args(&[], &[("group_id", "1")], None)));

        assert!(build(
            "monitor.v2Matrix",
            args(
                &[],
                &[
                    ("range", "7d"),
                    ("group_by", "group"),
                    ("recent_samples", "12"),
                    ("platform", "anthropic"),
                    ("group_id", "3"),
                    ("model", "claude-sonnet-4"),
                ],
                None
            )
        )
        .is_ok());
        assert!(build(
            "monitor.v3Status",
            args(&[], &[("end", "1700000000")], None)
        )
        .is_ok());
        assert!(build("keys.concurrency", args(&[], &[("ids", "1,2,3")], None)).is_ok());
        // 100 个 6 位 Key ID（约 700 字符）必须在 keys.concurrency 白名单内放行
        let hundred_ids = (100_000..100_100)
            .map(|n| n.to_string())
            .collect::<Vec<_>>()
            .join(",");
        assert!(hundred_ids.len() > 600);
        assert!(build(
            "keys.concurrency",
            args(&[], &[("ids", &hundred_ids)], None)
        )
        .is_ok());
        // 超过 100 个、空项或非法字符必须拒绝
        let over_hundred_ids = (100_000..100_101)
            .map(|n| n.to_string())
            .collect::<Vec<_>>()
            .join(",");
        for bad_ids in ["", "1,,2", "0,1", "1,abc", over_hundred_ids.as_str()] {
            refused(build(
                "keys.concurrency",
                args(&[], &[("ids", bad_ids)], None),
            ));
        }
        // monitor.v2Matrix 多选模型筛选超过 200 字符也应放行
        let many_models = (0..30)
            .map(|i| format!("claude-sonnet-4-model-{i}"))
            .collect::<Vec<_>>()
            .join(",");
        assert!(many_models.len() > MAX_QUERY_VALUE_CHARS);
        assert!(build(
            "monitor.v2Matrix",
            args(&[], &[("model", &many_models)], None)
        )
        .is_ok());
        refused(build(
            "keys.concurrency",
            args(&[], &[("user_id", "1")], None),
        ));
    }

    #[test]
    fn wave7_parity_endpoints_and_usage_export_query_validation() {
        let balance_events = build(
            "user.balanceEvents",
            args(
                &[],
                &[("page", "1"), ("page_size", "20"), ("type", "redeem")],
                None,
            ),
        )
        .unwrap();
        assert_eq!(
            (balance_events.method, balance_events.path.as_str()),
            (Method::GET, "/user/balance-events")
        );
        assert_eq!(find("user.balanceEvents").unwrap().access, Access::User);
        refused(build(
            "user.balanceEvents",
            args(&[], &[("user_id", "7")], None),
        ));

        let auto_credit =
            build("user.autoCredit", args(&[], &[("before_id", "99")], None)).unwrap();
        assert_eq!(
            (auto_credit.method, auto_credit.path.as_str()),
            (Method::GET, "/user/auto-credit")
        );
        assert_eq!(find("user.autoCredit").unwrap().access, Access::User);
        refused(build("user.autoCredit", args(&[], &[("page", "1")], None)));

        let perf = build(
            "pricing.performance",
            args(
                &[],
                &[
                    ("group_id", "5"),
                    ("platform", "openai"),
                    ("model", "gpt-5.4"),
                ],
                None,
            ),
        )
        .unwrap();
        assert_eq!(
            (perf.method, perf.path.as_str()),
            (Method::GET, "/model-plaza/performance")
        );
        assert_eq!(
            find("pricing.performance").unwrap().access,
            Access::OptionalUser
        );
        assert_eq!(find("pricing.plaza").unwrap().access, Access::OptionalUser);
        refused(build(
            "pricing.performance",
            args(&[], &[("range", "24h")], None),
        ));

        let preferred = build("network.preferredEndpoint", CallArgs::default()).unwrap();
        assert_eq!(
            (preferred.method, preferred.path.as_str()),
            (Method::GET, "/network/preferred-endpoint")
        );
        assert_eq!(
            find("network.preferredEndpoint").unwrap().access,
            Access::Public
        );
        refused(build(
            "network.preferredEndpoint",
            args(&[], &[("ip", "1.2.3.4")], None),
        ));

        // usage/export 复用 USAGE_STATS_QUERY 白名单
        let ok_export: BTreeMap<String, String> = [
            ("start_date", "2026-12-19T12:00:00Z"),
            ("end_date", "2026-12-20T12:00:00Z"),
            ("timezone", "Asia/Shanghai"),
            ("model", "claude-sonnet-4-5"),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
        assert_eq!(validate_usage_export_query(&ok_export).unwrap().len(), 4);

        let bad_export: BTreeMap<String, String> = [("user_id".to_string(), "1".to_string())]
            .into_iter()
            .collect();
        assert_eq!(
            validate_usage_export_query(&bad_export).unwrap_err().kind,
            RelayErrorKind::InvalidRequest
        );
    }

    #[test]
    fn v1_degradation_checks_allows_summary_limit_and_ids_safely() {
        let req = build(
            "monitor.v1DegradationChecks",
            args(&[("id", "12")], &[("summary", "1"), ("limit", "20")], None),
        )
        .unwrap();
        assert_eq!(
            (req.method, req.path.as_str()),
            (Method::GET, "/channel-monitors/12/degradation-checks")
        );
        assert_eq!(
            req.query,
            vec![
                ("limit".to_string(), "20".to_string()),
                ("summary".to_string(), "1".to_string()),
            ]
        );

        let by_ids = build(
            "monitor.v1DegradationChecks",
            args(&[("id", "12")], &[("ids", "101,102,103")], None),
        )
        .unwrap();
        assert_eq!(
            by_ids.query,
            vec![("ids".to_string(), "101,102,103".to_string())]
        );

        // Reject invalid summary values, out-of-range limits, non-numeric ids, and unknown params
        refused(build(
            "monitor.v1DegradationChecks",
            args(&[("id", "12")], &[("summary", "yes;drop")], None),
        ));
        refused(build(
            "monitor.v1DegradationChecks",
            args(&[("id", "12")], &[("limit", "0")], None),
        ));
        refused(build(
            "monitor.v1DegradationChecks",
            args(&[("id", "12")], &[("limit", "51")], None),
        ));
        refused(build(
            "monitor.v1DegradationChecks",
            args(&[("id", "12")], &[("ids", "1,abc")], None),
        ));
        refused(build(
            "monitor.v1DegradationChecks",
            args(&[("id", "12")], &[("user_id", "7")], None),
        ));

        // 省略 summary / 传 summary=0 均可获取完整检测原文，且具备大响应体上限
        let full_omitted = build(
            "monitor.v1DegradationChecks",
            args(&[("id", "12")], &[], None),
        )
        .unwrap();
        assert!(full_omitted.query.is_empty());
        assert_eq!(full_omitted.max_body_bytes, Some(LARGE_RESPONSE_BYTES));
        let full_zero = build(
            "monitor.v1DegradationChecks",
            args(&[("id", "12")], &[("summary", "0"), ("limit", "50")], None),
        )
        .unwrap();
        assert_eq!(
            full_zero.query,
            vec![
                ("limit".to_string(), "50".to_string()),
                ("summary".to_string(), "0".to_string()),
            ]
        );
    }

    #[test]
    fn v2305_agent_binance_orders_usage_and_monitor_parity_endpoints() {
        // 1. 代理商分销 4 接口（/user/aff/agent/*）
        let groups = build("affiliate.agentGroups", CallArgs::default()).unwrap();
        assert_eq!(
            (groups.method, groups.path.as_str()),
            (Method::GET, "/user/aff/agent/groups")
        );
        assert_eq!(find("affiliate.agentGroups").unwrap().access, Access::User);
        refused(build(
            "affiliate.agentGroups",
            args(&[], &[("group_id", "1")], None),
        ));

        let rate_body = json!({ "sell_multiplier": 1.35 });
        let update_rate = build(
            "affiliate.agentUpdateRate",
            args(&[("id", "18")], &[], Some(rate_body.clone())),
        )
        .unwrap();
        assert_eq!(
            (update_rate.method, update_rate.path.as_str()),
            (Method::PUT, "/user/aff/agent/groups/18/rate")
        );
        assert_eq!(update_rate.body, Some(rate_body));
        for bad_id in ["", "0", "018", "-1", "18/rate", "abc"] {
            refused(build(
                "affiliate.agentUpdateRate",
                args(
                    &[("id", bad_id)],
                    &[],
                    Some(json!({ "sell_multiplier": 1.2 })),
                ),
            ));
        }

        let settlements = build(
            "affiliate.agentSettlements",
            args(
                &[],
                &[
                    ("limit", "100"),
                    ("before_id", "500"),
                    ("user_id", "42"),
                    ("group_id", "18"),
                    ("start_at", "2026-12-01T00:00:00Z"),
                    ("end_at", "2026-12-21T00:00:00Z"),
                ],
                None,
            ),
        )
        .unwrap();
        assert_eq!(
            (settlements.method, settlements.path.as_str()),
            (Method::GET, "/user/aff/agent/settlements")
        );
        assert_eq!(settlements.query.len(), 6);
        assert!(build("affiliate.agentSettlements", CallArgs::default()).is_ok());
        for (bad_k, bad_v) in [
            ("limit", "0"),
            ("limit", "501"),
            ("limit", "abc"),
            ("before_id", "-1"),
            ("user_id", "abc"),
            ("group_id", ""),
            ("admin", "1"),
        ] {
            refused(build(
                "affiliate.agentSettlements",
                args(&[], &[(bad_k, bad_v)], None),
            ));
        }

        let totals = build("affiliate.agentTotals", CallArgs::default()).unwrap();
        assert_eq!(
            (totals.method, totals.path.as_str()),
            (Method::GET, "/user/aff/agent/totals")
        );
        refused(build(
            "affiliate.agentTotals",
            args(&[], &[("user_id", "1")], None),
        ));

        // 2. Binance Pay / OKX Pay 回执认领端点
        let claim_body = json!({ "binance_order_id": "BP20261221000123" });
        let claim = build(
            "payment.binanceClaim",
            args(&[("id", "901")], &[], Some(claim_body.clone())),
        )
        .unwrap();
        assert_eq!(
            (claim.method, claim.path.as_str()),
            (Method::POST, "/payment/orders/901/binance-claim")
        );
        assert_eq!(claim.body, Some(claim_body));
        refused(build(
            "payment.binanceClaim",
            args(&[("id", "0")], &[], Some(json!({}))),
        ));
        refused(build(
            "payment.binanceClaim",
            args(&[("id", "901")], &[], Some(json!([1]))),
        ));

        // 3. 站内订单列表支持 keyword 搜索
        let orders = build(
            "payment.myOrders",
            args(
                &[],
                &[
                    ("page", "1"),
                    ("page_size", "20"),
                    ("status", "PENDING"),
                    ("keyword", "sub2_20261221"),
                ],
                None,
            ),
        )
        .unwrap();
        assert_eq!(orders.path, "/payment/orders/my");
        assert!(orders
            .query
            .contains(&("keyword".to_string(), "sub2_20261221".to_string())));

        // 4. 用量列表支持 actual_cost 排序与 export_by_id / export_before_id 稳定游标导出
        let usage = build(
            "usage.list",
            args(
                &[],
                &[
                    ("sort_by", "actual_cost"),
                    ("sort_order", "desc"),
                    ("export_by_id", "true"),
                    ("export_before_id", "987654"),
                    ("page_size", "100"),
                ],
                None,
            ),
        )
        .unwrap();
        assert_eq!(usage.path, "/usage");
        assert!(usage
            .query
            .contains(&("sort_by".to_string(), "actual_cost".to_string())));
        assert!(usage
            .query
            .contains(&("export_by_id".to_string(), "true".to_string())));
        assert!(usage
            .query
            .contains(&("export_before_id".to_string(), "987654".to_string())));
        for bad in ["1", "yes", ""] {
            refused(build(
                "usage.list",
                args(&[], &[("export_by_id", bad)], None),
            ));
        }
        for bad in ["", "0", "-1", "012", "abc"] {
            refused(build(
                "usage.list",
                args(&[], &[("export_before_id", bad)], None),
            ));
        }

        // 5. V2 矩阵支持 recent_samples=1
        let matrix = build(
            "monitor.v2Matrix",
            args(
                &[],
                &[
                    ("range", "24h"),
                    ("group_by", "group"),
                    ("recent_samples", "1"),
                ],
                None,
            ),
        )
        .unwrap();
        assert_eq!(matrix.path, "/channel-monitor-v2/matrix");
        assert!(matrix
            .query
            .contains(&("recent_samples".to_string(), "1".to_string())));
    }
}
