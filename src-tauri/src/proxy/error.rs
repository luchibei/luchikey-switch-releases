use axum::{
    extract::Request,
    http::{header, HeaderValue, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use thiserror::Error;

/// `Retry-After` header value attached to `503 Service Unavailable` responses.
pub(crate) const DEFAULT_503_RETRY_AFTER_SECS: &str = "5";
/// Maximum character length of a non-JSON / HTML-stripped upstream error message.
const MAX_UPSTREAM_ERROR_MESSAGE_CHARS: usize = 512;

/// Wire error envelope protocol inferred from the inbound request path.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorProtocol {
    Anthropic,
    OpenAI,
    Gemini,
}

impl ErrorProtocol {
    /// Determine which API error schema to emit for an inbound request path.
    pub fn from_path(path: &str) -> Self {
        let path = path.split('?').next().unwrap_or(path);
        let stripped = path
            .strip_prefix("/claude-desktop")
            .or_else(|| path.strip_prefix("/claude"))
            .or_else(|| path.strip_prefix("/codex"))
            .or_else(|| path.strip_prefix("/grokbuild"))
            .or_else(|| path.strip_prefix("/gemini"))
            .or_else(|| path.strip_prefix("/agy"))
            .unwrap_or(path);

        if stripped == "/v1/messages" || stripped.starts_with("/v1/messages/") {
            Self::Anthropic
        } else if stripped == "/v1beta"
            || stripped.starts_with("/v1beta/")
            || stripped == "/v1internal"
            || stripped.starts_with("/v1internal/")
            || path == "/gemini"
            || path.starts_with("/gemini/")
        {
            Self::Gemini
        } else {
            Self::OpenAI
        }
    }
}

/// Internal response extension attached by `ProxyError::into_response` so the
/// server router middleware can re-render local/non-JSON errors in the exact
/// wire protocol (Anthropic / OpenAI / Gemini) of the incoming request path.
#[derive(Debug, Clone)]
struct ProxyErrorFormatPayload {
    status: StatusCode,
    message: String,
    anthropic_type: &'static str,
    openai_type: &'static str,
    openai_code: String,
    retry_after: Option<&'static str>,
}

impl ProxyErrorFormatPayload {
    fn into_protocol_response(self, protocol: ErrorProtocol) -> Response {
        let body = match protocol {
            ErrorProtocol::Anthropic => json!({
                "type": "error",
                "error": {
                    "type": self.anthropic_type,
                    "message": self.message,
                }
            }),
            ErrorProtocol::OpenAI => json!({
                "error": {
                    "type": self.openai_type,
                    "message": self.message,
                    "code": self.openai_code,
                }
            }),
            ErrorProtocol::Gemini => json!({
                "error": {
                    "code": self.status.as_u16(),
                    "message": self.message,
                    "status": http_status_to_grpc_status(self.status),
                }
            }),
        };

        let mut response = (self.status, Json(body)).into_response();
        if let Some(retry_after) = self.retry_after {
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from_static(retry_after));
        }
        response
    }
}

/// Router middleware that formats `ProxyError` responses using the request
/// path's API protocol (Anthropic, OpenAI, or Gemini).
pub(super) async fn format_protocol_proxy_error(request: Request, next: Next) -> Response {
    let protocol = ErrorProtocol::from_path(request.uri().path());
    let mut response = next.run(request).await;
    if let Some(payload) = response
        .extensions_mut()
        .remove::<ProxyErrorFormatPayload>()
    {
        if protocol != ErrorProtocol::OpenAI {
            return payload.into_protocol_response(protocol);
        }
    }
    response
}

fn http_status_to_grpc_status(status: StatusCode) -> &'static str {
    match status.as_u16() {
        400 | 413 | 422 => "INVALID_ARGUMENT",
        401 => "UNAUTHENTICATED",
        403 => "PERMISSION_DENIED",
        404 => "NOT_FOUND",
        409 => "ABORTED",
        429 => "RESOURCE_EXHAUSTED",
        499 => "CANCELLED",
        501 => "UNIMPLEMENTED",
        502 | 503 => "UNAVAILABLE",
        504 => "DEADLINE_EXCEEDED",
        code if (400..500).contains(&code) => "INVALID_ARGUMENT",
        _ => "INTERNAL",
    }
}

