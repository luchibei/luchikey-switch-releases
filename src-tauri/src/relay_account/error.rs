//! 发给前端的错误：前端按 `kind`（必要时再看 `reason`）给出本地化的提示，
//! 不直接显示网关的原文；`message` 只用于日志和兜底。

use std::collections::BTreeMap;

use serde::Serialize;

/// 网关错误元数据最多保留多少个键值对
pub(crate) const MAX_METADATA_KEYS: usize = 16;
/// 网关错误元数据键名最长多少字符
pub(crate) const MAX_METADATA_KEY_CHARS: usize = 64;
/// 网关错误元数据值最长多少字符
pub(crate) const MAX_METADATA_VALUE_CHARS: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RelayErrorKind {
    /// 连不上网关（断网、DNS、TLS、代理）
    Network,
    /// 网关太久没回应
    Timeout,
    /// 被限流；`retry_after` 是要等的秒数（网关给了的话）
    RateLimited,
    /// 图形验证码错或已过期
    CaptchaInvalid,
    /// 邮箱或密码不对
    InvalidCredentials,
    /// 两步验证码不对（可以重输，不用重新输密码）
    TwoFactorInvalid,
    /// 两步验证这一步已过期，要重新输入密码
    TwoFactorExpired,
    /// 还没登录
    NotSignedIn,
    /// 登录已失效（过期、被吊销、改过密码……），要重新登录
    SessionExpired,
    /// 账号已停用（`USER_NOT_ACTIVE` / `USER_INACTIVE`）
    AccountDisabled,
    /// 网关拒绝（403，原因看 `reason`）
    Forbidden,
    /// 余额或付费要求不足（HTTP 402）
    PaymentRequired,
    /// 客户端主动取消或连接提前关闭（HTTP 499 / `CLIENT_CLOSED_REQUEST`），不重试也不视为参数错
    ClientCancelled,
    /// 输入不对（本地校验或网关回 400）
    InvalidRequest,
    /// 不存在（比如 Key 已被删）
    NotFound,
    /// 冲突（比如兑换码已用过、已过期，看 `reason`）
    Conflict,
    /// 网关出错（5xx）
    Server,
    /// 网关回了看不懂的内容
    UnexpectedResponse,
    /// 本机出错（凭据管理器、文件）
    Local,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayError {
    pub kind: RelayErrorKind,
    /// 网关给的原因码（如 `REDEEM_CODE_USED`）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// HTTP 状态码（请求到了网关才有）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    /// 限流时要等的秒数
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after: Option<u64>,
    /// 网关附带的结构化元数据（如 `INVALID_AMOUNT` 的 `min`/`max`/`currency`、
    /// `INVOICE_QUOTE_CHANGED` 的 `amount`/`fee`），最多 16 项、单值最多 256 字符
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<BTreeMap<String, String>>,
    pub message: String,
}

pub(crate) fn sanitize_metadata(raw: BTreeMap<String, String>) -> Option<BTreeMap<String, String>> {
    let mut cleaned = BTreeMap::new();
    for (key, value) in raw {
        if cleaned.len() >= MAX_METADATA_KEYS {
            break;
        }
        let key = key.trim();
        if key.is_empty()
            || key.chars().count() > MAX_METADATA_KEY_CHARS
            || key.chars().any(char::is_control)
        {
            continue;
        }
        let value: String = value
            .chars()
            .filter(|c| !c.is_control())
            .take(MAX_METADATA_VALUE_CHARS)
            .collect();
        cleaned.insert(key.to_string(), value);
    }
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

impl RelayError {
    pub fn new(kind: RelayErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            reason: None,
            status: None,
            retry_after: None,
            metadata: None,
            message: message.into(),
        }
    }

    pub fn with_reason(
        kind: RelayErrorKind,
        reason: impl Into<String>,
        message: impl Into<String>,
    ) -> Self {
        Self {
            kind,
            reason: Some(reason.into()),
            status: None,
            retry_after: None,
            metadata: None,
            message: message.into(),
        }
    }

    pub fn with_metadata(mut self, metadata: Option<BTreeMap<String, String>>) -> Self {
        self.metadata = metadata.and_then(sanitize_metadata);
        self
    }

    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new(RelayErrorKind::InvalidRequest, message)
    }

    pub fn not_signed_in() -> Self {
        Self::new(RelayErrorKind::NotSignedIn, "not signed in")
    }

    pub fn session_expired() -> Self {
        Self::new(RelayErrorKind::SessionExpired, "sign-in has expired")
    }

    /// 系统凭据库或索引文件瞬时锁定/IO 忙，不能误判为未登录。
    pub const CREDENTIAL_STORE_TRANSIENT_REASON: &'static str = "credential_store_transient";

    /// 编进应用的网关、工作室地址不合规：用户填不了它，只能更新或重装。
    pub fn bad_gateway_address(message: impl Into<String>) -> Self {
        Self::with_reason(RelayErrorKind::Local, "GATEWAY_ADDRESS_INVALID", message)
    }

    pub fn credential_store_transient() -> Self {
        Self::with_reason(
            RelayErrorKind::Local,
            Self::CREDENTIAL_STORE_TRANSIENT_REASON,
            "credential store is temporarily unavailable",
        )
    }

    /// 网关的非 2xx 回应。`reason` 是网关的原因码，`message` 是网关的原文。
    pub fn from_gateway(
        status: u16,
        reason: Option<String>,
        message: String,
        retry_after: Option<u64>,
    ) -> Self {
        let kind = classify(status, reason.as_deref(), &message);
        let reason = if status == 403 && reason.is_none() && is_backend_mode_message(&message) {
            Some("BACKEND_MODE_ADMIN_ONLY".to_string())
        } else {
            reason
        };
        Self {
            kind,
            reason,
            status: Some(status),
            retry_after,
            metadata: None,
            message,
        }
    }

    pub fn is_unauthorized(&self) -> bool {
        self.status == Some(401)
    }

    pub fn has_reason(&self, reason: &str) -> bool {
        self.reason.as_deref() == Some(reason)
    }
}

