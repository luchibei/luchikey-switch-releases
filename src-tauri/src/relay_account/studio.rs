//! LuchiKey Studio（生图 / 对话）一键免密跳转。
//!
//! 桌面端用自己的会话向网关申请一次性 45 秒 `handoff` 换票码，在系统浏览器里打开
//! `https://image.luchikey.com/?handoff=...` 或 `https://chat.luchikey.com/?handoff=...`。
//!
//! 换票码是强凭证（45 秒内可换出一个完整的网页会话），所以走强类型命令而不是通用
//! `relay_call`：前端拿不到 `code`，日志也绝不打印带 query 的完整链接。

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::json;
use url::Url;

use super::client::ApiRequest;
use super::error::{RelayError, RelayErrorKind};
use super::RelayAccount;

/// 内置/外置控制台一次性换票短超时上限（3–4s）：避免弱网下打开控制台卡住 15s+，超时即静默降级直开健康镜像。
const CONSOLE_HANDOFF_TIMEOUT: Duration = Duration::from_secs(4);

fn handoff_timeout_for_target(target: StudioTarget) -> Option<Duration> {
    match target {
        StudioTarget::Console => Some(CONSOLE_HANDOFF_TIMEOUT),
        StudioTarget::Image | StudioTarget::Chat | StudioTarget::Shop => None,
    }
}

fn build_handoff_request(target: StudioTarget) -> ApiRequest {
    let request = ApiRequest::post("/auth/studio-handoff", json!({ "target": target.as_str() }));
    match handoff_timeout_for_target(target) {
        Some(timeout) => request.with_timeout(timeout),
        None => request,
    }
}

/// 生图工作台 / 对话工作台 / 网页控制台 / 官方代充商店。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StudioTarget {
    Image,
    Chat,
    Console,
    Shop,
}

/// 官方代充商店主域地址（按当前网关域映射，见 `edition::map_url_for_host`）。
const SHOP_BASE_URL: &str = "https://shop.luchi.cc";

impl StudioTarget {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::Chat => "chat",
            Self::Console => "console",
            Self::Shop => "shop",
        }
    }

    pub fn origin(self) -> &'static str {
        match self {
            Self::Image => crate::edition::IMAGE_STUDIO_URL,
            Self::Chat => crate::edition::CHAT_STUDIO_URL,
            Self::Console => crate::edition::HOME_URL,
            Self::Shop => SHOP_BASE_URL,
        }
    }

    fn origin_for_host(self, relay_origin: &str) -> String {
        crate::edition::map_url_for_host(self.origin(), Some(relay_origin))
    }

    fn fallback_url(self, relay_origin: &str) -> String {
        let origin = self.origin_for_host(relay_origin);
        Url::parse(&origin)
            .map(|url| url.to_string())
            .unwrap_or_else(|_| format!("{}/", origin.trim_end_matches('/')))
    }
}

/// 打开工作台的结果：要么带一次性换票码免密登录，要么降级只打开站点首页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StudioOpenKind {
    SignedIn,
    Plain,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioOpenOutcome {
    pub outcome: StudioOpenKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_kind: Option<RelayErrorKind>,
}

/// 网关签发的一次性换票码，手写 `Debug` 绝不打印 `code`。
#[derive(Deserialize)]
struct StudioHandoff {
    code: String,
    #[serde(default)]
    #[allow(dead_code)]
    expires_in: Option<i64>,
}