fn anthropic_error_type(status: StatusCode) -> &'static str {
    match status.as_u16() {
        400 | 422 => "invalid_request_error",
        401 => "authentication_error",
        403 => "permission_error",
        404 => "not_found_error",
        413 => "request_too_large",
        429 => "rate_limit_error",
        503 | 529 => "overloaded_error",
        _ => "api_error",
    }
}

fn proxy_error_code(error: &ProxyError) -> String {
    match error {
        ProxyError::RequestBodyTooLarge(_) => "request_body_too_large".to_string(),
        ProxyError::ResponseBodyTooLarge(_) => "response_body_too_large".to_string(),
        ProxyError::AlreadyRunning => "already_running".to_string(),
        ProxyError::NotRunning => "not_running".to_string(),
        ProxyError::BindFailed(_) => "bind_failed".to_string(),
        ProxyError::StopTimeout => "stop_timeout".to_string(),
        ProxyError::StopFailed(_) => "stop_failed".to_string(),
        ProxyError::ForwardFailed(_) => "forward_failed".to_string(),
        ProxyError::NoAvailableProvider => "no_available_provider".to_string(),
        ProxyError::AllProvidersCircuitOpen => "all_providers_circuit_open".to_string(),
        ProxyError::NoProvidersConfigured => "no_providers_configured".to_string(),
        ProxyError::UpstreamError { status, .. } => format!("upstream_http_{status}"),
        ProxyError::MaxRetriesExceeded => "max_retries_exceeded".to_string(),
        ProxyError::DatabaseError(_) => "database_error".to_string(),
        ProxyError::ConfigError(_) => "config_error".to_string(),
        ProxyError::TransformError(_) => "transform_error".to_string(),
        ProxyError::InvalidRequest(_) => "invalid_request".to_string(),
        ProxyError::Timeout(_) => "timeout".to_string(),
        ProxyError::AuthError(_) => "auth_error".to_string(),
        ProxyError::CodexQuotaProtection(_) => "codex_quota_protection".to_string(),
        ProxyError::CodexOfficialLoginPaused => "codex_official_login_paused".to_string(),
        ProxyError::Internal(_) => "internal_error".to_string(),
    }
}

fn looks_like_html(text: &str) -> bool {
    let lower = text.trim_start().to_ascii_lowercase();
    lower.starts_with("<!doctype html")
        || lower.starts_with("<html")
        || lower.starts_with("<head")
        || lower.starts_with("<body")
        || lower.starts_with("<!--")
        || lower.contains("<!doctype html")
        || lower.contains("<html")
        || lower.contains("</html>")
        || lower.contains("<body")
        || lower.contains("</body>")
        || lower.contains("</head>")
        || lower.contains("<title>")
}

fn strip_html_block(input: &str, open_tag: &str, close_tag: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while !rest.is_empty() {
        let lower = rest.to_ascii_lowercase();
        let Some(start) = lower.find(open_tag) else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..start]);
        let after_start = &rest[start + open_tag.len()..];
        let after_lower = &lower[start + open_tag.len()..];
        if let Some(end_offset) = after_lower.find(close_tag) {
            out.push(' ');
            rest = &after_start[end_offset + close_tag.len()..];
        } else {
            break;
        }
    }
    out
}

fn decode_basic_html_entities(text: &str) -> String {
    text.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
}

fn strip_all_html_tags(input: &str) -> String {
    let no_comments = strip_html_block(input, "<!--", "-->");
    let no_scripts = strip_html_block(&no_comments, "<script", "</script>");
    let no_styles = strip_html_block(&no_scripts, "<style", "</style>");

    let mut plain = String::with_capacity(no_styles.len());
    let mut in_tag = false;
    for ch in no_styles.chars() {
        match ch {
            '<' => {
                in_tag = true;
                plain.push(' ');
            }
            '>' if in_tag => {
                in_tag = false;
                plain.push(' ');
            }
            _ if !in_tag => plain.push(ch),
            _ => {}
        }
    }
    decode_basic_html_entities(&plain)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn extract_html_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let title_start = lower.find("<title")?;
    let after_open = &html[title_start..];
    let gt_pos = after_open.find('>')?;
    let content = &after_open[gt_pos + 1..];
    let end_pos = content.to_ascii_lowercase().find("</title>")?;
    let cleaned = strip_all_html_tags(&content[..end_pos]);
    (!cleaned.is_empty()).then_some(cleaned)
}