impl std::fmt::Display for RelayError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match (&self.status, &self.reason) {
            (Some(status), Some(reason)) => {
                write!(
                    f,
                    "{:?} (HTTP {status}, {reason}): {}",
                    self.kind, self.message
                )
            }
            (Some(status), None) => write!(f, "{:?} (HTTP {status}): {}", self.kind, self.message),
            _ => write!(f, "{:?}: {}", self.kind, self.message),
        }
    }
}

impl std::error::Error for RelayError {}

fn is_backend_mode_message(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("backend mode") || message.contains("后台模式") || message.contains("仅管理员")
}

/// 网关的回应分到哪一类。部分老接口的验证码错和两步验证过期没有原因码，需结合常见中英文提示识别。
fn classify(status: u16, reason: Option<&str>, message: &str) -> RelayErrorKind {
    let lower = message.to_ascii_lowercase();
    match status {
        429 => RelayErrorKind::RateLimited,
        400 if reason == Some("TOTP_INVALID_CODE") => RelayErrorKind::TwoFactorInvalid,
        400 if reason.is_some_and(|r| r.contains("CAPTCHA"))
            || lower.contains("captcha")
            || message.contains("图形验证码")
            || message.contains("图片验证码") =>
        {
            RelayErrorKind::CaptchaInvalid
        }
        400 if lower.contains("2fa session")
            || ((lower.contains("2fa")
                || message.contains("两步验证")
                || message.contains("二步验证"))
                && (message.contains("过期")
                    || message.contains("失效")
                    || lower.contains("expired"))) =>
        {
            RelayErrorKind::TwoFactorExpired
        }
        401 if reason == Some("INVALID_CREDENTIALS") => RelayErrorKind::InvalidCredentials,
        401 => RelayErrorKind::SessionExpired,
        402 => RelayErrorKind::PaymentRequired,
        403 if matches!(reason, Some("USER_NOT_ACTIVE" | "USER_INACTIVE")) => {
            RelayErrorKind::AccountDisabled
        }
        403 if reason == Some("BACKEND_MODE_ADMIN_ONLY") || is_backend_mode_message(message) => {
            RelayErrorKind::Forbidden
        }
        403 => RelayErrorKind::Forbidden,
        404 => RelayErrorKind::NotFound,
        408 => RelayErrorKind::Timeout,
        409 => RelayErrorKind::Conflict,
        499 => RelayErrorKind::ClientCancelled,
        _ if reason == Some("CLIENT_CLOSED_REQUEST") => RelayErrorKind::ClientCancelled,
        300..=399 => RelayErrorKind::UnexpectedResponse,
        500..=599 => RelayErrorKind::Server,
        _ => RelayErrorKind::InvalidRequest,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kind(status: u16, reason: Option<&str>, message: &str) -> RelayErrorKind {
        RelayError::from_gateway(status, reason.map(str::to_string), message.into(), None).kind
    }

    #[test]
    fn login_errors_are_told_apart() {
        assert_eq!(
            kind(400, None, "Invalid or expired captcha"),
            RelayErrorKind::CaptchaInvalid
        );
        assert_eq!(
            kind(
                401,
                Some("INVALID_CREDENTIALS"),
                "invalid email or password"
            ),
            RelayErrorKind::InvalidCredentials
        );
        assert_eq!(
            kind(400, Some("TOTP_INVALID_CODE"), "invalid totp code"),
            RelayErrorKind::TwoFactorInvalid
        );
        assert_eq!(
            kind(400, None, "Invalid or expired 2FA session"),
            RelayErrorKind::TwoFactorExpired
        );
        assert_eq!(
            kind(429, Some("TOTP_TOO_MANY_ATTEMPTS"), "too many attempts"),
            RelayErrorKind::RateLimited
        );
        assert_eq!(
            kind(429, None, "Too many requests, please try again later"),
            RelayErrorKind::RateLimited
        );
    }

    #[test]
    fn account_and_session_errors() {
        assert_eq!(
            kind(401, Some("TOKEN_EXPIRED"), "Token has expired"),
            RelayErrorKind::SessionExpired
        );
        assert_eq!(
            kind(403, Some("USER_NOT_ACTIVE"), "user is not active"),
            RelayErrorKind::AccountDisabled
        );
        assert_eq!(
            kind(
                403,
                None,
                "Backend mode is active. Only admin or observer login is allowed."
            ),
            RelayErrorKind::Forbidden
        );
        let backend_mode = RelayError::from_gateway(
            403,
            None,
            "Backend mode is active. Only admin or observer login is allowed.".into(),
            None,
        );
        assert_eq!(
            backend_mode.reason.as_deref(),
            Some("BACKEND_MODE_ADMIN_ONLY")
        );
        assert_eq!(
            kind(403, Some("BACKEND_MODE_ADMIN_ONLY"), "admin only"),
            RelayErrorKind::Forbidden
        );
        assert_eq!(kind(403, None, "forbidden"), RelayErrorKind::Forbidden);
    }

    #[test]
    fn other_statuses() {
        assert_eq!(
            kind(404, Some("REDEEM_CODE_NOT_FOUND"), "not found"),
            RelayErrorKind::NotFound
        );
        assert_eq!(
            kind(409, Some("REDEEM_CODE_USED"), "used"),
            RelayErrorKind::Conflict
        );
        assert_eq!(kind(502, None, "HTTP 502"), RelayErrorKind::Server);
        assert_eq!(kind(408, None, "Request Timeout"), RelayErrorKind::Timeout);
        assert_eq!(
            kind(402, Some("INSUFFICIENT_BALANCE"), "payment required"),
            RelayErrorKind::PaymentRequired
        );
        assert_eq!(
            kind(499, Some("CLIENT_CLOSED_REQUEST"), "client closed request"),
            RelayErrorKind::ClientCancelled
        );
        assert_eq!(kind(499, None, "HTTP 499"), RelayErrorKind::ClientCancelled);
        assert_eq!(kind(302, None, "Found"), RelayErrorKind::UnexpectedResponse);
        assert_eq!(
            kind(400, None, "Invalid request: name required"),
            RelayErrorKind::InvalidRequest
        );
    }

    #[test]
    fn client_cancelled_and_payment_required_serialize_camel_case() {
        let cancelled = RelayError::from_gateway(
            499,
            Some("CLIENT_CLOSED_REQUEST".into()),
            "client closed request".into(),
            None,
        );
        let value = serde_json::to_value(&cancelled).unwrap();
        assert_eq!(value["kind"], "clientCancelled");
        assert_eq!(value["reason"], "CLIENT_CLOSED_REQUEST");
        assert_eq!(value["status"], 499);

        let payment = RelayError::from_gateway(402, None, "payment required".into(), None);
        let value = serde_json::to_value(&payment).unwrap();
        assert_eq!(value["kind"], "paymentRequired");
        assert_eq!(value["status"], 402);
    }

    #[test]
    fn serializes_for_the_frontend_in_camel_case() {
        let error = RelayError::from_gateway(
            429,
            Some("REDEEM_RATE_LIMITED".into()),
            "slow down".into(),
            Some(30),
        );
        let value = serde_json::to_value(&error).unwrap();
        assert_eq!(value["kind"], "rateLimited");
        assert_eq!(value["reason"], "REDEEM_RATE_LIMITED");
        assert_eq!(value["status"], 429);
        assert_eq!(value["retryAfter"], 30);

        let local = serde_json::to_value(RelayError::not_signed_in()).unwrap();
        assert_eq!(local["kind"], "notSignedIn");
        assert!(local.get("status").is_none());
        assert!(local.get("retryAfter").is_none());
        assert!(local.get("metadata").is_none());
    }

    #[test]
    fn metadata_is_serialized_and_bounded() {
        let mut raw = BTreeMap::new();
        for i in 0..24 {
            raw.insert(format!("k{i:02}"), "v".repeat(300));
        }
        raw.insert("bad\nkey".into(), "ignored".into());
        raw.insert("   ".into(), "ignored".into());

        let err = RelayError::from_gateway(
            409,
            Some("INVOICE_QUOTE_CHANGED".into()),
            "quote changed".into(),
            None,
        )
        .with_metadata(Some(raw));

        let meta = err.metadata.as_ref().expect("metadata present");
        assert_eq!(meta.len(), MAX_METADATA_KEYS);
        assert!(!meta.contains_key("bad\nkey"));
        for v in meta.values() {
            assert_eq!(v.chars().count(), MAX_METADATA_VALUE_CHARS);
        }

        let json = serde_json::to_value(&err).unwrap();
        assert_eq!(
            json["metadata"].as_object().unwrap().len(),
            MAX_METADATA_KEYS
        );

        let empty = RelayError::not_signed_in().with_metadata(Some(BTreeMap::new()));
        assert_eq!(empty.metadata, None);
    }
}