impl std::fmt::Debug for StudioHandoff {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StudioHandoff")
            .field("code", &"[redacted]")
            .finish()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HandoffCodeCheck {
    Valid,
    LooksLikeApiKey,
    Malformed,
}

/// 检查换票码格式：16-128 个 `[A-Za-z0-9_-]`；`sk-` 开头会被工作台误认成 API Key。
fn check_handoff_code(code: &str) -> HandoffCodeCheck {
    let valid_chars = (16..=128).contains(&code.len())
        && code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if !valid_chars {
        return HandoffCodeCheck::Malformed;
    }
    if code.starts_with("sk-") {
        return HandoffCodeCheck::LooksLikeApiKey;
    }
    HandoffCodeCheck::Valid
}

fn build_handoff_url(
    target: StudioTarget,
    code: &str,
    relay_origin: &str,
) -> Result<String, RelayError> {
    let origin = target.origin_for_host(relay_origin);
    let mut url = Url::parse(&origin)
        .map_err(|e| RelayError::bad_gateway_address(format!("bad studio origin: {e}")))?;
    url.query_pairs_mut().append_pair("handoff", code);
    Ok(url.to_string())
}

const BLOCKED_CONSOLE_NEXT_PREFIXES: &[&str] = &[
    "/login",
    "/register",
    "/forgot-password",
    "/reset-password",
    "/email-verify",
    "/desktop-auth",
    "/auth",
];

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// 严格按 RFC 3986 / `decodeURIComponent` 语义解码路径：非法 `%XX` 或非 UTF-8 一律拒绝。
fn percent_decode_strict(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_nibble(bytes[i + 1])?;
            let lo = hex_nibble(bytes[i + 2])?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn is_blocked_console_next_path(path: &str) -> bool {
    let trimmed_slashes = path.trim_end_matches('/');
    let normalized = if trimmed_slashes.is_empty() {
        "/".to_string()
    } else {
        trimmed_slashes.to_ascii_lowercase()
    };
    BLOCKED_CONSOLE_NEXT_PREFIXES.iter().any(|prefix| {
        normalized == *prefix
            || normalized
                .strip_prefix(prefix)
                .is_some_and(|rest| rest.starts_with('/'))
    })
}

/// 严格校验控制台站内相对跳转路径（防开放重定向与认证自循环，与网页端
/// `desktopAuth.ts:sanitizeDesktopConsoleNext` 对齐）：
/// 必须以单个 `/` 开头，经合成源站解析后保持同源，原始/解析/解码路径均不含
/// `//`、`.`/`..` 段、`\`、`:`、`://`、控制字符及登录/认证/SSO 前缀。
pub(crate) fn sanitize_console_next_path(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty()
        || trimmed.len() > 512
        || !trimmed.starts_with('/')
        || trimmed.starts_with("//")
        || trimmed.contains('\\')
        || trimmed.contains("://")
        || trimmed.chars().any(char::is_control)
    {
        return None;
    }

    let raw_path = trimmed.split(['?', '#']).next().unwrap_or("");
    if !raw_path.starts_with('/')
        || raw_path.starts_with("//")
        || raw_path.contains(':')
        || raw_path.contains('\\')
        || raw_path.split('/').any(|seg| seg == "." || seg == "..")
    {
        return None;
    }

    // Decode raw_path BEFORE Url::join because WHATWG URL parsing collapses `%2e` / `%2e%2e`
    // dot segments during resolution.
    let decoded_raw_path = percent_decode_strict(raw_path)?;
    if !decoded_raw_path.starts_with('/')
        || decoded_raw_path.starts_with("//")
        || decoded_raw_path.contains(':')
        || decoded_raw_path.contains('\\')
        || decoded_raw_path.chars().any(char::is_control)
        || decoded_raw_path
            .split('/')
            .any(|seg| seg == "." || seg == "..")
    {
        return None;
    }

    let base = Url::parse("https://console-origin.invalid").ok()?;
    let resolved = base.join(trimmed).ok()?;
    if resolved.origin() != base.origin()
        || !resolved.username().is_empty()
        || resolved.password().is_some()
    {
        return None;
    }

    let pathname = resolved.path();
    if !pathname.starts_with('/')
        || pathname.starts_with("//")
        || pathname.contains(':')
        || pathname.contains('\\')
        || pathname.chars().any(char::is_control)
        || pathname.split('/').any(|seg| seg == "." || seg == "..")
    {
        return None;
    }

    let decoded_pathname = percent_decode_strict(pathname)?;
    if !decoded_pathname.starts_with('/')
        || decoded_pathname.starts_with("//")
        || decoded_pathname.contains(':')
        || decoded_pathname.contains('\\')
        || decoded_pathname.chars().any(char::is_control)
        || decoded_pathname
            .split('/')
            .any(|seg| seg == "." || seg == "..")
    {
        return None;
    }

    if is_blocked_console_next_path(&decoded_raw_path)
        || is_blocked_console_next_path(pathname)
        || is_blocked_console_next_path(&decoded_pathname)
    {
        return None;
    }

    let mut sanitized = pathname.to_string();
    if let Some(query) = resolved.query() {
        sanitized.push('?');
        sanitized.push_str(query);
    }
    if let Some(fragment) = resolved.fragment() {
        sanitized.push('#');
        sanitized.push_str(fragment);
    }
    if !sanitized.starts_with('/') || sanitized.starts_with("//") || sanitized.len() > 512 {
        return None;
    }
    Some(sanitized)
}

/// 校验可选控制台站内路径：`None` 或纯空白视为根路径；非空时必须通过 [`sanitize_console_next_path`]，
/// 否则直接拒绝（防止静默吞掉非法外域或注入路径）。
pub(crate) fn validate_optional_console_path(
    raw: Option<&str>,
) -> Result<Option<String>, RelayError> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    sanitize_console_next_path(Some(trimmed))
        .map(Some)
        .ok_or_else(|| RelayError::invalid_input("invalid console path"))
}

fn build_console_fallback_url(
    relay_origin: &str,
    next_path: Option<&str>,
) -> Result<String, RelayError> {
    let base = Url::parse(relay_origin)
        .map_err(|e| RelayError::bad_gateway_address(format!("bad console origin: {e}")))?;
    match next_path {
        Some(next) => {
            let safe_next = sanitize_console_next_path(Some(next))
                .ok_or_else(|| RelayError::invalid_input("invalid console path"))?;
            let joined = base
                .join(&safe_next)
                .map_err(|_| RelayError::invalid_input("invalid console path"))?;
            if joined.origin() != base.origin() || joined.path().starts_with("//") {
                return Err(RelayError::invalid_input("invalid console path"));
            }
            Ok(joined.to_string())
        }
        None => Ok(base.to_string()),
    }
}

fn build_console_sso_url(origin: &str, code: &str, next: Option<&str>) -> Result<Url, RelayError> {
    let base = Url::parse(origin)
        .map_err(|e| RelayError::bad_gateway_address(format!("bad console origin: {e}")))?;
    let mut url = base
        .join("/desktop-auth/console")
        .map_err(|e| RelayError::bad_gateway_address(format!("bad console sso path: {e}")))?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("code", code);
        if let Some(next_path) = sanitize_console_next_path(next) {
            pairs.append_pair("next", &next_path);
        }
    }
    Ok(url)
}

fn domain_family_for_origin(relay_origin: &str) -> &'static str {
    match crate::edition::resolve_luchikey_domain(Some(relay_origin)) {
        Some("luchikeyai.com") => "ai",
        Some("luchikey.org") => "org",
        Some("luchikey.cn") => "cn",
        Some("luchikey.com") => "com",
        _ => "cc",
    }
}

fn normalize_shop_theme(theme: Option<&str>) -> &'static str {
    if theme
        .map(str::trim)
        .is_some_and(|t| t.eq_ignore_ascii_case("dark"))
    {
        "dark"
    } else {
        "light"
    }
}

fn normalize_shop_lang(lang: Option<&str>) -> &'static str {
    if lang
        .map(str::trim)
        .is_some_and(|l| l.to_ascii_lowercase().starts_with("en"))
    {
        "en-US"
    } else {
        "zh-CN"
    }
}