fn bound_error_text(text: &str, max_chars: usize) -> String {
    let normalized = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.chars().count() <= max_chars {
        return normalized;
    }
    let truncated = normalized
        .chars()
        .take(max_chars)
        .collect::<String>()
        .trim_end()
        .to_string();
    format!("{truncated}…(truncated)")
}

/// Sanitizes non-JSON upstream error bodies: strips HTML error pages (e.g., nginx /
/// Cloudflare 502 HTML), collapses whitespace, and bounds message length so raw HTML
/// or multi-kilobyte dumps are never returned verbatim in `error.message`.
pub(crate) fn sanitize_upstream_error_body(status: u16, raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return format!("Upstream error (HTTP {status})");
    }

    if looks_like_html(trimmed) {
        let summary = extract_html_title(trimmed)
            .or_else(|| {
                let text = strip_all_html_tags(trimmed);
                (!text.is_empty()).then_some(text)
            })
            .map(|s| bound_error_text(&s, MAX_UPSTREAM_ERROR_MESSAGE_CHARS));
        return match summary {
            Some(text) => format!("Upstream error (HTTP {status}): {text}"),
            None => format!("Upstream error (HTTP {status})"),
        };
    }

    bound_error_text(trimmed, MAX_UPSTREAM_ERROR_MESSAGE_CHARS)
}

#[derive(Debug, Error)]
pub enum ProxyError {
    #[error("请求体超过大小上限: {0} 字节")]
    RequestBodyTooLarge(usize),

    #[error("上游响应体超过大小上限: {0} 字节")]
    ResponseBodyTooLarge(usize),

    #[error("服务器已在运行")]
    AlreadyRunning,

    #[error("服务器未运行")]
    NotRunning,

    #[error("地址绑定失败: {0}")]
    BindFailed(String),

    #[error("停止超时")]
    StopTimeout,

    #[error("停止失败: {0}")]
    StopFailed(String),

    #[error("请求转发失败: {0}")]
    ForwardFailed(String),

    #[error("无可用的Provider")]
    NoAvailableProvider,

    #[error("所有供应商已熔断，无可用渠道")]
    AllProvidersCircuitOpen,

    #[error("未配置供应商")]
    NoProvidersConfigured,

    #[error("上游错误 (状态码 {status}): {body:?}")]
    UpstreamError { status: u16, body: Option<String> },

    #[error("超过最大重试次数")]
    MaxRetriesExceeded,

    #[error("数据库错误: {0}")]
    DatabaseError(String),

    #[error("配置错误: {0}")]
    ConfigError(String),

    #[error("格式转换错误: {0}")]
    TransformError(String),

    #[error("无效的请求: {0}")]
    InvalidRequest(String),

    #[error("超时: {0}")]
    Timeout(String),

    /// 认证错误
    #[error("认证失败: {0}")]
    AuthError(String),

    /// Local pre-exhaustion policy, never an upstream usage-limit response.
    #[error("Codex 官方额度保护 (quota protection): {0}")]
    CodexQuotaProtection(String),

    /// 「暂停使用官方登录」开着：Codex 不带官方登录，官方请求在本地拒绝。
    #[error("已暂停使用 Codex 官方登录，官方请求不会发出。请在模型菜单换成第三方模型；官方额度恢复后，在 LuchiKey 的 Codex 页面点「恢复官方登录」，然后重启 Codex。 (The Codex official login is paused, so official requests are not sent. Pick a third-party model in the model menu; once the official quota is back, click \"Resume official login\" on the Codex page in LuchiKey, then restart Codex.)")]
    CodexOfficialLoginPaused,

    #[error("内部错误: {0}")]
    Internal(String),
}

