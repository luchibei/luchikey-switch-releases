//! LuchiKey MCP（Model Context Protocol）应用内 OAuth 授权确认（Flow 3 / Flow 4）。
//!
//! 用户的工具（Claude Code / Codex / Gemini CLI）在系统浏览器里发起 PKCE OAuth 请求时，
//! 若浏览器还没登录中转站，用户可以把授权页或登录重定向链接粘贴到客户端里确认：
//! - 本地先严格校验链接格式、`S256`、`redirect_uri` 仅限本机 HTTP 回环、`resource` 匹配；
//! - 向网关请求预览与同意接口，把授权输入按随机 128 位 `handle` 冻存在 `SessionState` 中；
//! - `redirect_url` 与一次性的 `mcp_code_...` 由 Rust 直接直连（`no_redirect_for_url`）
//!   投递给本机工具的回调端口，绝不回传给 WebView，也不写日志；
//! - 若本机回调端口已关闭 / 超时，自动撤销刚刚签发的那条 grant，避免白占 20 条上限。

use std::collections::HashMap;
use std::net::IpAddr;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use url::Url;
use uuid::Uuid;

use super::client::ApiRequest;
use super::error::{RelayError, RelayErrorKind};
use super::RelayAccount;

const CONSENT_TTL: Duration = Duration::from_secs(10 * 60);
const MAX_PENDING_CONSENTS: usize = 16;
const LOOPBACK_DELIVERY_TIMEOUT: Duration = Duration::from_secs(10);
const ORPHAN_LOOKBACK_SECS: i64 = 10;

const MAX_RESPONSE_TYPE_CHARS: usize = 16;
const MAX_CLIENT_ID_CHARS: usize = 128;
const MAX_REDIRECT_URI_CHARS: usize = 512;
const MAX_SCOPE_CHARS: usize = 64;
const MAX_STATE_CHARS: usize = 512;
const CODE_CHALLENGE_LEN: usize = 43;
const MAX_RESOURCE_CHARS: usize = 512;
const MCP_CODE_PREFIX: &str = "mcp_code_";
const MCP_CODE_RANDOM_LEN: usize = 43;
const GRANT_ID_LEN: usize = 43;

const ALLOWED_AUTHORIZE_KEYS: &[&str] = &[
    "response_type",
    "client_id",
    "redirect_uri",
    "scope",
    "state",
    "code_challenge",
    "code_challenge_method",
    "resource",
];

#[derive(Clone)]
pub(crate) struct FrozenMcpAuthorize {
    pub response_type: String,
    pub client_id: String,
    pub redirect_uri: String,
    pub scope: String,
    pub state: String,
    pub code_challenge: String,
    pub code_challenge_method: String,
    pub resource: String,
    pub session_id: u64,
    pub created_at: Instant,
}