fn build_shop_sso_url(
    code: &str,
    relay_origin: &str,
    theme: Option<&str>,
    lang: Option<&str>,
) -> Result<String, RelayError> {
    let origin = crate::edition::map_url_for_host(SHOP_BASE_URL, Some(relay_origin));
    let base = Url::parse(&origin)
        .map_err(|e| RelayError::bad_gateway_address(format!("bad shop origin: {e}")))?;
    let mut url = base
        .join("/auth/luchikey-callback")
        .map_err(|e| RelayError::bad_gateway_address(format!("bad shop callback path: {e}")))?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("code", code);
        pairs.append_pair("src", domain_family_for_origin(relay_origin));
        pairs.append_pair("theme", normalize_shop_theme(theme));
        pairs.append_pair("lang", normalize_shop_lang(lang));
    }
    Ok(url.to_string())
}

fn build_shop_fallback_url(
    relay_origin: &str,
    theme: Option<&str>,
    lang: Option<&str>,
) -> Result<String, RelayError> {
    let origin = crate::edition::map_url_for_host(SHOP_BASE_URL, Some(relay_origin));
    let mut url = Url::parse(&origin)
        .map_err(|e| RelayError::bad_gateway_address(format!("bad shop origin: {e}")))?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("src", domain_family_for_origin(relay_origin));
        pairs.append_pair("theme", normalize_shop_theme(theme));
        pairs.append_pair("lang", normalize_shop_lang(lang));
    }
    Ok(url.to_string())
}

fn can_fallback_plain(kind: RelayErrorKind) -> bool {
    matches!(
        kind,
        RelayErrorKind::Forbidden
            | RelayErrorKind::NotFound
            | RelayErrorKind::RateLimited
            | RelayErrorKind::Server
            | RelayErrorKind::Timeout
            | RelayErrorKind::UnexpectedResponse
    )
}

/// 清理外部浏览器打开失败报错中可能回显的一次性换票码（`&code=` / `?code=` / 精确换票码）。
pub(crate) fn redact_open_error_for_log(err: &str, secret_code: Option<&str>) -> String {
    let mut scrubbed = err.to_string();
    const SENSITIVE_PARAMS: &[&str] = &[
        "code=",
        "handoff=",
        "token=",
        "access_token=",
        "refresh_token=",
        "resume_token=",
    ];
    let mut cursor = 0usize;
    while cursor < scrubbed.len() {
        let lower_tail = scrubbed[cursor..].to_ascii_lowercase();
        let mut next_hit: Option<(usize, usize)> = None;
        for param in SENSITIVE_PARAMS {
            let mut search_from = 0usize;
            while let Some(rel) = lower_tail[search_from..].find(param) {
                let abs_rel = search_from + rel;
                let preceded_by_query_delim =
                    abs_rel > 0 && matches!(lower_tail.as_bytes()[abs_rel - 1], b'?' | b'&');
                if preceded_by_query_delim {
                    let candidate = (cursor + abs_rel, param.len());
                    if next_hit.is_none_or(|best| candidate.0 < best.0) {
                        next_hit = Some(candidate);
                    }
                    break;
                }
                search_from = abs_rel + param.len();
            }
        }
        let Some((param_start, param_len)) = next_hit else {
            break;
        };
        let value_start = param_start + param_len;
        let value_end = scrubbed[value_start..]
            .find(|c: char| {
                c.is_whitespace() || matches!(c, '&' | '#' | '"' | '\'' | ')' | '>' | ']')
            })
            .map(|rel| value_start + rel)
            .unwrap_or(scrubbed.len());
        scrubbed.replace_range(value_start..value_end, "<redacted>");
        cursor = value_start + "<redacted>".len();
    }
    if let Some(code) = secret_code.filter(|c| !c.is_empty()) {
        scrubbed = scrubbed.replace(code, "<redacted>");
    }
    crate::error_for_log(&scrubbed)
}

impl RelayAccount {
    /// 申请工作台一次性换票码并用系统浏览器打开。
    pub async fn open_studio(
        &self,
        app: &tauri::AppHandle,
        target: StudioTarget,
    ) -> Result<StudioOpenOutcome, RelayError> {
        self.open_studio_with_async(target, |url| {
            let app = app.clone();
            let url = url.to_string();
            async move {
                tokio::task::spawn_blocking(move || crate::host_open::open_url(&app, &url))
                    .await
                    .map_err(|e| e.to_string())?
            }
        })
        .await
    }

    #[cfg(test)]
    pub(crate) async fn open_studio_with<F>(
        &self,
        target: StudioTarget,
        mut open_url: F,
    ) -> Result<StudioOpenOutcome, RelayError>
    where
        F: FnMut(&str) -> Result<(), String>,
    {
        self.open_studio_with_async(target, |url| {
            let result = open_url(url);
            async move { result }
        })
        .await
    }

    async fn open_studio_with_async<F, Fut>(
        &self,
        target: StudioTarget,
        mut open_url: F,
    ) -> Result<StudioOpenOutcome, RelayError>
    where
        F: FnMut(&str) -> Fut,
        Fut: std::future::Future<Output = Result<(), String>>,
    {
        let open_failed = |err: String, relay_origin: &str, secret_code: Option<&str>| {
            // 只记录裸站点地址，绝不带一次性换票码
            let bare = target.fallback_url(relay_origin);
            log::warn!(
                "failed to open studio at {bare}: {}",
                redact_open_error_for_log(&err, secret_code)
            );
            RelayError::with_reason(
                RelayErrorKind::Local,
                "STUDIO_OPEN_FAILED",
                format!("failed to open studio at {bare}"),
            )
        };
        if matches!(target, StudioTarget::Shop) {
            return self.open_shop_sso_with_async(None, None, open_url).await;
        }
        if matches!(target, StudioTarget::Console) {
            return Err(RelayError::with_reason(
                RelayErrorKind::InvalidRequest,
                "STUDIO_TARGET_UNSUPPORTED",
                "console target must use relay console window",
            ));
        }
        match self.mint_handoff_code(target).await {
            Ok((code, session_id)) => {
                let active_origin = self.client.effective_origin().to_string();
                // 发码和真正调系统浏览器之间若发生切号或退出，不再用旧账号的一次性链接打开工作台
                let still_same_session = {
                    let state = self.state.lock().await;
                    state
                        .session
                        .as_ref()
                        .is_some_and(|session| session.id() == session_id)
                };
                if !still_same_session {
                    return Err(RelayError::new(
                        RelayErrorKind::SessionExpired,
                        "signed in to another account meanwhile",
                    ));
                }
                let handoff_url = build_handoff_url(target, &code, &active_origin)?;
                let opened = open_url(&handoff_url).await;
                drop(handoff_url);
                if let Err(err) = opened {
                    let res = open_failed(err, &active_origin, Some(&code));
                    drop(code);
                    return Err(res);
                }
                drop(code);
                Ok(StudioOpenOutcome {
                    outcome: StudioOpenKind::SignedIn,
                    fallback_kind: None,
                })
            }
            Err(error) if can_fallback_plain(error.kind) => {
                self.client.ensure_preferred_origin().await;
                let active_origin = self.client.effective_origin();
                let fallback_url = target.fallback_url(active_origin);
                if let Err(err) = open_url(&fallback_url).await {
                    return Err(open_failed(err, active_origin, None));
                }
                Ok(StudioOpenOutcome {
                    outcome: StudioOpenKind::Plain,
                    fallback_kind: Some(error.kind),
                })
            }
            Err(error) => Err(error),
        }
    }