impl ProxyError {
    /// Convert this error into an HTTP response formatted for `protocol`.
    #[allow(dead_code)]
    pub fn into_protocol_response(self, protocol: ErrorProtocol) -> Response {
        match &self {
            ProxyError::UpstreamError {
                status: upstream_status,
                body: upstream_body,
            } => {
                let http_status =
                    StatusCode::from_u16(*upstream_status).unwrap_or(StatusCode::BAD_GATEWAY);
                let retry_after = (http_status == StatusCode::SERVICE_UNAVAILABLE)
                    .then_some(DEFAULT_503_RETRY_AFTER_SECS);

                if let Some(body_str) = upstream_body {
                    if let Ok(json_body @ Value::Object(_)) =
                        serde_json::from_str::<Value>(body_str)
                    {
                        // 上游返回的是结构化 JSON 对象，直接透传
                        let mut response = (http_status, Json(json_body)).into_response();
                        if let Some(retry_after) = retry_after {
                            response
                                .headers_mut()
                                .insert(header::RETRY_AFTER, HeaderValue::from_static(retry_after));
                        }
                        return response;
                    }
                }

                let message = match upstream_body.as_deref() {
                    Some(raw) => sanitize_upstream_error_body(*upstream_status, raw),
                    None => format!("Upstream error (HTTP {upstream_status})"),
                };
                let payload = ProxyErrorFormatPayload {
                    status: http_status,
                    message,
                    anthropic_type: anthropic_error_type(http_status),
                    openai_type: "upstream_error",
                    openai_code: proxy_error_code(&self),
                    retry_after,
                };
                payload.into_protocol_response(protocol)
            }
            _ => {
                let payload = self.local_format_payload();
                payload.into_protocol_response(protocol)
            }
        }
    }

    /// Convert this error into an HTTP response matching the request path's API protocol.
    #[allow(dead_code)]
    pub fn into_response_for_path(self, path: &str) -> Response {
        self.into_protocol_response(ErrorProtocol::from_path(path))
    }

    fn local_format_payload(&self) -> ProxyErrorFormatPayload {
        let http_status = match self {
            ProxyError::AlreadyRunning => StatusCode::CONFLICT,
            ProxyError::NotRunning
            | ProxyError::NoAvailableProvider
            | ProxyError::AllProvidersCircuitOpen
            | ProxyError::NoProvidersConfigured
            | ProxyError::MaxRetriesExceeded => StatusCode::SERVICE_UNAVAILABLE,
            ProxyError::BindFailed(_)
            | ProxyError::StopTimeout
            | ProxyError::StopFailed(_)
            | ProxyError::DatabaseError(_)
            | ProxyError::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
            ProxyError::ForwardFailed(_) | ProxyError::ResponseBodyTooLarge(_) => {
                StatusCode::BAD_GATEWAY
            }
            ProxyError::ConfigError(_) | ProxyError::InvalidRequest(_) => StatusCode::BAD_REQUEST,
            ProxyError::TransformError(_) => StatusCode::UNPROCESSABLE_ENTITY,
            ProxyError::Timeout(_) => StatusCode::GATEWAY_TIMEOUT,
            ProxyError::AuthError(_) => StatusCode::UNAUTHORIZED,
            ProxyError::CodexQuotaProtection(_) | ProxyError::CodexOfficialLoginPaused => {
                StatusCode::FORBIDDEN
            }
            ProxyError::RequestBodyTooLarge(_) => StatusCode::PAYLOAD_TOO_LARGE,
            ProxyError::UpstreamError { status, .. } => {
                StatusCode::from_u16(*status).unwrap_or(StatusCode::BAD_GATEWAY)
            }
        };

        let retry_after = (http_status == StatusCode::SERVICE_UNAVAILABLE)
            .then_some(DEFAULT_503_RETRY_AFTER_SECS);
        ProxyErrorFormatPayload {
            status: http_status,
            message: self.to_string(),
            anthropic_type: anthropic_error_type(http_status),
            openai_type: "proxy_error",
            openai_code: proxy_error_code(self),
            retry_after,
        }
    }
}