impl std::fmt::Debug for FrozenMcpAuthorize {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FrozenMcpAuthorize")
            .field("client_id", &self.client_id)
            .field("resource", &self.resource)
            .field("state", &"[redacted]")
            .field("code_challenge", &"[redacted]")
            .field("session_id", &self.session_id)
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConsentPreview {
    pub handle: String,
    pub client_name: String,
    pub client_id_short: String,
    pub redirect_uri: String,
    pub redirect_origin: String,
    pub loopback: bool,
    pub resource: String,
    pub email: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpConsentDecideInput {
    pub handle: String,
    pub approved: bool,
    pub read_only: bool,
}

impl std::fmt::Debug for McpConsentDecideInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("McpConsentDecideInput")
            .field("handle", &"[redacted]")
            .field("approved", &self.approved)
            .field("read_only", &self.read_only)
            .finish()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum McpDeliveryKind {
    Direct,
    ToolError,
    ToolGone,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConsentOutcome {
    pub approved: bool,
    pub delivery: McpDeliveryKind,
    pub grant_revoked: bool,
}

#[derive(Deserialize)]
struct GatewayMcpConfig {
    resource: String,
}

#[derive(Deserialize)]
struct GatewayConsentPreview {
    client_id: String,
    #[serde(default)]
    client_name: String,
    redirect_uri: String,
    #[serde(default)]
    resource: String,
    #[serde(default)]
    scope: String,
}

#[derive(Deserialize)]
struct GatewayConsentDecision {
    redirect_url: String,
}

impl std::fmt::Debug for GatewayConsentDecision {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GatewayConsentDecision")
            .field("redirect_url", &"[redacted]")
            .finish()
    }
}

#[derive(Deserialize)]
struct GatewayMcpGrant {
    id: String,
    client_id: String,
    created_at: String,
    #[serde(default)]
    revoked_at: Option<String>,
    #[serde(default)]
    invalidated: bool,
}

fn link_invalid(reason: &'static str, msg: impl Into<String>) -> RelayError {
    RelayError::with_reason(RelayErrorKind::InvalidRequest, reason, msg)
}

fn is_base64url_token(s: &str, expected_len: usize) -> bool {
    s.len() == expected_len
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme()
        && a.host_str().map(str::to_ascii_lowercase) == b.host_str().map(str::to_ascii_lowercase)
        && a.port_or_known_default() == b.port_or_known_default()
}

fn is_loopback_http_redirect(url: &Url) -> bool {
    if url.scheme() != "http"
        || url.port().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return false;
    }
    match url.host() {
        Some(url::Host::Domain(domain)) => domain.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => IpAddr::V4(ip).is_loopback(),
        Some(url::Host::Ipv6(ip)) => IpAddr::V6(ip).is_loopback(),
        None => false,
    }
}

fn unwrap_authorize_url(link: &str, expected_gateway_origin: &str) -> Result<Url, RelayError> {
    let trimmed = link.trim();
    if trimmed.is_empty() || trimmed.len() > 4096 || trimmed.chars().any(char::is_control) {
        return Err(link_invalid(
            "MCP_LINK_INVALID",
            "invalid mcp authorize link",
        ));
    }
    let gateway_url = Url::parse(expected_gateway_origin)
        .map_err(|_| RelayError::new(RelayErrorKind::Local, "invalid gateway origin"))?;
    let parsed = Url::parse(trimmed)
        .map_err(|_| link_invalid("MCP_LINK_INVALID", "invalid mcp authorize link"))?;
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.fragment().is_some() {
        return Err(link_invalid(
            "MCP_LINK_INVALID",
            "invalid mcp authorize link",
        ));
    }

    if parsed.scheme() == "luchikey" {
        if parsed.host_str() == Some("v1") && parsed.path() == "/mcp-authorize" {
            return Ok(parsed);
        }
        return Err(link_invalid(
            "MCP_LINK_INVALID",
            "invalid mcp authorize link",
        ));
    }

    if !same_origin(&parsed, &gateway_url) {
        return Err(link_invalid(
            "MCP_LINK_INVALID",
            "authorize link origin mismatch",
        ));
    }
    match parsed.path() {
        "/oauth/mcp/authorize" => Ok(parsed),
        "/login" => {
            let mut redirect_param: Option<String> = None;
            for (k, v) in parsed.query_pairs() {
                if k == "redirect" {
                    if redirect_param.is_some() {
                        return Err(link_invalid("MCP_LINK_INVALID", "repeated redirect param"));
                    }
                    redirect_param = Some(v.into_owned());
                }
            }
            let target = redirect_param
                .filter(|r| r.starts_with("/oauth/mcp/authorize?"))
                .ok_or_else(|| link_invalid("MCP_LINK_INVALID", "missing authorize redirect"))?;
            let joined = gateway_url
                .join(&target)
                .map_err(|_| link_invalid("MCP_LINK_INVALID", "invalid authorize redirect"))?;
            if !same_origin(&joined, &gateway_url) || joined.path() != "/oauth/mcp/authorize" {
                return Err(link_invalid(
                    "MCP_LINK_INVALID",
                    "invalid authorize redirect",
                ));
            }
            if joined.fragment().is_some() {
                return Err(link_invalid(
                    "MCP_LINK_INVALID",
                    "invalid authorize redirect",
                ));
            }
            Ok(joined)
        }
        _ => Err(link_invalid(
            "MCP_LINK_INVALID",
            "not an mcp authorize path",
        )),
    }
}

pub(crate) fn parse_mcp_authorize_link(
    link: &str,
    expected_gateway_origin: &str,
    session_id: u64,
) -> Result<FrozenMcpAuthorize, RelayError> {
    let url = unwrap_authorize_url(link, expected_gateway_origin)?;
    let gateway_url = Url::parse(expected_gateway_origin)
        .map_err(|_| RelayError::new(RelayErrorKind::Local, "invalid gateway origin"))?;

    let mut params: HashMap<String, String> = HashMap::new();
    for (k, v) in url.query_pairs() {
        let key = k.as_ref();
        if !ALLOWED_AUTHORIZE_KEYS.contains(&key) {
            return Err(link_invalid("MCP_LINK_INVALID", "unexpected query param"));
        }
        if params.insert(key.to_string(), v.into_owned()).is_some() {
            return Err(link_invalid("MCP_LINK_INVALID", "duplicate query param"));
        }
    }

    let req_param = |name: &str, max_len: usize| -> Result<String, RelayError> {
        let val = params
            .get(name)
            .ok_or_else(|| link_invalid("MCP_LINK_INVALID", "missing authorize parameter"))?;
        if val.is_empty() || val.len() > max_len || val.chars().any(char::is_control) {
            return Err(link_invalid(
                "MCP_LINK_INVALID",
                "invalid authorize parameter",
            ));
        }
        Ok(val.clone())
    };

    let response_type = req_param("response_type", MAX_RESPONSE_TYPE_CHARS)?;
    if response_type != "code" {
        return Err(link_invalid(
            "MCP_LINK_INVALID",
            "unsupported response_type",
        ));
    }

    let client_id = req_param("client_id", MAX_CLIENT_ID_CHARS)?;
    if !client_id.starts_with("mcp_client_")
        || !client_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(link_invalid("MCP_LINK_INVALID", "invalid client_id"));
    }