    /// 申请控制台一次性免密登录链接（`${HOME_URL}/desktop-auth/console?code=...&next=...`）。
    /// 未登录、换票超过 4s 短超时或网关尚不支持 `console` target 时返回 `None`，由调用方静默降级直开健康镜像。
    pub async fn console_handoff_url(&self, next_path: Option<&str>) -> Option<Url> {
        let (code, session_id) = match tokio::time::timeout(
            CONSOLE_HANDOFF_TIMEOUT,
            self.mint_handoff_code(StudioTarget::Console),
        )
        .await
        {
            Ok(Ok(pair)) => pair,
            Ok(Err(err)) => {
                log::debug!(
                    "console SSO handoff unavailable, falling back to plain console URL: {}",
                    crate::error_for_log(&err.to_string())
                );
                return None;
            }
            Err(_) => {
                log::debug!(
                    "console SSO handoff timed out after {}s, falling back to plain console URL",
                    CONSOLE_HANDOFF_TIMEOUT.as_secs()
                );
                return None;
            }
        };
        let still_same_session = {
            let state = self.state.lock().await;
            state
                .session
                .as_ref()
                .is_some_and(|session| session.id() == session_id)
        };
        if !still_same_session {
            return None;
        }
        build_console_sso_url(self.client.effective_origin(), &code, next_path).ok()
    }

    /// 申请控制台一次性免密登录链接并在用户默认系统浏览器中打开（供 Passkey/WebAuthn 等场景使用）。
    /// `path` 若提供则严格校验为安全站内相对路径（如 `/profile`）；未登录或发码失败时降级打开普通控制台地址。
    /// `code` 仅在 Rust 内消费，绝不返回前端或写入日志。
    pub async fn open_console_external(
        &self,
        app: &tauri::AppHandle,
        path: Option<&str>,
    ) -> Result<StudioOpenOutcome, RelayError> {
        self.open_console_external_with_async(path, |url| {
            let app = app.clone();
            let url = url.to_string();
            async move {
                tokio::task::spawn_blocking(move || crate::host_open::open_url(&app, &url))
                    .await
                    .map_err(|e| e.to_string())?
            }
        })
        .await
    }

    #[cfg(test)]
    pub(crate) async fn open_console_external_with<F>(
        &self,
        path: Option<&str>,
        mut open_url: F,
    ) -> Result<StudioOpenOutcome, RelayError>
    where
        F: FnMut(&str) -> Result<(), String>,
    {
        self.open_console_external_with_async(path, |url| {
            let result = open_url(url);
            async move { result }
        })
        .await
    }

    async fn open_console_external_with_async<F, Fut>(
        &self,
        path: Option<&str>,
        mut open_url: F,
    ) -> Result<StudioOpenOutcome, RelayError>
    where
        F: FnMut(&str) -> Fut,
        Fut: std::future::Future<Output = Result<(), String>>,
    {
        let next_path = validate_optional_console_path(path)?;
        let open_failed = |err: String, relay_origin: &str, secret_code: Option<&str>| {
            let bare = StudioTarget::Console.fallback_url(relay_origin);
            log::warn!(
                "failed to open console externally at {bare}: {}",
                redact_open_error_for_log(&err, secret_code)
            );
            RelayError::with_reason(
                RelayErrorKind::Local,
                "CONSOLE_OPEN_FAILED",
                format!("failed to open console at {bare}"),
            )
        };

        match self.mint_handoff_code(StudioTarget::Console).await {
            Ok((code, session_id)) => {
                let active_origin = self.client.effective_origin().to_string();
                let still_same_session = {
                    let state = self.state.lock().await;
                    state
                        .session
                        .as_ref()
                        .is_some_and(|session| session.id() == session_id)
                };
                if !still_same_session {
                    drop(code);
                    let fallback =
                        build_console_fallback_url(&active_origin, next_path.as_deref())?;
                    if let Err(err) = open_url(&fallback).await {
                        return Err(open_failed(err, &active_origin, None));
                    }
                    return Ok(StudioOpenOutcome {
                        outcome: StudioOpenKind::Plain,
                        fallback_kind: Some(RelayErrorKind::SessionExpired),
                    });
                }
                let sso_url = build_console_sso_url(&active_origin, &code, next_path.as_deref())?;
                let opened = open_url(sso_url.as_str()).await;
                drop(sso_url);
                if let Err(err) = opened {
                    let res = open_failed(err, &active_origin, Some(&code));
                    drop(code);
                    return Err(res);
                }
                drop(code);
                Ok(StudioOpenOutcome {
                    outcome: StudioOpenKind::SignedIn,
                    fallback_kind: None,
                })
            }
            Err(error) => {
                log::debug!(
                    "external console SSO handoff unavailable, falling back to plain console URL: {}",
                    crate::error_for_log(&error.to_string())
                );
                self.client.ensure_preferred_origin().await;
                let active_origin = self.client.effective_origin();
                let fallback = build_console_fallback_url(active_origin, next_path.as_deref())?;
                if let Err(err) = open_url(&fallback).await {
                    return Err(open_failed(err, active_origin, None));
                }
                Ok(StudioOpenOutcome {
                    outcome: StudioOpenKind::Plain,
                    fallback_kind: Some(error.kind),
                })
            }
        }
    }