impl IntoResponse for ProxyError {
    fn into_response(self) -> Response {
        match &self {
            ProxyError::UpstreamError {
                status: upstream_status,
                body: upstream_body,
            } => {
                let http_status =
                    StatusCode::from_u16(*upstream_status).unwrap_or(StatusCode::BAD_GATEWAY);
                let retry_after = (http_status == StatusCode::SERVICE_UNAVAILABLE)
                    .then_some(DEFAULT_503_RETRY_AFTER_SECS);

                if let Some(body_str) = upstream_body {
                    if let Ok(json_body @ Value::Object(_)) =
                        serde_json::from_str::<Value>(body_str)
                    {
                        let mut response = (http_status, Json(json_body)).into_response();
                        if let Some(retry_after) = retry_after {
                            response
                                .headers_mut()
                                .insert(header::RETRY_AFTER, HeaderValue::from_static(retry_after));
                        }
                        return response;
                    }
                }

                let message = match upstream_body.as_deref() {
                    Some(raw) => sanitize_upstream_error_body(*upstream_status, raw),
                    None => format!("Upstream error (HTTP {upstream_status})"),
                };
                let payload = ProxyErrorFormatPayload {
                    status: http_status,
                    message,
                    anthropic_type: anthropic_error_type(http_status),
                    openai_type: "upstream_error",
                    openai_code: proxy_error_code(&self),
                    retry_after,
                };
                let mut response = payload
                    .clone()
                    .into_protocol_response(ErrorProtocol::OpenAI);
                response.extensions_mut().insert(payload);
                response
            }
            _ => {
                let payload = self.local_format_payload();
                let mut response = payload
                    .clone()
                    .into_protocol_response(ErrorProtocol::OpenAI);
                response.extensions_mut().insert(payload);
                response
            }
        }
    }
}

/// 错误分类
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorCategory {
    /// 可重试错误（网络问题、5xx）
    Retryable, // 网络超时、5xx 错误
    /// 不可重试错误（4xx、认证失败）
    NonRetryable, // 认证失败、参数错误、4xx 错误
}

/// 把错误连同 `source()` 原因链拼成一行。
///
/// reqwest / hyper 的外层文本只有「error sending request」「error decoding response body」
/// 这类描述，真正能区分 DNS、TCP、TLS、连接被重置的信息都在原因链里。
pub fn describe_error_chain(error: &(dyn std::error::Error + 'static)) -> String {
    let mut text = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        let cause_text = cause.to_string();
        // 有的错误会把原因也写进自己的文本，重复的就不再追加
        if !cause_text.is_empty() && !text.ends_with(&cause_text) {
            text.push_str(": ");
            text.push_str(&cause_text);
        }
        source = cause.source();
    }
    text
}

/// reqwest 错误的文本带完整 URL（查询参数里可能有 Key），先去掉 URL 再展开原因链。
pub fn describe_reqwest_error(error: reqwest::Error) -> String {
    describe_error_chain(&error.without_url())
}

/// 连不上的原因，给界面挑一句用户看得懂的提示用。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NetworkErrorKind {
    /// 系统拒绝发起连接：多半是防火墙或安全软件拦了本程序（Windows 10013、Unix EACCES/EPERM）
    Blocked,
    /// 地址到得了，但端口上没有服务
    Refused,
    Timeout,
    Dns,
    Tls,
    Other,
}

