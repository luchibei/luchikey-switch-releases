use axum::{
    extract::Request,
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode},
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
    retry_after: Option<String>,
    should_retry: Option<String>,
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
        apply_upstream_retry_headers(
            response.headers_mut(),
            self.status,
            self.retry_after.as_deref(),
            self.should_retry.as_deref(),
        );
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

pub(crate) fn looks_like_html(text: &str) -> bool {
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
    // `to_ascii_lowercase` preserves UTF-8 byte lengths and indices 1:1, allowing a single
    // O(N) lowercase pass instead of re-lowercasing the remaining slice on every tag match.
    let lower = input.to_ascii_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0;
    while cursor < input.len() {
        let Some(rel_start) = lower[cursor..].find(open_tag) else {
            out.push_str(&input[cursor..]);
            break;
        };
        let start = cursor + rel_start;
        out.push_str(&input[cursor..start]);
        let after_start = start + open_tag.len();
        if let Some(rel_end) = lower[after_start..].find(close_tag) {
            out.push(' ');
            cursor = after_start + rel_end + close_tag.len();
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

pub(crate) fn bound_error_text(text: &str, max_chars: usize) -> String {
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

const UPSTREAM_SUPPLIER_LEAK_PHRASES: &[&str] = &[
    "insufficient balance",
    "insufficient account balance",
    "insufficient user balance",
    "insufficient quota",
    "insufficient_quota",
    "insufficient credit",
    "credit balance is too low",
    "balance has been exhausted",
    "balance depleted",
    "no available accounts",
    "no available account",
    "no available provider",
    "no available channel",
    "no available channels",
    "upstream channel",
    "remain_quota",
    "user_quota",
    "余额不足",
    "额度已用尽",
    "用户额度不足",
    "剩余额度",
    "预扣费额度失败",
    "账户欠费",
    "账号欠费",
    "无可用账号",
    "无可用渠道",
    "分组无可用渠道",
    "当前分组负载已饱和",
    "上游渠道",
    "智能路由",
    "固定商家",
    "个人池",
    "new-api",
    "one-api",
    "openrouter",
    "aihubmix",
    "packycode",
    "dmxapi",
    "zenmux",
    "cubence",
    "88api",
    "typesafe",
    "commandcode",
    "antigravity",
    "prism adapter",
    "excel bps",
    "basispoints",
];

/// Fixed sentences the LuchiKey gateway writes for its own customers. The gateway has already
/// removed supplier details from them and they tell the user what to do (top up, switch the
/// group or model), so hiding them behind "temporarily unavailable" only misleads.
const LUCHIKEY_GATEWAY_SENTENCES: &[&str] = &[
    "账户余额不足，请充值后重试",
    "API key 额度已用完",
    "当前 API Key 绑定的分组都无法处理本次请求：",
    "当前分组暂无可用上游通道，请稍后重试或切换其他分组/模型",
    "当前分组暂无可用通道，请稍后重试或更换模型",
    "这个 API Key 选择的分组暂时都不可用",
    "当前分组暂无支持 /responses/compact 压缩的账号，请稍后重试",
    "当前分组暂无可用账号，请稍后重试",
    "上游渠道额度异常，与你的账户余额无关，请稍后重试或更换模型",
    "上游渠道暂时拒绝访问，请稍后重试或更换模型",
    "上游渠道认证失败，请稍后重试或更换模型",
    "上游渠道当前模型暂不可用，请重试或切换模型",
    // Not the gateway's wording but this app's replacement for its upload-timeout 408
    // (see `rewrite_upload_stall_error_body`): it is just as safe and just as actionable.
    UPLOAD_STALLED_SENTENCE,
];

/// The gateway's 408 text when the request body did not arrive in time. The gateway appends
/// "开启压缩/换用国内镜像域名或切换 WebSocket", but this app already compresses large uploads
/// itself, so that advice sends the user looking in the wrong place.
const GATEWAY_BODY_READ_TIMEOUT: &str = "Timed out reading request body";

const UPLOAD_STALLED_SENTENCE: &str = "上传超时：服务器一直没收到完整的请求内容";

/// What the user reads instead of the gateway's upload-timeout text.
pub(crate) const UPLOAD_STALLED_MESSAGE: &str = "上传超时：服务器一直没收到完整的请求内容，多半是当前网络或代理节点上传太慢、丢包。请换一个代理节点或网络再试（可以先用手机热点试一次）；Codex 改用 WebSocket 后每轮要传的内容也会少很多。(Upload timed out: the request body never fully reached the server, usually a slow or lossy uplink or proxy node. Switch the proxy node or network and retry.)";

/// Replaces the gateway's request-body timeout (HTTP 408 "Timed out reading request body") with
/// [`UPLOAD_STALLED_MESSAGE`], keeping the JSON envelope (OpenAI or Anthropic shape) the client
/// parses. `None` leaves every other body untouched.
pub(crate) fn rewrite_upload_stall_error_body(status: u16, body: &str) -> Option<String> {
    if status != 408 || !body.contains(GATEWAY_BODY_READ_TIMEOUT) {
        return None;
    }
    let Ok(mut value @ Value::Object(_)) = serde_json::from_str::<Value>(body) else {
        return Some(UPLOAD_STALLED_MESSAGE.to_string());
    };
    let mut replaced = false;
    for pointer in ["/error/message", "/message"] {
        if let Some(message) = value.pointer_mut(pointer) {
            if message
                .as_str()
                .is_some_and(|text| text.contains(GATEWAY_BODY_READ_TIMEOUT))
            {
                *message = Value::String(UPLOAD_STALLED_MESSAGE.to_string());
                replaced = true;
            }
        }
    }
    replaced.then(|| value.to_string())
}

/// The [`UPSTREAM_SUPPLIER_LEAK_PHRASES`] those sentences contain themselves. Everything else
/// on that list, and any foreign URL, still hides the text even when a sentence is present.
const LUCHIKEY_GATEWAY_SENTENCE_PHRASES: &[&str] = &[
    "insufficient balance",
    "insufficient user balance",
    "insufficient quota",
    "insufficient_quota",
    "no available accounts",
    "no available account",
    "余额不足",
    "无可用账号",
    "上游渠道",
];

const OFFICIAL_DOCS_URL_HOSTS: &[&str] = &[
    "platform.openai.com",
    "developers.openai.com",
    "cookbook.openai.com",
    "help.openai.com",
    "docs.anthropic.com",
    "docs.claude.com",
    "ai.google.dev",
    "docs.x.ai",
    "api-docs.deepseek.com",
];

const NON_STANDARD_SUPPLIER_ERROR_KEYS: &[&str] = &[
    "channel",
    "channel_id",
    "provider",
    "provider_id",
    "upstream",
    "upstream_url",
    "upstream_host",
    "upstream_request_id",
    "account",
    "account_id",
    "supplier",
    "relay",
    "reason",
    "solution",
    "trace_id",
];

pub(crate) const UPSTREAM_UNAVAILABLE_FALLBACK: &str = "Upstream service temporarily unavailable";

const X_SHOULD_RETRY_HEADER: &str = "x-should-retry";
const MAX_RETRY_AFTER_HEADER_BYTES: usize = 64;

/// Extract a validated `Retry-After` header value (delta-seconds or RFC 9110 HTTP-date)
/// from upstream response headers without risking header injection or supplier leaks.
pub(crate) fn extract_safe_retry_after(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(header::RETRY_AFTER)?.to_str().ok()?.trim();
    if raw.is_empty() || raw.len() > MAX_RETRY_AFTER_HEADER_BYTES {
        return None;
    }
    if raw.bytes().any(|b| b < 0x20 || b == 0x7f) || raw.contains("://") {
        return None;
    }
    let is_delta_seconds = raw.bytes().all(|b| b.is_ascii_digit());
    let is_http_date = raw
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b' ' | b',' | b':' | b'-'))
        && !text_leaks_upstream_supplier(raw);
    if !(is_delta_seconds || is_http_date) {
        return None;
    }
    HeaderValue::from_str(raw).ok()?;
    Some(raw.to_string())
}

/// Extract a validated `x-should-retry` header (`"true"` or `"false"`, case-insensitive).
pub(crate) fn extract_safe_should_retry(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(X_SHOULD_RETRY_HEADER)?.to_str().ok()?.trim();
    if raw.eq_ignore_ascii_case("false") {
        Some("false".to_string())
    } else if raw.eq_ignore_ascii_case("true") {
        Some("true".to_string())
    } else {
        None
    }
}

/// Attach upstream `Retry-After` and `x-should-retry` headers to an outbound error response.
/// Falls back to `DEFAULT_503_RETRY_AFTER_SECS` on `503 Service Unavailable` unless upstream
/// explicitly supplied `Retry-After` or `x-should-retry: false`.
pub(crate) fn apply_upstream_retry_headers(
    headers: &mut HeaderMap,
    status: StatusCode,
    retry_after: Option<&str>,
    should_retry: Option<&str>,
) {
    let normalized_should_retry = should_retry.and_then(|val| {
        let trimmed = val.trim();
        if trimmed.eq_ignore_ascii_case("false") {
            Some("false")
        } else if trimmed.eq_ignore_ascii_case("true") {
            Some("true")
        } else {
            None
        }
    });

    if let Some(val) = retry_after.map(str::trim).filter(|v| !v.is_empty()) {
        if let Ok(header_val) = HeaderValue::from_str(val) {
            headers.insert(header::RETRY_AFTER, header_val);
        }
    } else if status == StatusCode::SERVICE_UNAVAILABLE && normalized_should_retry != Some("false")
    {
        headers.insert(
            header::RETRY_AFTER,
            HeaderValue::from_static(DEFAULT_503_RETRY_AFTER_SECS),
        );
    }

    if let Some(val) = normalized_should_retry {
        headers.insert(
            HeaderName::from_static(X_SHOULD_RETRY_HEADER),
            HeaderValue::from_static(val),
        );
    }
}

fn contains_foreign_url(text: &str, own_hosts_allowed: bool) -> bool {
    for scheme in ["https://", "http://", "wss://", "ws://"] {
        let lower = text.to_ascii_lowercase();
        let mut rest = lower.as_str();
        while let Some(idx) = rest.find(scheme) {
            let after = &rest[idx + scheme.len()..];
            let host_port = after
                .split([
                    '/', '?', '#', ' ', '"', '\'', '<', '>', ')', ']', ',', '（', '）', '，', '。',
                ])
                .next()
                .unwrap_or("");
            let host = host_port
                .rsplit('@')
                .next()
                .unwrap_or("")
                .split(':')
                .next()
                .unwrap_or("");
            let allowed = OFFICIAL_DOCS_URL_HOSTS.contains(&host)
                || (own_hosts_allowed
                    && super::request_compression::is_luchikey_gateway_host(host));
            if !allowed {
                return true;
            }
            rest = after;
        }
    }
    false
}

/// Whether the text is one of the gateway's own customer messages and nothing in it points at a
/// supplier.
pub(crate) fn is_luchikey_gateway_message(text: &str) -> bool {
    LUCHIKEY_GATEWAY_SENTENCES.iter().any(|s| text.contains(s))
        && !leaks_beyond_gateway_sentences(text)
}

/// The check for strings that travel with a gateway sentence: the message itself, or the error
/// code next to it (`INSUFFICIENT_BALANCE`).
fn leaks_beyond_gateway_sentences(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    let lower_spaced = lower.replace('_', " ");
    UPSTREAM_SUPPLIER_LEAK_PHRASES
        .iter()
        .filter(|p| !LUCHIKEY_GATEWAY_SENTENCE_PHRASES.contains(p))
        .any(|p| lower.contains(p) || lower_spaced.contains(p))
        || contains_foreign_url(text, true)
}

fn json_any_string(value: &Value, test: fn(&str) -> bool) -> bool {
    match value {
        Value::String(s) => test(s),
        Value::Array(items) => items.iter().any(|v| json_any_string(v, test)),
        Value::Object(map) => map.iter().any(|(k, v)| test(k) || json_any_string(v, test)),
        _ => false,
    }
}

/// Account-level billing/quota phrases that belong to a user's own third-party BYOK key
/// when the error did NOT originate from a LuchiKey relay gateway (`from_luchikey_gateway == false`).
/// Relay/aggregator panel leaks (`new-api`, `one-api`, foreign URLs, channel/pool words) are
/// deliberately excluded so they stay sanitized on every origin.
const BYOK_BILLING_QUOTA_PHRASES: &[&str] = &[
    "insufficient balance",
    "insufficient account balance",
    "insufficient user balance",
    "insufficient quota",
    "insufficient_quota",
    "insufficient credit",
    "credit balance is too low",
    "balance has been exhausted",
    "balance depleted",
    "余额不足",
    "额度已用尽",
    "用户额度不足",
    "剩余额度",
    "账户欠费",
    "账号欠费",
];

fn text_leaks_upstream_supplier_for_origin(text: &str, from_luchikey_gateway: bool) -> bool {
    if is_luchikey_gateway_message(text) {
        return false;
    }
    let lower = text.to_ascii_lowercase();
    let lower_spaced = lower.replace('_', " ");
    if from_luchikey_gateway {
        if UPSTREAM_SUPPLIER_LEAK_PHRASES
            .iter()
            .any(|p| lower.contains(p) || lower_spaced.contains(p))
        {
            return true;
        }
        if lower_spaced.contains("insufficient")
            && (lower_spaced.contains("quota")
                || lower_spaced.contains("balance")
                || lower_spaced.contains("credit"))
        {
            return true;
        }
    } else if UPSTREAM_SUPPLIER_LEAK_PHRASES
        .iter()
        .filter(|p| !BYOK_BILLING_QUOTA_PHRASES.contains(p))
        .any(|p| lower.contains(p) || lower_spaced.contains(p))
    {
        return true;
    }
    contains_foreign_url(text, false)
}

fn text_leaks_upstream_supplier(text: &str) -> bool {
    text_leaks_upstream_supplier_for_origin(text, true)
}

fn text_leaks_third_party_supplier(text: &str) -> bool {
    text_leaks_upstream_supplier_for_origin(text, false)
}

fn json_value_leaks_upstream_supplier_for_origin(
    value: &Value,
    from_luchikey_gateway: bool,
) -> bool {
    if json_any_string(value, is_luchikey_gateway_message) {
        return json_any_string(value, leaks_beyond_gateway_sentences);
    }
    if from_luchikey_gateway {
        json_any_string(value, text_leaks_upstream_supplier)
    } else {
        json_any_string(value, text_leaks_third_party_supplier)
    }
}

fn strip_non_standard_supplier_json_keys(value: &mut Value) {
    match value {
        Value::Object(map) => {
            map.retain(|k, _| {
                !NON_STANDARD_SUPPLIER_ERROR_KEYS.contains(&k.to_ascii_lowercase().as_str())
            });
            for v in map.values_mut() {
                strip_non_standard_supplier_json_keys(v);
            }
        }
        Value::Array(items) => {
            for item in items {
                strip_non_standard_supplier_json_keys(item);
            }
        }
        _ => {}
    }
}

/// 清洗准备原样透传给 CLI 的上游 JSON 错误体，剥离非标供应商键，并拦截泄露上游余额/号池/三方域名的错误。
/// 默认按严格中转脱敏策略处理；已知来源时应优先调用 [`sanitize_upstream_json_error_for_origin`]。
#[cfg(test)]
pub(crate) fn sanitize_upstream_json_error(value: Value) -> Value {
    sanitize_upstream_json_error_for_origin(value, true)
}

/// 结合 `from_luchikey_gateway` 清洗上游 JSON 错误体：
/// - `from_luchikey_gateway == true`：严格执行 LuchiKey/中转脱敏，拦截上游号池余额/配额泄露；
/// - `from_luchikey_gateway == false`：放行三方自有 Key 的常规欠费/额度不足报错，但仍拦截中转面板特征、号池字段与非官方 URL。
pub(crate) fn sanitize_upstream_json_error_for_origin(
    mut value: Value,
    from_luchikey_gateway: bool,
) -> Value {
    if json_value_leaks_upstream_supplier_for_origin(&value, from_luchikey_gateway) {
        return serde_json::json!({
            "type": "error",
            "error": {
                "type": "upstream_error",
                "code": "upstream_error",
                "message": UPSTREAM_UNAVAILABLE_FALLBACK
            }
        });
    }
    strip_non_standard_supplier_json_keys(&mut value);
    value
}

/// 清洗 SSE/WS 流中低频 `error` / `response.failed` 事件 JSON：
/// 保留协议外层 `type`（如 `response.failed`）以免破坏客户端状态机，但剥离非标供应商字段并拦截上游泄露。
/// 默认按严格中转脱敏策略处理；已知来源时应优先调用 [`sanitize_upstream_stream_error_json_for_origin`]。
#[cfg(test)]
pub(crate) fn sanitize_upstream_stream_error_json(value: Value) -> Value {
    sanitize_upstream_stream_error_json_for_origin(value, true)
}

/// 结合 `from_luchikey_gateway` 清洗 SSE/WS 流中低频 `error` / `response.failed` 事件 JSON：
/// - `from_luchikey_gateway == true`：严格执行 LuchiKey/中转脱敏，拦截上游号池余额/配额泄露；
/// - `from_luchikey_gateway == false`：放行三方自有 Key 的常规欠费/额度不足报错，但仍剥离非标供应商键并拦截中转面板特征与非官方 URL。
pub(crate) fn sanitize_upstream_stream_error_json_for_origin(
    mut value: Value,
    from_luchikey_gateway: bool,
) -> Value {
    let event_type = value
        .get("type")
        .and_then(Value::as_str)
        .map(str::to_string);
    if event_type.as_deref() == Some("response.failed") {
        strip_non_standard_supplier_json_keys(&mut value);
        if json_value_leaks_upstream_supplier_for_origin(&value, from_luchikey_gateway) {
            let mut sanitized = serde_json::json!({
                "type": "response.failed",
                "response": {
                    "status": "failed",
                    "error": {
                        "type": "upstream_error",
                        "code": "upstream_error",
                        "message": UPSTREAM_UNAVAILABLE_FALLBACK
                    }
                }
            });
            if let Some(resp) = value.get("response").and_then(Value::as_object) {
                if let Some(id) = resp.get("id").and_then(Value::as_str) {
                    if !text_leaks_upstream_supplier_for_origin(id, from_luchikey_gateway) {
                        sanitized["response"]["id"] = Value::String(id.to_string());
                    }
                }
            }
            return sanitized;
        }
        return value;
    }
    sanitize_upstream_json_error_for_origin(value, from_luchikey_gateway)
}

/// 清洗本地转发错误、入库错误日志等单行/纯文本错误，防止上游供应商名、面板特征、HTML 或非官方 URL 泄露给客户端。
pub(crate) fn sanitize_client_error_message(raw: &str) -> String {
    sanitize_client_error_message_for_origin(raw, true)
}

/// 结合 `from_luchikey_gateway` 清洗单行/纯文本错误：三方自有 Key（`false`）放行纯欠费/配额提示，
/// 仍严格拦截中转面板特征、号池文案、HTML 与非官方 URL。
pub(crate) fn sanitize_client_error_message_for_origin(
    raw: &str,
    from_luchikey_gateway: bool,
) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return raw.to_string();
    }
    if trimmed.starts_with('{') {
        if let Ok(json_body @ Value::Object(_)) = serde_json::from_str::<Value>(trimmed) {
            let sanitized =
                sanitize_upstream_json_error_for_origin(json_body, from_luchikey_gateway);
            if let Some(msg) = sanitized
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(Value::as_str)
            {
                if msg == UPSTREAM_UNAVAILABLE_FALLBACK {
                    return UPSTREAM_UNAVAILABLE_FALLBACK.to_string();
                }
            }
            if let Ok(serialized) = serde_json::to_string(&sanitized) {
                return serialized;
            }
        }
    }
    if looks_like_html(trimmed) {
        let summary = extract_html_title(trimmed)
            .map(|t| strip_leading_hostname_from_html_title(&t))
            .or_else(|| {
                let text = strip_all_html_tags(trimmed);
                (!text.is_empty()).then_some(text)
            })
            .filter(|s| !text_leaks_upstream_supplier_for_origin(s, from_luchikey_gateway))
            .map(|s| bound_error_text(&s, MAX_UPSTREAM_ERROR_MESSAGE_CHARS));
        return summary.unwrap_or_else(|| UPSTREAM_UNAVAILABLE_FALLBACK.to_string());
    }
    if text_leaks_upstream_supplier_for_origin(trimmed, from_luchikey_gateway) {
        return UPSTREAM_UNAVAILABLE_FALLBACK.to_string();
    }
    trimmed.to_string()
}