    /// 申请官方代充商店一次性换票码并用系统浏览器免密打开；发码失败或未登录时降级打开普通商店 URL。
    /// `code` 仅在 Rust 内消费，绝不返回给 WebView 或写入日志。
    pub async fn open_shop_sso(
        &self,
        app: &tauri::AppHandle,
        theme: Option<&str>,
        lang: Option<&str>,
    ) -> Result<StudioOpenOutcome, RelayError> {
        self.open_shop_sso_with_async(theme, lang, |url| {
            let app = app.clone();
            let url = url.to_string();
            async move {
                tokio::task::spawn_blocking(move || crate::host_open::open_url(&app, &url))
                    .await
                    .map_err(|e| e.to_string())?
            }
        })
        .await
    }

    #[cfg(test)]
    pub(crate) async fn open_shop_sso_with<F>(
        &self,
        theme: Option<&str>,
        lang: Option<&str>,
        mut open_url: F,
    ) -> Result<StudioOpenOutcome, RelayError>
    where
        F: FnMut(&str) -> Result<(), String>,
    {
        self.open_shop_sso_with_async(theme, lang, |url| {
            let result = open_url(url);
            async move { result }
        })
        .await
    }

    async fn open_shop_sso_with_async<F, Fut>(
        &self,
        theme: Option<&str>,
        lang: Option<&str>,
        mut open_url: F,
    ) -> Result<StudioOpenOutcome, RelayError>
    where
        F: FnMut(&str) -> Fut,
        Fut: std::future::Future<Output = Result<(), String>>,
    {
        let open_failed = |err: String, relay_origin: &str, secret_code: Option<&str>| {
            // 只记录裸商店 origin，绝不带一次性换票码
            let bare = StudioTarget::Shop.fallback_url(relay_origin);
            log::warn!(
                "failed to open shop at {bare}: {}",
                redact_open_error_for_log(&err, secret_code)
            );
            RelayError::with_reason(
                RelayErrorKind::Local,
                "SHOP_OPEN_FAILED",
                format!("failed to open shop at {bare}"),
            )
        };

        match self.mint_handoff_code(StudioTarget::Shop).await {
            Ok((code, session_id)) => {
                let active_origin = self.client.effective_origin().to_string();
                let still_same_session = {
                    let state = self.state.lock().await;
                    state
                        .session
                        .as_ref()
                        .is_some_and(|session| session.id() == session_id)
                };
                if !still_same_session {
                    drop(code);
                    let fallback = build_shop_fallback_url(&active_origin, theme, lang)?;
                    if let Err(err) = open_url(&fallback).await {
                        return Err(open_failed(err, &active_origin, None));
                    }
                    return Ok(StudioOpenOutcome {
                        outcome: StudioOpenKind::Plain,
                        fallback_kind: Some(RelayErrorKind::SessionExpired),
                    });
                }
                let sso_url = build_shop_sso_url(&code, &active_origin, theme, lang)?;
                let opened = open_url(&sso_url).await;
                drop(sso_url);
                if let Err(err) = opened {
                    let res = open_failed(err, &active_origin, Some(&code));
                    drop(code);
                    return Err(res);
                }
                drop(code);
                Ok(StudioOpenOutcome {
                    outcome: StudioOpenKind::SignedIn,
                    fallback_kind: None,
                })
            }
            Err(error) => {
                log::debug!(
                    "shop SSO handoff unavailable, falling back to plain shop URL: {}",
                    crate::error_for_log(&error.to_string())
                );
                self.client.ensure_preferred_origin().await;
                let active_origin = self.client.effective_origin();
                let fallback = build_shop_fallback_url(active_origin, theme, lang)?;
                if let Err(err) = open_url(&fallback).await {
                    return Err(open_failed(err, active_origin, None));
                }
                Ok(StudioOpenOutcome {
                    outcome: StudioOpenKind::Plain,
                    fallback_kind: Some(error.kind),
                })
            }
        }
    }

    async fn mint_handoff_code(&self, target: StudioTarget) -> Result<(String, u64), RelayError> {
        for attempt in 0..2 {
            let request = build_handoff_request(target);
            let (handoff, session_id): (StudioHandoff, u64) =
                self.authed_with_session(request).await?;
            match check_handoff_code(&handoff.code) {
                HandoffCodeCheck::Valid => return Ok((handoff.code, session_id)),
                HandoffCodeCheck::LooksLikeApiKey if attempt == 0 => {
                    log::warn!("studio handoff code starts with sk-; retrying once");
                    continue;
                }
                HandoffCodeCheck::LooksLikeApiKey | HandoffCodeCheck::Malformed => {
                    return Err(RelayError::new(
                        RelayErrorKind::UnexpectedResponse,
                        "invalid studio handoff code",
                    ));
                }
            }
        }
        Err(RelayError::new(
            RelayErrorKind::UnexpectedResponse,
            "invalid studio handoff code",
        ))
    }
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn validates_handoff_code_format_and_sk_prefix() {
        assert_eq!(
            check_handoff_code("abcdef0123456789_-XY"),
            HandoffCodeCheck::Valid
        );
        assert_eq!(
            check_handoff_code("sk-0123456789abcdef"),
            HandoffCodeCheck::LooksLikeApiKey
        );
        for bad in [
            "",
            "too_short_15chr",
            &"a".repeat(129),
            "bad+slash/char=1234",
            "has space 12345678",
        ] {
            assert_eq!(
                check_handoff_code(bad),
                HandoffCodeCheck::Malformed,
                "{bad}"
            );
        }
    }