/// 沿 `source()` 链判断连不上的原因。
///
/// 按 `io::ErrorKind` 判断而不是匹配错误文本：系统给的错误文本是本地化的（中文 Windows 上
/// 10013 是「以一种访问权限不允许的方式…」）。DNS 和 TLS 没有对应的 ErrorKind，只能认
/// hyper / rustls 自己的英文文本。
pub fn classify_error_chain(error: &(dyn std::error::Error + 'static)) -> NetworkErrorKind {
    let (mut dns, mut blocked, mut refused, mut timeout, mut tls) =
        (false, false, false, false, false);
    let mut current = Some(error);
    while let Some(cause) = current {
        if let Some(io) = cause.downcast_ref::<std::io::Error>() {
            match io.kind() {
                std::io::ErrorKind::PermissionDenied => blocked = true,
                std::io::ErrorKind::ConnectionRefused => refused = true,
                std::io::ErrorKind::TimedOut => timeout = true,
                _ => {}
            }
        }
        let text = cause.to_string().to_ascii_lowercase();
        if text.starts_with("dns error") || text.contains("failed to lookup address") {
            dns = true;
        }
        if text.contains("certificate") || text.contains("tls") || text.contains("handshake") {
            tls = true;
        }
        current = cause.source();
    }
    if dns {
        NetworkErrorKind::Dns
    } else if blocked {
        NetworkErrorKind::Blocked
    } else if refused {
        NetworkErrorKind::Refused
    } else if timeout {
        NetworkErrorKind::Timeout
    } else if tls {
        NetworkErrorKind::Tls
    } else {
        NetworkErrorKind::Other
    }
}

pub fn classify_reqwest_error(error: &reqwest::Error) -> NetworkErrorKind {
    if error.is_timeout() {
        return NetworkErrorKind::Timeout;
    }
    classify_error_chain(error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug)]
    struct Outer(std::io::Error);

    impl std::fmt::Display for Outer {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("error sending request")
        }
    }

    impl std::error::Error for Outer {
        fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
            Some(&self.0)
        }
    }

    #[test]
    fn describe_error_chain_appends_every_cause() {
        let error = Outer(std::io::Error::new(
            std::io::ErrorKind::ConnectionRefused,
            "tcp connect error",
        ));
        assert_eq!(
            describe_error_chain(&error),
            "error sending request: tcp connect error"
        );
    }

    #[tokio::test]
    async fn describe_reqwest_error_keeps_cause_and_drops_url() {
        // 先占一个端口再释放，保证连接被拒绝
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let error = reqwest::Client::new()
            .get(format!(
                "http://127.0.0.1:{port}/v1/responses?key=secret-token"
            ))
            .send()
            .await
            .expect_err("connection should be refused");
        assert!(error.is_connect());

        assert_eq!(classify_reqwest_error(&error), NetworkErrorKind::Refused);
        let text = describe_reqwest_error(error);
        assert!(text.starts_with("error sending request: "), "{text}");
        assert!(!text.contains("secret-token"), "{text}");
    }

    /// 外层文本可指定的错误，模拟 hyper_util 的 ConnectError（「dns error」「tcp connect error」）
    #[derive(Debug)]
    struct Labeled(&'static str, Option<std::io::Error>);

    impl std::fmt::Display for Labeled {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str(self.0)
        }
    }

    impl std::error::Error for Labeled {
        fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
            self.1
                .as_ref()
                .map(|e| e as &(dyn std::error::Error + 'static))
        }
    }

    fn io(kind: std::io::ErrorKind, text: &str) -> Option<std::io::Error> {
        Some(std::io::Error::new(kind, text.to_string()))
    }

    #[test]
    fn classify_error_chain_reads_io_kind_not_localized_text() {
        use std::io::ErrorKind;
        let cases = [
            (
                Labeled(
                    "tcp connect error",
                    io(
                        ErrorKind::PermissionDenied,
                        "以一种访问权限不允许的方式做了一个访问套接字的尝试。 (os error 10013)",
                    ),
                ),
                NetworkErrorKind::Blocked,
            ),
            (
                Labeled("tcp connect error", io(ErrorKind::ConnectionRefused, "x")),
                NetworkErrorKind::Refused,
            ),
            (
                Labeled("tcp connect error", io(ErrorKind::TimedOut, "x")),
                NetworkErrorKind::Timeout,
            ),
            (
                Labeled("dns error", io(ErrorKind::Other, "x")),
                NetworkErrorKind::Dns,
            ),
            (
                Labeled(
                    "error sending request",
                    io(
                        ErrorKind::InvalidData,
                        "invalid peer certificate: UnknownIssuer",
                    ),
                ),
                NetworkErrorKind::Tls,
            ),
            (
                Labeled("connection reset", io(ErrorKind::ConnectionReset, "x")),
                NetworkErrorKind::Other,
            ),
        ];
        for (error, expected) in cases {
            assert_eq!(classify_error_chain(&error), expected, "{error:?}");
        }
    }

    async fn response_json(response: Response) -> (StatusCode, axum::http::HeaderMap, Value) {
        let status = response.status();
        let headers = response.headers().clone();
        let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024)
            .await
            .expect("read response body");
        let body: Value = serde_json::from_slice(&bytes).expect("valid json error body");
        (status, headers, body)
    }

    #[test]
    fn error_protocol_from_path_classifies_all_supported_routes() {
        for path in [
            "/v1/messages",
            "/v1/messages?beta=true",
            "/v1/messages/count_tokens",
            "/claude/v1/messages",
            "/claude-desktop/v1/messages",
        ] {
            assert_eq!(
                ErrorProtocol::from_path(path),
                ErrorProtocol::Anthropic,
                "{path}"
            );
        }

        for path in [
            "/v1/chat/completions",
            "/chat/completions",
            "/v1/responses",
            "/responses",
            "/codex/v1/responses",
            "/grokbuild/v1/responses",
            "/v1/models",
            "/agy/v1/chat/completions",
        ] {
            assert_eq!(
                ErrorProtocol::from_path(path),
                ErrorProtocol::OpenAI,
                "{path}"
            );
        }

        for path in [
            "/v1beta/models/gemini-2.5-pro:generateContent",
            "/v1internal/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
            "/gemini/v1beta/models",
            "/gemini/v1/models/gemini-2.5-pro:generateContent",
            "/agy/v1beta/models/gemini-2.5-pro:generateContent",
        ] {
            assert_eq!(
                ErrorProtocol::from_path(path),
                ErrorProtocol::Gemini,
                "{path}"
            );
        }
    }

    #[tokio::test]
    async fn proxy_error_formats_per_protocol_and_sets_503_retry_after() {
        // Anthropic: {"type":"error","error":{"type":"overloaded_error","message":"..."}} + Retry-After
        let (status, headers, body) = response_json(
            ProxyError::AllProvidersCircuitOpen.into_response_for_path("/v1/messages"),
        )
        .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            headers
                .get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok()),
            Some(DEFAULT_503_RETRY_AFTER_SECS)
        );
        assert_eq!(body["type"], "error");
        assert_eq!(body["error"]["type"], "overloaded_error");
        assert!(body["error"]["message"]
            .as_str()
            .is_some_and(|m| !m.is_empty()));

        // OpenAI: {"error":{"type":"proxy_error","message":"...","code":"all_providers_circuit_open"}} + Retry-After
        let (status, headers, body) = response_json(
            ProxyError::AllProvidersCircuitOpen.into_response_for_path("/v1/responses"),
        )
        .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            headers
                .get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok()),
            Some(DEFAULT_503_RETRY_AFTER_SECS)
        );
        assert!(body.get("type").is_none());
        assert_eq!(body["error"]["type"], "proxy_error");
        assert_eq!(body["error"]["code"], "all_providers_circuit_open");
        assert!(body["error"]["message"]
            .as_str()
            .is_some_and(|m| !m.is_empty()));

        // Gemini: {"error":{"code":503,"message":"...","status":"UNAVAILABLE"}} + Retry-After
        let (status, headers, body) = response_json(
            ProxyError::AllProvidersCircuitOpen
                .into_response_for_path("/v1beta/models/gemini-2.5-pro:generateContent"),
        )
        .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            headers
                .get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok()),
            Some(DEFAULT_503_RETRY_AFTER_SECS)
        );
        assert_eq!(body["error"]["code"], 503);
        assert_eq!(body["error"]["status"], "UNAVAILABLE");
        assert!(body["error"]["message"]
            .as_str()
            .is_some_and(|m| !m.is_empty()));

        // Gemini /v1internal timeout -> 504 DEADLINE_EXCEEDED without Retry-After
        let (status, headers, body) = response_json(
            ProxyError::Timeout("upstream timed out".into())
                .into_response_for_path("/v1internal/models/gemini:generateContent"),
        )
        .await;
        assert_eq!(status, StatusCode::GATEWAY_TIMEOUT);
        assert!(headers.get(header::RETRY_AFTER).is_none());
        assert_eq!(body["error"]["code"], 504);
        assert_eq!(body["error"]["status"], "DEADLINE_EXCEEDED");
    }

    #[tokio::test]
    async fn proxy_error_strips_html_and_bounds_non_json_upstream_bodies() {
        let cf_502_html = concat!(
            "<!DOCTYPE html><html lang=\"en\"><head>",
            "<style>body{font-family:sans-serif;color:#333}</style>",
            "<script>window.__cf={};</script>",
            "<title>sub2api.luchi.cc | 502: Bad gateway</title>",
            "</head><body><h1>Bad gateway</h1><p>Host error</p></body></html>"
        );
        let (status, headers, body) = response_json(
            ProxyError::UpstreamError {
                status: 502,
                body: Some(cf_502_html.to_string()),
            }
            .into_response_for_path("/v1/messages"),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_GATEWAY);
        assert!(headers.get(header::RETRY_AFTER).is_none());
        assert_eq!(body["type"], "error");
        assert_eq!(body["error"]["type"], "api_error");
        let msg = body["error"]["message"].as_str().unwrap();
        assert!(msg.contains("502"), "{msg}");
        assert!(msg.contains("Bad gateway"), "{msg}");
        for forbidden in ["<!DOCTYPE", "<html", "<style", "<script", "<h1>", "body{"] {
            assert!(
                !msg.contains(forbidden),
                "leaked HTML token {forbidden}: {msg}"
            );
        }

        // HTML without <title> strips tags cleanly
        let bare_html = "<html><body><!-- hidden --><script>evil()</script><h1>503 Service Unavailable</h1><p>Try again</p></body></html>";
        let (status, headers, body) = response_json(
            ProxyError::UpstreamError {
                status: 503,
                body: Some(bare_html.to_string()),
            }
            .into_response_for_path("/v1/chat/completions"),
        )
        .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            headers
                .get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok()),
            Some(DEFAULT_503_RETRY_AFTER_SECS)
        );
        let msg = body["error"]["message"].as_str().unwrap();
        assert!(msg.contains("503 Service Unavailable"), "{msg}");
        assert!(!msg.contains("evil()"), "{msg}");
        assert!(!msg.contains('<'), "{msg}");

        // Huge plain-text non-JSON error is bounded
        let huge = "upstream-failure-".repeat(200);
        let (_, _, body) = response_json(
            ProxyError::UpstreamError {
                status: 502,
                body: Some(huge),
            }
            .into_response_for_path("/v1beta/models/gemini:generateContent"),
        )
        .await;
        let msg = body["error"]["message"].as_str().unwrap();
        assert!(
            msg.chars().count() <= MAX_UPSTREAM_ERROR_MESSAGE_CHARS + 20,
            "message length unbounded: {}",
            msg.chars().count()
        );
        assert!(msg.ends_with("…(truncated)"), "{msg}");

        // Valid JSON object upstream error is passed through verbatim (with 503 Retry-After)
        let (status, headers, body) = response_json(
            ProxyError::UpstreamError {
                status: 503,
                body: Some(r#"{"type":"error","error":{"type":"overloaded_error","message":"upstream busy"}}"#.to_string()),
            }
            .into_response_for_path("/v1/messages"),
        )
        .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            headers
                .get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok()),
            Some(DEFAULT_503_RETRY_AFTER_SECS)
        );
        assert_eq!(body["error"]["message"], "upstream busy");
    }

    #[tokio::test]
    async fn format_protocol_proxy_error_middleware_rewrites_by_request_path() {
        use axum::{middleware, routing::post, Router};
        use tower::Service;

        async fn fail_503() -> Result<Response, ProxyError> {
            Err(ProxyError::AllProvidersCircuitOpen)
        }

        async fn call_route(mut app: Router, path: &str) -> Response {
            let req = Request::builder()
                .method("POST")
                .uri(path)
                .body(axum::body::Body::empty())
                .unwrap();
            <Router as Service<Request>>::call(&mut app, req)
                .await
                .unwrap()
        }

        let app = Router::new()
            .route("/v1/messages", post(fail_503))
            .route("/v1/chat/completions", post(fail_503))
            .route("/v1beta/models/gemini:generateContent", post(fail_503))
            .route("/v1internal/models/gemini:generateContent", post(fail_503))
            .layer(middleware::from_fn(format_protocol_proxy_error));

        let anthropic_resp = call_route(app.clone(), "/v1/messages").await;
        let (st, hdrs, json) = response_json(anthropic_resp).await;
        assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            hdrs.get(header::RETRY_AFTER).unwrap(),
            DEFAULT_503_RETRY_AFTER_SECS
        );
        assert_eq!(json["type"], "error");
        assert_eq!(json["error"]["type"], "overloaded_error");

        let openai_resp = call_route(app.clone(), "/v1/chat/completions").await;
        let (st, hdrs, json) = response_json(openai_resp).await;
        assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            hdrs.get(header::RETRY_AFTER).unwrap(),
            DEFAULT_503_RETRY_AFTER_SECS
        );
        assert!(json.get("type").is_none());
        assert_eq!(json["error"]["code"], "all_providers_circuit_open");

        for gemini_path in [
            "/v1beta/models/gemini:generateContent",
            "/v1internal/models/gemini:generateContent",
        ] {
            let gemini_resp = call_route(app.clone(), gemini_path).await;
            let (st, hdrs, json) = response_json(gemini_resp).await;
            assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(
                hdrs.get(header::RETRY_AFTER).unwrap(),
                DEFAULT_503_RETRY_AFTER_SECS
            );
            assert_eq!(json["error"]["code"], 503);
            assert_eq!(json["error"]["status"], "UNAVAILABLE");
        }
    }
}