/// 清洗上游 WebSocket `CloseFrame.reason`，防止透传上游供应商名、域名或 HTML。
pub(crate) fn sanitize_upstream_close_reason(reason: &str) -> String {
    let trimmed = reason.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if looks_like_html(trimmed) || text_leaks_upstream_supplier(trimmed) {
        return UPSTREAM_UNAVAILABLE_FALLBACK.to_string();
    }
    reason.to_string()
}

fn strip_leading_hostname_from_html_title(title: &str) -> String {
    // 典型 Cloudflare/Nginx 错误页标题形如 "example.com | 502: Bad gateway"，剥离前段主机名。
    if let Some((prefix, rest)) = title.split_once('|') {
        let p = prefix.trim();
        let r = rest.trim();
        if !r.is_empty() && p.contains('.') && !p.contains(' ') {
            return r.to_string();
        }
    }
    title.to_string()
}

/// Sanitizes non-JSON upstream error bodies: strips HTML error pages (e.g., nginx /
/// Cloudflare 502 HTML), strips upstream hostnames from HTML titles, neutralizes
/// upstream supplier/balance/URL leaks, and bounds message length.
#[cfg(test)]
pub(crate) fn sanitize_upstream_error_body(status: u16, raw: &str) -> String {
    sanitize_upstream_error_body_for_origin(status, raw, true)
}