    #[test]
    fn console_handoff_uses_short_timeout_between_three_and_four_seconds() {
        let console_timeout = handoff_timeout_for_target(StudioTarget::Console)
            .expect("StudioTarget::Console must have a bounded short timeout");
        assert!(
            console_timeout >= Duration::from_secs(3) && console_timeout <= Duration::from_secs(4),
            "expected 3-4s console handoff timeout, got {:?}",
            console_timeout
        );
        assert_eq!(handoff_timeout_for_target(StudioTarget::Image), None);
        assert_eq!(handoff_timeout_for_target(StudioTarget::Chat), None);
        assert_eq!(handoff_timeout_for_target(StudioTarget::Shop), None);
        // Ensure build_handoff_request constructs cleanly for all targets.
        let _ = build_handoff_request(StudioTarget::Console);
        let _ = build_handoff_request(StudioTarget::Shop);
    }

    #[test]
    fn builds_handoff_url_using_url_query_builder() {
        let img = build_handoff_url(
            StudioTarget::Image,
            "handoff_token_012345",
            crate::edition::HOME_URL,
        )
        .unwrap();
        assert_eq!(img, "https://image.luchi.cc/?handoff=handoff_token_012345");
        let chat = build_handoff_url(
            StudioTarget::Chat,
            "handoff_token_012345",
            crate::edition::HOME_URL,
        )
        .unwrap();
        assert_eq!(chat, "https://chat.luchi.cc/?handoff=handoff_token_012345");
        let img_cn = build_handoff_url(
            StudioTarget::Image,
            "handoff_token_012345",
            crate::edition::HOME_CN_URL,
        )
        .unwrap();
        assert_eq!(
            img_cn,
            "https://image.luchikey.cn/?handoff=handoff_token_012345"
        );
    }

    #[test]
    fn handoff_debug_never_prints_code() {
        let handoff = StudioHandoff {
            code: "secret-handoff-code-value".into(),
            expires_in: Some(45),
        };
        let printed = format!("{handoff:?}");
        assert!(!printed.contains("secret-handoff-code-value"));
        assert!(printed.contains("[redacted]"));
    }

    #[test]
    fn console_sso_url_validates_next_path_and_blocks_open_redirect() {
        assert_eq!(
            sanitize_console_next_path(Some(" /keys?tab=active ")).as_deref(),
            Some("/keys?tab=active")
        );
        for bad in [
            "",
            "   ",
            "keys",
            "//evil.example/keys",
            "https://evil.example/keys",
            "/keys\\evil",
            "/keys\r\nSet-Cookie: a=b",
        ] {
            assert_eq!(sanitize_console_next_path(Some(bad)), None, "{bad:?}");
        }

        let sso = build_console_sso_url(
            StudioTarget::Console.origin(),
            "handoff_token_012345",
            Some("/keys"),
        )
        .unwrap();
        assert_eq!(sso.path(), "/desktop-auth/console");
        let params: std::collections::HashMap<String, String> = sso
            .query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        assert_eq!(
            params.get("code").map(String::as_str),
            Some("handoff_token_012345")
        );
        assert_eq!(params.get("next").map(String::as_str), Some("/keys"));
    }

    #[test]
    fn studio_target_origin_for_host_maps_all_targets_without_cross_mapping_console() {
        assert_eq!(
            StudioTarget::Image.origin_for_host("https://sub2api.luchikey.cn"),
            "https://image.luchikey.cn"
        );
        assert_eq!(
            StudioTarget::Chat.origin_for_host("https://sub2api.luchikey.cn"),
            "https://chat.luchikey.cn"
        );
        assert_eq!(
            StudioTarget::Console.origin_for_host("https://sub2api.luchikey.cn"),
            "https://sub2api.luchikey.cn"
        );
        assert_eq!(
            StudioTarget::Console.origin_for_host("https://sub2api.luchikey.com"),
            "https://sub2api.luchikey.com"
        );
        assert_eq!(
            StudioTarget::Shop.origin_for_host("https://sub2api.luchi.cc"),
            "https://shop.luchi.cc"
        );
        assert_eq!(
            StudioTarget::Shop.origin_for_host("https://luchikeyai.com"),
            "https://home.luchikey.org"
        );
        assert_eq!(
            StudioTarget::Shop.origin_for_host("https://app.luchikey.org"),
            "https://home.luchikey.org"
        );
        assert_eq!(
            StudioTarget::Shop.origin_for_host("https://sub2api.luchikey.cn"),
            "https://shop.luchikey.cn"
        );
        assert_eq!(
            StudioTarget::Shop.origin_for_host("https://sub2api.luchikey.com"),
            "https://shop.luchikey.com"
        );
    }

    #[test]
    fn builds_shop_sso_and_fallback_urls_across_all_domain_families() {
        let sso = build_shop_sso_url(
            "handoff_token_012345",
            "https://luchikeyai.com",
            Some("dark"),
            Some("en"),
        )
        .unwrap();
        assert_eq!(
            sso,
            "https://home.luchikey.org/auth/luchikey-callback?code=handoff_token_012345&src=ai&theme=dark&lang=en-US"
        );

        let sso_cc = build_shop_sso_url(
            "handoff_token_012345",
            "https://sub2api.luchi.cc",
            None,
            Some("zh-TW"),
        )
        .unwrap();
        assert_eq!(
            sso_cc,
            "https://shop.luchi.cc/auth/luchikey-callback?code=handoff_token_012345&src=cc&theme=light&lang=zh-CN"
        );

        let fb_org =
            build_shop_fallback_url("https://app.luchikey.org", Some("DARK"), None).unwrap();
        assert_eq!(
            fb_org,
            "https://home.luchikey.org/?src=org&theme=dark&lang=zh-CN"
        );
        let fb_cn =
            build_shop_fallback_url("https://sub2api.luchikey.cn", Some("light"), Some("en-GB"))
                .unwrap();
        assert_eq!(
            fb_cn,
            "https://shop.luchikey.cn/?src=cn&theme=light&lang=en-US"
        );
        let fb_com = build_shop_fallback_url("https://sub2api.luchikey.com", None, None).unwrap();
        assert_eq!(
            fb_com,
            "https://shop.luchikey.com/?src=com&theme=light&lang=zh-CN"
        );
    }