    let redirect_uri = req_param("redirect_uri", MAX_REDIRECT_URI_CHARS)?;
    let parsed_redirect = Url::parse(&redirect_uri)
        .map_err(|_| link_invalid("MCP_LINK_INVALID", "invalid redirect_uri"))?;
    if !is_loopback_http_redirect(&parsed_redirect) {
        return Err(link_invalid(
            "MCP_REDIRECT_NOT_LOOPBACK",
            "only loopback http redirects can be approved in-app",
        ));
    }

    let scope = match params.get("scope") {
        Some(s) => {
            if s.len() > MAX_SCOPE_CHARS || s.chars().any(char::is_control) {
                return Err(link_invalid("MCP_LINK_INVALID", "invalid scope"));
            }
            if !s.is_empty() && s != "mcp" {
                return Err(link_invalid("MCP_LINK_INVALID", "unsupported scope"));
            }
            s.clone()
        }
        None => String::new(),
    };

    let state = req_param("state", MAX_STATE_CHARS)?;

    let code_challenge = req_param("code_challenge", CODE_CHALLENGE_LEN)?;
    if !is_base64url_token(&code_challenge, CODE_CHALLENGE_LEN) {
        return Err(link_invalid("MCP_LINK_INVALID", "invalid code_challenge"));
    }

    let code_challenge_method = req_param("code_challenge_method", 16)?;
    if code_challenge_method != "S256" {
        return Err(link_invalid(
            "MCP_LINK_INVALID",
            "unsupported code_challenge_method",
        ));
    }

    let resource = req_param("resource", MAX_RESOURCE_CHARS)?;
    let parsed_resource =
        Url::parse(&resource).map_err(|_| link_invalid("MCP_LINK_INVALID", "invalid resource"))?;
    if !same_origin(&parsed_resource, &gateway_url)
        || parsed_resource.path() != "/api/v1/mcp"
        || parsed_resource.query().is_some()
        || parsed_resource.fragment().is_some()
        || !parsed_resource.username().is_empty()
        || parsed_resource.password().is_some()
    {
        return Err(link_invalid("MCP_LINK_INVALID", "resource mismatch"));
    }

    Ok(FrozenMcpAuthorize {
        response_type,
        client_id,
        redirect_uri,
        scope,
        state,
        code_challenge,
        code_challenge_method,
        resource,
        session_id,
        created_at: Instant::now(),
    })
}