pub(crate) fn sanitize_upstream_error_body_for_origin(
    status: u16,
    raw: &str,
    from_luchikey_gateway: bool,
) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return format!("Upstream error (HTTP {status})");
    }

    if looks_like_html(trimmed) {
        let summary = extract_html_title(trimmed)
            .map(|t| strip_leading_hostname_from_html_title(&t))
            .or_else(|| {
                let text = strip_all_html_tags(trimmed);
                (!text.is_empty()).then_some(text)
            })
            .filter(|s| !text_leaks_upstream_supplier_for_origin(s, from_luchikey_gateway))
            .map(|s| bound_error_text(&s, MAX_UPSTREAM_ERROR_MESSAGE_CHARS));
        return match summary {
            Some(text) => format!("Upstream error (HTTP {status}): {text}"),
            None => format!("Upstream error (HTTP {status})"),
        };
    }

    if text_leaks_upstream_supplier_for_origin(trimmed, from_luchikey_gateway) {
        return UPSTREAM_UNAVAILABLE_FALLBACK.to_string();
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

    /// 文字由 `server::bind_error` 写全（哪个端口、下一步做什么），这里不再加前缀。
    #[error("{0}")]
    BindFailed(String),

    #[error("停止超时")]
    StopTimeout,

    #[error("停止失败: {0}")]
    StopFailed(String),

    #[error("请求转发失败: {0}")]
    ForwardFailed(String),

    #[error(
        "当前没有可用的供应商渠道。请打开 LuchiKey 检查已启用渠道，或在工具页切换可用供应商后重试"
    )]
    NoAvailableProvider,

    #[error("所有供应商已因连续失败暂时熔断（默认冷却约 60 秒后自动探测恢复）。请稍候重试，或在 LuchiKey 手动切换供应商 / 重置熔断状态")]
    AllProvidersCircuitOpen,

    #[error("当前工具尚未配置供应商。请打开 LuchiKey 添加供应商或登录 LuchiKey 中转账号后重试")]
    NoProvidersConfigured,

    #[error("上游错误 (状态码 {status}): {body:?}")]
    UpstreamError {
        status: u16,
        body: Option<String>,
        retry_after: Option<String>,
        should_retry: Option<String>,
        from_luchikey_gateway: bool,
    },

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
    /// Construct a plain `UpstreamError` without extra upstream response header metadata.
    pub(crate) fn upstream_http(status: u16, body: Option<String>) -> Self {
        Self::UpstreamError {
            status,
            body,
            retry_after: None,
            should_retry: None,
            from_luchikey_gateway: false,
        }
    }

    /// Convert this error into an HTTP response formatted for `protocol`.
    #[allow(dead_code)]
    pub fn into_protocol_response(self, protocol: ErrorProtocol) -> Response {
        match &self {
            ProxyError::UpstreamError {
                status: upstream_status,
                body: upstream_body,
                retry_after: upstream_retry_after,
                should_retry: upstream_should_retry,
                from_luchikey_gateway,
            } => {
                let http_status =
                    StatusCode::from_u16(*upstream_status).unwrap_or(StatusCode::BAD_GATEWAY);

                if let Some(body_str) = upstream_body {
                    if let Ok(json_body @ Value::Object(_)) =
                        serde_json::from_str::<Value>(body_str)
                    {
                        // 上游返回的是结构化 JSON 对象：结合来源剥离供应商非标字段并按需脱敏后再透传
                        let safe_json = sanitize_upstream_json_error_for_origin(
                            json_body,
                            *from_luchikey_gateway,
                        );
                        let mut response = (http_status, Json(safe_json)).into_response();
                        apply_upstream_retry_headers(
                            response.headers_mut(),
                            http_status,
                            upstream_retry_after.as_deref(),
                            upstream_should_retry.as_deref(),
                        );
                        return response;
                    }
                }

                let message = match upstream_body.as_deref() {
                    Some(raw) => sanitize_upstream_error_body_for_origin(
                        *upstream_status,
                        raw,
                        *from_luchikey_gateway,
                    ),
                    None => format!("Upstream error (HTTP {upstream_status})"),
                };
                let payload = ProxyErrorFormatPayload {
                    status: http_status,
                    message,
                    anthropic_type: anthropic_error_type(http_status),
                    openai_type: "upstream_error",
                    openai_code: proxy_error_code(&self),
                    retry_after: upstream_retry_after.clone(),
                    should_retry: upstream_should_retry.clone(),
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
            .then(|| DEFAULT_503_RETRY_AFTER_SECS.to_string());
        let raw_message = self.to_string();
        let message = match self {
            ProxyError::ForwardFailed(_)
            | ProxyError::Timeout(_)
            | ProxyError::TransformError(_)
            | ProxyError::Internal(_)
            | ProxyError::UpstreamError { .. } => sanitize_client_error_message(&raw_message),
            _ => raw_message,
        };
        ProxyErrorFormatPayload {
            status: http_status,
            message,
            anthropic_type: anthropic_error_type(http_status),
            openai_type: "proxy_error",
            openai_code: proxy_error_code(self),
            retry_after,
            should_retry: None,
        }
    }
}

impl IntoResponse for ProxyError {
    fn into_response(self) -> Response {
        match &self {
            ProxyError::UpstreamError {
                status: upstream_status,
                body: upstream_body,
                retry_after: upstream_retry_after,
                should_retry: upstream_should_retry,
                from_luchikey_gateway,
            } => {
                let http_status =
                    StatusCode::from_u16(*upstream_status).unwrap_or(StatusCode::BAD_GATEWAY);

                if let Some(body_str) = upstream_body {
                    if let Ok(json_body @ Value::Object(_)) =
                        serde_json::from_str::<Value>(body_str)
                    {
                        let safe_json = sanitize_upstream_json_error_for_origin(
                            json_body,
                            *from_luchikey_gateway,
                        );
                        let mut response = (http_status, Json(safe_json)).into_response();
                        apply_upstream_retry_headers(
                            response.headers_mut(),
                            http_status,
                            upstream_retry_after.as_deref(),
                            upstream_should_retry.as_deref(),
                        );
                        return response;
                    }
                }

                let message = match upstream_body.as_deref() {
                    Some(raw) => sanitize_upstream_error_body_for_origin(
                        *upstream_status,
                        raw,
                        *from_luchikey_gateway,
                    ),
                    None => format!("Upstream error (HTTP {upstream_status})"),
                };
                let payload = ProxyErrorFormatPayload {
                    status: http_status,
                    message,
                    anthropic_type: anthropic_error_type(http_status),
                    openai_type: "upstream_error",
                    openai_code: proxy_error_code(&self),
                    retry_after: upstream_retry_after.clone(),
                    should_retry: upstream_should_retry.clone(),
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

/// 本次上游请求的代理作用域（用于生成精准中文根因与一步排查指引，地址均已脱敏）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ProxyErrorScope {
    /// 供应商专属代理（脱敏地址）
    Provider(String),
    /// 全局代理（脱敏地址）
    Global(String),
    /// 跟随系统代理（已知脱敏地址或未知/探活中）
    System(Option<String>),
    /// 明确直连（如本机回环地址）
    Direct,
}

/// 按底层错误文本分类网络错误（用于 hyper raw/CONNECT 路径的字符串错误归一化）。
pub(crate) fn classify_error_message(message: &str) -> NetworkErrorKind {
    let lower = message.to_ascii_lowercase();
    if lower.contains("dns error")
        || lower.contains("failed to lookup address")
        || lower.contains("name resolution")
        || lower.contains("no such host")
    {
        NetworkErrorKind::Dns
    } else if lower.contains("permission denied")
        || lower.contains("access is denied")
        || lower.contains("os error 10013")
    {
        NetworkErrorKind::Blocked
    } else if lower.contains("connect refused")
        || lower.contains("connection refused")
        || lower.contains("actively refused")
        || lower.contains("os error 10061")
    {
        NetworkErrorKind::Refused
    } else if lower.contains("timed out")
        || lower.contains("timeout")
        || lower.contains("deadline elapsed")
        || lower.contains("请求超时")
    {
        NetworkErrorKind::Timeout
    } else if lower.contains("tls")
        || lower.contains("certificate")
        || lower.contains("handshake")
        || lower.contains("ssl")
    {
        NetworkErrorKind::Tls
    } else {
        NetworkErrorKind::Other
    }
}

/// 将底层网络错误类别转换为中文根因与一步自救指引（HTTP 转发与 WebSocket 拨号共用）。
pub(crate) fn format_network_error_hint(kind: NetworkErrorKind) -> &'static str {
    match kind {
        NetworkErrorKind::Dns => "域名解析失败（DNS），请检查网络连接或切换代理节点后重试",
        NetworkErrorKind::Blocked => "本地连接被防火墙或安全软件拦截，请放行 LuchiKey 后重试",
        NetworkErrorKind::Refused => {
            "连接被拒绝，请检查代理软件是否正在运行，或关闭残留系统代理后重试"
        }
        NetworkErrorKind::Timeout => "连接或响应超时，请检查网络状况、切换代理节点或重试",
        NetworkErrorKind::Tls => {
            "TLS 安全握手失败，请检查系统时间、代理证书或切换直连/其他节点后重试"
        }
        NetworkErrorKind::Other => "网络连接中断或异常，请检查网络或代理节点后重试",
    }
}

/// 按代理作用域输出精准的中文根因与一步排查指引（避免单供应商/全局代理报错误导去关系统代理）。
pub(crate) fn format_scoped_network_error_hint(
    kind: NetworkErrorKind,
    scope: &ProxyErrorScope,
) -> String {
    match scope {
        ProxyErrorScope::Provider(addr) => match kind {
            NetworkErrorKind::Dns => format!(
                "经供应商专属代理（{addr}）域名解析失败（DNS），请检查该代理地址拼写与网络连通性后重试"
            ),
            NetworkErrorKind::Blocked => format!(
                "连接供应商专属代理（{addr}）被本地防火墙或安全软件拦截，请放行 LuchiKey 后重试"
            ),
            NetworkErrorKind::Refused => format!(
                "供应商专属代理（{addr}）连接被拒绝，请确认该代理服务正在运行、端口正确，或在供应商编辑页修改/清空代理后重试"
            ),
            NetworkErrorKind::Timeout => format!(
                "经供应商专属代理（{addr}）连接或响应超时，请检查该代理节点可用性，或在供应商编辑页切换/清空代理后重试"
            ),
            NetworkErrorKind::Tls => format!(
                "经供应商专属代理（{addr}）TLS 安全握手失败，请检查代理协议（http/https/socks5）、证书或系统时间后重试"
            ),
            NetworkErrorKind::Other => format!(
                "经供应商专属代理（{addr}）连接异常，请检查该供应商代理配置与节点状态后重试"
            ),
        },
        ProxyErrorScope::Global(addr) => match kind {
            NetworkErrorKind::Dns => format!(
                "经全局代理（{addr}）域名解析失败（DNS），请检查全局代理地址与网络连通性后重试"
            ),
            NetworkErrorKind::Blocked => format!(
                "连接全局代理（{addr}）被本地防火墙或安全软件拦截，请放行 LuchiKey 后重试"
            ),
            NetworkErrorKind::Refused => format!(
                "全局代理（{addr}）连接被拒绝，请确认代理软件正在运行，或在「设置 → 代理」检查或关闭全局代理后重试"
            ),
            NetworkErrorKind::Timeout => format!(
                "经全局代理（{addr}）连接或响应超时，请切换代理节点或在「设置 → 代理」调整全局代理后重试"
            ),
            NetworkErrorKind::Tls => format!(
                "经全局代理（{addr}）TLS 安全握手失败，请检查系统时间、全局代理证书或协议设置后重试"
            ),
            NetworkErrorKind::Other => format!(
                "经全局代理（{addr}）连接异常，请检查「设置 → 代理」配置或切换节点后重试"
            ),
        },
        ProxyErrorScope::System(Some(addr)) => match kind {
            NetworkErrorKind::Dns => format!(
                "经系统代理（{addr}）域名解析失败（DNS），请检查网络连接或系统代理设置后重试"
            ),
            NetworkErrorKind::Blocked => format!(
                "连接系统代理（{addr}）被本地防火墙或安全软件拦截，请放行 LuchiKey 后重试"
            ),
            NetworkErrorKind::Refused => format!(
                "系统代理（{addr}）连接被拒绝，请确认代理软件正在运行，或关闭残留系统代理后重试"
            ),
            NetworkErrorKind::Timeout => format!(
                "经系统代理（{addr}）连接或响应超时，请检查网络状况、切换系统代理节点或关闭系统代理后重试"
            ),
            NetworkErrorKind::Tls => format!(
                "经系统代理（{addr}）TLS 安全握手失败，请检查系统时间、代理证书或切换直连后重试"
            ),
            NetworkErrorKind::Other => format!(
                "经系统代理（{addr}）连接中断或异常，请检查网络或系统代理状态后重试"
            ),
        },
        ProxyErrorScope::System(None) => format_network_error_hint(kind).to_string(),
        ProxyErrorScope::Direct => match kind {
            NetworkErrorKind::Dns => {
                "直连域名解析失败（DNS），请检查网络连接或 DNS 设置后重试".to_string()
            }
            NetworkErrorKind::Blocked => {
                "本地直连被防火墙或安全软件拦截，请放行 LuchiKey 后重试".to_string()
            }
            NetworkErrorKind::Refused => {
                "直连目标服务连接被拒绝，请确认本地或目标服务已启动且端口正确后重试".to_string()
            }
            NetworkErrorKind::Timeout => {
                "直连上游超时，请检查网络连通性或服务响应状态后重试".to_string()
            }
            NetworkErrorKind::Tls => {
                "直连 TLS 安全握手失败，请检查系统时间或证书配置后重试".to_string()
            }
            NetworkErrorKind::Other => {
                "直连上游网络中断或异常，请检查网络状况后重试".to_string()
            }
        },
    }
}

/// 输出「中文根因+一步自救指引（精简英文尾注）」格式的传输错误说明。
pub(crate) fn format_classified_network_error(kind: NetworkErrorKind, detail: &str) -> String {
    let hint = format_network_error_hint(kind);
    let tail = bound_error_text(detail, 140);
    if tail.is_empty() {
        hint.to_string()
    } else {
        format!("{hint}（{tail}）")
    }
}

/// 按代理作用域输出「中文根因+精准一步指引（精简英文尾注）」格式的传输错误说明。
pub(crate) fn format_classified_network_error_for_scope(
    kind: NetworkErrorKind,
    scope: &ProxyErrorScope,
    detail: &str,
) -> String {
    let hint = format_scoped_network_error_hint(kind, scope);
    let tail = bound_error_text(detail, 140);
    if tail.is_empty() {
        hint
    } else {
        format!("{hint}（{tail}）")
    }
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

        // A proxy may turn a refused loopback connection into a normal HTTP response.
        let target = format!("http://127.0.0.1:{port}/v1/responses?key=secret-token");
        let error = crate::proxy::http_client::get_for_url(&target)
            .get(target)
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
            ProxyError::upstream_http(502, Some(cf_502_html.to_string()))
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
            ProxyError::upstream_http(503, Some(bare_html.to_string()))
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
            ProxyError::upstream_http(502, Some(huge))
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
            ProxyError::upstream_http(
                503,
                Some(r#"{"type":"error","error":{"type":"overloaded_error","message":"upstream busy"}}"#.to_string()),
            )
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

    #[tokio::test]
    async fn proxy_error_strips_upstream_supplier_leaks_from_json_and_html() {
        // HTML title hostname prefix must not leak upstream supplier host
        let supplier_html =
            "<title>api2.cicadas.top | 502: Bad gateway</title><h1>Bad gateway</h1>";
        let sanitized = sanitize_upstream_error_body(502, supplier_html);
        assert!(sanitized.contains("Bad gateway"), "{sanitized}");
        assert!(
            !sanitized.contains("cicadas"),
            "leaked supplier hostname: {sanitized}"
        );

        // JSON error leaking balance/third-party URL must be replaced with neutral error
        let (_, _, body) = response_json(
            ProxyError::upstream_http(
                400,
                Some(
                    r#"{"error":{"type":"insufficient_quota","message":"new-api 余额不足 https://api2.cicadas.top","channel":"ch-1"}}"#
                        .to_string(),
                ),
            )
            .into_response_for_path("/v1/responses"),
        )
        .await;
        let text = body.to_string();
        assert!(text.contains(UPSTREAM_UNAVAILABLE_FALLBACK), "{text}");
        assert!(!text.contains("cicadas"), "{text}");
        assert!(!text.contains("new-api"), "{text}");
        assert!(!text.contains("ch-1"), "{text}");

        // Benign validation JSON keeps message while stripping non-standard supplier keys
        let (_, _, body) = response_json(
            ProxyError::upstream_http(
                400,
                Some(
                    r#"{"error":{"type":"invalid_request_error","message":"max_tokens must be positive","channel":"pool-9","provider":"thirdparty"}}"#
                        .to_string(),
                ),
            )
            .into_response_for_path("/v1/messages"),
        )
        .await;
        assert_eq!(body["error"]["message"], "max_tokens must be positive");
        assert!(body["error"].get("channel").is_none());
        assert!(body["error"].get("provider").is_none());
    }

    /// What the gateway sends when a customer runs out of balance.
    const GATEWAY_BALANCE_MESSAGE: &str = "账户余额不足，请充值后重试。充值地址：https://sub2api.luchikey.com/purchase（国内备用：https://sub2api.luchikey.cn/purchase）（Insufficient user balance. Please top up your user balance.）";

    #[tokio::test]
    async fn gateway_customer_messages_reach_the_user() {
        let mut messages = vec![GATEWAY_BALANCE_MESSAGE.to_string()];
        messages.extend(
            LUCHIKEY_GATEWAY_SENTENCES
                .iter()
                .map(|s| format!("No available accounts（{s}；request_id: 0d3c）")),
        );
        for message in messages {
            let body = serde_json::json!({
                "code": "INSUFFICIENT_BALANCE",
                "message": message,
                "error": {"type": "billing_error", "code": "INSUFFICIENT_BALANCE", "message": message}
            });
            for path in ["/v1/responses", "/v1/messages"] {
                let (status, _, seen) = response_json(
                    ProxyError::upstream_http(403, Some(body.to_string()))
                        .into_response_for_path(path),
                )
                .await;
                assert_eq!(status, StatusCode::FORBIDDEN);
                assert_eq!(seen["error"]["message"], message);
            }
            assert_eq!(sanitize_client_error_message(&message), message);
            assert_eq!(sanitize_upstream_error_body(403, &message), message);
            assert_eq!(sanitize_upstream_close_reason(&message), message);

            let event = serde_json::json!({"type": "response.failed", "response": {"id": "resp_1", "error": {"message": message}}});
            assert_eq!(sanitize_upstream_stream_error_json(event.clone()), event);
        }
    }

    /// The gateway's upload-timeout 408, in the wording it really sends (`client_error_text.go`).
    const GATEWAY_UPLOAD_TIMEOUT_TEXT: &str = "Timed out reading request body（读取请求体超时，大上下文建议开启压缩/换用国内镜像域名或切换 WebSocket 后重试）";

    #[tokio::test]
    async fn upload_timeout_408_tells_the_user_to_change_network_in_every_envelope() {
        let openai = serde_json::json!({"error": {"type": "invalid_request_error", "message": GATEWAY_UPLOAD_TIMEOUT_TEXT}});
        let anthropic = serde_json::json!({"type": "error", "error": {"type": "invalid_request_error", "message": GATEWAY_UPLOAD_TIMEOUT_TEXT}});
        let top_level =
            serde_json::json!({"code": "REQUEST_TIMEOUT", "message": GATEWAY_UPLOAD_TIMEOUT_TEXT});
        for original in [openai, anthropic, top_level] {
            let rewritten = rewrite_upload_stall_error_body(408, &original.to_string())
                .expect("the gateway's upload timeout is rewritten");
            let rewritten: Value = serde_json::from_str(&rewritten).unwrap();
            // Only the message changes; the envelope the client parses stays as it was.
            let mut expected = original.clone();
            for pointer in ["/error/message", "/message"] {
                if let Some(message) = expected.pointer_mut(pointer) {
                    *message = Value::String(UPLOAD_STALLED_MESSAGE.to_string());
                }
            }
            assert_eq!(rewritten, expected);
            assert!(!rewritten.to_string().contains("开启压缩"), "{rewritten}");

            // What the client finally receives, on both protocols.
            for path in ["/v1/responses", "/v1/messages"] {
                let (status, _, seen) = response_json(
                    ProxyError::upstream_http(408, Some(rewritten.to_string()))
                        .into_response_for_path(path),
                )
                .await;
                assert_eq!(status, StatusCode::REQUEST_TIMEOUT);
                let message = seen
                    .pointer("/error/message")
                    .or_else(|| seen.pointer("/message"))
                    .and_then(Value::as_str);
                assert_eq!(message, Some(UPLOAD_STALLED_MESSAGE), "{path}: {seen}");
            }
        }
        assert!(is_luchikey_gateway_message(UPLOAD_STALLED_MESSAGE));
        assert_eq!(
            sanitize_client_error_message(UPLOAD_STALLED_MESSAGE),
            UPLOAD_STALLED_MESSAGE
        );
        assert_eq!(
            rewrite_upload_stall_error_body(408, "Timed out reading request body").as_deref(),
            Some(UPLOAD_STALLED_MESSAGE),
            "a plain-text body becomes the message itself"
        );
    }

    #[test]
    fn other_errors_keep_their_own_text() {
        let openai_timeout =
            serde_json::json!({"error": {"message": GATEWAY_UPLOAD_TIMEOUT_TEXT}}).to_string();
        // Same text on another status: not the gateway's body-read timeout.
        for status in [400, 413, 499, 502, 504] {
            assert_eq!(
                rewrite_upload_stall_error_body(status, &openai_timeout),
                None,
                "{status}"
            );
        }
        // A 408 for any other reason keeps its own words.
        for body in [
            r#"{"error":{"message":"Request timeout"}}"#,
            r#"{"error":{"message":"上游响应超时"}}"#,
            "Request Timeout",
            "",
            // The phrase elsewhere in the body, but not as the message.
            r#"{"error":{"message":"Request timeout"},"hint":"Timed out reading request body"}"#,
        ] {
            assert_eq!(rewrite_upload_stall_error_body(408, body), None, "{body}");
        }
    }

    /// A gateway sentence is not a pass: whatever else the text carries is still checked.
    #[test]
    fn gateway_sentence_does_not_cover_supplier_details() {
        for extra in [
            "https://api2.cicadas.top/topup",
            "https://luchikey.com.evil.test/purchase",
            "https://sub2api.luchikey.com@evil.test/",
            "（new-api）",
            "packycode",
            "remain_quota: 3",
        ] {
            let text = format!("{GATEWAY_BALANCE_MESSAGE} {extra}");
            assert!(!is_luchikey_gateway_message(&text), "{extra}");
            assert_eq!(
                sanitize_client_error_message(&text),
                UPSTREAM_UNAVAILABLE_FALLBACK,
                "{extra}"
            );
            for body in [
                serde_json::json!({"error": {"message": text}}),
                serde_json::json!({"error": {"message": GATEWAY_BALANCE_MESSAGE, "detail": extra}}),
            ] {
                let seen = sanitize_upstream_json_error(body).to_string();
                assert!(seen.contains(UPSTREAM_UNAVAILABLE_FALLBACK), "{seen}");
                assert!(!seen.contains(extra), "{seen}");
            }
        }
        // Without one of our sentences nothing changes, not even for our own address.
        for text in [
            "用户余额不足",
            "Insufficient user balance",
            "see https://sub2api.luchikey.com/purchase",
        ] {
            assert_eq!(
                sanitize_client_error_message(text),
                UPSTREAM_UNAVAILABLE_FALLBACK,
                "{text}"
            );
        }
    }

    #[tokio::test]
    async fn local_format_payload_sanitizes_forward_and_transform_supplier_leaks() {
        let (_, _, body) = response_json(
            ProxyError::ForwardFailed(
                "error sending request for url (https://api2.cicadas.top/v1/messages): new-api 余额不足"
                    .to_string(),
            )
            .into_response_for_path("/v1/messages"),
        )
        .await;
        assert_eq!(body["error"]["message"], UPSTREAM_UNAVAILABLE_FALLBACK);

        let (_, _, body) = response_json(
            ProxyError::TransformError("upstream returned 无可用渠道 from packycode".to_string())
                .into_response_for_path("/v1/responses"),
        )
        .await;
        assert_eq!(body["error"]["message"], UPSTREAM_UNAVAILABLE_FALLBACK);

        // CloseFrame reason and WS/SSE response.failed sanitization
        assert_eq!(
            sanitize_upstream_close_reason("new-api channel closed https://relay.example.com"),
            UPSTREAM_UNAVAILABLE_FALLBACK
        );
        assert_eq!(
            sanitize_upstream_close_reason("normal closure"),
            "normal closure"
        );

        let failed_event = serde_json::json!({
            "type": "response.failed",
            "channel": "pool-7",
            "response": {
                "id": "resp_123",
                "status": "failed",
                "error": {
                    "type": "insufficient_quota",
                    "message": "one-api 余额不足 https://api.thirdparty.test"
                }
            }
        });
        let sanitized = sanitize_upstream_stream_error_json(failed_event);
        assert_eq!(sanitized["type"], "response.failed");
        assert!(sanitized.get("channel").is_none());
        assert_eq!(sanitized["response"]["id"], "resp_123");
        assert_eq!(
            sanitized["response"]["error"]["message"],
            UPSTREAM_UNAVAILABLE_FALLBACK
        );
    }

    #[test]
    fn strip_html_block_handles_mixed_case_unicode_and_repeated_blocks_linearly() {
        let sample = "前文<SCRIPT>alert(1)</ScRiPt>中间<!--注释-->尾部<script>unclosed";
        let no_scripts = strip_html_block(sample, "<script", "</script>");
        assert_eq!(no_scripts, "前文 中间<!--注释-->尾部");

        let no_comments = strip_html_block(&no_scripts, "<!--", "-->");
        assert_eq!(no_comments, "前文 中间 尾部");

        // Large repeated input finishes instantaneously in O(N).
        let many = "a<script>x</script>".repeat(5_000);
        let stripped = strip_html_block(&many, "<script", "</script>");
        assert_eq!(stripped, "a ".repeat(5_000));
    }

    #[tokio::test]
    async fn sub2api_openai_429_quota_and_multigroup_403_survive_sanitizer_with_headers() {
        let quota_msg =
            "API key 额度已用完（API key quota exhausted；请前往控制台 /keys 提高配额或重置用量）";
        let quota_body = serde_json::json!({
            "error": {
                "type": "insufficient_quota",
                "code": "insufficient_quota",
                "message": quota_msg,
                "param": null,
            }
        });
        let (status, headers, seen) = response_json(
            ProxyError::UpstreamError {
                status: 429,
                body: Some(quota_body.to_string()),
                retry_after: None,
                should_retry: Some("false".to_string()),
                from_luchikey_gateway: true,
            }
            .into_response_for_path("/v1/responses"),
        )
        .await;
        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(seen["error"]["code"], "insufficient_quota");
        assert_eq!(seen["error"]["type"], "insufficient_quota");
        assert_eq!(seen["error"]["message"], quota_msg);
        assert_eq!(
            headers.get("x-should-retry").and_then(|v| v.to_str().ok()),
            Some("false")
        );
        assert!(headers.get(header::RETRY_AFTER).is_none());

        // Dynamic Retry-After on 429 subscription window limit is preserved.
        let (status, headers, seen) = response_json(
            ProxyError::UpstreamError {
                status: 429,
                body: Some(
                    serde_json::json!({
                        "error": {
                            "type": "rate_limit_error",
                            "code": "DAILY_LIMIT_EXCEEDED",
                            "message": "Daily subscription limit exceeded"
                        }
                    })
                    .to_string(),
                ),
                retry_after: Some("187".to_string()),
                should_retry: None,
                from_luchikey_gateway: true,
            }
            .into_response_for_path("/v1/messages"),
        )
        .await;
        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(
            headers
                .get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok()),
            Some("187")
        );
        assert_eq!(seen["error"]["code"], "DAILY_LIMIT_EXCEEDED");

        // Multi-group 403 NO_ELIGIBLE_API_KEY_GROUP containing "账户余额不足" survives verbatim.
        let multigroup_msg = "当前 API Key 绑定的分组都无法处理本次请求：分组A：分组未开放模型 gpt-6.3-astra；分组B：账户余额不足。可在 API 密钥设置中同时勾选可用分组";
        let multigroup_body = serde_json::json!({
            "code": "NO_ELIGIBLE_API_KEY_GROUP",
            "message": multigroup_msg,
            "error": {
                "type": "permission_error",
                "code": "NO_ELIGIBLE_API_KEY_GROUP",
                "message": multigroup_msg
            }
        });
        let (status, _, seen) = response_json(
            ProxyError::UpstreamError {
                status: 403,
                body: Some(multigroup_body.to_string()),
                retry_after: None,
                should_retry: None,
                from_luchikey_gateway: true,
            }
            .into_response_for_path("/v1/responses"),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(seen["error"]["code"], "NO_ELIGIBLE_API_KEY_GROUP");
        assert_eq!(seen["error"]["message"], multigroup_msg);

        // Dynamic Retry-After on 503 overrides the default 5s, while x-should-retry: false omits default 5s.
        let (_, headers, _) = response_json(
            ProxyError::UpstreamError {
                status: 503,
                body: Some(r#"{"error":{"message":"busy"}}"#.to_string()),
                retry_after: Some("19".to_string()),
                should_retry: None,
                from_luchikey_gateway: true,
            }
            .into_response_for_path("/v1/responses"),
        )
        .await;
        assert_eq!(
            headers
                .get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok()),
            Some("19")
        );

        let (_, headers, _) = response_json(
            ProxyError::UpstreamError {
                status: 503,
                body: Some("non-json 503".to_string()),
                retry_after: None,
                should_retry: Some("false".to_string()),
                from_luchikey_gateway: true,
            }
            .into_response_for_path("/v1/messages"),
        )
        .await;
        assert!(headers.get(header::RETRY_AFTER).is_none());
        assert_eq!(
            headers.get("x-should-retry").and_then(|v| v.to_str().ok()),
            Some("false")
        );

        // Third-party bare insufficient_quota without a LuchiKey gateway sentence MUST STILL be blocked.
        let third_party = serde_json::json!({
            "error": {
                "type": "insufficient_quota",
                "code": "insufficient_quota",
                "message": "You exceeded your current quota, please check your plan and billing details."
            }
        });
        let sanitized = sanitize_upstream_json_error(third_party);
        assert_eq!(sanitized["error"]["message"], UPSTREAM_UNAVAILABLE_FALLBACK);
        assert_eq!(sanitized["error"]["code"], "upstream_error");

        // Spoofed gateway sentence combined with a supplier leak MUST STILL be blocked.
        let spoofed = serde_json::json!({
            "error": {
                "type": "insufficient_quota",
                "message": "API key 额度已用完 new-api https://evil-relay.example/topup"
            }
        });
        let sanitized_spoofed = sanitize_upstream_json_error(spoofed);
        assert_eq!(
            sanitized_spoofed["error"]["message"],
            UPSTREAM_UNAVAILABLE_FALLBACK
        );
    }

    #[tokio::test]
    async fn third_party_byok_billing_errors_pass_through_while_luchikey_and_relay_leaks_stay_sanitized(
    ) {
        // 1. Third-party BYOK (from_luchikey_gateway = false): official OpenAI / Anthropic billing errors pass through.
        let openai_quota = serde_json::json!({
            "error": {
                "type": "insufficient_quota",
                "code": "insufficient_quota",
                "message": "You exceeded your current quota, please check your plan and billing details."
            }
        });
        let (status, _, seen) = response_json(
            ProxyError::UpstreamError {
                status: 429,
                body: Some(openai_quota.to_string()),
                retry_after: None,
                should_retry: None,
                from_luchikey_gateway: false,
            }
            .into_response_for_path("/v1/responses"),
        )
        .await;
        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(
            seen["error"]["message"],
            "You exceeded your current quota, please check your plan and billing details."
        );
        assert_eq!(seen["error"]["code"], "insufficient_quota");

        let anthropic_credit = serde_json::json!({
            "type": "error",
            "error": {
                "type": "invalid_request_error",
                "message": "Your credit balance is too low to access the Anthropic API."
            }
        });
        let (status, _, seen) = response_json(
            ProxyError::UpstreamError {
                status: 400,
                body: Some(anthropic_credit.to_string()),
                retry_after: None,
                should_retry: None,
                from_luchikey_gateway: false,
            }
            .into_response_for_path("/v1/messages"),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(
            seen["error"]["message"],
            "Your credit balance is too low to access the Anthropic API."
        );

        // 2. LuchiKey gateway (from_luchikey_gateway = true): upstream supplier bare insufficient_quota MUST still be sanitized.
        let (_, _, seen_lk) = response_json(
            ProxyError::UpstreamError {
                status: 429,
                body: Some(openai_quota.to_string()),
                retry_after: None,
                should_retry: None,
                from_luchikey_gateway: true,
            }
            .into_response_for_path("/v1/responses"),
        )
        .await;
        assert_eq!(seen_lk["error"]["message"], UPSTREAM_UNAVAILABLE_FALLBACK);

        // 3. Third-party relay panel leak (from_luchikey_gateway = false, contains new-api / foreign URL): MUST still be sanitized.
        let relay_leak = serde_json::json!({
            "error": {
                "type": "insufficient_quota",
                "message": "new-api 余额不足 https://relay.example.com"
            }
        });
        let sanitized_relay = sanitize_upstream_json_error_for_origin(relay_leak, false);
        assert_eq!(
            sanitized_relay["error"]["message"],
            UPSTREAM_UNAVAILABLE_FALLBACK
        );
    }

    #[test]
    fn stream_error_sanitizer_for_origin_passes_through_third_party_byok_and_blocks_gateway_leaks()
    {
        // 1. Third-party BYOK `response.failed` with insufficient_quota passes through verbatim.
        let byok_failed = serde_json::json!({
            "type": "response.failed",
            "response": {
                "id": "resp_byok_1",
                "status": "failed",
                "error": {
                    "type": "insufficient_quota",
                    "code": "insufficient_quota",
                    "message": "You exceeded your current quota, please check your plan and billing details."
                }
            }
        });
        assert_eq!(
            sanitize_upstream_stream_error_json_for_origin(byok_failed.clone(), false),
            byok_failed
        );

        // 2. Third-party BYOK `event: error` with Anthropic credit balance passes through verbatim.
        let byok_credit = serde_json::json!({
            "type": "error",
            "error": {
                "type": "invalid_request_error",
                "message": "Your credit balance is too low to access the Anthropic API."
            }
        });
        assert_eq!(
            sanitize_upstream_stream_error_json_for_origin(byok_credit.clone(), false),
            byok_credit
        );

        // 3. LuchiKey gateway (`from_luchikey_gateway = true`): bare upstream quota/credit errors MUST stay sanitized.
        let gateway_failed = sanitize_upstream_stream_error_json_for_origin(byok_failed, true);
        assert_eq!(gateway_failed["type"], "response.failed");
        assert_eq!(gateway_failed["response"]["id"], "resp_byok_1");
        assert_eq!(
            gateway_failed["response"]["error"]["message"],
            UPSTREAM_UNAVAILABLE_FALLBACK
        );

        let gateway_credit = sanitize_upstream_stream_error_json_for_origin(byok_credit, true);
        assert_eq!(
            gateway_credit["error"]["message"],
            UPSTREAM_UNAVAILABLE_FALLBACK
        );

        // 4. Third-party BYOK with relay panel fingerprint or foreign URL MUST still be sanitized and non-standard keys stripped.
        let byok_relay_leak = serde_json::json!({
            "type": "response.failed",
            "channel": "pool-9",
            "response": {
                "id": "resp_leak",
                "status": "failed",
                "error": {
                    "type": "insufficient_quota",
                    "message": "new-api 余额不足 https://relay.example.com"
                }
            }
        });
        let sanitized_leak = sanitize_upstream_stream_error_json_for_origin(byok_relay_leak, false);
        assert_eq!(sanitized_leak["type"], "response.failed");
        assert!(sanitized_leak.get("channel").is_none());
        assert_eq!(
            sanitized_leak["response"]["error"]["message"],
            UPSTREAM_UNAVAILABLE_FALLBACK
        );
    }

    #[test]
    fn circuit_open_and_network_error_hints_include_chinese_guidance() {
        let circuit_msg = ProxyError::AllProvidersCircuitOpen.to_string();
        assert!(circuit_msg.contains("60 秒"), "{circuit_msg}");
        assert!(circuit_msg.contains("切换供应商"), "{circuit_msg}");

        let no_provider_msg = ProxyError::NoAvailableProvider.to_string();
        assert!(no_provider_msg.contains("LuchiKey"), "{no_provider_msg}");

        for (kind, needle) in [
            (NetworkErrorKind::Dns, "域名解析失败"),
            (NetworkErrorKind::Blocked, "防火墙"),
            (NetworkErrorKind::Refused, "连接被拒绝"),
            (NetworkErrorKind::Timeout, "超时"),
            (NetworkErrorKind::Tls, "TLS"),
            (NetworkErrorKind::Other, "网络连接中断"),
        ] {
            let formatted = format_classified_network_error(kind, "tcp connect error: test");
            assert!(formatted.contains(needle), "{kind:?}: {formatted}");
            assert!(formatted.contains("tcp connect error: test"), "{formatted}");
        }
    }
}