    #[tokio::test]
    async fn open_shop_sso_uses_handoff_code_and_falls_back_when_unavailable() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let srv = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = srv.local_addr().unwrap().port();
        let task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = srv.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    assert!(req.contains(r#""target":"shop""#));
                    let body = r#"{"code":0,"message":"ok","data":{"code":"shop_handoff_token_012345","expires_in":120}}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        let dir = tempfile::tempdir().unwrap();
        let store = super::super::session::SessionStore::new(
            Some(dir.path().join("relay-account.json")),
            Some(Box::new(
                super::super::secrets::memory::MemoryStore::default(),
            )),
            "127.0.0.1".to_string(),
        );
        let client =
            super::super::client::GatewayClient::new(&format!("http://127.0.0.1:{port}")).unwrap();
        let account = RelayAccount::new(client, store);

        // 1) 未登录时自动降级打开普通商店 URL
        let mut opened = Vec::new();
        let fallback_outcome = account
            .open_shop_sso_with(Some("dark"), Some("en-US"), |url| {
                opened.push(url.to_string());
                Ok(())
            })
            .await
            .unwrap();
        assert_eq!(fallback_outcome.outcome, StudioOpenKind::Plain);
        assert_eq!(
            fallback_outcome.fallback_kind,
            Some(RelayErrorKind::NotSignedIn)
        );
        assert_eq!(
            opened.last().map(String::as_str),
            Some("https://home.luchikey.org/?src=ai&theme=dark&lang=en-US")
        );

        // 2) 已登录时通过 studio-handoff(target="shop") 打开一次性回调 URL
        account
            .establish_async(
                super::super::types::AuthTokens {
                    access_token: "at-shop".into(),
                    refresh_token: None,
                    expires_in: Some(3600),
                    user: Some(super::super::types::AccountUser {
                        id: 1,
                        email: "u@example.com".into(),
                        username: "u".into(),
                    }),
                },
                None,
            )
            .await
            .unwrap();

        let signed_in_outcome = account
            .open_shop_sso_with(Some("dark"), Some("zh-CN"), |url| {
                opened.push(url.to_string());
                Ok(())
            })
            .await
            .unwrap();
        assert_eq!(signed_in_outcome.outcome, StudioOpenKind::SignedIn);
        assert_eq!(signed_in_outcome.fallback_kind, None);
        assert_eq!(
            opened.last().map(String::as_str),
            Some("https://home.luchikey.org/auth/luchikey-callback?code=shop_handoff_token_012345&src=ai&theme=dark&lang=zh-CN")
        );

        task.abort();
    }

    #[test]
    fn redact_open_error_strips_code_and_handoff_params() {
        let raw = "xdg-open failed for https://shop.luchi.cc/auth/luchikey-callback?src=cc&code=secret_handoff_999&theme=dark";
        let scrubbed = redact_open_error_for_log(raw, Some("secret_handoff_999"));
        assert!(!scrubbed.contains("secret_handoff_999"), "{scrubbed}");
        assert!(
            scrubbed.contains("&code=<redacted>&theme=dark"),
            "{scrubbed}"
        );

        let raw_no_secret = "failed to open https://image.luchi.cc/?handoff=abc123&code=xyz789";
        let scrubbed2 = redact_open_error_for_log(raw_no_secret, None);
        assert!(!scrubbed2.contains("abc123"), "{scrubbed2}");
        assert!(!scrubbed2.contains("xyz789"), "{scrubbed2}");
    }

    #[tokio::test]
    async fn cold_start_signed_out_studio_fallback_probes_preferred_origin() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        // Dead primary (closed port) + healthy backup
        let dead = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_port = dead.local_addr().unwrap().port();
        drop(dead);

        let backup = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let backup_port = backup.local_addr().unwrap().port();
        let backup_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = backup.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let _ = stream.read(&mut buf).await;
                    let body = r#"{"code":0,"message":"ok","data":{}}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        let dir = tempfile::tempdir().unwrap();
        let store = super::super::session::SessionStore::new(
            Some(dir.path().join("relay-account.json")),
            Some(Box::new(
                super::super::secrets::memory::MemoryStore::default(),
            )),
            "127.0.0.1".to_string(),
        );
        let client = super::super::client::GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{dead_port}"),
            &format!("http://127.0.0.1:{backup_port}"),
        )
        .unwrap();
        let account = RelayAccount::new(client, store);
        assert_eq!(
            account.effective_origin(),
            format!("http://127.0.0.1:{dead_port}")
        );

        let outcome = account
            .open_studio_with(StudioTarget::Shop, |_| Ok(()))
            .await
            .unwrap();
        assert_eq!(outcome.outcome, StudioOpenKind::Plain);
        assert_eq!(
            account.effective_origin(),
            format!("http://127.0.0.1:{backup_port}"),
            "cold-start signed-out fallback must probe and switch to reachable origin"
        );