fn validate_redirect_url(
    redirect_url: &str,
    auth: &FrozenMcpAuthorize,
    approved: bool,
) -> Result<(), RelayError> {
    let expected = Url::parse(&auth.redirect_uri)
        .map_err(|_| RelayError::new(RelayErrorKind::Local, "invalid saved redirect_uri"))?;
    let actual = Url::parse(redirect_url).map_err(|_| {
        RelayError::new(
            RelayErrorKind::UnexpectedResponse,
            "invalid redirect_url from gateway",
        )
    })?;
    if actual.fragment().is_some()
        || !same_origin(&actual, &expected)
        || actual.path() != expected.path()
    {
        return Err(RelayError::new(
            RelayErrorKind::UnexpectedResponse,
            "redirect_url target does not match redirect_uri",
        ));
    }

    let mut code: Option<String> = None;
    let mut state: Option<String> = None;
    let mut error: Option<String> = None;
    for (k, v) in actual.query_pairs() {
        let (dup_msg, slot) = match k.as_ref() {
            "code" => ("duplicate code in redirect_url", &mut code),
            "state" => ("duplicate state in redirect_url", &mut state),
            "error" => ("duplicate error in redirect_url", &mut error),
            _ => continue,
        };
        if slot.replace(v.into_owned()).is_some() {
            return Err(RelayError::new(RelayErrorKind::UnexpectedResponse, dup_msg));
        }
    }

    if state.as_deref() != Some(auth.state.as_str()) {
        return Err(RelayError::new(
            RelayErrorKind::UnexpectedResponse,
            "state mismatch in redirect_url",
        ));
    }

    if approved {
        let Some(code_val) = code else {
            return Err(RelayError::new(
                RelayErrorKind::UnexpectedResponse,
                "missing authorization code in redirect_url",
            ));
        };
        if error.is_some() {
            return Err(RelayError::new(
                RelayErrorKind::UnexpectedResponse,
                "unexpected error on approved redirect_url",
            ));
        }
        let suffix = code_val.strip_prefix(MCP_CODE_PREFIX).unwrap_or("");
        if !code_val.starts_with(MCP_CODE_PREFIX)
            || !is_base64url_token(suffix, MCP_CODE_RANDOM_LEN)
        {
            return Err(RelayError::new(
                RelayErrorKind::UnexpectedResponse,
                "malformed mcp code in redirect_url",
            ));
        }
    } else if code.is_some() || error.as_deref() != Some("access_denied") {
        return Err(RelayError::new(
            RelayErrorKind::UnexpectedResponse,
            "unexpected redirect_url after denial",
        ));
    }

    Ok(())
}

async fn deliver_loopback_callback(redirect_url: &str) -> McpDeliveryKind {
    let Ok(http) = crate::proxy::http_client::no_redirect_for_url(redirect_url) else {
        return McpDeliveryKind::ToolGone;
    };
    match http
        .get(redirect_url)
        .timeout(LOOPBACK_DELIVERY_TIMEOUT)
        .send()
        .await
    {
        Ok(resp) if resp.status().as_u16() < 400 => McpDeliveryKind::Direct,
        Ok(_) => McpDeliveryKind::ToolError,
        Err(_) => McpDeliveryKind::ToolGone,
    }
}

fn find_orphan_grant_id(
    grants: &[GatewayMcpGrant],
    client_id: &str,
    started_at: DateTime<Utc>,
) -> Option<String> {
    let threshold = started_at - chrono::Duration::seconds(ORPHAN_LOOKBACK_SECS);
    grants
        .iter()
        .filter(|g| {
            g.client_id == client_id
                && g.revoked_at.as_deref().unwrap_or("").is_empty()
                && !g.invalidated
                && is_base64url_token(&g.id, GRANT_ID_LEN)
        })
        .filter_map(|g| {
            let parsed = DateTime::parse_from_rfc3339(&g.created_at)
                .ok()?
                .with_timezone(&Utc);
            (parsed >= threshold).then_some((parsed, g.id.clone()))
        })
        .max_by_key(|(ts, _)| *ts)
        .map(|(_, id)| id)
}

impl RelayAccount {
    /// 打开并预校验粘贴的 MCP OAuth 授权链接。
    pub async fn mcp_consent_open(&self, link: &str) -> Result<McpConsentPreview, RelayError> {
        let (session_id, email) = self.require_active_session_identity().await?;
        let auth = parse_mcp_authorize_link(link, self.client.origin(), session_id)?;

        // 校验资源与服务端实际下发一致
        let config: GatewayMcpConfig = self.authed(ApiRequest::get("/user/mcp/config")).await?;
        if config.resource.trim() != auth.resource {
            return Err(link_invalid(
                "MCP_LINK_INVALID",
                "mcp resource does not match server config",
            ));
        }

        let preview_req = ApiRequest::get("/user/mcp/authorize")
            .with_query("response_type", &auth.response_type)
            .with_query("client_id", &auth.client_id)
            .with_query("redirect_uri", &auth.redirect_uri)
            .with_query("scope", &auth.scope)
            .with_query("state", &auth.state)
            .with_query("code_challenge", &auth.code_challenge)
            .with_query("code_challenge_method", &auth.code_challenge_method)
            .with_query("resource", &auth.resource);
        let preview: GatewayConsentPreview = self.authed(preview_req).await?;

        let echo_ok = preview.client_id == auth.client_id
            && preview.redirect_uri == auth.redirect_uri
            && (preview.resource.is_empty() || preview.resource == auth.resource)
            && (preview.scope.is_empty() || preview.scope == "mcp" || preview.scope == auth.scope);
        if !echo_ok {
            return Err(RelayError::new(
                RelayErrorKind::UnexpectedResponse,
                "gateway authorize preview echoed mismatched fields",
            ));
        }

        let handle = Uuid::new_v4().simple().to_string();
        self.store_pending_mcp_consent(handle.clone(), auth.clone())
            .await;

        let parsed_redirect = Url::parse(&auth.redirect_uri)
            .map_err(|_| RelayError::new(RelayErrorKind::Local, "invalid saved redirect_uri"))?;
        let redirect_origin = parsed_redirect.origin().ascii_serialization();
        let client_name = {
            let trimmed = preview.client_name.trim();
            if trimmed.is_empty() {
                "MCP client".to_string()
            } else {
                trimmed.to_string()
            }
        };
        let client_id_short: String = preview.client_id.chars().take(24).collect();

        Ok(McpConsentPreview {
            handle,
            client_name,
            client_id_short,
            redirect_uri: auth.redirect_uri,
            redirect_origin,
            loopback: true,
            resource: auth.resource,
            email,
        })
    }

    /// 同意或拒绝一条已冻结的 MCP 授权请求，由 Rust 直接向本机回调递送结果。
    pub async fn mcp_consent_decide(
        &self,
        input: McpConsentDecideInput,
    ) -> Result<McpConsentOutcome, RelayError> {
        let auth = self.take_pending_mcp_consent(&input.handle).await?;
        let started_at = Utc::now();

        let body = json!({
            "authorization": {
                "response_type": auth.response_type,
                "client_id": auth.client_id,
                "redirect_uri": auth.redirect_uri,
                "scope": auth.scope,
                "state": auth.state,
                "code_challenge": auth.code_challenge,
                "code_challenge_method": auth.code_challenge_method,
                "resource": auth.resource,
            },
            "approved": input.approved,
            "scope": "user",
            "read_only": input.read_only,
        });

        let decision: GatewayConsentDecision = self
            .authed(ApiRequest::post("/user/mcp/authorize", body))
            .await?;
        validate_redirect_url(&decision.redirect_url, &auth, input.approved)?;

        let delivery = deliver_loopback_callback(&decision.redirect_url).await;
        drop(decision);

        let mut grant_revoked = false;
        if input.approved && delivery == McpDeliveryKind::ToolGone {
            if let Ok(grants) = self
                .authed::<Vec<GatewayMcpGrant>>(ApiRequest::get("/user/mcp/grants"))
                .await
            {
                if let Some(grant_id) = find_orphan_grant_id(&grants, &auth.client_id, started_at) {
                    if self
                        .authed::<serde_json::Value>(ApiRequest::delete(format!(
                            "/user/mcp/grants/{grant_id}"
                        )))
                        .await
                        .is_ok()
                    {
                        grant_revoked = true;
                    }
                }
            }
        }

        Ok(McpConsentOutcome {
            approved: input.approved,
            delivery,
            grant_revoked,
        })
    }

    async fn require_active_session_identity(&self) -> Result<(u64, String), RelayError> {
        let mut state = self.state.lock().await;
        self.ensure_loaded(&mut state);
        let session = state
            .session
            .as_ref()
            .ok_or_else(RelayError::not_signed_in)?;
        let email = session
            .user
            .as_ref()
            .map(|u| u.email.clone())
            .unwrap_or_default();
        Ok((session.id(), email))
    }