        backup_task.abort();
    }

    #[tokio::test]
    async fn open_console_external_validates_path_mints_sso_and_falls_back_safely() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let srv = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = srv.local_addr().unwrap().port();
        let task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = srv.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    assert!(req.contains(r#""target":"console""#));
                    let body = r#"{"code":0,"message":"ok","data":{"code":"console_handoff_token_987654","expires_in":45}}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        let origin = format!("http://127.0.0.1:{port}");
        let dir = tempfile::tempdir().unwrap();
        let store = super::super::session::SessionStore::new(
            Some(dir.path().join("relay-account.json")),
            Some(Box::new(
                super::super::secrets::memory::MemoryStore::default(),
            )),
            "127.0.0.1".to_string(),
        );
        let client = super::super::client::GatewayClient::new(&origin).unwrap();
        let account = RelayAccount::new(client, store);

        // 1) 非法/开放重定向路径直接被拒，不打开浏览器也不发请求
        let mut opened = Vec::new();
        for bad in [
            "profile",
            "//evil.example/profile",
            "https://evil.example/profile",
            "/profile\\evil",
            "/profile\r\nX-Inject: 1",
        ] {
            let err = account
                .open_console_external_with(Some(bad), |url| {
                    opened.push(url.to_string());
                    Ok(())
                })
                .await
                .unwrap_err();
            assert_eq!(err.kind, RelayErrorKind::InvalidRequest, "{bad:?}");
        }
        assert!(opened.is_empty());

        // 2) 未登录时降级打开普通控制台目标路径
        let plain = account
            .open_console_external_with(Some("/profile"), |url| {
                opened.push(url.to_string());
                Ok(())
            })
            .await
            .unwrap();
        assert_eq!(plain.outcome, StudioOpenKind::Plain);
        assert_eq!(plain.fallback_kind, Some(RelayErrorKind::NotSignedIn));
        assert_eq!(
            opened.last().map(String::as_str),
            Some(format!("{origin}/profile").as_str())
        );

        // 3) 已登录时申请一次性 console handoff 并在默认浏览器打开 `/desktop-auth/console?code=...&next=/profile`
        account
            .establish_async(
                super::super::types::AuthTokens {
                    access_token: "at-console".into(),
                    refresh_token: None,
                    expires_in: Some(3600),
                    user: Some(super::super::types::AccountUser {
                        id: 7,
                        email: "u@example.com".into(),
                        username: "u".into(),
                    }),
                },
                None,
            )
            .await
            .unwrap();

        let signed_in = account
            .open_console_external_with(Some(" /profile "), |url| {
                opened.push(url.to_string());
                Ok(())
            })
            .await
            .unwrap();
        assert_eq!(signed_in.outcome, StudioOpenKind::SignedIn);
        assert_eq!(signed_in.fallback_kind, None);
        let opened_url = Url::parse(opened.last().unwrap()).unwrap();
        assert_eq!(opened_url.path(), "/desktop-auth/console");
        let params: std::collections::HashMap<String, String> = opened_url
            .query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        assert_eq!(
            params.get("code").map(String::as_str),
            Some("console_handoff_token_987654")
        );
        assert_eq!(params.get("next").map(String::as_str), Some("/profile"));

        // 4) 浏览器启动失败时报错不泄露 code
        let open_err = account
            .open_console_external_with(Some("/profile"), |url| {
                Err(format!("browser launch failed for {url}"))
            })
            .await
            .unwrap_err();
        assert_eq!(open_err.kind, RelayErrorKind::Local);
        assert_eq!(open_err.reason.as_deref(), Some("CONSOLE_OPEN_FAILED"));
        assert!(!open_err.message.contains("console_handoff_token_987654"));

        task.abort();
    }

    #[test]
    fn sanitize_console_next_path_rejects_adversarial_open_redirects_and_auth_loops() {
        for bad in [
            // Dot-segment protocol-relative bypasses
            "/.//evil.com",
            "/..//evil.com",
            "/a/..//evil.com",
            "/../admin",
            "/./keys",
            "/keys/..",
            // Percent-encoded slashes, backslashes, CRLF, colon, traversal, malformed %
            "/%2f/evil.com",
            "/%2f%2fevil.com",
            "/%2F/evil.com",
            "/%5cevil.com",
            "/%0d%0aSet-Cookie:a=b",
            "/%00",
            "/%2e%2e/admin",
            "/%2e/keys",
            "/%3a/evil",
            "/bad%ZZescape",
            "/bad%",
            // Scheme-like / embedded ://
            "/javascript:alert(1)",
            "/https://evil.com",
            "/keys?redirect=https://evil.com",
            "/keys:8080",
            // Auth & self-loop prefixes (raw, uppercase, trailing slash, subpaths, percent-encoded)
            "/login",
            "/LOGIN/",
            "/login?next=/keys",
            "/register",
            "/forgot-password",
            "/reset-password",
            "/email-verify",
            "/desktop-auth",
            "/desktop-auth?redirect_uri=http://127.0.0.1:12345/auth/callback&state=x",
            "/desktop-auth/console",
            "/desktop-auth/console?code=forged",
            "/desktop-auth/anything",
            "/auth",
            "/auth/",
            "/auth/logout",
            "/AUTH/callback",
            "/%61uth/logout",
            "/%64esktop-auth/console",
        ] {
            assert_eq!(
                sanitize_console_next_path(Some(bad)),
                None,
                "must reject adversarial path {bad:?}"
            );
            assert!(
                build_console_fallback_url("https://sub2api.luchi.cc", Some(bad)).is_err(),
                "fallback URL builder must reject {bad:?}"
            );
        }

        // Legitimate same-origin console routes (including query, hash, and non-auth prefix lookalikes)
        for (input, expected) in [
            ("/", "/"),
            ("/dashboard", "/dashboard"),
            (" /keys?tab=active#top ", "/keys?tab=active#top"),
            ("/profile", "/profile"),
            ("/authorization", "/authorization"),
            ("/login-history", "/login-history"),
        ] {
            assert_eq!(
                sanitize_console_next_path(Some(input)).as_deref(),
                Some(expected),
                "must accept valid console path {input:?}"
            );
            let fallback = build_console_fallback_url("https://sub2api.luchi.cc", Some(input))
                .expect("valid console path builds fallback URL");
            assert_eq!(fallback, format!("https://sub2api.luchi.cc{expected}"));
        }
    }
}