    async fn store_pending_mcp_consent(&self, handle: String, auth: FrozenMcpAuthorize) {
        let mut state = self.state.lock().await;
        let now = Instant::now();
        state
            .pending_mcp_consents
            .retain(|_, v| now.duration_since(v.created_at) <= CONSENT_TTL);
        while state.pending_mcp_consents.len() >= MAX_PENDING_CONSENTS {
            let oldest = state
                .pending_mcp_consents
                .iter()
                .min_by_key(|(_, v)| v.created_at)
                .map(|(k, _)| k.clone());
            match oldest {
                Some(k) => {
                    state.pending_mcp_consents.remove(&k);
                }
                None => break,
            }
        }
        state.pending_mcp_consents.insert(handle, auth);
    }

    async fn take_pending_mcp_consent(
        &self,
        handle: &str,
    ) -> Result<FrozenMcpAuthorize, RelayError> {
        let mut state = self.state.lock().await;
        self.ensure_loaded(&mut state);
        let current_session_id = state
            .session
            .as_ref()
            .ok_or_else(RelayError::not_signed_in)?
            .id();
        let entry = state
            .pending_mcp_consents
            .remove(handle.trim())
            .ok_or_else(|| link_invalid("MCP_CONSENT_EXPIRED", "consent handle missing or used"))?;
        if entry.session_id != current_session_id
            || Instant::now().duration_since(entry.created_at) > CONSENT_TTL
        {
            return Err(link_invalid(
                "MCP_CONSENT_EXPIRED",
                "consent handle has expired",
            ));
        }
        Ok(entry)
    }
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    const ORIGIN: &str = "https://sub2api.luchikey.com";
    const CHALLENGE: &str = "0123456789abcdef0123456789abcdef0123456789a";

    fn build_authorize_url(
        base_origin: &str,
        redirect_uri: &str,
        resource: &str,
        scope: &str,
        state: &str,
    ) -> String {
        let mut url = Url::parse(&format!("{base_origin}/oauth/mcp/authorize")).unwrap();
        url.query_pairs_mut()
            .append_pair("response_type", "code")
            .append_pair("client_id", "mcp_client_abc123")
            .append_pair("redirect_uri", redirect_uri)
            .append_pair("scope", scope)
            .append_pair("state", state)
            .append_pair("code_challenge", CHALLENGE)
            .append_pair("code_challenge_method", "S256")
            .append_pair("resource", resource);
        url.to_string()
    }

    fn valid_authorize_url() -> String {
        build_authorize_url(
            ORIGIN,
            "http://127.0.0.1:54321/callback",
            "https://sub2api.luchikey.com/api/v1/mcp",
            "mcp",
            "st_123",
        )
    }

    #[test]
    fn accepts_both_authorize_url_forms_and_luchikey_deeplink() {
        let direct = parse_mcp_authorize_link(&valid_authorize_url(), ORIGIN, 1).unwrap();
        assert_eq!(direct.client_id, "mcp_client_abc123");
        assert_eq!(direct.redirect_uri, "http://127.0.0.1:54321/callback");

        let parsed_direct = Url::parse(&valid_authorize_url()).unwrap();
        let rel = format!("/oauth/mcp/authorize?{}", parsed_direct.query().unwrap());
        let mut login_url = Url::parse(&format!("{ORIGIN}/login")).unwrap();
        login_url.query_pairs_mut().append_pair("redirect", &rel);
        let wrapped = parse_mcp_authorize_link(login_url.as_str(), ORIGIN, 1).unwrap();
        assert_eq!(wrapped.state, "st_123");

        let deep = format!(
            "luchikey://v1/mcp-authorize?{}",
            parsed_direct.query().unwrap()
        );
        let parsed_deep = parse_mcp_authorize_link(&deep, ORIGIN, 1).unwrap();
        assert_eq!(
            parsed_deep.resource,
            "https://sub2api.luchikey.com/api/v1/mcp"
        );
    }

    #[test]
    fn refuses_bad_authorize_links_and_non_loopback_redirects() {
        // 缺少或多余参数
        assert!(
            parse_mcp_authorize_link(&format!("{ORIGIN}/oauth/mcp/authorize"), ORIGIN, 1).is_err()
        );
        let extra = format!("{}&extra=1", valid_authorize_url());
        assert!(parse_mcp_authorize_link(&extra, ORIGIN, 1).is_err());
        let repeated = format!("{}&state=other", valid_authorize_url());
        assert!(parse_mcp_authorize_link(&repeated, ORIGIN, 1).is_err());

        // ccswitch 协议与外站链接
        let parsed_direct = Url::parse(&valid_authorize_url()).unwrap();
        let q = parsed_direct.query().unwrap();
        assert!(
            parse_mcp_authorize_link(&format!("ccswitch://v1/mcp-authorize?{q}"), ORIGIN, 1)
                .is_err()
        );
        assert!(parse_mcp_authorize_link(
            &format!("https://evil.example/oauth/mcp/authorize?{q}"),
            ORIGIN,
            1
        )
        .is_err());

        // 非本机回环或 https redirect_uri
        for bad_redirect in [
            "https://127.0.0.1:54321/callback",
            "http://example.com:8080/callback",
            "http://127.0.0.1/callback",
            "http://user@127.0.0.1:54321/callback",
        ] {
            let bad = build_authorize_url(
                ORIGIN,
                bad_redirect,
                "https://sub2api.luchikey.com/api/v1/mcp",
                "mcp",
                "st_123",
            );
            let err = parse_mcp_authorize_link(&bad, ORIGIN, 1).unwrap_err();
            assert_eq!(
                err.reason.as_deref(),
                Some("MCP_REDIRECT_NOT_LOOPBACK"),
                "{bad_redirect}"
            );
        }

        // 错误 resource
        let bad_resource = build_authorize_url(
            ORIGIN,
            "http://127.0.0.1:54321/callback",
            "https://evil.example/api/v1/mcp",
            "mcp",
            "st_123",
        );
        assert!(parse_mcp_authorize_link(&bad_resource, ORIGIN, 1).is_err());
    }

    #[test]
    fn checks_gateway_redirect_url_strictly() {
        let auth = parse_mcp_authorize_link(&valid_authorize_url(), ORIGIN, 1).unwrap();
        let ok_code = format!("{MCP_CODE_PREFIX}{CHALLENGE}");
        assert!(validate_redirect_url(
            &format!("http://127.0.0.1:54321/callback?code={ok_code}&state=st_123"),
            &auth,
            true
        )
        .is_ok());
        assert!(validate_redirect_url(
            "http://127.0.0.1:54321/callback?error=access_denied&state=st_123",
            &auth,
            false
        )
        .is_ok());

        for bad in [
            format!("http://127.0.0.1:9999/callback?code={ok_code}&state=st_123"),
            format!("http://127.0.0.1:54321/other?code={ok_code}&state=st_123"),
            "http://127.0.0.1:54321/callback?state=st_123".to_string(),
            format!("http://127.0.0.1:54321/callback?code={ok_code}&code={ok_code}&state=st_123"),
            format!("http://127.0.0.1:54321/callback?code={ok_code}&state=st_123#frag"),
            "http://127.0.0.1:54321/callback?code=bad&state=st_123".to_string(),
        ] {
            assert!(validate_redirect_url(&bad, &auth, true).is_err(), "{bad}");
        }
    }

    #[test]
    fn selects_newest_orphan_grant_within_window() {
        let started = Utc::now();
        let ok_id_a = "A".repeat(43);
        let ok_id_b = "B".repeat(43);
        let grants = vec![
            GatewayMcpGrant {
                id: "C".repeat(43),
                client_id: "mcp_client_abc123".into(),
                created_at: (started - chrono::Duration::minutes(5)).to_rfc3339(),
                revoked_at: None,
                invalidated: false,
            },
            GatewayMcpGrant {
                id: ok_id_a,
                client_id: "mcp_client_abc123".into(),
                created_at: (started + chrono::Duration::seconds(1)).to_rfc3339(),
                revoked_at: None,
                invalidated: false,
            },
            GatewayMcpGrant {
                id: ok_id_b.clone(),
                client_id: "mcp_client_abc123".into(),
                created_at: (started + chrono::Duration::seconds(2)).to_rfc3339(),
                revoked_at: None,
                invalidated: false,
            },
        ];
        assert_eq!(
            find_orphan_grant_id(&grants, "mcp_client_abc123", started),
            Some(ok_id_b)
        );
    }
}
