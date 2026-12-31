//! Codex Responses API WebSocket proxy (`/v1/responses` over RFC 6455).
//!
//! Enables native bidirectional WebSocket passthrough for Codex CLI / Desktop when
//! the active route targets a Responses-WS-capable upstream (LuchiKey 3-domain
//! gateways `*.luchi.cc` / `*.luchikey.cn` / `*.luchikey.com`, OpenAI official
//! `api.openai.com` / `chatgpt.com`, or custom providers declaring
//! `supports_websockets = true` without Chat/Anthropic format transforms).
//!
//! Key invariants:
//! - Non-upgrade GET requests, non-WS targets, transform routes, Stack mode,
//!   privacy-filter-enabled routes, managed `codex_oauth` cards, official routes
//!   with `codex_quota_protection` enabled, and providers with
//!   `local_proxy_request_overrides.body` or `UpstreamStreamMode` receive a clean
//!   `426 Upgrade Required` so Codex transparently falls back to HTTP/SSE without
//!   bypassing account boundaries, quota protection, or per-request rewrites.
//! - Upstream handshake happens *before* upgrading the client socket so upstream
//!   `426` / `404` / `405` / `501` responses propagate cleanly as `426`, and
//!   LuchiKey 3-domain failover rotates transparently on TCP/TLS/502/503/504, except
//!   when the gateway itself sent that status (every domain leads to the same gateway).
//! - A route change closes the tunnel only between answers, never in the middle of one.
//! - Uses pure `rustls` (`webpki-roots` + `rustls-native-certs`) over direct TCP,
//!   HTTP/HTTPS `CONNECT`, or SOCKS5/SOCKS5h proxies with `TCP_NODELAY`.
//! - Uploads to the LuchiKey gateway are compressed (permessage-deflate, see `ws_deflate`)
//!   when it agrees in the handshake; `LUCHIKEY_DISABLE_REQUEST_GZIP=1` turns that off.
//! - Messages are relayed verbatim with zero buffering delay while passively
//!   observing `response.create` / `response.output_*` / `response.completed` /
//!   `response.failed` JSON frames for per-turn TTFT and usage logging.

use super::{
    forwarder::ActiveConnectionGuard,
    handler_config::{codex_stream_usage_event_filter, CODEX_PARSER_CONFIG},
    providers::{
        is_codex_official_provider, should_convert_codex_responses_to_anthropic,
        should_convert_codex_responses_to_chat, CodexAdapter, ProviderAdapter,
    },
    request_compression::{
        is_luchikey_gateway_host, luchikey_gateway_family_and_domain,
        luchikey_gateway_host_for_domain, upload_compression_disabled,
    },
    response_processor::{log_usage_internal, usage_logging_enabled, SseUsageCollector},
    server::ProxyState,
    ws_deflate::{compress_message, deflate_accepted, InflateStream, DEFLATE_OFFER},
    ProxyError,
};
use crate::app_config::AppType;
use crate::provider::Provider;
use axum::{
    extract::ws::{
        rejection::WebSocketUpgradeRejection, CloseFrame as AxumCloseFrame, Message as AxumMessage,
        WebSocket, WebSocketUpgrade,
    },
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode, Uri},
    response::{IntoResponse, Response},
    Json,
};
use base64::Engine as _;
use futures::{stream::SplitSink, SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::borrow::Cow;
use std::collections::VecDeque;
use std::future::Future;
use std::net::IpAddr;
use std::pin::Pin;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering},
    Arc, Mutex, OnceLock,
};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};
use tokio::io::{
    AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader,
    ReadBuf,
};
use tokio::net::TcpStream;
use tokio_tungstenite::{
    tungstenite::{
        self,
        protocol::{
            frame::coding::CloseCode as TsCloseCode, CloseFrame as TsCloseFrame, WebSocketConfig,
        },
        Message as TsMessage,
    },
    WebSocketStream,
};

const PROXY_AUTH_PLACEHOLDER: &str = "PROXY_MANAGED";
const WS_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const WS_DEFAULT_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(30);
/// Per-candidate handshake budget for non-final LuchiKey mirrors (5 domains × 4s = 20s).
const WS_MULTI_DOMAIN_HANDSHAKE_BUDGET: Duration = Duration::from_secs(4);
/// Total budget across all 5 LuchiKey mirrors so `.org` and `luchikeyai.com` remain reachable
/// even if earlier domains time out.
const WS_MULTI_DOMAIN_TOTAL_BUDGET: Duration = Duration::from_secs(20);
/// How many mirrors have to leave the upgrade unanswered before the network is taken to
/// filter WebSocket.
const WS_FILTERED_AFTER: usize = 3;
/// How long new Codex sessions go straight to HTTP after that. Short enough that moving to
/// another network brings WebSocket back on its own.
const WS_FILTERED_MEMORY: Duration = Duration::from_secs(10 * 60);
const WS_CLOSE_GRACE_TIMEOUT: Duration = Duration::from_millis(250);
const WS_MAX_MESSAGE_BYTES: usize = 64 * 1024 * 1024;
/// Codex sends each message as one frame and inflated messages arrive as one frame, so a
/// lower frame limit would only reject messages the gateway accepts (its limit is 64 MiB).
const WS_MAX_FRAME_BYTES: usize = WS_MAX_MESSAGE_BYTES;
const WS_MAX_WRITE_BUFFER_BYTES: usize = 64 * 1024 * 1024;
/// Upper bound on HTTP CONNECT proxy response header lines / bytes.
const MAX_CONNECT_HEADER_LINES: usize = 64;
const MAX_CONNECT_HEADER_BYTES: usize = 16 * 1024;
const PROXY_TCP_CONN_REFUSED_PREFIX: &str = "Proxy TCP connect refused: ";

fn format_ws_dial_error_chain(
    err: &(dyn std::error::Error + 'static),
    default_kind: Option<super::error::NetworkErrorKind>,
    context: &str,
) -> String {
    let mut kind = super::error::classify_error_chain(err);
    if kind == super::error::NetworkErrorKind::Other {
        if let Some(fallback) = default_kind {
            kind = fallback;
        }
    }
    let chain = super::error::describe_error_chain(err);
    let detail = if context.is_empty() {
        chain
    } else {
        format!("{context}: {chain}")
    };
    super::error::format_classified_network_error(kind, &detail)
}

/// Process-wide count of WebSocket turns currently generating upstream.
static ACTIVE_WS_TURNS_IN_FLIGHT: AtomicU64 = AtomicU64::new(0);

/// Returns the number of active WebSocket response turns currently in flight.
pub(crate) fn active_ws_turns_in_flight() -> u64 {
    ACTIVE_WS_TURNS_IN_FLIGHT.load(Ordering::Acquire)
}

/// Process-wide count of open Codex WebSocket tunnels holding an `ActiveConnectionGuard`.
static ACTIVE_WS_TUNNELS: AtomicU64 = AtomicU64::new(0);

/// Returns the number of currently open Codex WebSocket tunnels.
pub(crate) fn active_ws_tunnels() -> u64 {
    ACTIVE_WS_TUNNELS.load(Ordering::Acquire)
}

/// RAII guard mirroring an open WebSocket tunnel alongside `ActiveConnectionGuard`.
/// Automatically decrements `ACTIVE_WS_TUNNELS` on drop so aborts, panics, failed upgrades,
/// or sudden socket closes can never leak the counter.
struct ActiveWsTunnelGuard;

impl ActiveWsTunnelGuard {
    fn acquire() -> Self {
        ACTIVE_WS_TUNNELS.fetch_add(1, Ordering::AcqRel);
        Self
    }
}

impl Drop for ActiveWsTunnelGuard {
    fn drop(&mut self) {
        let _ = ACTIVE_WS_TUNNELS.fetch_update(Ordering::AcqRel, Ordering::Acquire, |current| {
            Some(current.saturating_sub(1))
        });
    }
}

/// Couples `ActiveConnectionGuard` and `ActiveWsTunnelGuard` with a strict acquire/drop order:
/// acquires `active_connections` first then `ACTIVE_WS_TUNNELS`, and drops `ACTIVE_WS_TUNNELS`
/// first then `active_connections` (struct fields drop in declaration order), guaranteeing
/// `active_connections >= ACTIVE_WS_TUNNELS` at every instant so an idle WS tunnel close can
/// never transiently under-count a concurrent HTTP request.
struct WsTunnelConnectionGuard {
    _tunnel_guard: ActiveWsTunnelGuard,
    _connection_guard: ActiveConnectionGuard,
}

impl WsTunnelConnectionGuard {
    fn acquire(counters: Arc<super::types::ProxyStatusCounters>) -> Self {
        let _connection_guard = ActiveConnectionGuard::acquire(counters);
        let _tunnel_guard = ActiveWsTunnelGuard::acquire();
        Self {
            _tunnel_guard,
            _connection_guard,
        }
    }
}

/// RAII guard for a single in-flight WebSocket response turn.
/// Automatically decrements `ACTIVE_WS_TURNS_IN_FLIGHT` on drop so aborts, panics, or
/// sudden socket closes can never leak the counter.
struct ActiveWsTurnGuard;

impl ActiveWsTurnGuard {
    fn acquire() -> Self {
        ACTIVE_WS_TURNS_IN_FLIGHT.fetch_add(1, Ordering::AcqRel);
        Self
    }
}

impl Drop for ActiveWsTurnGuard {
    fn drop(&mut self) {
        let _ = ACTIVE_WS_TURNS_IN_FLIGHT.fetch_update(
            Ordering::AcqRel,
            Ordering::Acquire,
            |current| Some(current.saturating_sub(1)),
        );
    }
}

/// Hop-by-hop and WebSocket-handshake headers stripped from inbound requests before
/// dialing upstream (fresh WS handshake headers are generated by `tokio-tungstenite`).
const STRIPPED_INBOUND_WS_HEADERS: &[&str] = &[
    "host",
    "connection",
    "upgrade",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "trailers",
    "transfer-encoding",
    "content-length",
    "accept-encoding",
    "sec-websocket-key",
    "sec-websocket-version",
    "sec-websocket-extensions",
    "origin",
];

/// Upstream 101 response hop-by-hop / WS handshake headers that must NOT be copied onto Axum's 101 response.
/// Supplier fingerprint headers (including `x-amzn-errortype`, `anthropic-ratelimit-*`, and non-OAuth `x-codex-*`)
/// are stripped via `super::response_processor::is_stripped_upstream_supplier_header`.
const STRIPPED_UPSTREAM_101_HEADERS: &[&str] = &[
    "connection",
    "upgrade",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "trailers",
    "transfer-encoding",
    "content-length",
    "sec-websocket-accept",
    "sec-websocket-protocol",
    "sec-websocket-extensions",
];

/// Standard `426 Upgrade Required` response instructing Codex to fall back to HTTP/SSE.
pub(crate) fn upgrade_required_response() -> Response {
    (
        StatusCode::UPGRADE_REQUIRED,
        [(header::UPGRADE, "HTTP/1.1")],
        Json(json!({
            "error": {
                "type": "invalid_request_error",
                "code": "websocket_not_supported",
                "param": Value::Null,
                "fallback_transport": "http",
                "message": "LuchiKey 本地路由当前目标不支持 /v1/responses WebSocket，请自动回退至 HTTP/SSE。(The active LuchiKey local route target does not support Responses over WebSocket; falling back to HTTP/SSE.)",
            }
        })),
    )
        .into_response()
}

fn has_managed_codex_oauth_account(provider: &Provider) -> bool {
    provider.is_codex_oauth()
        || provider
            .meta
            .as_ref()
            .and_then(|meta| meta.managed_account_id_for("codex_oauth"))
            .is_some_and(|account_id| !account_id.trim().is_empty())
}

fn provider_has_local_proxy_body_override(provider: &Provider) -> bool {
    provider
        .meta
        .as_ref()
        .and_then(|meta| meta.local_proxy_request_overrides.as_ref())
        .is_some_and(|overrides| overrides.body.is_some())
}

/// Whether `provider` can speak native OpenAI Responses WebSocket (`/v1/responses` WS)
/// through the local proxy without format conversion or per-request body rewrites.
///
/// Single source of truth shared by the WS proxy handler and Codex config emission
/// (`codex_direct`, `codex_terminal`).
pub(crate) fn provider_supports_native_responses_ws(provider: &Provider) -> bool {
    if should_convert_codex_responses_to_chat(provider, "/v1/responses")
        || should_convert_codex_responses_to_anthropic(provider, "/v1/responses")
        || provider.is_github_copilot()
        || provider.is_xai_oauth()
        || has_managed_codex_oauth_account(provider)
        || provider_has_local_proxy_body_override(provider)
        || super::upstream_stream_mode::UpstreamStreamMode::for_provider(provider).is_some()
    {
        return false;
    }

    let explicit = extract_provider_explicit_supports_websockets(provider);
    if explicit == Some(false) {
        return false;
    }

    if is_codex_official_provider(provider) {
        return true;
    }

    if explicit == Some(true) {
        return true;
    }

    let Ok(base_url) = CodexAdapter::new().extract_base_url(provider) else {
        return false;
    };
    base_url_supports_native_responses_ws(&base_url)
}

#[derive(Debug, Clone, Copy)]
struct OfficialWsPolicy {
    without_official_login: bool,
    quota_protection_enabled: bool,
}

#[cfg(test)]
static TEST_QUOTA_PROTECTION_OVERRIDE: std::sync::atomic::AtomicU8 =
    std::sync::atomic::AtomicU8::new(0);

impl OfficialWsPolicy {
    fn from_settings() -> Self {
        let settings = crate::settings::get_settings();
        let quota_protection_enabled = {
            #[cfg(test)]
            {
                match TEST_QUOTA_PROTECTION_OVERRIDE.load(std::sync::atomic::Ordering::SeqCst) {
                    1 => false,
                    2 => true,
                    _ => settings.codex_quota_protection.enabled,
                }
            }
            #[cfg(not(test))]
            {
                settings.codex_quota_protection.enabled
            }
        };
        Self {
            without_official_login: settings.codex_proxy_without_official_login,
            quota_protection_enabled,
        }
    }
}

fn official_ws_requires_http_fallback(
    provider: &Provider,
    headers: &HeaderMap,
    policy: OfficialWsPolicy,
) -> bool {
    has_managed_codex_oauth_account(provider)
        || policy.without_official_login
        || policy.quota_protection_enabled
        || !has_valid_official_bearer_token(headers)
}

fn base_url_supports_native_responses_ws(base_url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(base_url.trim()) else {
        return false;
    };
    if !matches!(parsed.scheme(), "https" | "http" | "wss" | "ws") {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    is_luchikey_gateway_host(host) || is_openai_official_ws_host(host)
}

fn is_openai_official_ws_host(host: &str) -> bool {
    let normalized = host.trim().trim_end_matches('.').to_ascii_lowercase();
    matches!(normalized.as_str(), "api.openai.com" | "chatgpt.com")
}

/// Read an explicit `supports_websockets` boolean from `provider.settings_config`
/// (JSON top-level or active TOML `[model_providers.<id>]` / top-level).
fn extract_provider_explicit_supports_websockets(provider: &Provider) -> Option<bool> {
    if let Some(flag) = provider
        .settings_config
        .get("supports_websockets")
        .or_else(|| provider.settings_config.get("supportsWebsockets"))
        .and_then(Value::as_bool)
    {
        return Some(flag);
    }

    let config_str = provider
        .settings_config
        .get("config")
        .and_then(Value::as_str)?;
    let doc: toml::Value = config_str.parse().ok()?;
    let selector = doc
        .get("model_provider")
        .and_then(toml::Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if let Some(table_flag) = selector
        .and_then(|id| {
            doc.get("model_providers")?
                .as_table()?
                .get(id)?
                .as_table()?
                .get("supports_websockets")?
                .as_bool()
        })
        .or_else(|| {
            if selector.is_none() {
                doc.get("model_providers")?
                    .as_table()?
                    .get("custom")?
                    .as_table()?
                    .get("supports_websockets")?
                    .as_bool()
            } else {
                None
            }
        })
    {
        return Some(table_flag);
    }

    doc.get("supports_websockets")
        .and_then(toml::Value::as_bool)
}

// ============================================================================
// LuchiKey 3-domain sticky failover state (shared with HTTP forwarder)
// ============================================================================

pub(crate) type WsLuchiKeyDomainHealth = super::forwarder::LuchiKeyDomainHealth;
type DomainFailoverPlan<'a> = super::forwarder::DomainFailoverPlan<'a>;

fn global_ws_luchikey_domain_health() -> &'static WsLuchiKeyDomainHealth {
    super::forwarder::global_luchikey_domain_health()
}

fn split_luchikey_gateway_host(host: &str) -> Option<(String, usize)> {
    luchikey_gateway_family_and_domain(host)
}

fn rewrite_uri_for_host(uri: &Uri, target_host: &str) -> Option<(Uri, String, String)> {
    let mut parts = uri.clone().into_parts();
    let old_authority = parts.authority.as_ref()?;
    let userinfo = old_authority.as_str().split_once('@').map(|(u, _)| u);
    let port = old_authority.port_u16();
    let host_header = match port {
        Some(p) => format!("{target_host}:{p}"),
        None => target_host.to_string(),
    };
    let authority_str = match userinfo {
        Some(u) => format!("{u}@{host_header}"),
        None => host_header.clone(),
    };
    parts.authority = Some(authority_str.parse().ok()?);
    let new_uri = Uri::from_parts(parts).ok()?;
    let new_url = new_uri.to_string();
    Some((new_uri, new_url, host_header))
}

// ============================================================================
// Inbound WS Route Handler
// ============================================================================

fn has_published_codex_stack_members(db: &crate::database::Database) -> bool {
    let store = crate::live::engine::DeviceStore::for_device();
    let Ok(mode) = crate::mode::state::mode_state(&store, AppType::Codex.as_str()) else {
        return false;
    };
    if !mode.is_proxy() {
        return false;
    }
    let Ok(stack) = crate::mode::state::stack(&store, AppType::Codex.as_str()) else {
        return false;
    };
    if !stack.enabled {
        return false;
    }
    crate::mode::stack::members(db, &AppType::Codex, &stack, mode.proxy_route.as_deref())
        .map(|members| {
            members
                .into_iter()
                .any(|m| !m.route && !m.model_ids.is_empty())
        })
        .unwrap_or(false)
}

/// Handle `GET /v1/responses`, `/responses`, `/v1/v1/responses`, `/codex/v1/responses`.
pub async fn handle_responses_websocket(
    state: ProxyState,
    uri: Uri,
    headers: HeaderMap,
    ws: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
) -> Response {
    let Ok(ws_upgrade) = ws else {
        return upgrade_required_response();
    };

    // 1. Load routing snapshot, Stack mode, and privacy filter state.
    let app_config = match state.db.get_proxy_config_for_app(&AppType::Codex).await {
        Ok(cfg) => cfg,
        Err(e) => {
            log::warn!("[Codex WS] Failed to read proxy_config: {e}");
            return upgrade_required_response();
        }
    };

    let auto_failover = app_config.auto_failover_enabled;
    let snapshot = state
        .db
        .run_blocking(move |db| {
            let stack_mode = crate::mode::stack::stack_mode_now(&AppType::Codex);
            let has_stack_members = stack_mode && has_published_codex_stack_members(db);
            let effective_failover = auto_failover && !stack_mode;
            let privacy_filter = db.get_privacy_filter_config().unwrap_or_default();
            let providers = if has_stack_members {
                (None, Vec::new())
            } else {
                crate::mode::current::routing_providers(db, &AppType::Codex, effective_failover)?
            };
            Ok((
                has_stack_members,
                effective_failover,
                privacy_filter,
                providers,
            ))
        })
        .await;

    let (has_stack_members, effective_failover, privacy_filter, (current_provider, queue)) =
        match snapshot {
            Ok(v) => v,
            Err(e) => {
                log::warn!("[Codex WS] Failed to load routing snapshot: {e}");
                return upgrade_required_response();
            }
        };

    // Stack mode with published non-route members routes per-turn by body.model
    // (`ccs-<key>/<model>`), and privacy filter redacts JSON payloads per request:
    // fall back cleanly to HTTP/SSE.
    if has_stack_members || privacy_filter.enabled {
        log::debug!(
            "[Codex WS] Falling back to HTTP/SSE (has_stack_members={has_stack_members}, privacy_filter={})",
            privacy_filter.enabled
        );
        return upgrade_required_response();
    }

    let providers = match state
        .provider_router
        .select_providers_from_snapshot(
            &AppType::Codex,
            current_provider,
            queue,
            effective_failover,
        )
        .await
    {
        Ok(list) if !list.is_empty() => list,
        Ok(_) | Err(_) => return upgrade_required_response(),
    };

    let (listen_address, listen_port) = {
        let status = state.status.read().await;
        (status.address.clone(), status.port)
    };
    let adapter = CodexAdapter::new();
    let handshake_timeout = if effective_failover && app_config.streaming_first_byte_timeout > 0 {
        Duration::from_secs(app_config.streaming_first_byte_timeout as u64)
    } else {
        WS_DEFAULT_HANDSHAKE_TIMEOUT
    };

    // 2-5. Iterate over the failover queue (or only providers[0] when failover is disabled).
    //      Match HTTP forwarder semantics: fail over on 5xx (except 501), 401/403/429/408/409,
    //      Transport errors, and HalfOpen circuit rejections; stop immediately on 400/422/499,
    //      WsDialError::Filtered, or official Codex routes (`TP-M3-02`, `TP-M3-07`).
    let candidates: &[Provider] = if effective_failover {
        &providers
    } else {
        &providers[..1]
    };

    let mut chosen: Option<(Provider, DialedUpstreamWs, bool)> = None;
    let mut last_error_response: Option<Response> = None;
    let mut saw_circuit_rejected = false;

    for (idx, provider) in candidates.iter().enumerate() {
        let has_more = idx + 1 < candidates.len();

        if !provider_supports_native_responses_ws(provider) {
            log::debug!(
                "[Codex WS] Provider '{}' does not support native Responses WS",
                provider.name
            );
            if idx == 0 {
                // Respect the healthy primary provider's HTTP-only boundary: fall back to HTTP/SSE
                // instead of silently shifting primary traffic onto a backup provider.
                return upgrade_required_response();
            }
            continue;
        }

        let is_official = is_codex_official_provider(provider);
        if is_official
            && official_ws_requires_http_fallback(
                provider,
                &headers,
                OfficialWsPolicy::from_settings(),
            )
        {
            log::debug!(
                "[Codex WS] Official route '{}' requires HTTP/SSE fallback (managed_oauth/quota_protection/auth policy)",
                provider.name
            );
            if idx == 0 {
                return upgrade_required_response();
            }
            continue;
        }

        let base_url = match adapter.extract_base_url(provider) {
            Ok(url) => url,
            Err(e) => {
                log::warn!(
                    "[Codex WS] Failed to extract base_url for '{}': {e}",
                    provider.name
                );
                if effective_failover && !is_official && has_more {
                    continue;
                }
                return upgrade_required_response();
            }
        };
        let (http_url, ws_uri) = match build_upstream_ws_target(&adapter, provider, &base_url, &uri)
        {
            Ok(target) => target,
            Err(e) => {
                log::warn!(
                    "[Codex WS] Invalid upstream URL for '{}': {e}",
                    provider.name
                );
                if effective_failover && !is_official && has_more {
                    continue;
                }
                return upgrade_required_response();
            }
        };

        if let Err(err) =
            super::upstream_guard::reject_self_forwarding(&http_url, &listen_address, listen_port)
                .await
        {
            log::warn!("[Codex WS] Blocked self-forwarding loop: {err}");
            let resp = ws_error_response(
                StatusCode::BAD_GATEWAY,
                "upstream_self_forwarding",
                &err.to_string(),
            );
            if effective_failover && !is_official && has_more {
                last_error_response = Some(resp);
                continue;
            }
            return resp;
        }

        let outbound_headers =
            match build_outbound_ws_headers(&headers, provider, &adapter, is_official) {
                Ok(h) => h,
                Err(err) => {
                    log::warn!("[Codex WS] Failed to prepare outbound headers: {err}");
                    if effective_failover && !is_official && has_more {
                        continue;
                    }
                    return upgrade_required_response();
                }
            };
        if is_managed_or_official_host(ws_uri.host())
            && headers_contain_proxy_placeholder(&outbound_headers)
        {
            return upgrade_required_response();
        }

        let permit = if effective_failover {
            let permit = state
                .provider_router
                .allow_provider_request(&provider.id, &AppType::Codex)
                .await;
            if !permit.allowed {
                log::debug!(
                    "[Codex WS] Circuit breaker rejected '{}' (open/HalfOpen busy); trying next provider",
                    provider.name
                );
                saw_circuit_rejected = true;
                continue;
            }
            Some(permit)
        } else {
            None
        };

        // Dial upstream WS *before* upgrading the client socket so 426 / 502 / multi-provider failover work cleanly.
        let dial_result = dial_upstream_ws_with_failover(
            &ws_uri,
            &outbound_headers,
            handshake_timeout,
            global_ws_luchikey_domain_health(),
        )
        .await;

        match dial_result {
            Ok(dialed) => {
                if let Some(permit) = permit {
                    if permit.used_half_open_permit {
                        let _ = state
                            .provider_router
                            .record_result(&provider.id, &AppType::Codex, true, true, None)
                            .await;
                    } else {
                        let router = state.provider_router.clone();
                        let provider_id = provider.id.clone();
                        tokio::spawn(async move {
                            let _ = router
                                .record_result(&provider_id, &AppType::Codex, false, true, None)
                                .await;
                        });
                    }
                }
                let from_gateway =
                    super::forwarder::is_luchikey_gateway_answer(dialed.response.headers())
                        || ws_uri.host().is_some_and(is_luchikey_gateway_host);
                chosen = Some((provider.clone(), dialed, from_gateway));
                break;
            }
            Err(WsDialError::FallbackToHttp(reason)) => {
                log::info!(
                    "[Codex WS] Upstream requested HTTP fallback for '{}': {reason}",
                    provider.name
                );
                return upgrade_required_response();
            }
            // Not a failure of the provider: the same request goes through over HTTP, so the
            // circuit breaker must not hear about it and we must not fail over onto a backup.
            Err(WsDialError::Filtered(reason)) => {
                log::warn!(
                    "[Codex WS] This network filters WebSocket, using HTTP for '{}': {reason}",
                    provider.name
                );
                return upgrade_required_response();
            }
            Err(WsDialError::UpstreamHttp {
                status,
                message,
                error_code,
                error_type,
                retry_after,
                should_retry,
                ..
            }) => {
                let retryable = !is_official && is_ws_provider_retryable_status(status);
                if retryable {
                    if let Some(permit) = permit {
                        let _ = state
                            .provider_router
                            .record_result(
                                &provider.id,
                                &AppType::Codex,
                                permit.used_half_open_permit,
                                false,
                                Some(message.clone()),
                            )
                            .await;
                    }
                }
                log::warn!(
                    "[Codex WS] Upstream rejected handshake for '{}' with HTTP {}: {message}",
                    provider.name,
                    status.as_u16()
                );
                let resp = ws_upstream_http_error_response(
                    status,
                    error_type.as_deref(),
                    error_code.as_deref(),
                    &message,
                    retry_after.as_deref(),
                    should_retry.as_deref(),
                );
                if effective_failover && retryable && has_more {
                    log::warn!(
                        "[Codex WS] Provider '{}' failed with retryable HTTP {}; failing over to next provider ({}/{})",
                        provider.name,
                        status.as_u16(),
                        idx + 1,
                        candidates.len()
                    );
                    last_error_response = Some(resp);
                    continue;
                }
                return resp;
            }
            Err(WsDialError::Transport {
                is_timeout,
                message,
                ..
            }) => {
                if !is_official {
                    if let Some(permit) = permit {
                        let _ = state
                            .provider_router
                            .record_result(
                                &provider.id,
                                &AppType::Codex,
                                permit.used_half_open_permit,
                                false,
                                Some(message.clone()),
                            )
                            .await;
                    }
                }
                let status = if is_timeout {
                    StatusCode::GATEWAY_TIMEOUT
                } else {
                    StatusCode::BAD_GATEWAY
                };
                log::warn!(
                    "[Codex WS] Upstream dial failed for '{}': {message}",
                    provider.name
                );
                let resp = ws_error_response(status, "upstream_websocket_dial_failed", &message);
                if effective_failover && !is_official && has_more {
                    log::warn!(
                        "[Codex WS] Provider '{}' transport dial failed; failing over to next provider ({}/{})",
                        provider.name,
                        idx + 1,
                        candidates.len()
                    );
                    last_error_response = Some(resp);
                    continue;
                }
                return resp;
            }
        }
    }

    let Some((provider, dialed, from_gateway)) = chosen else {
        if let Some(resp) = last_error_response {
            return resp;
        }
        if saw_circuit_rejected {
            return upgrade_required_response();
        }
        return upgrade_required_response();
    };

    // 6. Track active provider & connection lifecycle across the WebSocket session.
    {
        let already_matches = {
            let current = state.current_providers.read().await;
            current
                .get("codex")
                .is_some_and(|(id, name)| id == &provider.id && name == &provider.name)
        };
        if !already_matches {
            let mut current = state.current_providers.write().await;
            current.insert(
                "codex".to_string(),
                (provider.id.clone(), provider.name.clone()),
            );
        }
    }
    let connection_guard = WsTunnelConnectionGuard::acquire(state.status_counters.clone());
    let session_id = super::extract_session_id(&headers, &Value::Null, "codex").session_id;
    let billing_rates = crate::provider::billing_rates(&provider);
    let default_model = super::providers::codex_provider_upstream_model(&provider)
        .unwrap_or_else(|| "unknown".to_string());

    let selected_protocol = dialed
        .response
        .headers()
        .get(header::SEC_WEBSOCKET_PROTOCOL)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let preserve_codex_quota = provider
        .meta
        .as_ref()
        .and_then(|m| m.provider_type.as_deref())
        == Some("codex_oauth");
    let extra_101_headers =
        collect_safe_upstream_101_headers(dialed.response.headers(), preserve_codex_quota);
    let deflate_uploads = dialed.deflate;
    let upstream_ws = dialed.stream;

    let mut ws_upgrade = ws_upgrade
        .write_buffer_size(0)
        .max_write_buffer_size(WS_MAX_WRITE_BUFFER_BYTES)
        .max_message_size(WS_MAX_MESSAGE_BYTES)
        .max_frame_size(WS_MAX_FRAME_BYTES);
    if let Some(proto) = selected_protocol {
        ws_upgrade = ws_upgrade.protocols([proto]);
    }

    let relay_ctx = WsRelayContext {
        state,
        provider_id: provider.id,
        provider_name: provider.name,
        billing_rates,
        session_id,
        default_model,
        connection_guard,
        deflate_uploads,
        from_gateway,
    };

    let mut response = ws_upgrade
        .on_failed_upgrade(|err| {
            log::debug!("[Codex WS] Client WebSocket upgrade failed: {err}");
        })
        .on_upgrade(move |client_ws| relay_websocket(client_ws, upstream_ws, relay_ctx));

    for (name, value) in extra_101_headers {
        response.headers_mut().append(name, value);
    }

    response
}

/// Mirror HTTP `forwarder::categorize_proxy_error` semantics: client-level 4xx/499/501
/// never fail over onto a backup provider and never penalize the circuit breaker.
fn is_ws_provider_retryable_status(status: StatusCode) -> bool {
    !matches!(
        status.as_u16(),
        400 | 405 | 406 | 413 | 414 | 415 | 422 | 499 | 501
    )
}

fn ws_error_response(status: StatusCode, code: &str, message: &str) -> Response {
    ws_upstream_http_error_response(status, None, Some(code), message, None, None)
}

fn ws_upstream_http_error_response(
    status: StatusCode,
    error_type: Option<&str>,
    error_code: Option<&str>,
    message: &str,
    retry_after: Option<&str>,
    should_retry: Option<&str>,
) -> Response {
    let mut response = (
        status,
        Json(json!({
            "error": {
                "type": error_type.unwrap_or("upstream_error"),
                "code": error_code.unwrap_or("upstream_websocket_error"),
                "message": message,
            }
        })),
    )
        .into_response();
    super::error::apply_upstream_retry_headers(
        response.headers_mut(),
        status,
        retry_after,
        should_retry,
    );
    response
}

fn has_valid_official_bearer_token(headers: &HeaderMap) -> bool {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .and_then(|value| {
            let mut parts = value.split_whitespace();
            let scheme = parts.next()?;
            let token = parts.next()?;
            (scheme.eq_ignore_ascii_case("bearer")
                && !token.is_empty()
                && parts.next().is_none()
                && !token.contains(PROXY_AUTH_PLACEHOLDER))
            .then_some(())
        })
        .is_some()
}

fn headers_contain_proxy_placeholder(headers: &HeaderMap) -> bool {
    headers.values().any(|value| {
        value
            .to_str()
            .is_ok_and(|s| s.contains(PROXY_AUTH_PLACEHOLDER))
    })
}

fn is_managed_or_official_host(host: Option<&str>) -> bool {
    let Some(host) = host else {
        return false;
    };
    let h = host.trim().trim_end_matches('.').to_ascii_lowercase();
    h == "chatgpt.com"
        || h == "githubcopilot.com"
        || h.ends_with(".githubcopilot.com")
        || h == "api.x.ai"
}

fn build_upstream_ws_target(
    adapter: &CodexAdapter,
    provider: &Provider,
    base_url: &str,
    inbound_uri: &Uri,
) -> Result<(String, Uri), ProxyError> {
    let is_full_url = provider
        .meta
        .as_ref()
        .and_then(|m| m.is_full_url)
        .unwrap_or(false);
    let query = inbound_uri.query().filter(|q| !q.is_empty());

    let http_or_ws = if is_full_url || base_url_ends_with_responses(base_url) {
        append_query(base_url.trim(), query)
    } else {
        let endpoint = match query {
            Some(q) => format!("/responses?{q}"),
            None => "/responses".to_string(),
        };
        adapter.build_url(base_url, &endpoint)
    };

    let (http_equivalent, ws_string) = to_http_and_ws_urls(&http_or_ws)?;
    let ws_uri: Uri = ws_string
        .parse()
        .map_err(|e| ProxyError::ConfigError(format!("Invalid upstream WS URI: {e}")))?;
    if ws_uri.host().is_none() {
        return Err(ProxyError::ConfigError(
            "Upstream WS URI has no host".to_string(),
        ));
    }
    Ok((http_equivalent, ws_uri))
}

fn base_url_ends_with_responses(base_url: &str) -> bool {
    let trimmed = base_url.trim();
    let path = trimmed
        .split_once(['?', '#'])
        .map_or(trimmed, |(head, _)| head);
    path.trim_end_matches('/')
        .to_ascii_lowercase()
        .ends_with("/responses")
}

fn append_query(base_url: &str, query: Option<&str>) -> String {
    match query {
        Some(q) if !q.is_empty() => {
            if base_url.contains('?') {
                format!("{base_url}&{q}")
            } else {
                format!("{base_url}?{q}")
            }
        }
        _ => base_url.to_string(),
    }
}

fn to_http_and_ws_urls(raw: &str) -> Result<(String, String), ProxyError> {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("HTTPS://"))
    {
        Ok((format!("https://{rest}"), format!("wss://{rest}")))
    } else if let Some(rest) = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("HTTP://"))
    {
        Ok((format!("http://{rest}"), format!("ws://{rest}")))
    } else if let Some(rest) = trimmed
        .strip_prefix("wss://")
        .or_else(|| trimmed.strip_prefix("WSS://"))
    {
        Ok((format!("https://{rest}"), format!("wss://{rest}")))
    } else if let Some(rest) = trimmed
        .strip_prefix("ws://")
        .or_else(|| trimmed.strip_prefix("WS://"))
    {
        Ok((format!("http://{rest}"), format!("ws://{rest}")))
    } else {
        log::warn!(
            "[WS] Unsupported upstream scheme for WebSocket: {}",
            crate::redact_url_for_log(trimmed)
        );
        Err(ProxyError::ConfigError(
            "Unsupported upstream scheme for WebSocket".to_string(),
        ))
    }
}

fn ws_uri_to_http_url(ws_uri: &Uri) -> String {
    let raw = ws_uri.to_string();
    if let Some(rest) = raw.strip_prefix("wss://") {
        format!("https://{rest}")
    } else if let Some(rest) = raw.strip_prefix("ws://") {
        format!("http://{rest}")
    } else {
        raw
    }
}

fn is_chatgpt_identity_header(key_lower: &str) -> bool {
    matches!(
        key_lower,
        "chatgpt-account-id" | "openai-organization" | "openai-project" | "version"
    ) || key_lower.starts_with("x-oai-")
        || key_lower.starts_with("x-openai-")
        || key_lower.starts_with("x-responsesapi-")
}

fn build_outbound_ws_headers(
    inbound: &HeaderMap,
    provider: &Provider,
    adapter: &CodexAdapter,
    is_official: bool,
) -> Result<HeaderMap, ProxyError> {
    let connection_listed: Vec<HeaderName> = inbound
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .filter_map(|n| HeaderName::from_bytes(n.as_bytes()).ok())
        .collect();

    let mut out = HeaderMap::new();
    for (name, value) in inbound {
        let lower = name.as_str();
        if STRIPPED_INBOUND_WS_HEADERS.contains(&lower)
            || lower.starts_with("sec-fetch-")
            || connection_listed.contains(name)
        {
            continue;
        }
        if !is_official
            && (matches!(lower, "authorization" | "x-api-key" | "x-goog-api-key")
                || is_chatgpt_identity_header(lower))
        {
            continue;
        }
        out.append(name.clone(), value.clone());
    }

    if !is_official {
        if let Some(auth) = adapter.extract_auth(provider) {
            for (name, value) in adapter.get_auth_headers(&auth)? {
                out.insert(name, value);
            }
        }
    }

    apply_local_proxy_ws_header_overrides(
        &mut out,
        provider
            .meta
            .as_ref()
            .and_then(|meta| meta.local_proxy_request_overrides.as_ref()),
    );

    Ok(out)
}

fn is_protected_ws_override_header(name: &HeaderName) -> bool {
    let lower = name.as_str();
    STRIPPED_INBOUND_WS_HEADERS.contains(&lower)
        || lower.starts_with("sec-websocket-")
        || lower.starts_with("sec-fetch-")
        || matches!(
            lower,
            "host"
                | "content-length"
                | "transfer-encoding"
                | "connection"
                | "proxy-authorization"
                | "proxy-authenticate"
                | "te"
                | "trailer"
                | "upgrade"
                | "accept-encoding"
                | "content-type"
                | "authorization"
                | "x-api-key"
                | "x-goog-api-key"
                | "chatgpt-account-id"
                | "session_id"
                | "copilot-session-token"
                | "x-client-request-id"
                | "x-codex-window-id"
                | "x-forwarded-host"
                | "x-forwarded-port"
                | "x-forwarded-proto"
                | "forwarded"
        )
}

fn apply_local_proxy_ws_header_overrides(
    headers: &mut HeaderMap,
    overrides: Option<&crate::provider::LocalProxyRequestOverrides>,
) {
    let Some(header_overrides) = overrides.map(|overrides| &overrides.headers) else {
        return;
    };

    for (raw_name, raw_value) in header_overrides {
        let header_name = raw_name.trim().to_ascii_lowercase();
        if header_name.is_empty() {
            continue;
        }
        let Ok(name) = HeaderName::from_bytes(header_name.as_bytes()) else {
            continue;
        };
        if is_protected_ws_override_header(&name) {
            continue;
        }
        let Ok(value) = HeaderValue::from_str(raw_value) else {
            continue;
        };
        headers.insert(name, value);
    }
}

fn collect_safe_upstream_101_headers(
    upstream_headers: &HeaderMap,
    preserve_codex_quota_headers: bool,
) -> Vec<(HeaderName, HeaderValue)> {
    let connection_listed: Vec<HeaderName> = upstream_headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .filter_map(|n| HeaderName::from_bytes(n.as_bytes()).ok())
        .collect();

    let mut out = Vec::new();
    for (name, value) in upstream_headers {
        let lower = name.as_str();
        if STRIPPED_UPSTREAM_101_HEADERS.contains(&lower)
            || super::response_processor::is_stripped_upstream_supplier_header(
                lower,
                preserve_codex_quota_headers,
            )
            || connection_listed.contains(name)
        {
            continue;
        }
        out.push((name.clone(), value.clone()));
    }
    out
}

// ============================================================================
// Upstream WS Transport (Direct / HTTP CONNECT / SOCKS5 + Pure Rustls TLS)
// ============================================================================

enum WsTransport {
    Tcp(TcpStream),
    Tls(Box<tokio_rustls::client::TlsStream<TcpStream>>),
}

impl AsyncRead for WsTransport {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            Self::Tcp(s) => Pin::new(s).poll_read(cx, buf),
            Self::Tls(s) => Pin::new(s).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for WsTransport {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        match self.get_mut() {
            Self::Tcp(s) => Pin::new(s).poll_write(cx, buf),
            Self::Tls(s) => Pin::new(s).poll_write(cx, buf),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            Self::Tcp(s) => Pin::new(s).poll_flush(cx),
            Self::Tls(s) => Pin::new(s).poll_flush(cx),
        }
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            Self::Tcp(s) => Pin::new(s).poll_shutdown(cx),
            Self::Tls(s) => Pin::new(s).poll_shutdown(cx),
        }
    }
}

enum WsStream {
    Plain(WsTransport),
    Tls(Box<tokio_rustls::client::TlsStream<WsTransport>>),
}

impl AsyncRead for WsStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            Self::Plain(s) => Pin::new(s).poll_read(cx, buf),
            Self::Tls(s) => Pin::new(s).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for WsStream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        match self.get_mut() {
            Self::Plain(s) => Pin::new(s).poll_write(cx, buf),
            Self::Tls(s) => Pin::new(s).poll_write(cx, buf),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            Self::Plain(s) => Pin::new(s).poll_flush(cx),
            Self::Tls(s) => Pin::new(s).poll_flush(cx),
        }
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            Self::Plain(s) => Pin::new(s).poll_shutdown(cx),
            Self::Tls(s) => Pin::new(s).poll_shutdown(cx),
        }
    }
}

/// Pure rustls TLS connector reusing the process-wide shared Mozilla/webpki + native OS
/// root cert store (`http_client::shared_native_root_certs()`), zero OpenSSL / Schannel.
fn ws_tls_connector() -> &'static tokio_rustls::TlsConnector {
    static CONNECTOR: OnceLock<tokio_rustls::TlsConnector> = OnceLock::new();
    CONNECTOR.get_or_init(|| {
        let config = super::http_client::rustls_client_config_with_shared_roots();
        tokio_rustls::TlsConnector::from(Arc::new(config))
    })
}

fn shared_ws_tcp_connector() -> hyper_util::client::legacy::connect::HttpConnector {
    static CONNECTOR: OnceLock<hyper_util::client::legacy::connect::HttpConnector> =
        OnceLock::new();
    CONNECTOR
        .get_or_init(|| {
            let mut connector = hyper_util::client::legacy::connect::HttpConnector::new();
            connector.enforce_http(false);
            connector.set_nodelay(true);
            connector.set_keepalive(Some(super::http_client::TCP_KEEPALIVE));
            connector.set_connect_timeout(Some(WS_CONNECT_TIMEOUT));
            connector
        })
        .clone()
}

fn upstream_ws_config() -> WebSocketConfig {
    WebSocketConfig {
        write_buffer_size: 0,
        max_write_buffer_size: WS_MAX_WRITE_BUFFER_BYTES,
        max_message_size: Some(WS_MAX_MESSAGE_BYTES),
        max_frame_size: Some(WS_MAX_FRAME_BYTES),
        ..Default::default()
    }
}

async fn connect_tcp_nodelay(
    host: &str,
    port: u16,
    is_proxy: bool,
) -> Result<TcpStream, ProxyError> {
    use tower::Service;

    let authority_host = format_host_for_authority(host);
    let dst: Uri = format!("http://{authority_host}:{port}/")
        .parse()
        .map_err(|e| ProxyError::ForwardFailed(format!("Invalid upstream address: {e}")))?;

    let mut connector = shared_ws_tcp_connector();

    std::future::poll_fn(|cx| connector.poll_ready(cx))
        .await
        .map_err(|e| {
            let prefix = if is_proxy {
                "Proxy TCP connect failed"
            } else {
                "TCP connect failed"
            };
            ProxyError::ForwardFailed(format_ws_dial_error_chain(&e, None, prefix))
        })?;

    let io = connector.call(dst).await.map_err(|e| {
        if is_proxy && super::http_client::is_connection_refused_error(&e) {
            ProxyError::ForwardFailed(format!(
                "{PROXY_TCP_CONN_REFUSED_PREFIX}{}",
                super::error::describe_error_chain(&e)
            ))
        } else {
            let prefix = if is_proxy {
                "Proxy TCP connect failed"
            } else {
                "TCP connect failed"
            };
            ProxyError::ForwardFailed(format_ws_dial_error_chain(&e, None, prefix))
        }
    })?;
    let stream = io.into_inner();
    let _ = stream.set_nodelay(true);
    Ok(stream)
}

fn format_host_for_authority(host: &str) -> String {
    let trimmed = host.trim();
    if trimmed.starts_with('[') && trimmed.ends_with(']') {
        trimmed.to_string()
    } else if trimmed.contains(':') {
        format!("[{trimmed}]")
    } else {
        trimmed.to_string()
    }
}

fn strip_ipv6_brackets(host: &str) -> &str {
    host.trim().trim_start_matches('[').trim_end_matches(']')
}

fn percent_decode_userinfo(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2])) {
                decoded.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        decoded.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

async fn read_connect_line_bounded<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<Option<String>, ProxyError> {
    let mut line = Vec::new();
    loop {
        let available = reader
            .fill_buf()
            .await
            .map_err(|e| ProxyError::ForwardFailed(format!("CONNECT read failed: {e}")))?;
        if available.is_empty() {
            if line.is_empty() {
                return Ok(None);
            }
            return Err(ProxyError::ForwardFailed(
                "Proxy closed connection mid-header during CONNECT".into(),
            ));
        }

        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let take = pos + 1;
            if line.len().saturating_add(take) > max_bytes {
                return Err(ProxyError::ForwardFailed(
                    "Proxy CONNECT response headers exceeded size limit".into(),
                ));
            }
            line.extend_from_slice(&available[..take]);
            reader.consume(take);
            return Ok(Some(String::from_utf8_lossy(&line).into_owned()));
        }

        let len = available.len();
        if line.len().saturating_add(len) > max_bytes {
            return Err(ProxyError::ForwardFailed(
                "Proxy CONNECT response headers exceeded size limit".into(),
            ));
        }
        line.extend_from_slice(available);
        reader.consume(len);
    }
}

async fn connect_via_http_proxy(
    parsed: &url::Url,
    target_host: &str,
    target_port: u16,
) -> Result<WsTransport, ProxyError> {
    if target_host.contains('\r') || target_host.contains('\n') {
        return Err(ProxyError::ForwardFailed(
            "Invalid target host for CONNECT".into(),
        ));
    }

    let proxy_host = parsed
        .host_str()
        .ok_or_else(|| ProxyError::ForwardFailed("Proxy URL has no host".into()))?;
    let proxy_port = parsed
        .port()
        .unwrap_or(if parsed.scheme() == "https" { 443 } else { 80 });

    let proxy_auth = if !parsed.username().is_empty() || parsed.password().is_some() {
        let username = percent_decode_userinfo(parsed.username());
        let password = parsed
            .password()
            .map(percent_decode_userinfo)
            .unwrap_or_default();
        let encoded =
            base64::engine::general_purpose::STANDARD.encode(format!("{username}:{password}"));
        Some(format!("Proxy-Authorization: Basic {encoded}\r\n"))
    } else {
        None
    };

    let tcp = connect_tcp_nodelay(proxy_host, proxy_port, true).await?;
    let mut stream = if parsed.scheme() == "https" {
        let server_name =
            rustls::pki_types::ServerName::try_from(strip_ipv6_brackets(proxy_host).to_string())
                .map_err(|e| {
                    ProxyError::ForwardFailed(format!("Invalid proxy server name: {e}"))
                })?;
        let tls = ws_tls_connector()
            .connect(server_name, tcp)
            .await
            .map_err(|e| ProxyError::ForwardFailed(format!("Proxy TLS handshake failed: {e}")))?;
        WsTransport::Tls(Box::new(tls))
    } else {
        WsTransport::Tcp(tcp)
    };

    let target_authority = format!("{}:{target_port}", format_host_for_authority(target_host));
    let mut req = format!("CONNECT {target_authority} HTTP/1.1\r\nHost: {target_authority}\r\n");
    if let Some(auth) = &proxy_auth {
        req.push_str(auth);
    }
    req.push_str("\r\n");

    stream
        .write_all(req.as_bytes())
        .await
        .map_err(|e| ProxyError::ForwardFailed(format!("CONNECT write failed: {e}")))?;
    stream
        .flush()
        .await
        .map_err(|e| ProxyError::ForwardFailed(format!("CONNECT flush failed: {e}")))?;

    let mut reader = BufReader::new(&mut stream);
    let mut remaining_bytes = MAX_CONNECT_HEADER_BYTES;
    let status_line = read_connect_line_bounded(&mut reader, remaining_bytes)
        .await?
        .ok_or_else(|| {
            ProxyError::ForwardFailed("Proxy closed connection before CONNECT status line".into())
        })?;
    remaining_bytes = remaining_bytes.saturating_sub(status_line.len());

    let mut parts = status_line.split_whitespace();
    let http_version = parts.next().unwrap_or("");
    let status_code = parts.next().unwrap_or("");
    if !http_version.starts_with("HTTP/1.") || status_code != "200" {
        if http_version.starts_with("HTTP/1.") && status_code == "407" {
            return Err(ProxyError::AuthError(format!(
                "Proxy authentication required (407): {}",
                status_line.trim()
            )));
        }
        return Err(ProxyError::ForwardFailed(format!(
            "Proxy CONNECT rejected: {}",
            status_line.trim()
        )));
    }

    let mut header_lines = 0usize;
    loop {
        let Some(line) = read_connect_line_bounded(&mut reader, remaining_bytes).await? else {
            return Err(ProxyError::ForwardFailed(
                "Proxy closed connection before end of CONNECT headers".into(),
            ));
        };
        remaining_bytes = remaining_bytes.saturating_sub(line.len());
        if line == "\r\n" || line == "\n" {
            break;
        }
        header_lines += 1;
        if header_lines > MAX_CONNECT_HEADER_LINES {
            return Err(ProxyError::ForwardFailed(
                "Proxy CONNECT response exceeded maximum header line count".into(),
            ));
        }
    }
    drop(reader);

    Ok(stream)
}

/// Establish a TCP tunnel through a SOCKS5 / SOCKS5h proxy (RFC 1928 + RFC 1929).
async fn connect_via_socks5_proxy(
    parsed: &url::Url,
    target_host: &str,
    target_port: u16,
) -> Result<WsTransport, ProxyError> {
    let proxy_host = parsed
        .host_str()
        .ok_or_else(|| ProxyError::ForwardFailed("SOCKS5 proxy URL has no host".into()))?;
    let proxy_port = parsed.port().unwrap_or(1080);

    let mut tcp = connect_tcp_nodelay(proxy_host, proxy_port, true).await?;

    let has_auth = !parsed.username().is_empty() || parsed.password().is_some();
    if has_auth {
        tcp.write_all(&[0x05, 0x02, 0x00, 0x02])
            .await
            .map_err(|e| ProxyError::ForwardFailed(format!("SOCKS5 greeting write failed: {e}")))?;
    } else {
        tcp.write_all(&[0x05, 0x01, 0x00])
            .await
            .map_err(|e| ProxyError::ForwardFailed(format!("SOCKS5 greeting write failed: {e}")))?;
    }

    let mut greeting_reply = [0u8; 2];
    tcp.read_exact(&mut greeting_reply)
        .await
        .map_err(|e| ProxyError::ForwardFailed(format!("SOCKS5 greeting read failed: {e}")))?;
    if greeting_reply[0] != 0x05 {
        return Err(ProxyError::ForwardFailed(format!(
            "Invalid SOCKS5 version: {}",
            greeting_reply[0]
        )));
    }

    match greeting_reply[1] {
        0x00 => {}
        0x02 if has_auth => {
            let username = percent_decode_userinfo(parsed.username());
            let password = parsed
                .password()
                .map(percent_decode_userinfo)
                .unwrap_or_default();
            if username.len() > 255 || password.len() > 255 {
                return Err(ProxyError::AuthError(
                    "SOCKS5 credentials exceed 255-byte RFC 1929 limit".into(),
                ));
            }
            let mut auth_buf = Vec::with_capacity(3 + username.len() + password.len());
            auth_buf.push(0x01);
            auth_buf.push(username.len() as u8);
            auth_buf.extend_from_slice(username.as_bytes());
            auth_buf.push(password.len() as u8);
            auth_buf.extend_from_slice(password.as_bytes());
            tcp.write_all(&auth_buf)
                .await
                .map_err(|e| ProxyError::ForwardFailed(format!("SOCKS5 auth write failed: {e}")))?;

            let mut auth_reply = [0u8; 2];
            tcp.read_exact(&mut auth_reply)
                .await
                .map_err(|e| ProxyError::ForwardFailed(format!("SOCKS5 auth read failed: {e}")))?;
            if auth_reply[1] != 0x00 {
                return Err(ProxyError::AuthError(format!(
                    "SOCKS5 authentication rejected (status={})",
                    auth_reply[1]
                )));
            }
        }
        0xFF => {
            return Err(ProxyError::AuthError(
                "SOCKS5 proxy rejected all offered authentication methods".into(),
            ));
        }
        method => {
            return Err(ProxyError::ForwardFailed(format!(
                "Unsupported SOCKS5 auth method selected: {method}"
            )));
        }
    }

    let clean_host = strip_ipv6_brackets(target_host);
    let mut req = Vec::with_capacity(4 + clean_host.len() + 3);
    req.extend_from_slice(&[0x05, 0x01, 0x00]); // VER=5, CMD=CONNECT, RSV=0
    if let Ok(ip) = clean_host.parse::<IpAddr>() {
        match ip {
            IpAddr::V4(v4) => {
                req.push(0x01);
                req.extend_from_slice(&v4.octets());
            }
            IpAddr::V6(v6) => {
                req.push(0x04);
                req.extend_from_slice(&v6.octets());
            }
        }
    } else {
        if clean_host.is_empty() || clean_host.len() > 255 {
            return Err(ProxyError::ForwardFailed(
                "Invalid SOCKS5 target domain length".into(),
            ));
        }
        req.push(0x03);
        req.push(clean_host.len() as u8);
        req.extend_from_slice(clean_host.as_bytes());
    }
    req.extend_from_slice(&target_port.to_be_bytes());

    tcp.write_all(&req)
        .await
        .map_err(|e| ProxyError::ForwardFailed(format!("SOCKS5 connect write failed: {e}")))?;

    let mut reply_head = [0u8; 4];
    tcp.read_exact(&mut reply_head)
        .await
        .map_err(|e| ProxyError::ForwardFailed(format!("SOCKS5 connect reply read failed: {e}")))?;
    if reply_head[0] != 0x05 {
        return Err(ProxyError::ForwardFailed(format!(
            "Invalid SOCKS5 reply version: {}",
            reply_head[0]
        )));
    }
    if reply_head[1] != 0x00 {
        return Err(ProxyError::ForwardFailed(format!(
            "SOCKS5 connect failed (code=0x{:02x})",
            reply_head[1]
        )));
    }

    match reply_head[3] {
        0x01 => {
            let mut skip = [0u8; 6]; // IPv4 (4) + port (2)
            tcp.read_exact(&mut skip)
                .await
                .map_err(|e| ProxyError::ForwardFailed(format!("SOCKS5 BND read failed: {e}")))?;
        }
        0x04 => {
            let mut skip = [0u8; 18]; // IPv6 (16) + port (2)
            tcp.read_exact(&mut skip)
                .await
                .map_err(|e| ProxyError::ForwardFailed(format!("SOCKS5 BND read failed: {e}")))?;
        }
        0x03 => {
            let mut len = [0u8; 1];
            tcp.read_exact(&mut len).await.map_err(|e| {
                ProxyError::ForwardFailed(format!("SOCKS5 BND len read failed: {e}"))
            })?;
            let mut skip = vec![0u8; usize::from(len[0]) + 2];
            tcp.read_exact(&mut skip)
                .await
                .map_err(|e| ProxyError::ForwardFailed(format!("SOCKS5 BND read failed: {e}")))?;
        }
        atyp => {
            return Err(ProxyError::ForwardFailed(format!(
                "Invalid SOCKS5 reply ATYP: 0x{atyp:02x}"
            )));
        }
    }

    Ok(WsTransport::Tcp(tcp))
}

async fn connect_via_proxy_url(
    proxy_url: &str,
    target_host: &str,
    target_port: u16,
) -> Result<WsTransport, ProxyError> {
    let parsed = url::Url::parse(proxy_url)
        .map_err(|e| ProxyError::ForwardFailed(format!("Invalid proxy URL: {e}")))?;
    match parsed.scheme() {
        "http" | "https" => connect_via_http_proxy(&parsed, target_host, target_port).await,
        "socks5" | "socks5h" => connect_via_socks5_proxy(&parsed, target_host, target_port).await,
        other => Err(ProxyError::ForwardFailed(format!(
            "Unsupported proxy scheme for WebSocket: {other}"
        ))),
    }
}

fn is_proxy_tcp_connection_refused(err: &ProxyError) -> bool {
    matches!(err, ProxyError::ForwardFailed(msg) if msg.starts_with(PROXY_TCP_CONN_REFUSED_PREFIX))
}

/// Which way out a WebSocket dial takes.
#[derive(Debug, Clone, Copy)]
enum WsEgress<'a> {
    /// What the app uses for everything else: its own proxy setting, the environment,
    /// then the system proxy.
    App,
    /// Exactly this proxy, or a direct connection for `None`.
    Fixed(Option<&'a str>),
}

async fn connect_ws_stream(ws_uri: &Uri, egress: WsEgress<'_>) -> Result<WsStream, ProxyError> {
    let scheme = ws_uri.scheme_str().unwrap_or("wss");
    let is_tls = scheme.eq_ignore_ascii_case("wss") || scheme.eq_ignore_ascii_case("https");
    let host = ws_uri
        .host()
        .ok_or_else(|| ProxyError::ForwardFailed("WS URI has no host".into()))?;
    let port = ws_uri.port_u16().unwrap_or(if is_tls { 443 } else { 80 });

    let http_equiv = ws_uri_to_http_url(ws_uri);
    let resolved_proxy;
    let proxy_url = match egress {
        WsEgress::Fixed(proxy) => proxy,
        WsEgress::App => {
            resolved_proxy = super::http_client::effective_proxy_url_for(&http_equiv);
            resolved_proxy.as_deref()
        }
    };

    let transport = if let Some(proxy) = proxy_url {
        match connect_via_proxy_url(proxy, host, port).await {
            Ok(t) => t,
            Err(err)
                if super::http_client::is_loopback_url(proxy)
                    && is_proxy_tcp_connection_refused(&err) =>
            {
                log::warn!(
                    "[Codex WS] Local proxy {} refused connection, falling back to direct TCP for {host}:{port}",
                    super::http_client::mask_url(proxy)
                );
                WsTransport::Tcp(connect_tcp_nodelay(host, port, false).await?)
            }
            Err(ProxyError::ForwardFailed(msg))
                if msg.starts_with(PROXY_TCP_CONN_REFUSED_PREFIX) =>
            {
                return Err(ProxyError::ForwardFailed(
                    super::error::format_classified_network_error(
                        super::error::NetworkErrorKind::Refused,
                        &msg,
                    ),
                ));
            }
            Err(err) => return Err(err),
        }
    } else {
        WsTransport::Tcp(connect_tcp_nodelay(host, port, false).await?)
    };

    if is_tls {
        let server_name =
            rustls::pki_types::ServerName::try_from(strip_ipv6_brackets(host).to_string())
                .map_err(|e| ProxyError::ForwardFailed(format!("Invalid TLS server name: {e}")))?;
        let tls = ws_tls_connector()
            .connect(server_name, transport)
            .await
            .map_err(|e| {
                ProxyError::ForwardFailed(format_ws_dial_error_chain(
                    &e,
                    Some(super::error::NetworkErrorKind::Tls),
                    "WS TLS handshake failed",
                ))
            })?;
        Ok(WsStream::Tls(Box::new(tls)))
    } else {
        Ok(WsStream::Plain(transport))
    }
}

/// 未携带 API Key 的 WS 自检握手返回哪些 HTTP 状态码可视为「TLS 与 `/v1/responses` WS 路由可达」。
/// 刻意排除 `404`（说明路径或反代路由未生效）与 `5xx`。
pub(crate) fn is_ws_probe_reachable_http_status(status: u16) -> bool {
    matches!(status, 400 | 401 | 403 | 426)
}

/// 供 `run_network_self_check` 复用的代理感知 WS 握手探针：与真实 Codex WS 流量共用
/// `connect_ws_stream`（遵循应用代理、系统代理、环回拒绝直连回退与 rustls 根证书）。
pub(crate) async fn probe_ws_connectivity(
    ws_url: &str,
    timeout: Duration,
) -> (Option<bool>, Option<u64>, Option<String>) {
    let Ok(ws_uri) = ws_url.parse::<Uri>() else {
        return (Some(false), Some(0), Some("无效的 WS 探测地址".to_string()));
    };
    let start = Instant::now();
    let probe_fut = async {
        let stream = connect_ws_stream(&ws_uri, WsEgress::App)
            .await
            .map_err(|e| e.to_string())?;
        let host_header = host_header_for_uri(&ws_uri);
        let request = http::Request::builder()
            .method(http::Method::GET)
            .uri(&ws_uri)
            .header(header::HOST, &host_header)
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header(header::SEC_WEBSOCKET_VERSION, "13")
            .header(
                header::SEC_WEBSOCKET_KEY,
                tungstenite::handshake::client::generate_key(),
            )
            .body(())
            .map_err(|e| format!("构建 WS 探测请求失败: {e}"))?;
        match tokio_tungstenite::client_async_with_config(
            request,
            stream,
            Some(upstream_ws_config()),
        )
        .await
        {
            Ok((mut ws, _)) => {
                let _ = ws.close(None).await;
                Ok(None)
            }
            Err(tungstenite::Error::Http(resp)) => Ok(Some(resp.status().as_u16())),
            Err(err) => Err(err.to_string()),
        }
    };

    match tokio::time::timeout(timeout, probe_fut).await {
        Ok(Ok(None)) => (Some(true), Some(start.elapsed().as_millis() as u64), None),
        Ok(Ok(Some(status))) => {
            let latency = Some(start.elapsed().as_millis() as u64);
            if is_ws_probe_reachable_http_status(status) {
                (Some(true), latency, None)
            } else {
                (
                    Some(false),
                    latency,
                    Some(format!("WS 握手返回 HTTP {status}")),
                )
            }
        }
        Ok(Err(err)) => (
            Some(false),
            Some(start.elapsed().as_millis() as u64),
            Some(crate::panic_hook::sanitize_diagnostic_text(&err)),
        ),
        Err(_) => (
            Some(false),
            Some(start.elapsed().as_millis() as u64),
            Some("WS 握手超时".to_string()),
        ),
    }
}

/// Connects the way Codex itself would in direct mode (same endpoint, same key, its own
/// choice of proxy) and checks that frames get through in both directions. Sends no
/// `response.create`, so nothing is generated or billed. Returns the handshake time in
/// milliseconds, or why it did not work.
pub(crate) async fn try_codex_handshake(
    base_url: &str,
    api_key: &str,
    timeout: Duration,
) -> Result<u64, HandshakeFailure> {
    let endpoint = format!("{}/responses", base_url.trim().trim_end_matches('/'));
    let (http_url, ws_url) =
        to_http_and_ws_urls(&endpoint).map_err(|e| HandshakeFailure::other(e.to_string()))?;
    let uri: Uri = ws_url
        .parse()
        .map_err(|e| HandshakeFailure::other(format!("{e}")))?;
    let mut headers = HeaderMap::new();
    let mut bearer = HeaderValue::from_str(&format!("Bearer {api_key}"))
        .map_err(|e| HandshakeFailure::other(e.to_string()))?;
    bearer.set_sensitive(true);
    headers.insert(header::AUTHORIZATION, bearer);
    headers.insert(
        HeaderName::from_static("openai-beta"),
        HeaderValue::from_static("responses_websockets=2026-02-06"),
    );
    let candidate = WsDialCandidate {
        host_header: host_header_for_uri(&uri),
        log_display: crate::redact_url_for_log(&ws_url),
        uri,
        domain_index: None,
        offer_deflate: false,
    };
    let proxy = super::http_client::env_proxy_url_for(&http_url);

    let start = Instant::now();
    let dialed = dial_single_candidate(
        &candidate,
        &headers,
        timeout,
        WsEgress::Fixed(proxy.as_deref()),
    )
    .await
    .map_err(|error| {
        let filtered = matches!(
            error,
            WsDialError::Filtered(_)
                | WsDialError::Transport {
                    unanswered: true,
                    ..
                }
        );
        let reason = crate::panic_hook::sanitize_diagnostic_text(&match error {
            WsDialError::Transport {
                is_timeout: true, ..
            } => format!("{} 秒内没有回应", timeout.as_secs()),
            WsDialError::FallbackToHttp(message)
            | WsDialError::Filtered(message)
            | WsDialError::Transport { message, .. } => message,
            WsDialError::UpstreamHttp {
                status, message, ..
            } => format!("HTTP {}: {message}", status.as_u16()),
        });
        HandshakeFailure { reason, filtered }
    })?;
    let latency_ms = start.elapsed().as_millis() as u64;

    // A 101 alone is not enough: some middleboxes let the upgrade pass and then hold the frames.
    const PROBE: &[u8] = b"luchikey-switch";
    let mut socket = dialed.stream;
    let echoed = tokio::time::timeout(timeout.saturating_sub(start.elapsed()), async {
        socket.send(TsMessage::Ping(PROBE.to_vec())).await.ok()?;
        while let Some(Ok(message)) = socket.next().await {
            if matches!(&message, TsMessage::Pong(payload) if payload == PROBE) {
                return Some(());
            }
        }
        None
    })
    .await
    .ok()
    .flatten();
    let _ = tokio::time::timeout(Duration::from_secs(1), socket.close(None)).await;
    match echoed {
        Some(()) => Ok(latency_ms),
        None => Err(HandshakeFailure::other(
            "WebSocket 已连上，但收不到回应".to_string(),
        )),
    }
}

/// Why [`try_codex_handshake`] did not get through.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct HandshakeFailure {
    pub reason: String,
    /// The host was reached but the upgrade got no answer: Codex would wait for nothing here.
    /// Any other failure hits plain HTTP just the same. A 101 without a pong does not count:
    /// this turns WebSocket off on its own, and a gateway that stopped answering pings must
    /// not do that to everyone at once.
    pub filtered: bool,
}

impl HandshakeFailure {
    fn other(reason: String) -> Self {
        Self {
            reason,
            filtered: false,
        }
    }
}

/// Whether the host answers an ordinary request over the very connection WebSocket would use.
/// Tells a network that filters WebSocket from a gateway that is simply not answering.
pub(crate) async fn answers_plain_http(base_url: &str, timeout: Duration) -> bool {
    let endpoint = format!("{}/models", base_url.trim().trim_end_matches('/'));
    let Ok((http_url, ws_url)) = to_http_and_ws_urls(&endpoint) else {
        return false;
    };
    let Ok(uri) = ws_url.parse::<Uri>() else {
        return false;
    };
    let proxy = super::http_client::env_proxy_url_for(&http_url);
    let request = format!(
        "GET {} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
        uri.path(),
        host_header_for_uri(&uri)
    );
    tokio::time::timeout(timeout, async {
        let mut stream = connect_ws_stream(&uri, WsEgress::Fixed(proxy.as_deref()))
            .await
            .ok()?;
        stream.write_all(request.as_bytes()).await.ok()?;
        stream.flush().await.ok()?;
        let mut head = [0u8; 7];
        stream.read_exact(&mut head).await.ok()?;
        (&head == b"HTTP/1.").then_some(())
    })
    .await
    .ok()
    .flatten()
    .is_some()
}

// ============================================================================
// Upstream WS Handshake + LuchiKey 3-Domain Failover
// ============================================================================

struct DialedUpstreamWs {
    stream: WebSocketStream<InflateStream<WsStream>>,
    /// permessage-deflate was offered and the upstream agreed.
    deflate: bool,
    response: http::Response<Option<Vec<u8>>>,
}

#[derive(Debug)]
enum WsDialError {
    FallbackToHttp(String),
    UpstreamHttp {
        status: StatusCode,
        message: String,
        error_code: Option<String>,
        error_type: Option<String>,
        retry_after: Option<String>,
        should_retry: Option<String>,
        /// The gateway application answered, so the domain itself works.
        from_gateway: bool,
        /// Non-gateway HTML response (e.g. captive portal or ISP intercept page).
        is_html: bool,
    },
    Transport {
        is_timeout: bool,
        /// The host was connected (TLS included) but never answered the upgrade. That is what
        /// a network that filters WebSocket looks like; a network that is down fails earlier.
        unanswered: bool,
        message: String,
    },
    /// LuchiKey mirrors were reached but left the upgrade unanswered: this network filters
    /// WebSocket, and plain HTTP is the way through.
    Filtered(String),
}

#[derive(Clone)]
struct WsDialCandidate {
    uri: Uri,
    host_header: String,
    log_display: String,
    domain_index: Option<usize>,
    /// Offer permessage-deflate. LuchiKey gateways only: other relays are not known to
    /// implement it correctly.
    offer_deflate: bool,
}

fn is_ws_fallback_status(status: StatusCode) -> bool {
    matches!(status.as_u16(), 404 | 405 | 426 | 501)
}

fn is_luchikey_failover_status(status: StatusCode) -> bool {
    super::forwarder::is_luchikey_failover_http_status(status)
}

fn is_luchikey_sticky_healthy_status(status: StatusCode) -> bool {
    super::forwarder::is_luchikey_sticky_healthy_status(status)
}

fn extract_json_error_code(sanitized: &Value) -> Option<String> {
    let raw = sanitized
        .get("error")
        .and_then(|e| e.get("code"))
        .or_else(|| sanitized.get("code"))?;
    match raw {
        Value::String(s) => {
            let trimmed = s.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn extract_json_error_type(sanitized: &Value) -> Option<String> {
    sanitized
        .get("error")
        .and_then(|e| e.get("type"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn host_header_for_uri(uri: &Uri) -> String {
    let host = uri.host().unwrap_or_default();
    let scheme = uri.scheme_str().unwrap_or("wss");
    let default_port = if scheme.eq_ignore_ascii_case("wss") || scheme.eq_ignore_ascii_case("https")
    {
        443
    } else {
        80
    };
    match uri.port_u16() {
        Some(port) if port != default_port => format!("{host}:{port}"),
        _ => host.to_string(),
    }
}

/// Until when this network is taken to filter WebSocket (see [`WS_FILTERED_AFTER`]).
#[derive(Default)]
struct WsFilteredNetwork(Mutex<Option<Instant>>);

impl WsFilteredNetwork {
    fn is_active_at(&self, now: Instant) -> bool {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .is_some_and(|until| now < until)
    }

    fn remember_at(&self, now: Instant) {
        *self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(now + WS_FILTERED_MEMORY);
    }

    fn clear(&self) {
        *self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }
}

fn global_ws_filtered_network() -> &'static WsFilteredNetwork {
    static NETWORK: OnceLock<WsFilteredNetwork> = OnceLock::new();
    NETWORK.get_or_init(WsFilteredNetwork::default)
}

/// Clear remembered WebSocket-filtering state (e.g., after mirror switch, proxy change, or OS resume).
pub(crate) fn clear_ws_filtered_network() {
    global_ws_filtered_network().clear();
}

async fn dial_upstream_ws_with_failover(
    ws_uri: &Uri,
    outbound_headers: &HeaderMap,
    handshake_timeout: Duration,
    health: &WsLuchiKeyDomainHealth,
) -> Result<DialedUpstreamWs, WsDialError> {
    if let Some((family_key, configured_idx)) = ws_uri.host().and_then(split_luchikey_gateway_host)
    {
        let filtered = global_ws_filtered_network();
        if filtered.is_active_at(Instant::now()) {
            return Err(WsDialError::FallbackToHttp(
                "this network was just seen filtering WebSocket".to_string(),
            ));
        }
        let plan = health.plan_order_at(&family_key, configured_idx, Instant::now());
        let offer_deflate = !upload_compression_disabled();
        let mut candidates = Vec::with_capacity(plan.order.len());
        for domain_idx in &plan.order {
            let target_host = luchikey_gateway_host_for_domain(&family_key, *domain_idx);
            if let Some((cand_uri, cand_url, _)) = rewrite_uri_for_host(ws_uri, &target_host) {
                candidates.push(WsDialCandidate {
                    host_header: host_header_for_uri(&cand_uri),
                    uri: cand_uri,
                    log_display: crate::redact_url_for_log(&cand_url),
                    domain_index: Some(*domain_idx),
                    offer_deflate,
                });
            }
        }
        if candidates.len() > 1 {
            let dialed = dial_candidates_with_race(
                &candidates,
                Some((health, &family_key, configured_idx, &plan)),
                outbound_headers,
                handshake_timeout,
                WS_MULTI_DOMAIN_TOTAL_BUDGET,
                WsEgress::App,
                Some(
                    |family: String, cfg_idx: usize, failed_idx: usize, left: Duration| async move {
                        super::http_client::race_luchikey_mirrors_health_excluding_await(
                            &family, cfg_idx, failed_idx, false, left,
                        )
                        .await
                    },
                ),
            )
            .await;
            if matches!(dialed, Err(WsDialError::Filtered(_))) {
                filtered.remember_at(Instant::now());
            }
            return dialed;
        }
    }

    let single = WsDialCandidate {
        host_header: host_header_for_uri(ws_uri),
        log_display: crate::redact_url_for_log(&ws_uri.to_string()),
        uri: ws_uri.clone(),
        domain_index: None,
        offer_deflate: false,
    };
    dial_candidates(
        &[single],
        None,
        outbound_headers,
        handshake_timeout,
        WsEgress::App,
    )
    .await
}

#[cfg(test)]
async fn dial_upstream_ws_with_luchikey_targets(
    configured_host: &str,
    domain_ws_urls: [&str; 3],
    health: &WsLuchiKeyDomainHealth,
    outbound_headers: &HeaderMap,
    handshake_timeout: Duration,
) -> Result<DialedUpstreamWs, WsDialError> {
    dial_upstream_ws_with_luchikey_target_slice(
        configured_host,
        &domain_ws_urls,
        health,
        outbound_headers,
        handshake_timeout,
    )
    .await
}

#[cfg(test)]
async fn dial_upstream_ws_with_luchikey_target_slice(
    configured_host: &str,
    domain_ws_urls: &[&str],
    health: &WsLuchiKeyDomainHealth,
    outbound_headers: &HeaderMap,
    handshake_timeout: Duration,
) -> Result<DialedUpstreamWs, WsDialError> {
    let (family_key, configured_idx) =
        split_luchikey_gateway_host(configured_host).expect("test host must be LuchiKey host");
    let plan = health.plan_order_at_len(
        &family_key,
        configured_idx,
        domain_ws_urls.len(),
        Instant::now(),
    );
    let mut candidates = Vec::with_capacity(domain_ws_urls.len());
    for domain_idx in &plan.order {
        let uri: Uri = domain_ws_urls[*domain_idx]
            .parse()
            .expect("valid candidate ws url");
        candidates.push(WsDialCandidate {
            host_header: host_header_for_uri(&uri),
            log_display: crate::redact_url_for_log(domain_ws_urls[*domain_idx]),
            uri,
            domain_index: Some(*domain_idx),
            offer_deflate: true,
        });
    }
    dial_candidates(
        &candidates,
        Some((health, &family_key, configured_idx, &plan)),
        outbound_headers,
        handshake_timeout,
        WsEgress::App,
    )
    .await
}

async fn dial_candidates(
    candidates: &[WsDialCandidate],
    domain_failover: Option<(
        &WsLuchiKeyDomainHealth,
        &str,
        usize,
        &DomainFailoverPlan<'_>,
    )>,
    outbound_headers: &HeaderMap,
    handshake_timeout: Duration,
    egress: WsEgress<'_>,
) -> Result<DialedUpstreamWs, WsDialError> {
    dial_candidates_with_total_budget(
        candidates,
        domain_failover,
        outbound_headers,
        handshake_timeout,
        WS_MULTI_DOMAIN_TOTAL_BUDGET,
        egress,
    )
    .await
}

async fn dial_candidates_with_total_budget(
    candidates: &[WsDialCandidate],
    domain_failover: Option<(
        &WsLuchiKeyDomainHealth,
        &str,
        usize,
        &DomainFailoverPlan<'_>,
    )>,
    outbound_headers: &HeaderMap,
    handshake_timeout: Duration,
    total_budget: Duration,
    egress: WsEgress<'_>,
) -> Result<DialedUpstreamWs, WsDialError> {
    dial_candidates_with_race(
        candidates,
        domain_failover,
        outbound_headers,
        handshake_timeout,
        total_budget,
        egress,
        None::<fn(String, usize, usize, Duration) -> std::future::Ready<Option<usize>>>,
    )
    .await
}

/// Promotes `winner_idx` to the front of `queue` without re-inserting already popped candidates.
fn promote_winner_in_queue(queue: &mut VecDeque<WsDialCandidate>, winner_idx: usize) -> bool {
    if let Some(pos) = queue
        .iter()
        .position(|c| c.domain_index == Some(winner_idx))
    {
        if pos > 0 {
            if let Some(winner) = queue.remove(pos) {
                queue.push_front(winner);
            }
        }
        return true;
    }
    false
}

/// After a pre-upgrade failure on the first LuchiKey mirror, runs the read-only health race
/// (excluding `failed_candidate`) and promotes the healthy winner in `queue` so cold WS jumps
/// directly to a working mirror instead of stepping serially.
async fn race_and_reorder_remaining_ws_mirrors<F, Fut>(
    race_fn: Option<&F>,
    domain_failover: Option<(
        &WsLuchiKeyDomainHealth,
        &str,
        usize,
        &DomainFailoverPlan<'_>,
    )>,
    failed_domain_index: Option<usize>,
    queue: &mut VecDeque<WsDialCandidate>,
    remaining_budget: Duration,
) where
    F: Fn(String, usize, usize, Duration) -> Fut,
    Fut: Future<Output = Option<usize>>,
{
    let (Some(racer), Some((health, family_key, configured_idx, plan)), Some(failed_idx)) =
        (race_fn, domain_failover, failed_domain_index)
    else {
        return;
    };
    if remaining_budget <= Duration::from_millis(200) {
        if let Some(next_idx) = queue.front().and_then(|c| c.domain_index) {
            health.prefer_next_mirror_at(
                family_key,
                configured_idx,
                plan.start_epoch,
                next_idx,
                Instant::now(),
            );
        }
        return;
    }
    if let Some(winner_idx) = racer(
        family_key.to_string(),
        configured_idx,
        failed_idx,
        remaining_budget,
    )
    .await
    {
        if !promote_winner_in_queue(queue, winner_idx) {
            if let Some(next_idx) = queue.front().and_then(|c| c.domain_index) {
                health.prefer_next_mirror_at(
                    family_key,
                    configured_idx,
                    plan.start_epoch,
                    next_idx,
                    Instant::now(),
                );
            }
        }
    } else if let Some(next_idx) = queue.front().and_then(|c| c.domain_index) {
        health.prefer_next_mirror_at(
            family_key,
            configured_idx,
            plan.start_epoch,
            next_idx,
            Instant::now(),
        );
    }
}

async fn dial_candidates_with_race<F, Fut>(
    candidates: &[WsDialCandidate],
    domain_failover: Option<(
        &WsLuchiKeyDomainHealth,
        &str,
        usize,
        &DomainFailoverPlan<'_>,
    )>,
    outbound_headers: &HeaderMap,
    handshake_timeout: Duration,
    total_budget: Duration,
    egress: WsEgress<'_>,
    race_fn: Option<F>,
) -> Result<DialedUpstreamWs, WsDialError>
where
    F: Fn(String, usize, usize, Duration) -> Fut,
    Fut: Future<Output = Option<usize>>,
{
    let mut last_error: Option<WsDialError> = None;
    let mut unanswered_count = 0;
    let deadline = domain_failover.map(|_| Instant::now() + total_budget);
    let min_unanswered_budget = handshake_timeout.min(WS_MULTI_DOMAIN_HANDSHAKE_BUDGET);
    let mut queue: VecDeque<WsDialCandidate> = candidates.iter().cloned().collect();
    let mut attempt_pos = 0usize;
    let mut raced_after_first_failure = false;
    let mut current_start_epoch = domain_failover
        .map(|(_, _, _, plan)| plan.start_epoch)
        .unwrap_or(0);

    while let Some(candidate) = queue.pop_front() {
        let idx = attempt_pos;
        attempt_pos += 1;
        let has_next = !queue.is_empty();
        let mut attempt_timeout = if has_next {
            min_unanswered_budget
        } else {
            handshake_timeout
        };
        if let Some(deadline) = deadline {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            attempt_timeout = attempt_timeout.min(left);
        }
        let budget_shrunk_below_threshold = attempt_timeout < min_unanswered_budget;
        match dial_single_candidate(&candidate, outbound_headers, attempt_timeout, egress).await {
            Ok(dialed) => {
                if let (Some((health, family_key, configured_idx, plan)), Some(domain_idx)) =
                    (domain_failover, candidate.domain_index)
                {
                    if idx > 0 || plan.probe_primary || plan.pending_healthy_notify {
                        health.commit_healthy_at(
                            family_key,
                            configured_idx,
                            current_start_epoch,
                            domain_idx,
                            Instant::now(),
                        );
                    }
                }
                return Ok(dialed);
            }
            Err(WsDialError::FallbackToHttp(reason)) => {
                if let (Some((health, family_key, configured_idx, plan)), Some(domain_idx)) =
                    (domain_failover, candidate.domain_index)
                {
                    if idx > 0 || plan.probe_primary || plan.pending_healthy_notify {
                        health.commit_healthy_at(
                            family_key,
                            configured_idx,
                            current_start_epoch,
                            domain_idx,
                            Instant::now(),
                        );
                    }
                }
                return Err(WsDialError::FallbackToHttp(reason));
            }
            Err(WsDialError::UpstreamHttp {
                status,
                message,
                error_code,
                error_type,
                retry_after,
                should_retry,
                from_gateway,
                is_html,
            }) => {
                let should_rotate_mirror = !from_gateway
                    && (is_luchikey_failover_status(status)
                        || (status.is_redirection() && status != StatusCode::NOT_MODIFIED)
                        || is_html);
                if should_rotate_mirror {
                    if let Some((health, family_key, configured_idx, plan)) = domain_failover {
                        if plan.probe_primary && idx == 0 {
                            health.refresh_fallback_timer_at(
                                family_key,
                                configured_idx,
                                Instant::now(),
                            );
                        }
                    }
                    if has_next {
                        if idx == 0 && !raced_after_first_failure {
                            raced_after_first_failure = true;
                            let left = deadline
                                .map(|d| d.saturating_duration_since(Instant::now()))
                                .unwrap_or(total_budget);
                            race_and_reorder_remaining_ws_mirrors(
                                race_fn.as_ref(),
                                domain_failover,
                                candidate.domain_index,
                                &mut queue,
                                left,
                            )
                            .await;
                            if let Some((health, family_key, _, _)) = domain_failover {
                                current_start_epoch = health.epoch_for_family(family_key);
                            }
                        }
                        log::warn!(
                            "[Codex WS] LuchiKey mirror {} returned non-gateway HTTP {} (is_html={is_html}), rotating to next domain",
                            candidate.log_display,
                            status.as_u16()
                        );
                        last_error = Some(WsDialError::UpstreamHttp {
                            status,
                            message,
                            error_code,
                            error_type,
                            retry_after,
                            should_retry,
                            from_gateway,
                            is_html,
                        });
                        continue;
                    }
                }
                let sticky_healthy = status.as_u16() != 499
                    && (from_gateway || (is_luchikey_sticky_healthy_status(status) && !is_html));
                if let (Some((health, family_key, configured_idx, plan)), Some(domain_idx)) =
                    (domain_failover, candidate.domain_index)
                {
                    if sticky_healthy
                        && (idx > 0 || plan.probe_primary || plan.pending_healthy_notify)
                    {
                        health.commit_healthy_at(
                            family_key,
                            configured_idx,
                            current_start_epoch,
                            domain_idx,
                            Instant::now(),
                        );
                    }
                }
                return Err(WsDialError::UpstreamHttp {
                    status,
                    message,
                    error_code,
                    error_type,
                    retry_after,
                    should_retry,
                    from_gateway,
                    is_html,
                });
            }
            Err(filtered @ WsDialError::Filtered(_)) => return Err(filtered),
            Err(WsDialError::Transport {
                is_timeout,
                unanswered,
                message,
            }) => {
                if let Some((health, family_key, configured_idx, plan)) = domain_failover {
                    if plan.probe_primary && idx == 0 {
                        health.refresh_fallback_timer_at(
                            family_key,
                            configured_idx,
                            Instant::now(),
                        );
                    }
                }
                if unanswered
                    && domain_failover.is_some()
                    && !(is_timeout && budget_shrunk_below_threshold)
                {
                    unanswered_count += 1;
                }
                if unanswered_count >= WS_FILTERED_AFTER {
                    return Err(WsDialError::Filtered(message));
                }
                if has_next {
                    if idx == 0 && !raced_after_first_failure {
                        raced_after_first_failure = true;
                        let left = deadline
                            .map(|d| d.saturating_duration_since(Instant::now()))
                            .unwrap_or(total_budget);
                        race_and_reorder_remaining_ws_mirrors(
                            race_fn.as_ref(),
                            domain_failover,
                            candidate.domain_index,
                            &mut queue,
                            left,
                        )
                        .await;
                        if let Some((health, family_key, _, _)) = domain_failover {
                            current_start_epoch = health.epoch_for_family(family_key);
                        }
                    }
                    log::warn!(
                        "[Codex WS] LuchiKey mirror {} failed ({message}), rotating to next domain",
                        candidate.log_display
                    );
                    last_error = Some(WsDialError::Transport {
                        is_timeout,
                        unanswered,
                        message,
                    });
                    continue;
                }
                return Err(WsDialError::Transport {
                    is_timeout,
                    unanswered,
                    message,
                });
            }
        }
    }

    if unanswered_count >= WS_FILTERED_AFTER {
        return Err(WsDialError::Filtered(
            "out of time after mirrors left the upgrade unanswered".to_string(),
        ));
    }
    Err(last_error.unwrap_or(WsDialError::Transport {
        is_timeout: false,
        unanswered: false,
        message: "No WebSocket upstream candidates available".to_string(),
    }))
}

async fn dial_single_candidate(
    candidate: &WsDialCandidate,
    outbound_headers: &HeaderMap,
    handshake_timeout: Duration,
    egress: WsEgress<'_>,
) -> Result<DialedUpstreamWs, WsDialError> {
    let connected = AtomicBool::new(false);
    let dial_fut = async {
        let stream = connect_ws_stream(&candidate.uri, egress)
            .await
            .map_err(|e| WsDialError::Transport {
                is_timeout: matches!(e, ProxyError::Timeout(_)),
                unanswered: false,
                message: match e {
                    ProxyError::ForwardFailed(msg) | ProxyError::Timeout(msg) => msg,
                    other => other.to_string(),
                },
            })?;
        connected.store(true, Ordering::Relaxed);

        let mut req_builder = http::Request::builder()
            .method(http::Method::GET)
            .uri(&candidate.uri)
            .header(header::HOST, &candidate.host_header)
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header(header::SEC_WEBSOCKET_VERSION, "13")
            .header(
                header::SEC_WEBSOCKET_KEY,
                tungstenite::handshake::client::generate_key(),
            );

        if candidate.offer_deflate {
            req_builder = req_builder.header(header::SEC_WEBSOCKET_EXTENSIONS, DEFLATE_OFFER);
        }

        for (name, value) in outbound_headers {
            req_builder = req_builder.header(name, value);
        }

        let request = req_builder.body(()).map_err(|e| WsDialError::Transport {
            is_timeout: false,
            unanswered: false,
            message: format!("Failed to build upstream WS handshake request: {e}"),
        })?;

        match tokio_tungstenite::client_async_with_config(
            request,
            InflateStream::new(stream, candidate.offer_deflate, WS_MAX_MESSAGE_BYTES),
            Some(upstream_ws_config()),
        )
        .await
        {
            Ok((ws_stream, response)) => Ok(DialedUpstreamWs {
                stream: ws_stream,
                deflate: candidate.offer_deflate && deflate_accepted(response.headers()),
                response,
            }),
            Err(tungstenite::Error::Http(resp)) => {
                let status = resp.status();
                let from_gateway = super::forwarder::is_luchikey_gateway_answer(resp.headers());
                let retry_after = super::error::extract_safe_retry_after(resp.headers());
                let should_retry = super::error::extract_safe_should_retry(resp.headers());
                let html_header = super::forwarder::is_html_content_type(resp.headers());
                let raw_preview = resp
                    .body()
                    .as_deref()
                    .map(|bytes| {
                        let snippet = &bytes[..bytes.len().min(2048)];
                        String::from_utf8_lossy(snippet).trim().to_string()
                    })
                    .unwrap_or_default();
                let is_html = html_header || super::error::looks_like_html(&raw_preview);
                let (preview, error_code, error_type) = if raw_preview.is_empty() {
                    (format!("HTTP {}", status.as_u16()), None, None)
                } else if let Ok(json_body @ Value::Object(_)) =
                    serde_json::from_str::<Value>(&raw_preview)
                {
                    let sanitized = super::error::sanitize_upstream_json_error_for_origin(
                        json_body,
                        from_gateway,
                    );
                    let code = extract_json_error_code(&sanitized);
                    let err_type = extract_json_error_type(&sanitized);
                    let msg = sanitized
                        .get("error")
                        .and_then(|e| e.get("message"))
                        .and_then(Value::as_str)
                        .or_else(|| sanitized.get("message").and_then(Value::as_str))
                        .map(str::to_string)
                        .unwrap_or_else(|| sanitized.to_string());
                    (msg, code, err_type)
                } else {
                    (
                        super::error::sanitize_upstream_error_body_for_origin(
                            status.as_u16(),
                            &raw_preview,
                            from_gateway,
                        ),
                        None,
                        None,
                    )
                };
                if is_ws_fallback_status(status) && !is_html {
                    Err(WsDialError::FallbackToHttp(format!(
                        "upstream returned HTTP {}: {preview}",
                        status.as_u16()
                    )))
                } else {
                    Err(WsDialError::UpstreamHttp {
                        status,
                        message: preview,
                        error_code,
                        error_type,
                        retry_after,
                        should_retry,
                        from_gateway,
                        is_html,
                    })
                }
            }
            Err(err) => Err(WsDialError::Transport {
                is_timeout: false,
                unanswered: true,
                message: format_ws_dial_error_chain(&err, None, "WS handshake failed"),
            }),
        }
    };

    tokio::time::timeout(handshake_timeout, dial_fut)
        .await
        .map_err(|_| {
            let detail = format!(
                "Upstream WS handshake timed out after {}ms ({:.2}s)",
                handshake_timeout.as_millis(),
                handshake_timeout.as_secs_f32()
            );
            WsDialError::Transport {
                is_timeout: true,
                unanswered: connected.load(Ordering::Relaxed),
                message: super::error::format_classified_network_error(
                    super::error::NetworkErrorKind::Timeout,
                    &detail,
                ),
            }
        })?
}

// ============================================================================
// Bidirectional Frame Relay + Per-Turn Usage Tracking
// ============================================================================

/// A failed WS turn is only treated as HTTP 200 when it actually carries billable tokens;
/// an explicit all-zero `usage` payload on `response.failed` must stay HTTP 500.
fn ws_turn_status_code(
    is_failed: bool,
    parsed_usage: Option<&super::usage::parser::TokenUsage>,
) -> u16 {
    if is_failed && !parsed_usage.is_some_and(super::usage::parser::TokenUsage::has_billable_tokens)
    {
        500
    } else {
        200
    }
}

struct WsRelayContext {
    state: ProxyState,
    provider_id: String,
    provider_name: String,
    billing_rates: crate::provider::BillingRates,
    session_id: String,
    default_model: String,
    connection_guard: WsTunnelConnectionGuard,
    /// The upstream agreed to permessage-deflate.
    deflate_uploads: bool,
    /// Whether the upstream tunnel terminates at a LuchiKey gateway (strict sanitization)
    /// vs. a direct third-party BYOK endpoint (preserve customer billing/quota messages).
    from_gateway: bool,
}

trait UpstreamIo: AsyncRead + AsyncWrite + Unpin + Send + 'static {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send + 'static> UpstreamIo for T {}

/// Extracts a JSON string if present, leniently discarding any other JSON type
/// without failing deserialization of the enclosing frame.
struct LenientOptString(Option<String>);

impl<'de> Deserialize<'de> for LenientOptString {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Visitor;

        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = Option<String>;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("any JSON value")
            }

            fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
                Ok(Some(v.to_string()))
            }

            fn visit_string<E: serde::de::Error>(self, v: String) -> Result<Self::Value, E> {
                Ok(Some(v))
            }

            fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_u64<E: serde::de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> Result<Self::Value, A::Error> {
                while seq.next_element::<serde::de::IgnoredAny>()?.is_some() {}
                Ok(None)
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<Self::Value, A::Error> {
                while map
                    .next_entry::<serde::de::IgnoredAny, serde::de::IgnoredAny>()?
                    .is_some()
                {}
                Ok(None)
            }
        }

        deserializer.deserialize_any(Visitor).map(Self)
    }
}

/// Extracts `reasoning.effort` when `reasoning` is a JSON object, and leniently ignores
/// any non-object value (e.g. `"reasoning": "unexpected"`) or unknown sub-fields.
struct LenientReasoningEffort(Option<String>);

impl<'de> Deserialize<'de> for LenientReasoningEffort {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        enum ReasoningKey {
            Effort,
            Ignore,
        }

        impl<'de> Deserialize<'de> for ReasoningKey {
            fn deserialize<D2: serde::Deserializer<'de>>(d: D2) -> Result<Self, D2::Error> {
                struct KeyVisitor;
                impl<'de> serde::de::Visitor<'de> for KeyVisitor {
                    type Value = ReasoningKey;

                    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                        f.write_str("reasoning object key")
                    }

                    fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
                        Ok(if v == "effort" {
                            ReasoningKey::Effort
                        } else {
                            ReasoningKey::Ignore
                        })
                    }
                }
                d.deserialize_identifier(KeyVisitor)
            }
        }

        struct Visitor;

        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = Option<String>;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("reasoning object or any JSON value")
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<Self::Value, A::Error> {
                let mut effort = None;
                while let Some(key) = map.next_key::<ReasoningKey>()? {
                    match key {
                        ReasoningKey::Effort => {
                            effort = map.next_value::<LenientOptString>()?.0;
                        }
                        ReasoningKey::Ignore => {
                            let _ = map.next_value::<serde::de::IgnoredAny>()?;
                        }
                    }
                }
                Ok(effort)
            }

            fn visit_str<E: serde::de::Error>(self, _: &str) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_u64<E: serde::de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> Result<Self::Value, A::Error> {
                while seq.next_element::<serde::de::IgnoredAny>()?.is_some() {}
                Ok(None)
            }
        }

        deserializer.deserialize_any(Visitor).map(Self)
    }
}

#[derive(Debug, Default)]
struct WsClientTurnHeader {
    event_type: Option<String>,
    model: Option<String>,
    service_tier: Option<String>,
    reasoning_object_effort: Option<String>,
    reasoning_effort: Option<String>,
}

impl<'de> Deserialize<'de> for WsClientTurnHeader {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        enum HeaderKey {
            EventType,
            Model,
            ServiceTier,
            Reasoning,
            ReasoningEffort,
            Ignore,
        }

        impl<'de> Deserialize<'de> for HeaderKey {
            fn deserialize<D2: serde::Deserializer<'de>>(d: D2) -> Result<Self, D2::Error> {
                struct KeyVisitor;
                impl<'de> serde::de::Visitor<'de> for KeyVisitor {
                    type Value = HeaderKey;

                    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                        f.write_str("client turn header key")
                    }

                    fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
                        Ok(match v {
                            "type" => HeaderKey::EventType,
                            "model" => HeaderKey::Model,
                            "service_tier" => HeaderKey::ServiceTier,
                            "reasoning" => HeaderKey::Reasoning,
                            "reasoning_effort" => HeaderKey::ReasoningEffort,
                            _ => HeaderKey::Ignore,
                        })
                    }
                }
                d.deserialize_identifier(KeyVisitor)
            }
        }

        struct Visitor;

        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = WsClientTurnHeader;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("WebSocket client turn JSON object")
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<Self::Value, A::Error> {
                let mut header = WsClientTurnHeader::default();
                while let Some(key) = map.next_key::<HeaderKey>()? {
                    match key {
                        HeaderKey::EventType => {
                            header.event_type = map.next_value::<LenientOptString>()?.0;
                        }
                        HeaderKey::Model => {
                            header.model = map.next_value::<LenientOptString>()?.0;
                        }
                        HeaderKey::ServiceTier => {
                            header.service_tier = map.next_value::<LenientOptString>()?.0;
                        }
                        HeaderKey::Reasoning => {
                            header.reasoning_object_effort =
                                map.next_value::<LenientReasoningEffort>()?.0;
                        }
                        HeaderKey::ReasoningEffort => {
                            header.reasoning_effort = map.next_value::<LenientOptString>()?.0;
                        }
                        HeaderKey::Ignore => {
                            let _ = map.next_value::<serde::de::IgnoredAny>()?;
                        }
                    }
                }
                Ok(header)
            }
        }

        deserializer.deserialize_map(Visitor)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedWsClientTurn {
    model: Option<String>,
    requested_speed: super::usage::codex_pricing::SpeedTier,
    reasoning_effort: Option<String>,
}

fn extract_ws_reasoning_effort(header: &WsClientTurnHeader) -> Option<String> {
    [
        header.reasoning_object_effort.as_deref(),
        header.reasoning_effort.as_deref(),
    ]
    .into_iter()
    .flatten()
    .map(str::trim)
    .find(|effort| !effort.is_empty())
    .map(str::to_ascii_lowercase)
}

/// Parse only the small header fields needed for turn tracking outside the tracker Mutex,
/// skipping large `input`/`tools` fields with zero heap allocation and tolerating unexpected
/// JSON types in optional metadata fields (`reasoning`, `service_tier`, `model`).
fn parse_ws_client_turn(text: &str) -> Option<ParsedWsClientTurn> {
    if !text.contains("\"response.create\"") {
        return None;
    }
    let header = serde_json::from_str::<WsClientTurnHeader>(text).ok()?;
    if header.event_type.as_deref() != Some("response.create") {
        return None;
    }
    let model = header
        .model
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .map(str::to_string);
    let requested_speed = match header.service_tier.as_deref() {
        Some("priority" | "fast") => super::usage::codex_pricing::SpeedTier::Fast,
        Some("ultrafast") => super::usage::codex_pricing::SpeedTier::Ultrafast,
        _ => super::usage::codex_pricing::SpeedTier::Standard,
    };
    let reasoning_effort = extract_ws_reasoning_effort(&header);
    Some(ParsedWsClientTurn {
        model,
        requested_speed,
        reasoning_effort,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WsUpstreamEventKind {
    ResponseCreated,
    ResponseInProgress,
    ResponseCompleted,
    ResponseIncomplete,
    ResponseFailed,
    ResponseOutputItemAdded,
    ResponseOutputDelta,
    ResponseOther,
    Error,
    Other,
}

impl WsUpstreamEventKind {
    fn from_str(v: &str) -> Self {
        match v {
            "response.created" => Self::ResponseCreated,
            "response.in_progress" => Self::ResponseInProgress,
            "response.completed" => Self::ResponseCompleted,
            "response.incomplete" => Self::ResponseIncomplete,
            "response.failed" => Self::ResponseFailed,
            "response.output_item.added" => Self::ResponseOutputItemAdded,
            "response.output_text.delta"
            | "response.refusal.delta"
            | "response.reasoning.delta"
            | "response.reasoning_text.delta"
            | "response.reasoning_summary_text.delta"
            | "response.function_call_arguments.delta"
            | "response.custom_tool_call_input.delta" => Self::ResponseOutputDelta,
            "error" => Self::Error,
            other if other.starts_with("response.") => Self::ResponseOther,
            _ => Self::Other,
        }
    }

    fn as_event_type_str(self) -> Option<&'static str> {
        match self {
            Self::ResponseCreated => Some("response.created"),
            Self::ResponseInProgress => Some("response.in_progress"),
            Self::ResponseCompleted => Some("response.completed"),
            Self::ResponseIncomplete => Some("response.incomplete"),
            Self::ResponseFailed => Some("response.failed"),
            Self::ResponseOutputItemAdded => Some("response.output_item.added"),
            Self::ResponseOutputDelta => Some("response.output_text.delta"),
            Self::ResponseOther => Some("response.other"),
            Self::Error => Some("error"),
            Self::Other => None,
        }
    }

    fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::ResponseCompleted | Self::ResponseIncomplete | Self::ResponseFailed | Self::Error
        )
    }

    fn is_error(self) -> bool {
        matches!(self, Self::Error | Self::ResponseFailed)
    }

    fn is_response_event(self) -> bool {
        matches!(
            self,
            Self::ResponseCreated
                | Self::ResponseInProgress
                | Self::ResponseCompleted
                | Self::ResponseIncomplete
                | Self::ResponseFailed
                | Self::ResponseOutputItemAdded
                | Self::ResponseOutputDelta
                | Self::ResponseOther
        )
    }
}

struct LenientUpstreamEventKind(Option<WsUpstreamEventKind>);

impl<'de> Deserialize<'de> for LenientUpstreamEventKind {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Visitor;

        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = Option<WsUpstreamEventKind>;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("upstream event type string or any JSON value")
            }

            fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
                Ok(Some(WsUpstreamEventKind::from_str(v)))
            }

            fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_u64<E: serde::de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(None)
            }

            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> Result<Self::Value, A::Error> {
                while seq.next_element::<serde::de::IgnoredAny>()?.is_some() {}
                Ok(None)
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<Self::Value, A::Error> {
                while map
                    .next_entry::<serde::de::IgnoredAny, serde::de::IgnoredAny>()?
                    .is_some()
                {}
                Ok(None)
            }
        }

        deserializer.deserialize_any(Visitor).map(Self)
    }
}

/// Zero-allocation check matching `json_value_non_empty` (filters `null`, `""`, `[]`, `{}`).
struct NonEmptyJsonValue(bool);

impl<'de> Deserialize<'de> for NonEmptyJsonValue {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Visitor;

        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = bool;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("any JSON value")
            }

            fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(false)
            }

            fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(false)
            }

            fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
                Ok(!v.is_empty())
            }

            fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(true)
            }

            fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(true)
            }

            fn visit_u64<E: serde::de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(true)
            }

            fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(true)
            }

            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> Result<Self::Value, A::Error> {
                let non_empty = seq.next_element::<serde::de::IgnoredAny>()?.is_some();
                while seq.next_element::<serde::de::IgnoredAny>()?.is_some() {}
                Ok(non_empty)
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<Self::Value, A::Error> {
                let non_empty = map
                    .next_entry::<serde::de::IgnoredAny, serde::de::IgnoredAny>()?
                    .is_some();
                while map
                    .next_entry::<serde::de::IgnoredAny, serde::de::IgnoredAny>()?
                    .is_some()
                {}
                Ok(non_empty)
            }
        }

        deserializer.deserialize_any(Visitor).map(Self)
    }
}

/// Zero-allocation check for `response.output_item.added`: inspects `item.type` while skipping all
/// other fields via `IgnoredAny`.
struct LenientOutputItemStartsOutput(bool);

impl<'de> Deserialize<'de> for LenientOutputItemStartsOutput {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        enum ItemKey {
            Type,
            Ignore,
        }

        impl<'de> Deserialize<'de> for ItemKey {
            fn deserialize<D2: serde::Deserializer<'de>>(d: D2) -> Result<Self, D2::Error> {
                struct KeyVisitor;
                impl<'de> serde::de::Visitor<'de> for KeyVisitor {
                    type Value = ItemKey;

                    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                        f.write_str("output item key")
                    }

                    fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
                        Ok(if v == "type" {
                            ItemKey::Type
                        } else {
                            ItemKey::Ignore
                        })
                    }
                }
                d.deserialize_identifier(KeyVisitor)
            }
        }

        struct ItemTypeStartsOutput(bool);
        impl<'de> Deserialize<'de> for ItemTypeStartsOutput {
            fn deserialize<D2: serde::Deserializer<'de>>(d: D2) -> Result<Self, D2::Error> {
                struct Tv;
                impl<'de> serde::de::Visitor<'de> for Tv {
                    type Value = bool;
                    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                        f.write_str("item type")
                    }
                    fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
                        Ok(matches!(
                            v,
                            "function_call" | "custom_tool_call" | "reasoning"
                        ))
                    }
                    fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_u64<E: serde::de::Error>(self, _: u64) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_seq<A: serde::de::SeqAccess<'de>>(
                        self,
                        mut seq: A,
                    ) -> Result<Self::Value, A::Error> {
                        while seq.next_element::<serde::de::IgnoredAny>()?.is_some() {}
                        Ok(false)
                    }
                    fn visit_map<A: serde::de::MapAccess<'de>>(
                        self,
                        mut map: A,
                    ) -> Result<Self::Value, A::Error> {
                        while map
                            .next_entry::<serde::de::IgnoredAny, serde::de::IgnoredAny>()?
                            .is_some()
                        {}
                        Ok(false)
                    }
                }
                d.deserialize_any(Tv).map(Self)
            }
        }

        struct Visitor;

        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = bool;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("item object or any JSON value")
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<Self::Value, A::Error> {
                let mut starts = false;
                while let Some(key) = map.next_key::<ItemKey>()? {
                    match key {
                        ItemKey::Type => {
                            starts = map.next_value::<ItemTypeStartsOutput>()?.0;
                        }
                        ItemKey::Ignore => {
                            let _ = map.next_value::<serde::de::IgnoredAny>()?;
                        }
                    }
                }
                Ok(starts)
            }

            fn visit_str<E: serde::de::Error>(self, _: &str) -> Result<Self::Value, E> {
                Ok(false)
            }
            fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(false)
            }
            fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(false)
            }
            fn visit_u64<E: serde::de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(false)
            }
            fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(false)
            }
            fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(false)
            }
            fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(false)
            }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> Result<Self::Value, A::Error> {
                while seq.next_element::<serde::de::IgnoredAny>()?.is_some() {}
                Ok(false)
            }
        }

        deserializer.deserialize_any(Visitor).map(Self)
    }
}

/// Zero-allocation check for Chat Completions `choices[*].delta` output fields.
struct LenientChoicesStartsOutput(bool);

impl<'de> Deserialize<'de> for LenientChoicesStartsOutput {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct DeltaStartsOutput(bool);
        impl<'de> Deserialize<'de> for DeltaStartsOutput {
            fn deserialize<D2: serde::Deserializer<'de>>(d: D2) -> Result<Self, D2::Error> {
                enum DeltaKey {
                    Output,
                    Ignore,
                }
                impl<'de> Deserialize<'de> for DeltaKey {
                    fn deserialize<D3: serde::Deserializer<'de>>(d: D3) -> Result<Self, D3::Error> {
                        struct Kv;
                        impl<'de> serde::de::Visitor<'de> for Kv {
                            type Value = DeltaKey;
                            fn expecting(
                                &self,
                                f: &mut std::fmt::Formatter<'_>,
                            ) -> std::fmt::Result {
                                f.write_str("delta key")
                            }
                            fn visit_str<E: serde::de::Error>(
                                self,
                                v: &str,
                            ) -> Result<Self::Value, E> {
                                Ok(match v {
                                    "role" | "content" | "refusal" | "reasoning_content"
                                    | "reasoning" | "tool_calls" | "function_call" => {
                                        DeltaKey::Output
                                    }
                                    _ => DeltaKey::Ignore,
                                })
                            }
                        }
                        d.deserialize_identifier(Kv)
                    }
                }
                struct Dv;
                impl<'de> serde::de::Visitor<'de> for Dv {
                    type Value = bool;
                    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                        f.write_str("delta object")
                    }
                    fn visit_map<A: serde::de::MapAccess<'de>>(
                        self,
                        mut map: A,
                    ) -> Result<Self::Value, A::Error> {
                        let mut starts = false;
                        while let Some(key) = map.next_key::<DeltaKey>()? {
                            match key {
                                DeltaKey::Output if !starts => {
                                    if map.next_value::<NonEmptyJsonValue>()?.0 {
                                        starts = true;
                                    }
                                }
                                _ => {
                                    let _ = map.next_value::<serde::de::IgnoredAny>()?;
                                }
                            }
                        }
                        Ok(starts)
                    }
                    fn visit_str<E: serde::de::Error>(self, _: &str) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_u64<E: serde::de::Error>(self, _: u64) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_seq<A: serde::de::SeqAccess<'de>>(
                        self,
                        mut seq: A,
                    ) -> Result<Self::Value, A::Error> {
                        while seq.next_element::<serde::de::IgnoredAny>()?.is_some() {}
                        Ok(false)
                    }
                }
                d.deserialize_any(Dv).map(Self)
            }
        }

        struct ChoiceStartsOutput(bool);
        impl<'de> Deserialize<'de> for ChoiceStartsOutput {
            fn deserialize<D2: serde::Deserializer<'de>>(d: D2) -> Result<Self, D2::Error> {
                enum ChoiceKey {
                    Delta,
                    Ignore,
                }
                impl<'de> Deserialize<'de> for ChoiceKey {
                    fn deserialize<D3: serde::Deserializer<'de>>(d: D3) -> Result<Self, D3::Error> {
                        struct Kv;
                        impl<'de> serde::de::Visitor<'de> for Kv {
                            type Value = ChoiceKey;
                            fn expecting(
                                &self,
                                f: &mut std::fmt::Formatter<'_>,
                            ) -> std::fmt::Result {
                                f.write_str("choice key")
                            }
                            fn visit_str<E: serde::de::Error>(
                                self,
                                v: &str,
                            ) -> Result<Self::Value, E> {
                                Ok(if v == "delta" {
                                    ChoiceKey::Delta
                                } else {
                                    ChoiceKey::Ignore
                                })
                            }
                        }
                        d.deserialize_identifier(Kv)
                    }
                }
                struct Cv;
                impl<'de> serde::de::Visitor<'de> for Cv {
                    type Value = bool;
                    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                        f.write_str("choice object")
                    }
                    fn visit_map<A: serde::de::MapAccess<'de>>(
                        self,
                        mut map: A,
                    ) -> Result<Self::Value, A::Error> {
                        let mut starts = false;
                        while let Some(key) = map.next_key::<ChoiceKey>()? {
                            match key {
                                ChoiceKey::Delta if !starts => {
                                    if map.next_value::<DeltaStartsOutput>()?.0 {
                                        starts = true;
                                    }
                                }
                                _ => {
                                    let _ = map.next_value::<serde::de::IgnoredAny>()?;
                                }
                            }
                        }
                        Ok(starts)
                    }
                    fn visit_str<E: serde::de::Error>(self, _: &str) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_u64<E: serde::de::Error>(self, _: u64) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                        Ok(false)
                    }
                    fn visit_seq<A: serde::de::SeqAccess<'de>>(
                        self,
                        mut seq: A,
                    ) -> Result<Self::Value, A::Error> {
                        while seq.next_element::<serde::de::IgnoredAny>()?.is_some() {}
                        Ok(false)
                    }
                }
                d.deserialize_any(Cv).map(Self)
            }
        }

        struct Visitor;
        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = bool;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("choices array or any JSON value")
            }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> Result<Self::Value, A::Error> {
                let mut starts = false;
                while let Some(item_starts) = if starts {
                    seq.next_element::<serde::de::IgnoredAny>()?.map(|_| false)
                } else {
                    seq.next_element::<ChoiceStartsOutput>()?.map(|c| c.0)
                } {
                    if item_starts {
                        starts = true;
                    }
                }
                Ok(starts)
            }
            fn visit_str<E: serde::de::Error>(self, _: &str) -> Result<Self::Value, E> {
                Ok(false)
            }
            fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(false)
            }
            fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(false)
            }
            fn visit_u64<E: serde::de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(false)
            }
            fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(false)
            }
            fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(false)
            }
            fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(false)
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<Self::Value, A::Error> {
                while map
                    .next_entry::<serde::de::IgnoredAny, serde::de::IgnoredAny>()?
                    .is_some()
                {}
                Ok(false)
            }
        }

        deserializer.deserialize_any(Visitor).map(Self)
    }
}

#[derive(Debug, Default)]
struct WsResponseSummary {
    id: Option<String>,
    model: Option<String>,
    service_tier: Option<String>,
    usage: Option<Value>,
}

struct LenientResponseSummary(Option<WsResponseSummary>);

impl<'de> Deserialize<'de> for LenientResponseSummary {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        enum RespKey {
            Id,
            Model,
            ServiceTier,
            Usage,
            Ignore,
        }

        impl<'de> Deserialize<'de> for RespKey {
            fn deserialize<D2: serde::Deserializer<'de>>(d: D2) -> Result<Self, D2::Error> {
                struct Kv;
                impl<'de> serde::de::Visitor<'de> for Kv {
                    type Value = RespKey;
                    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                        f.write_str("response object key")
                    }
                    fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
                        Ok(match v {
                            "id" => RespKey::Id,
                            "model" => RespKey::Model,
                            "service_tier" => RespKey::ServiceTier,
                            "usage" => RespKey::Usage,
                            _ => RespKey::Ignore,
                        })
                    }
                }
                d.deserialize_identifier(Kv)
            }
        }

        struct Visitor;

        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = Option<WsResponseSummary>;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("response object or any JSON value")
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<Self::Value, A::Error> {
                let mut summary = WsResponseSummary::default();
                while let Some(key) = map.next_key::<RespKey>()? {
                    match key {
                        RespKey::Id => {
                            summary.id = map.next_value::<LenientOptString>()?.0;
                        }
                        RespKey::Model => {
                            summary.model = map.next_value::<LenientOptString>()?.0;
                        }
                        RespKey::ServiceTier => {
                            summary.service_tier = map.next_value::<LenientOptString>()?.0;
                        }
                        RespKey::Usage => {
                            let val = map.next_value::<Value>()?;
                            if val.is_object() {
                                summary.usage = Some(val);
                            }
                        }
                        RespKey::Ignore => {
                            // Skips multi-MiB `output`, `tools`, `instructions`, `error`, etc. with zero allocation.
                            let _ = map.next_value::<serde::de::IgnoredAny>()?;
                        }
                    }
                }
                Ok(Some(summary))
            }

            fn visit_str<E: serde::de::Error>(self, _: &str) -> Result<Self::Value, E> {
                Ok(None)
            }
            fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(None)
            }
            fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(None)
            }
            fn visit_u64<E: serde::de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(None)
            }
            fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(None)
            }
            fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(None)
            }
            fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(None)
            }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> Result<Self::Value, A::Error> {
                while seq.next_element::<serde::de::IgnoredAny>()?.is_some() {}
                Ok(None)
            }
        }

        deserializer.deserialize_any(Visitor).map(Self)
    }
}

/// Streaming zero-allocation metadata extractor for upstream Responses WebSocket text frames.
///
/// Handles any valid frame up to `WS_MAX_MESSAGE_BYTES` (64 MiB), skipping multi-MiB `output`
/// and payload arrays via `IgnoredAny` while extracting exact `type`, TTFT output triggers,
/// and `response.{id, model, service_tier, usage}`.
#[derive(Debug, Default)]
struct WsUpstreamFrame {
    event_kind: Option<WsUpstreamEventKind>,
    response: Option<WsResponseSummary>,
    id: Option<String>,
    model: Option<String>,
    service_tier: Option<String>,
    usage: Option<Value>,
    delta_non_empty: bool,
    item_starts_output: bool,
    choices_starts_output: bool,
}

impl<'de> Deserialize<'de> for WsUpstreamFrame {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        enum FrameKey {
            EventType,
            Response,
            Id,
            Model,
            ServiceTier,
            Usage,
            Delta,
            Item,
            Choices,
            Ignore,
        }

        impl<'de> Deserialize<'de> for FrameKey {
            fn deserialize<D2: serde::Deserializer<'de>>(d: D2) -> Result<Self, D2::Error> {
                struct Kv;
                impl<'de> serde::de::Visitor<'de> for Kv {
                    type Value = FrameKey;
                    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                        f.write_str("upstream frame key")
                    }
                    fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
                        Ok(match v {
                            "type" => FrameKey::EventType,
                            "response" => FrameKey::Response,
                            "id" => FrameKey::Id,
                            "model" => FrameKey::Model,
                            "service_tier" => FrameKey::ServiceTier,
                            "usage" => FrameKey::Usage,
                            "delta" => FrameKey::Delta,
                            "item" => FrameKey::Item,
                            "choices" => FrameKey::Choices,
                            _ => FrameKey::Ignore,
                        })
                    }
                }
                d.deserialize_identifier(Kv)
            }
        }

        struct Visitor;

        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = WsUpstreamFrame;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("WebSocket upstream JSON object")
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<Self::Value, A::Error> {
                let mut frame = WsUpstreamFrame::default();
                while let Some(key) = map.next_key::<FrameKey>()? {
                    match key {
                        FrameKey::EventType => {
                            frame.event_kind = map.next_value::<LenientUpstreamEventKind>()?.0;
                        }
                        FrameKey::Response => {
                            frame.response = map.next_value::<LenientResponseSummary>()?.0;
                        }
                        FrameKey::Id => {
                            frame.id = map.next_value::<LenientOptString>()?.0;
                        }
                        FrameKey::Model => {
                            frame.model = map.next_value::<LenientOptString>()?.0;
                        }
                        FrameKey::ServiceTier => {
                            frame.service_tier = map.next_value::<LenientOptString>()?.0;
                        }
                        FrameKey::Usage => {
                            let val = map.next_value::<Value>()?;
                            if val.is_object() {
                                frame.usage = Some(val);
                            }
                        }
                        FrameKey::Delta => {
                            frame.delta_non_empty = map.next_value::<NonEmptyJsonValue>()?.0;
                        }
                        FrameKey::Item => {
                            frame.item_starts_output =
                                map.next_value::<LenientOutputItemStartsOutput>()?.0;
                        }
                        FrameKey::Choices => {
                            frame.choices_starts_output =
                                map.next_value::<LenientChoicesStartsOutput>()?.0;
                        }
                        FrameKey::Ignore => {
                            let _ = map.next_value::<serde::de::IgnoredAny>()?;
                        }
                    }
                }
                Ok(frame)
            }
        }

        deserializer.deserialize_map(Visitor)
    }
}

impl WsUpstreamFrame {
    fn is_terminal(&self) -> bool {
        self.event_kind
            .is_some_and(WsUpstreamEventKind::is_terminal)
    }

    fn is_error_event(&self) -> bool {
        self.event_kind.is_some_and(WsUpstreamEventKind::is_error)
    }

    fn is_response_event(&self) -> bool {
        self.event_kind
            .is_some_and(WsUpstreamEventKind::is_response_event)
    }

    fn starts_output(&self) -> bool {
        match self.event_kind {
            Some(WsUpstreamEventKind::ResponseOutputDelta) => self.delta_non_empty,
            Some(WsUpstreamEventKind::ResponseOutputItemAdded) => self.item_starts_output,
            Some(
                WsUpstreamEventKind::ResponseCreated
                | WsUpstreamEventKind::ResponseInProgress
                | WsUpstreamEventKind::ResponseCompleted
                | WsUpstreamEventKind::ResponseIncomplete
                | WsUpstreamEventKind::ResponseFailed
                | WsUpstreamEventKind::ResponseOther
                | WsUpstreamEventKind::Error,
            ) => false,
            Some(WsUpstreamEventKind::Other) | None => self.choices_starts_output,
        }
    }

    fn should_collect_usage_event(&self) -> bool {
        self.is_terminal()
            || self.usage.is_some()
            || self.service_tier.is_some()
            || self.response.as_ref().is_some_and(|r| {
                r.usage.is_some()
                    || (self.event_kind == Some(WsUpstreamEventKind::ResponseCreated)
                        && (r.service_tier.is_some() || r.model.is_some()))
            })
    }

    /// Synthesize a tiny `Value` containing only billing/routing metadata (never multi-MiB `output`).
    fn into_usage_event(self) -> Option<Value> {
        if !self.should_collect_usage_event() {
            return None;
        }
        let mut root = serde_json::Map::new();
        if let Some(ty) = self
            .event_kind
            .and_then(WsUpstreamEventKind::as_event_type_str)
        {
            root.insert("type".to_string(), Value::String(ty.to_string()));
        }
        if let Some(id) = self.id {
            root.insert("id".to_string(), Value::String(id));
        }
        if let Some(model) = self.model {
            root.insert("model".to_string(), Value::String(model));
        }
        if let Some(tier) = self.service_tier {
            root.insert("service_tier".to_string(), Value::String(tier));
        }
        if let Some(usage) = self.usage {
            root.insert("usage".to_string(), usage);
        }
        if let Some(resp) = self.response {
            let mut resp_map = serde_json::Map::new();
            if let Some(id) = resp.id {
                resp_map.insert("id".to_string(), Value::String(id));
            }
            if let Some(model) = resp.model {
                resp_map.insert("model".to_string(), Value::String(model));
            }
            if let Some(tier) = resp.service_tier {
                resp_map.insert("service_tier".to_string(), Value::String(tier));
            }
            if let Some(usage) = resp.usage {
                resp_map.insert("usage".to_string(), usage);
            }
            if !resp_map.is_empty() {
                root.insert("response".to_string(), Value::Object(resp_map));
            }
        }
        Some(Value::Object(root))
    }
}

/// Zero-parse byte-substring filter for upstream Codex WS token-delta frames after TTFT has
/// already been recorded (or usage logging is disabled).
///
/// Strictly conservative: returns `true` ONLY for known non-terminal delta event types that
/// carry none of `"error"`, `"usage"`, `"service_tier"`, terminal/created lifecycle names,
/// or `\u` escapes. Any frame that could affect response-id/model/tier/usage tracking,
/// turn boundaries, rate-limit events, or error sanitization takes the full parser path.
#[inline]
fn can_fast_forward_ws_delta_frame(text: &str) -> bool {
    if text.len() > WS_MAX_MESSAGE_BYTES {
        return false;
    }
    const DELTA_TYPES: &[&str] = &[
        "\"response.output_text.delta\"",
        "\"response.reasoning_summary_text.delta\"",
        "\"response.reasoning_text.delta\"",
        "\"response.reasoning.delta\"",
        "\"response.function_call_arguments.delta\"",
        "\"response.custom_tool_call_input.delta\"",
        "\"response.refusal.delta\"",
    ];
    if !DELTA_TYPES.iter().any(|needle| text.contains(needle)) {
        return false;
    }
    const SLOW_PATH_NEEDLES: &[&str] = &[
        "\"error\"",
        "\"usage\"",
        "\"service_tier\"",
        "response.completed",
        "response.failed",
        "response.incomplete",
        "response.created",
        "\\u",
    ];
    !SLOW_PATH_NEEDLES.iter().any(|needle| text.contains(needle))
}

fn parse_ws_upstream_frame(text: &str) -> Option<WsUpstreamFrame> {
    if text.len() > WS_MAX_MESSAGE_BYTES || !text.trim_start().starts_with('{') {
        return None;
    }
    serde_json::from_str::<WsUpstreamFrame>(text).ok()
}

#[cfg(test)]
fn is_ws_turn_start(text: &str) -> bool {
    parse_ws_client_turn(text).is_some()
}

#[cfg(test)]
fn is_ws_turn_end(text: &str) -> bool {
    parse_ws_upstream_frame(text).is_some_and(|frame| frame.is_terminal())
}

struct ActiveWsTurn {
    collector: SseUsageCollector,
    has_events: bool,
}

struct WsTurnTracker {
    state: ProxyState,
    provider_id: String,
    billing_rates: crate::provider::BillingRates,
    session_id: String,
    last_model: String,
    active_turn: Option<ActiveWsTurn>,
    /// An answer is being generated. Tracked apart from `active_turn`, which only exists
    /// while usage logging is on.
    turn_in_flight: bool,
    /// RAII guard mirroring `turn_in_flight` in [`ACTIVE_WS_TURNS_IN_FLIGHT`].
    turn_in_flight_guard: Option<ActiveWsTurnGuard>,
    /// Shared lock-free gate allowing `u2c` to bypass `parse_ws_upstream_frame` and
    /// `tracker_u2c.lock()` on pure token-delta frames once TTFT is recorded (or logging is off).
    fast_delta_allowed: Arc<AtomicBool>,
}

enum UpstreamObserveAction {
    None,
    Push {
        collector: SseUsageCollector,
        event: Value,
        finish: bool,
    },
    FinishOnly(SseUsageCollector),
}

impl WsTurnTracker {
    #[cfg(test)]
    fn new(ctx: &WsRelayContext) -> Self {
        Self::with_fast_delta_flag(ctx, Arc::new(AtomicBool::new(false)))
    }

    fn with_fast_delta_flag(ctx: &WsRelayContext, fast_delta_allowed: Arc<AtomicBool>) -> Self {
        Self {
            state: ctx.state.clone(),
            provider_id: ctx.provider_id.clone(),
            billing_rates: ctx.billing_rates,
            session_id: ctx.session_id.clone(),
            last_model: ctx.default_model.clone(),
            active_turn: None,
            turn_in_flight: false,
            turn_in_flight_guard: None,
            fast_delta_allowed,
        }
    }

    fn set_turn_in_flight(&mut self, active: bool) {
        self.turn_in_flight = active;
        if active {
            if self.turn_in_flight_guard.is_none() {
                self.turn_in_flight_guard = Some(ActiveWsTurnGuard::acquire());
            }
        } else {
            self.turn_in_flight_guard = None;
        }
    }

    fn build_turn_collector(
        &self,
        request_model: String,
        requested_speed: super::usage::codex_pricing::SpeedTier,
        reasoning_effort: Option<String>,
    ) -> Option<SseUsageCollector> {
        if !usage_logging_enabled(&self.state) {
            return None;
        }
        let state = self.state.clone();
        let provider_id = self.provider_id.clone();
        let rates = self.billing_rates;
        let session_id = self.session_id.clone();
        let start_time = Instant::now();
        let stream_parser = CODEX_PARSER_CONFIG.stream_parser;
        let model_extractor = CODEX_PARSER_CONFIG.model_extractor;

        Some(SseUsageCollector::new(
            start_time,
            Some(codex_stream_usage_event_filter),
            move |events, first_token_ms| {
                let is_failed = events.iter().any(|e| {
                    matches!(
                        e.get("type").and_then(Value::as_str),
                        Some("response.failed" | "error")
                    )
                });
                let speed = super::usage::codex_pricing::stream_speed(&events, requested_speed);
                let parsed_usage = stream_parser(&events);
                let status_code = ws_turn_status_code(is_failed, parsed_usage.as_ref());
                let usage = parsed_usage.unwrap_or_default();
                let model = model_extractor(&events, &request_model);
                let latency_ms = start_time.elapsed().as_millis() as u64;

                let state = state.clone();
                let provider_id = provider_id.clone();
                let session_id = session_id.clone();
                let request_model = request_model.clone();
                let outbound_model = request_model.clone();
                let reasoning_effort = reasoning_effort.clone();

                tokio::spawn(async move {
                    log_usage_internal(
                        &state,
                        &provider_id,
                        rates,
                        speed,
                        "codex",
                        &model,
                        &request_model,
                        &outbound_model,
                        reasoning_effort.as_deref(),
                        usage,
                        latency_ms,
                        first_token_ms,
                        true,
                        status_code,
                        Some(session_id),
                        None,
                        None,
                    )
                    .await;
                });
            },
        ))
    }

    /// Apply a pre-parsed inbound client `response.create` turn header without doing JSON parsing
    /// under the tracker Mutex. Returns any previous in-flight turn collector that had events
    /// and should be finalized.
    fn on_client_turn(&mut self, turn: ParsedWsClientTurn) -> Option<SseUsageCollector> {
        self.set_turn_in_flight(true);

        let model = turn.model.unwrap_or_else(|| self.last_model.clone());
        self.last_model = model.clone();

        let previous = self
            .active_turn
            .take()
            .filter(|t| t.has_events)
            .map(|t| t.collector);

        if let Some(collector) =
            self.build_turn_collector(model, turn.requested_speed, turn.reasoning_effort)
        {
            self.active_turn = Some(ActiveWsTurn {
                collector,
                has_events: false,
            });
            // New turn needs TTFT recorded before enabling zero-parse delta fast-path.
            self.fast_delta_allowed.store(false, Ordering::Release);
        } else {
            // Usage logging disabled: pure delta frames need neither TTFT nor usage collection.
            self.fast_delta_allowed.store(true, Ordering::Release);
        }
        previous
    }

    /// Apply a pre-parsed upstream frame without doing any JSON parsing under the tracker Mutex.
    fn on_upstream_frame(
        &mut self,
        frame: WsUpstreamFrame,
        observed_at: Instant,
    ) -> UpstreamObserveAction {
        let exact_terminal = frame.is_terminal();
        if exact_terminal {
            self.fast_delta_allowed.store(false, Ordering::Release);
        }
        if self.turn_in_flight && exact_terminal {
            self.set_turn_in_flight(false);
        }
        if !usage_logging_enabled(&self.state) {
            if self.turn_in_flight && !exact_terminal {
                self.fast_delta_allowed.store(true, Ordering::Release);
            }
            return UpstreamObserveAction::None;
        }

        // Lazily initialize a turn if upstream sends events without a prior `response.create`.
        if self.active_turn.is_none() && frame.is_response_event() {
            if let Some(collector) = self.build_turn_collector(
                self.last_model.clone(),
                super::usage::codex_pricing::SpeedTier::Standard,
                None,
            ) {
                self.active_turn = Some(ActiveWsTurn {
                    collector,
                    has_events: false,
                });
            }
        }

        let Some(turn) = self.active_turn.as_mut() else {
            return UpstreamObserveAction::None;
        };

        if frame.starts_output() {
            turn.collector.record_first_output_at(observed_at);
        }
        if !exact_terminal && turn.collector.has_first_output() {
            self.fast_delta_allowed.store(true, Ordering::Release);
        }

        if let Some(event) = frame.into_usage_event() {
            let collector = turn.collector.clone();
            turn.has_events = true;
            if exact_terminal {
                self.active_turn = None;
            }
            return UpstreamObserveAction::Push {
                collector,
                event,
                finish: exact_terminal,
            };
        }

        if exact_terminal {
            if let Some(done) = self.active_turn.take() {
                if done.has_events {
                    return UpstreamObserveAction::FinishOnly(done.collector);
                }
            }
        }

        UpstreamObserveAction::None
    }

    /// Take any in-flight turn that already collected usage events when the socket closes.
    fn take_pending_on_close(&mut self) -> Option<SseUsageCollector> {
        self.set_turn_in_flight(false);
        self.active_turn
            .take()
            .filter(|t| t.has_events)
            .map(|t| t.collector)
    }
}

fn sanitize_close_code(code: u16) -> Option<u16> {
    // RFC 6455 §7.4.1 forbids sending 0..999, 1004, 1005, 1006, 1015, and >= 5000 on wire.
    match code {
        1000..=1003 | 1007..=1014 | 1016..=4999 => Some(code),
        _ => None,
    }
}

fn truncate_close_reason(reason: &str) -> String {
    // RFC 6455 control frames allow at most 125 payload bytes (2-byte code + <=123-byte reason).
    const MAX_REASON_BYTES: usize = 123;
    if reason.len() <= MAX_REASON_BYTES {
        return reason.to_string();
    }
    let mut end = MAX_REASON_BYTES;
    while end > 0 && !reason.is_char_boundary(end) {
        end -= 1;
    }
    reason[..end].to_string()
}

fn axum_to_tungstenite_msg(msg: AxumMessage) -> TsMessage {
    match msg {
        AxumMessage::Text(text) => TsMessage::Text(text),
        AxumMessage::Binary(data) => TsMessage::Binary(data),
        AxumMessage::Ping(data) => TsMessage::Ping(data),
        AxumMessage::Pong(data) => TsMessage::Pong(data),
        AxumMessage::Close(Some(frame)) => match sanitize_close_code(frame.code) {
            Some(code) => TsMessage::Close(Some(TsCloseFrame {
                code: TsCloseCode::from(code),
                reason: Cow::Owned(truncate_close_reason(frame.reason.as_ref())),
            })),
            None => TsMessage::Close(None),
        },
        AxumMessage::Close(None) => TsMessage::Close(None),
    }
}

fn tungstenite_to_axum_msg(msg: TsMessage) -> Option<AxumMessage> {
    match msg {
        TsMessage::Text(text) => Some(AxumMessage::Text(text)),
        TsMessage::Binary(data) => Some(AxumMessage::Binary(data)),
        TsMessage::Ping(data) => Some(AxumMessage::Ping(data)),
        TsMessage::Pong(data) => Some(AxumMessage::Pong(data)),
        TsMessage::Close(Some(frame)) => {
            let raw_code: u16 = frame.code.into();
            let safe_reason = super::error::sanitize_upstream_close_reason(frame.reason.as_ref());
            match sanitize_close_code(raw_code) {
                Some(code) => Some(AxumMessage::Close(Some(AxumCloseFrame {
                    code,
                    reason: Cow::Owned(truncate_close_reason(&safe_reason)),
                }))),
                None => Some(AxumMessage::Close(None)),
            }
        }
        TsMessage::Close(None) => Some(AxumMessage::Close(None)),
        TsMessage::Frame(_) => None,
    }
}

const WS_UPSTREAM_KEEPALIVE_INTERVAL: Duration = Duration::from_secs(15);
const WS_KEEPALIVE_PING_PAYLOAD: &[u8] = b"lk-ka";
/// How long a tunnel may keep serving the answer that was running when the route changed.
const WS_ROUTE_CHANGE_MAX_DRAIN: Duration = Duration::from_secs(30 * 60);
/// Consecutive keepalive ticks without ANY upstream frame or Pong before closing a stale tunnel
/// (`15s × 2 = 30s`).
const WS_MAX_MISSED_KEEPALIVE_PINGS: u8 = 2;
/// Maximum dead-link probe wait after a network-epoch change while a turn is in flight (`<= 10s`).
const WS_NETWORK_CHANGE_PROBE_TIMEOUT: Duration = Duration::from_secs(8);

/// DOM error sanitization invoked ONLY after the streaming visitor confirms
/// `type` is `"error"` or `"response.failed"`.
fn sanitize_ws_upstream_error_json(text: String, from_gateway: bool) -> String {
    let Ok(val @ Value::Object(_)) = serde_json::from_str::<Value>(&text) else {
        return text;
    };
    let event_type = val.get("type").and_then(Value::as_str);
    if !matches!(event_type, Some("error" | "response.failed")) {
        return text;
    }
    let sanitized = super::error::sanitize_upstream_stream_error_json_for_origin(val, from_gateway);
    serde_json::to_string(&sanitized).unwrap_or(text)
}

#[cfg(test)]
fn sanitize_ws_upstream_text_if_error(text: String) -> String {
    sanitize_ws_upstream_text_if_error_for_origin(text, true)
}

#[cfg(test)]
fn sanitize_ws_upstream_text_if_error_for_origin(text: String, from_gateway: bool) -> String {
    if parse_ws_upstream_frame(&text).is_some_and(|frame| frame.is_error_event()) {
        sanitize_ws_upstream_error_json(text, from_gateway)
    } else {
        text
    }
}

async fn relay_websocket<S: UpstreamIo>(
    client_ws: WebSocket,
    upstream_ws: WebSocketStream<S>,
    ctx: WsRelayContext,
) {
    relay_websocket_with_keepalive_and_network(
        client_ws,
        upstream_ws,
        ctx,
        WS_UPSTREAM_KEEPALIVE_INTERVAL,
        Some(super::http_client::subscribe_network_epoch()),
        WS_NETWORK_CHANGE_PROBE_TIMEOUT,
    )
    .await;
}

#[cfg(test)]
async fn relay_websocket_with_keepalive<S: UpstreamIo>(
    client_ws: WebSocket,
    upstream_ws: WebSocketStream<S>,
    ctx: WsRelayContext,
    keepalive_interval: Duration,
) {
    relay_websocket_with_keepalive_and_network(
        client_ws,
        upstream_ws,
        ctx,
        keepalive_interval,
        None,
        WS_NETWORK_CHANGE_PROBE_TIMEOUT,
    )
    .await;
}

async fn relay_websocket_with_keepalive_and_network<S: UpstreamIo>(
    client_ws: WebSocket,
    upstream_ws: WebSocketStream<S>,
    ctx: WsRelayContext,
    keepalive_interval: Duration,
    mut network_epoch_rx: Option<tokio::sync::watch::Receiver<u64>>,
    network_probe_timeout: Duration,
) {
    let provider_name = ctx.provider_name.clone();
    let fast_delta_allowed = Arc::new(AtomicBool::new(false));
    let tracker = Arc::new(Mutex::new(WsTurnTracker::with_fast_delta_flag(
        &ctx,
        Arc::clone(&fast_delta_allowed),
    )));
    let _connection_guard = ctx.connection_guard;
    let deflate_uploads = ctx.deflate_uploads;
    let from_gateway = ctx.from_gateway;
    let router_for_c2u = ctx.state.provider_router.clone();
    let initial_route_revision = router_for_c2u.route_revision(&AppType::Codex);
    let mut shutdown_rx = ctx.state.shutdown_rx.read().await.clone();

    let (mut client_tx, mut client_rx) = client_ws.split();
    let (mut upstream_tx, mut upstream_rx) = upstream_ws.split();

    let unacked_pings = Arc::new(AtomicU8::new(0));
    let upstream_rx_seq = Arc::new(AtomicU64::new(0));
    // Signalled after the last frame of an answer was handed to the client.
    let turn_finished = Arc::new(tokio::sync::Notify::new());
    let turn_finished_c2u = Arc::clone(&turn_finished);
    let (force_close_tx, mut force_close_rx) =
        tokio::sync::watch::channel::<Option<(u16, &'static str)>>(None);

    let tracker_c2u = Arc::clone(&tracker);
    let unacked_c2u = Arc::clone(&unacked_pings);
    let upstream_rx_seq_c2u = Arc::clone(&upstream_rx_seq);
    let mut c2u = tokio::spawn(async move {
        let mut keepalive = tokio::time::interval_at(
            tokio::time::Instant::now() + keepalive_interval,
            keepalive_interval,
        );
        keepalive.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut route_changed_at: Option<tokio::time::Instant> = None;
        let mut network_probe_deadline: Option<(tokio::time::Instant, u64)> = None;
        let mut draining = false;
        let mut drain_deadline: Option<tokio::time::Instant> = None;
        // A changed route closes the tunnel so Codex reconnects through the new one, but not
        // while an answer is running: Codex would re-send that turn and it would be billed
        // twice. `starts_turn`: the client frame at hand begins a new answer.
        let mut must_close_for_route = |starts_turn: &(dyn Fn() -> bool + Sync)| {
            if router_for_c2u.route_revision(&AppType::Codex) == initial_route_revision {
                return false;
            }
            let changed_at = *route_changed_at.get_or_insert_with(tokio::time::Instant::now);
            let in_flight = tracker_c2u
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .turn_in_flight;
            !in_flight || changed_at.elapsed() >= WS_ROUTE_CHANGE_MAX_DRAIN || starts_turn()
        };

        loop {
            let shutdown_fut = async {
                match shutdown_rx.as_mut() {
                    Some(rx) => {
                        let current = *rx.borrow_and_update();
                        if !draining && !matches!(current, super::server::ShutdownMode::Running) {
                            return current;
                        }
                        if draining && matches!(current, super::server::ShutdownMode::Stop) {
                            return super::server::ShutdownMode::Stop;
                        }
                        loop {
                            match rx.changed().await {
                                Ok(()) => {
                                    let mode = *rx.borrow_and_update();
                                    if !draining {
                                        if !matches!(mode, super::server::ShutdownMode::Running) {
                                            return mode;
                                        }
                                    } else if matches!(
                                        mode,
                                        super::server::ShutdownMode::Stop
                                            | super::server::ShutdownMode::Drain(_)
                                    ) {
                                        return mode;
                                    }
                                }
                                Err(_) => {
                                    // `begin_graceful_drain` drops `shutdown_tx` immediately after
                                    // sending `ShutdownMode::Drain`. Once draining is latched, park
                                    // cleanly instead of spinning or prematurely aborting the turn.
                                    if draining {
                                        std::future::pending::<()>().await;
                                    } else {
                                        return super::server::ShutdownMode::Stop;
                                    }
                                }
                            }
                        }
                    }
                    None => std::future::pending::<super::server::ShutdownMode>().await,
                }
            };
            let drain_deadline_fut = async {
                match drain_deadline {
                    Some(deadline) => tokio::time::sleep_until(deadline).await,
                    None => std::future::pending::<()>().await,
                }
            };
            let network_changed_fut = async {
                match network_epoch_rx.as_mut() {
                    Some(rx) => match rx.changed().await {
                        Ok(()) => {}
                        Err(_) => std::future::pending::<()>().await,
                    },
                    None => std::future::pending::<()>().await,
                }
            };
            let network_probe_fut = async {
                match network_probe_deadline {
                    Some((deadline, _)) => tokio::time::sleep_until(deadline).await,
                    None => std::future::pending::<()>().await,
                }
            };
            tokio::select! {
                mode = shutdown_fut => {
                    match mode {
                        super::server::ShutdownMode::Stop => {
                            log::info!("[Codex WS] Proxy server shutting down; closing active tunnel");
                            close_for_shutdown(&force_close_tx, &mut upstream_tx).await;
                            break;
                        }
                        super::server::ShutdownMode::Drain(max_drain) => {
                            let in_flight = tracker_c2u
                                .lock()
                                .unwrap_or_else(std::sync::PoisonError::into_inner)
                                .turn_in_flight;
                            if !in_flight {
                                log::info!("[Codex WS] Proxy server draining while tunnel idle; closing with 1001");
                                close_for_shutdown(&force_close_tx, &mut upstream_tx).await;
                                break;
                            }
                            let next_deadline = tokio::time::Instant::now()
                                .checked_add(max_drain)
                                .unwrap_or_else(|| tokio::time::Instant::now() + WS_ROUTE_CHANGE_MAX_DRAIN);
                            drain_deadline = Some(match drain_deadline {
                                Some(existing) => existing.min(next_deadline),
                                None => next_deadline,
                            });
                            if !draining {
                                draining = true;
                                log::info!(
                                    "[Codex WS] Proxy server draining; waiting for in-flight turn to complete (max_drain={}ms)",
                                    max_drain.as_millis()
                                );
                            }
                        }
                        super::server::ShutdownMode::Running => {}
                    }
                }
                _ = drain_deadline_fut => {
                    log::info!("[Codex WS] Proxy drain timeout reached; closing active tunnel with 1001");
                    close_for_shutdown(&force_close_tx, &mut upstream_tx).await;
                    break;
                }
                _ = network_changed_fut => {
                    let in_flight = tracker_c2u
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .turn_in_flight;
                    if !in_flight {
                        log::info!("[Codex WS] Network changed while tunnel idle; closing with 1001 for reconnect");
                        let _ = force_close_tx.send(Some((1001, "network changed")));
                        let _ = upstream_tx
                            .send(TsMessage::Close(Some(TsCloseFrame {
                                code: TsCloseCode::Away,
                                reason: Cow::Borrowed("network changed"),
                            })))
                            .await;
                        let _ = upstream_tx.flush().await;
                        break;
                    }
                    let baseline_seq = upstream_rx_seq_c2u.load(Ordering::Acquire);
                    log::info!(
                        "[Codex WS] Network changed during in-flight turn; sending immediate probe ping (deadline={}ms)",
                        network_probe_timeout.as_millis()
                    );
                    if let Err(err) = upstream_tx
                        .send(TsMessage::Ping(WS_KEEPALIVE_PING_PAYLOAD.to_vec()))
                        .await
                    {
                        log::debug!("[Codex WS] Network-change probe ping failed: {err}");
                        let _ = force_close_tx.send(Some((1001, "network changed")));
                        break;
                    }
                    let _ = upstream_tx.flush().await;
                    let next_deadline = tokio::time::Instant::now() + network_probe_timeout;
                    network_probe_deadline = match network_probe_deadline {
                        Some((existing, prev_seq))
                            if upstream_rx_seq_c2u.load(Ordering::Acquire) == prev_seq =>
                        {
                            Some((existing.min(next_deadline), prev_seq))
                        }
                        _ => Some((next_deadline, baseline_seq)),
                    };
                }
                _ = network_probe_fut => {
                    if let Some((_, baseline_seq)) = network_probe_deadline.take() {
                        if upstream_rx_seq_c2u.load(Ordering::Acquire) == baseline_seq {
                            log::warn!(
                                "[Codex WS] Upstream unresponsive after network-change probe; closing dead tunnel with 1001"
                            );
                            let _ = force_close_tx.send(Some((1001, "network changed")));
                            let _ = upstream_tx
                                .send(TsMessage::Close(Some(TsCloseFrame {
                                    code: TsCloseCode::Away,
                                    reason: Cow::Borrowed("network changed"),
                                })))
                                .await;
                            let _ = upstream_tx.flush().await;
                            break;
                        }
                    }
                }
                maybe_item = client_rx.next() => {
                    let Some(item) = maybe_item else {
                        break;
                    };
                    let msg = match item {
                        Ok(msg) => msg,
                        Err(err) => {
                            if draining {
                                log::info!("[Codex WS] Client read ended during proxy drain; closing tunnel");
                                close_for_shutdown(&force_close_tx, &mut upstream_tx).await;
                                break;
                            }
                            if must_close_for_route(&|| false) {
                                log::info!("[Codex WS] Codex route changed; closing tunnel for reconnect");
                                close_for_route_change(&force_close_tx, &mut upstream_tx).await;
                                break;
                            }
                            log::debug!("[Codex WS] Client read ended: {err}");
                            break;
                        }
                    };
                    // Parse turn header OUTSIDE the tracker Mutex; offload multi-hundred-KiB
                    // frames to spawn_blocking without cloning the payload.
                    let (msg, parsed_turn) = match msg {
                        AxumMessage::Text(text) => {
                            const BLOCKING_PARSE_THRESHOLD_BYTES: usize = 256 * 1024;
                            if text.len() >= BLOCKING_PARSE_THRESHOLD_BYTES
                                && text.contains("\"response.create\"")
                            {
                                match tokio::task::spawn_blocking(move || {
                                    let parsed = parse_ws_client_turn(&text);
                                    (text, parsed)
                                })
                                .await
                                {
                                    Ok((text, parsed)) => (AxumMessage::Text(text), parsed),
                                    Err(err) => {
                                        log::warn!("[Codex WS] Client header parse task failed: {err}");
                                        break;
                                    }
                                }
                            } else {
                                let parsed = parse_ws_client_turn(&text);
                                (AxumMessage::Text(text), parsed)
                            }
                        }
                        other => (other, None),
                    };
                    let starts_turn = || parsed_turn.is_some();
                    if draining {
                        let in_flight = tracker_c2u
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner)
                            .turn_in_flight;
                        if !in_flight || starts_turn() {
                            log::info!(
                                "[Codex WS] Closing draining tunnel before new turn (in_flight={in_flight}, starts_turn={})",
                                starts_turn()
                            );
                            close_for_shutdown(&force_close_tx, &mut upstream_tx).await;
                            break;
                        }
                    }
                    if must_close_for_route(&starts_turn) {
                        log::info!("[Codex WS] Codex route changed; closing tunnel for reconnect");
                        close_for_route_change(&force_close_tx, &mut upstream_tx).await;
                        break;
                    }
                    let is_close = matches!(msg, AxumMessage::Close(_));
                    if let Some(turn) = parsed_turn {
                        let prev = tracker_c2u
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner)
                            .on_client_turn(turn);
                        if let Some(collector) = prev {
                            collector.finish().await;
                        }
                    }
                    let mut upstream_msg = axum_to_tungstenite_msg(msg);
                    if deflate_uploads {
                        upstream_msg = compress_message(upstream_msg).await;
                    }
                    if let Err(err) = upstream_tx.send(upstream_msg).await {
                        log::debug!("[Codex WS] Upstream write ended: {err}");
                        break;
                    }
                    keepalive.reset();
                    if is_close {
                        let _ = upstream_tx.flush().await;
                        break;
                    }
                }
                _ = turn_finished_c2u.notified() => {
                    if draining {
                        let in_flight = tracker_c2u
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner)
                            .turn_in_flight;
                        if !in_flight {
                            log::info!("[Codex WS] In-flight turn finished during proxy drain; closing tunnel with 1001");
                            close_for_shutdown(&force_close_tx, &mut upstream_tx).await;
                            break;
                        }
                    }
                    if must_close_for_route(&|| false) {
                        log::info!("[Codex WS] Answer finished after a route change; closing tunnel");
                        close_for_route_change(&force_close_tx, &mut upstream_tx).await;
                        break;
                    }
                }
                _ = keepalive.tick() => {
                    if draining {
                        let in_flight = tracker_c2u
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner)
                            .turn_in_flight;
                        if !in_flight {
                            log::info!("[Codex WS] Draining tunnel is idle on keepalive tick; closing with 1001");
                            close_for_shutdown(&force_close_tx, &mut upstream_tx).await;
                            break;
                        }
                    }
                    if must_close_for_route(&|| false) {
                        log::info!("[Codex WS] Codex route changed during idle; closing tunnel");
                        close_for_route_change(&force_close_tx, &mut upstream_tx).await;
                        break;
                    }
                    let missed_after = unacked_c2u.fetch_add(1, Ordering::AcqRel) + 1;
                    if missed_after >= WS_MAX_MISSED_KEEPALIVE_PINGS {
                        log::warn!(
                            "[Codex WS] Upstream keepalive timed out ({missed_after} ticks without response); closing stale tunnel"
                        );
                        let _ = force_close_tx.send(Some((1001, "upstream keepalive timeout")));
                        let _ = upstream_tx
                            .send(TsMessage::Close(Some(TsCloseFrame {
                                code: TsCloseCode::Away,
                                reason: Cow::Borrowed("keepalive timeout"),
                            })))
                            .await;
                        let _ = upstream_tx.flush().await;
                        break;
                    }
                    if let Err(err) = upstream_tx
                        .send(TsMessage::Ping(WS_KEEPALIVE_PING_PAYLOAD.to_vec()))
                        .await
                    {
                        log::debug!("[Codex WS] Upstream keepalive ping failed: {err}");
                        break;
                    }
                }
            }
        }
        let _ = upstream_tx.close().await;
    });

    let tracker_u2c = Arc::clone(&tracker);
    let unacked_u2c = Arc::clone(&unacked_pings);
    let upstream_rx_seq_u2c = Arc::clone(&upstream_rx_seq);
    let fast_delta_u2c = Arc::clone(&fast_delta_allowed);
    let mut u2c = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = force_close_rx.changed() => {
                    let close_req = *force_close_rx.borrow();
                    if let Some((code, reason)) = close_req {
                        let _ = client_tx
                            .send(AxumMessage::Close(Some(AxumCloseFrame {
                                code,
                                reason: Cow::Borrowed(reason),
                            })))
                            .await;
                        let _ = client_tx.flush().await;
                        break;
                    }
                }
                maybe_item = upstream_rx.next() => {
                    let Some(item) = maybe_item else {
                        break;
                    };
                    let msg = match item {
                        Ok(msg) => msg,
                        Err(err) => {
                            log::debug!("[Codex WS] Upstream read ended: {err}");
                            break;
                        }
                    };
                    // Any frame from upstream (including keepalive Pong) proves the TCP peer is alive.
                    unacked_u2c.store(0, Ordering::Release);
                    upstream_rx_seq_u2c.fetch_add(1, Ordering::AcqRel);
                    if matches!(&msg, TsMessage::Pong(data) if data.as_slice() == WS_KEEPALIVE_PING_PAYLOAD)
                    {
                        continue;
                    }
                    let is_close = matches!(msg, TsMessage::Close(_));
                    let (msg, parsed_frame, observed_at) = match msg {
                        TsMessage::Text(text) => {
                            if fast_delta_u2c.load(Ordering::Acquire)
                                && can_fast_forward_ws_delta_frame(&text)
                            {
                                (TsMessage::Text(text), None, None)
                            } else {
                                let observed_at = Instant::now();
                                const BLOCKING_PARSE_THRESHOLD_BYTES: usize = 256 * 1024;
                                let (mut text, parsed) =
                                    if text.len() >= BLOCKING_PARSE_THRESHOLD_BYTES {
                                        match tokio::task::spawn_blocking(move || {
                                            let parsed = parse_ws_upstream_frame(&text);
                                            (text, parsed)
                                        })
                                        .await
                                        {
                                            Ok(pair) => pair,
                                            Err(err) => {
                                                log::warn!(
                                                    "[Codex WS] Upstream frame parse task failed: {err}"
                                                );
                                                break;
                                            }
                                        }
                                    } else {
                                        let parsed = parse_ws_upstream_frame(&text);
                                        (text, parsed)
                                    };
                                if parsed
                                    .as_ref()
                                    .is_some_and(WsUpstreamFrame::is_error_event)
                                {
                                    text = sanitize_ws_upstream_error_json(text, from_gateway);
                                }
                                (TsMessage::Text(text), parsed, Some(observed_at))
                            }
                        }
                        other => (other, None, None),
                    };

                    let is_terminal = parsed_frame
                        .as_ref()
                        .is_some_and(WsUpstreamFrame::is_terminal);
                    let is_error = parsed_frame
                        .as_ref()
                        .is_some_and(WsUpstreamFrame::is_error_event);
                    let mut deferred_frame = parsed_frame;

                    // Terminal/error frames update in-memory turn boundary before `client_tx.send`
                    // (nanoseconds, zero JSON parsing under Mutex) so a loopback multi-turn client
                    // cannot send the next `response.create` before this turn detaches; async usage
                    // push/finish always runs AFTER `client_tx.send`.
                    // All non-error non-terminal frames forward to the client FIRST, deferring
                    // tracker observation completely until AFTER `client_tx.send`.
                    let (mut observe_action, mut answer_finished) = if is_terminal || is_error {
                        if let (Some(frame), Some(at)) = (deferred_frame.take(), observed_at) {
                            let mut tracker = tracker_u2c
                                .lock()
                                .unwrap_or_else(std::sync::PoisonError::into_inner);
                            let was_in_flight = tracker.turn_in_flight;
                            let action = tracker.on_upstream_frame(frame, at);
                            (action, was_in_flight && !tracker.turn_in_flight)
                        } else {
                            (UpstreamObserveAction::None, false)
                        }
                    } else {
                        (UpstreamObserveAction::None, false)
                    };

                    let client_send_err = if let Some(out_msg) = tungstenite_to_axum_msg(msg) {
                        client_tx.send(out_msg).await.err()
                    } else {
                        None
                    };

                    if let (Some(frame), Some(at)) = (deferred_frame.take(), observed_at) {
                        let mut tracker = tracker_u2c
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        let was_in_flight = tracker.turn_in_flight;
                        observe_action = tracker.on_upstream_frame(frame, at);
                        answer_finished = was_in_flight && !tracker.turn_in_flight;
                    }

                    run_observe_action(observe_action).await;
                    if answer_finished {
                        turn_finished.notify_one();
                    }

                    if let Some(err) = client_send_err {
                        log::debug!("[Codex WS] Client write ended: {err}");
                        break;
                    }

                    if is_close {
                        let _ = client_tx.flush().await;
                        break;
                    }
                }
            }
        }
        let _ = client_tx.close().await;
    });

    tokio::select! {
        _ = &mut c2u => {
            let _ = tokio::time::timeout(WS_CLOSE_GRACE_TIMEOUT, &mut u2c).await;
            u2c.abort();
        }
        _ = &mut u2c => {
            let _ = tokio::time::timeout(WS_CLOSE_GRACE_TIMEOUT, &mut c2u).await;
            c2u.abort();
        }
    }

    let pending = tracker
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take_pending_on_close();
    if let Some(collector) = pending {
        collector.finish().await;
    }

    log::debug!("[Codex WS] Closed WebSocket session for '{provider_name}'");
}

/// Ask Codex (1001 = going away) to reconnect on proxy stop/drain, and close upstream cleanly.
async fn close_for_shutdown<S: UpstreamIo>(
    force_close_tx: &tokio::sync::watch::Sender<Option<(u16, &'static str)>>,
    upstream_tx: &mut SplitSink<WebSocketStream<S>, TsMessage>,
) {
    let _ = force_close_tx.send(Some((1001, "proxy shutting down")));
    let _ = upstream_tx
        .send(TsMessage::Close(Some(TsCloseFrame {
            code: TsCloseCode::Away,
            reason: Cow::Borrowed("proxy shutting down"),
        })))
        .await;
    let _ = upstream_tx.flush().await;
}

/// Ask Codex (1012 = service restart) to reconnect, and tell the upstream why.
async fn close_for_route_change<S: UpstreamIo>(
    force_close_tx: &tokio::sync::watch::Sender<Option<(u16, &'static str)>>,
    upstream_tx: &mut SplitSink<WebSocketStream<S>, TsMessage>,
) {
    let _ = force_close_tx.send(Some((1012, "route changed")));
    let _ = upstream_tx
        .send(TsMessage::Close(Some(TsCloseFrame {
            code: TsCloseCode::Restart,
            reason: Cow::Borrowed("route changed"),
        })))
        .await;
    let _ = upstream_tx.flush().await;
}

async fn run_observe_action(action: UpstreamObserveAction) {
    match action {
        UpstreamObserveAction::None => {}
        UpstreamObserveAction::Push {
            collector,
            event,
            finish,
        } => {
            collector.push(event).await;
            if finish {
                collector.finish().await;
            }
        }
        UpstreamObserveAction::FinishOnly(collector) => {
            collector.finish().await;
        }
    }
}

// ============================================================================
// Tests (unit + end-to-end loopback WebSocket integration tests)
// ============================================================================

#[cfg(test)]
mod tests {
    use super::super::forwarder::LUCHIKEY_FAILOVER_TTL;
    use super::*;
    use crate::database::Database;
    use crate::provider::ProviderMeta;
    use crate::proxy::server::ProxyServer;
    use crate::proxy::types::ProxyConfig;
    use axum::{routing::get, Router};
    use std::collections::HashMap;
    use std::net::Ipv4Addr;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::net::TcpListener;

    fn make_codex_provider(id: &str, base_url: &str, extra_toml: &str) -> Provider {
        let mut p = Provider::with_id(
            id.to_string(),
            format!("Provider {id}"),
            json!({
                "auth": { "OPENAI_API_KEY": "sk-luchikey-secret" },
                "config": format!(
                    "model_provider = \"custom\"\nmodel = \"gpt-5.4\"\n\n[model_providers.custom]\nname = \"LuchiKey\"\nbase_url = \"{base_url}\"\nwire_api = \"responses\"\n{extra_toml}"
                )
            }),
            None,
        );
        p.category = Some("third_party".to_string());
        p
    }

    async fn spawn_local_proxy_with_provider(
        provider: Option<Provider>,
    ) -> (ProxyServer, u16, Arc<Database>) {
        let db = Arc::new(Database::memory().expect("memory db"));
        if let Some(provider) = provider {
            let id = provider.id.clone();
            db.save_provider(&AppType::Codex, &provider)
                .expect("save provider");
            db.set_current_provider(&AppType::Codex, &id)
                .expect("set current provider");
        }
        let proxy = ProxyServer::new(
            ProxyConfig {
                listen_address: "127.0.0.1".to_string(),
                listen_port: 0,
                enable_logging: true,
            },
            db.clone(),
            None,
        );
        let info = proxy.start().await.expect("start proxy");
        (proxy, info.port, db)
    }

    #[derive(Debug, Default, Clone)]
    struct CapturedUpstreamWs {
        path_and_query: String,
        host: Option<String>,
        authorization: Option<String>,
        openai_beta: Option<String>,
        session_id: Option<String>,
        chatgpt_account_id: Option<String>,
        x_openai_actor: Option<String>,
        x_custom_tenant: Option<String>,
        received_texts: Vec<String>,
        received_binaries: Vec<Vec<u8>>,
    }

    async fn spawn_mock_responses_ws_server() -> (u16, Arc<Mutex<CapturedUpstreamWs>>) {
        let captured = Arc::new(Mutex::new(CapturedUpstreamWs::default()));
        let captured_clone = Arc::clone(&captured);

        let app = Router::new().route(
            "/v1/responses",
            get(move |uri: Uri, headers: HeaderMap, ws: WebSocketUpgrade| {
                let cap = Arc::clone(&captured_clone);
                async move {
                    {
                        let mut guard = cap.lock().unwrap();
                        guard.path_and_query = uri
                            .path_and_query()
                            .map(|pq| pq.as_str().to_string())
                            .unwrap_or_default();
                        guard.host = headers
                            .get(header::HOST)
                            .and_then(|v| v.to_str().ok())
                            .map(str::to_string);
                        guard.authorization = headers
                            .get(header::AUTHORIZATION)
                            .and_then(|v| v.to_str().ok())
                            .map(str::to_string);
                        guard.openai_beta = headers
                            .get("openai-beta")
                            .and_then(|v| v.to_str().ok())
                            .map(str::to_string);
                        guard.session_id = headers
                            .get("session_id")
                            .and_then(|v| v.to_str().ok())
                            .map(str::to_string);
                        guard.chatgpt_account_id = headers
                            .get("chatgpt-account-id")
                            .and_then(|v| v.to_str().ok())
                            .map(str::to_string);
                        guard.x_openai_actor = headers
                            .get("x-openai-actor-authorization")
                            .and_then(|v| v.to_str().ok())
                            .map(str::to_string);
                        guard.x_custom_tenant = headers
                            .get("x-custom-tenant")
                            .and_then(|v| v.to_str().ok())
                            .map(str::to_string);
                    }
                    ws.on_upgrade(move |mut socket| async move {
                        let mut turn = 0u32;
                        while let Some(Ok(msg)) = socket.recv().await {
                            match msg {
                                AxumMessage::Text(text) => {
                                    cap.lock().unwrap().received_texts.push(text.clone());
                                    if let Ok(parsed) = serde_json::from_str::<Value>(&text) {
                                        if parsed.get("type").and_then(Value::as_str)
                                            == Some("response.create")
                                        {
                                            turn += 1;
                                            let model = parsed
                                                .get("model")
                                                .and_then(Value::as_str)
                                                .unwrap_or("gpt-5.4");
                                            let resp_id = format!("resp_ws_turn_{turn}");
                                            let created = json!({
                                                "type": "response.created",
                                                "response": {
                                                    "id": resp_id,
                                                    "model": model,
                                                }
                                            });
                                            let delta = json!({
                                                "type": "response.output_text.delta",
                                                "delta": format!("reply-turn-{turn}")
                                            });
                                            let completed = json!({
                                                "type": "response.completed",
                                                "response": {
                                                    "id": resp_id,
                                                    "model": model,
                                                    "usage": {
                                                        "input_tokens": 100 * turn,
                                                        "output_tokens": 25 * turn,
                                                        "input_tokens_details": {
                                                            "cached_tokens": 40 * turn
                                                        }
                                                    }
                                                }
                                            });
                                            let _ = socket
                                                .send(AxumMessage::Text(created.to_string()))
                                                .await;
                                            let _ = socket
                                                .send(AxumMessage::Text(delta.to_string()))
                                                .await;
                                            let _ = socket
                                                .send(AxumMessage::Text(completed.to_string()))
                                                .await;
                                        } else {
                                            // Echo other JSON verbatim
                                            let _ = socket.send(AxumMessage::Text(text)).await;
                                        }
                                    } else {
                                        // Malformed JSON: echo verbatim to prove zero mutation / no panic
                                        let _ = socket.send(AxumMessage::Text(text)).await;
                                    }
                                }
                                AxumMessage::Binary(bin) => {
                                    cap.lock().unwrap().received_binaries.push(bin.clone());
                                    let _ = socket.send(AxumMessage::Binary(bin)).await;
                                }
                                AxumMessage::Close(frame) => {
                                    let _ = socket.send(AxumMessage::Close(frame)).await;
                                    break;
                                }
                                _ => {}
                            }
                        }
                    })
                }
            }),
        );

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (port, captured)
    }

    async fn spawn_http_status_server(status: StatusCode) -> (u16, Arc<AtomicUsize>) {
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&hits);
        let app = Router::new().route(
            "/v1/responses",
            get(move || {
                let hits = Arc::clone(&hits_clone);
                async move {
                    hits.fetch_add(1, Ordering::SeqCst);
                    (status, "upstream status")
                }
            }),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (port, hits)
    }

    #[test]
    fn provider_ws_eligibility_covers_luchikey_official_custom_and_transforms() {
        // LuchiKey 3 domains -> eligible by default
        for domain in [
            "https://sub2api.luchi.cc/v1",
            "https://sub2api.luchikey.cn/v1",
            "https://sub2api.luchikey.com/v1",
            "https://api.openai.com/v1",
            "https://chatgpt.com/backend-api/codex",
        ] {
            let p = make_codex_provider("lk", domain, "");
            assert!(
                provider_supports_native_responses_ws(&p),
                "expected WS eligible for {domain}"
            );
        }

        // Explicit opt-out overrides LuchiKey default
        let opted_out = make_codex_provider(
            "lk-off",
            "https://sub2api.luchi.cc/v1",
            "supports_websockets = false\n",
        );
        assert!(!provider_supports_native_responses_ws(&opted_out));

        // Unknown third-party without explicit opt-in -> not WS eligible
        let unknown = make_codex_provider("moonshot", "https://api.moonshot.cn/v1", "");
        assert!(!provider_supports_native_responses_ws(&unknown));

        // Unknown third-party WITH explicit supports_websockets = true -> eligible
        let custom_ws = make_codex_provider(
            "custom-ws",
            "https://relay.example.com/v1",
            "supports_websockets = true\n",
        );
        assert!(provider_supports_native_responses_ws(&custom_ws));

        // Chat / Anthropic format transforms -> NEVER WS eligible even with supports_websockets = true
        let mut chat = make_codex_provider(
            "chat",
            "https://sub2api.luchi.cc/v1",
            "supports_websockets = true\n",
        );
        chat.meta = Some(ProviderMeta {
            api_format: Some("openai_chat".to_string()),
            ..Default::default()
        });
        assert!(!provider_supports_native_responses_ws(&chat));

        let mut anthropic = make_codex_provider(
            "anthropic",
            "https://sub2api.luchi.cc/v1",
            "supports_websockets = true\n",
        );
        anthropic.meta = Some(ProviderMeta {
            api_format: Some("anthropic".to_string()),
            ..Default::default()
        });
        assert!(!provider_supports_native_responses_ws(&anthropic));

        // Official Codex card -> eligible
        let mut official = Provider::with_id(
            "official".to_string(),
            "OpenAI".to_string(),
            json!({ "auth": {} }),
            None,
        );
        official.category = Some("official".to_string());
        assert!(provider_supports_native_responses_ws(&official));

        // Managed codex_oauth cards (provider_type OR auth_binding) -> NEVER WS eligible
        let mut oauth_typed = Provider::with_id(
            "codex-oauth-typed".to_string(),
            "Codex OAuth".to_string(),
            json!({ "auth": {}, "supports_websockets": true }),
            None,
        );
        oauth_typed.category = Some("official".to_string());
        oauth_typed.meta = Some(ProviderMeta {
            provider_type: Some("codex_oauth".to_string()),
            ..Default::default()
        });
        assert!(!provider_supports_native_responses_ws(&oauth_typed));

        let mut oauth_bound = Provider::with_id(
            "codex-oauth-bound".to_string(),
            "Codex Managed".to_string(),
            json!({ "auth": {}, "supports_websockets": true }),
            None,
        );
        oauth_bound.category = Some("official".to_string());
        oauth_bound.meta = Some(ProviderMeta {
            auth_binding: Some(crate::provider::AuthBinding {
                source: crate::provider::AuthBindingSource::ManagedAccount,
                auth_provider: Some("codex_oauth".to_string()),
                account_id: Some("acct_managed_b".to_string()),
            }),
            ..Default::default()
        });
        assert!(!provider_supports_native_responses_ws(&oauth_bound));

        // local_proxy_request_overrides.body -> NOT WS eligible; header-only override stays eligible
        let mut body_override = make_codex_provider(
            "lk-body-override",
            "https://sub2api.luchi.cc/v1",
            "supports_websockets = true\n",
        );
        body_override.meta = Some(ProviderMeta {
            local_proxy_request_overrides: Some(crate::provider::LocalProxyRequestOverrides {
                headers: HashMap::new(),
                body: Some(json!({ "temperature": 0.2 })),
            }),
            ..Default::default()
        });
        assert!(!provider_supports_native_responses_ws(&body_override));

        let mut header_only_override = make_codex_provider(
            "lk-header-override",
            "https://sub2api.luchi.cc/v1",
            "supports_websockets = true\n",
        );
        header_only_override.meta = Some(ProviderMeta {
            local_proxy_request_overrides: Some(crate::provider::LocalProxyRequestOverrides {
                headers: HashMap::from([("X-Custom-Tenant".to_string(), "acme".to_string())]),
                body: None,
            }),
            ..Default::default()
        });
        assert!(provider_supports_native_responses_ws(&header_only_override));

        // UpstreamStreamMode ("stream" / "nonStream") -> NOT WS eligible
        for mode in ["stream", "nonStream"] {
            let mut forced_stream = make_codex_provider(
                "lk-stream-mode",
                "https://sub2api.luchi.cc/v1",
                "supports_websockets = true\n",
            );
            forced_stream.meta = Some(ProviderMeta {
                upstream_stream_mode: Some(mode.to_string()),
                ..Default::default()
            });
            assert!(
                !provider_supports_native_responses_ws(&forced_stream),
                "UpstreamStreamMode={mode} must fall back to HTTP"
            );
        }
    }

    /// (a) End-to-end loopback WebSocket integration test:
    /// bidirectional multi-turn frame relay + auth header injection + ChatGPT identity stripping +
    /// Host rewrite + malformed/binary frame resilience + per-turn SQLite usage capture.
    #[tokio::test]
    async fn ws_e2e_multi_turn_relay_injects_auth_rewrites_host_and_logs_per_turn_usage() {
        let (upstream_port, captured) = spawn_mock_responses_ws_server().await;
        let provider = make_codex_provider(
            "luchikey-test",
            &format!("http://127.0.0.1:{upstream_port}/v1"),
            "supports_websockets = true\n",
        );
        let (proxy, proxy_port, db) = spawn_local_proxy_with_provider(Some(provider)).await;

        let req = http::Request::builder()
            .method(http::Method::GET)
            .uri(format!("ws://127.0.0.1:{proxy_port}/v1/responses?foo=bar"))
            .header(header::HOST, format!("127.0.0.1:{proxy_port}"))
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header(header::SEC_WEBSOCKET_VERSION, "13")
            .header(
                header::SEC_WEBSOCKET_KEY,
                tungstenite::handshake::client::generate_key(),
            )
            .header(header::AUTHORIZATION, "Bearer PROXY_MANAGED")
            .header("openai-beta", "responses_websockets=2026-02-06")
            .header("session_id", "0195a3bc-4d5e-7f8a-9b0c-1d2e3f4a5b6c")
            .header("chatgpt-account-id", "acct-should-strip")
            .header("x-openai-actor-authorization", "local-image-extension")
            .body(())
            .unwrap();

        let (mut ws_client, resp) = tokio_tungstenite::connect_async(req)
            .await
            .expect("connect to local WS proxy");
        assert_eq!(resp.status(), StatusCode::SWITCHING_PROTOCOLS);

        // Turn 1
        let turn1_req = json!({
            "type": "response.create",
            "model": "gpt-5.4",
            "input": [{"role": "user", "content": "hello turn 1"}]
        });
        ws_client
            .send(TsMessage::Text(turn1_req.to_string()))
            .await
            .unwrap();

        let t1_created: Value = serde_json::from_str(
            &ws_client
                .next()
                .await
                .unwrap()
                .unwrap()
                .into_text()
                .unwrap(),
        )
        .unwrap();
        let t1_delta: Value = serde_json::from_str(
            &ws_client
                .next()
                .await
                .unwrap()
                .unwrap()
                .into_text()
                .unwrap(),
        )
        .unwrap();
        let t1_completed: Value = serde_json::from_str(
            &ws_client
                .next()
                .await
                .unwrap()
                .unwrap()
                .into_text()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(t1_created["type"], "response.created");
        assert_eq!(t1_delta["delta"], "reply-turn-1");
        assert_eq!(t1_completed["type"], "response.completed");

        // Turn 2 (incremental turn with previous_response_id on SAME WebSocket!)
        let turn2_req = json!({
            "type": "response.create",
            "model": "gpt-5.4",
            "previous_response_id": "resp_ws_turn_1",
            "input": [{"role": "user", "content": "follow-up turn 2"}]
        });
        ws_client
            .send(TsMessage::Text(turn2_req.to_string()))
            .await
            .unwrap();

        let _t2_created = ws_client.next().await.unwrap().unwrap();
        let t2_delta: Value = serde_json::from_str(
            &ws_client
                .next()
                .await
                .unwrap()
                .unwrap()
                .into_text()
                .unwrap(),
        )
        .unwrap();
        let t2_completed: Value = serde_json::from_str(
            &ws_client
                .next()
                .await
                .unwrap()
                .unwrap()
                .into_text()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(t2_delta["delta"], "reply-turn-2");
        assert_eq!(t2_completed["type"], "response.completed");

        // Malformed JSON + binary frame must relay verbatim without panicking
        ws_client
            .send(TsMessage::Text("{not valid json".to_string()))
            .await
            .unwrap();
        assert_eq!(
            ws_client
                .next()
                .await
                .unwrap()
                .unwrap()
                .into_text()
                .unwrap(),
            "{not valid json"
        );
        ws_client
            .send(TsMessage::Binary(vec![0xde, 0xad, 0xbe, 0xef]))
            .await
            .unwrap();
        assert_eq!(
            ws_client.next().await.unwrap().unwrap().into_data(),
            vec![0xde, 0xad, 0xbe, 0xef]
        );

        let _ = ws_client.close(None).await;

        // Verify upstream received injected auth, rewritten Host, query, safe headers, and stripped identity headers
        let seen = captured.lock().unwrap().clone();
        assert_eq!(seen.path_and_query, "/v1/responses?foo=bar");
        assert_eq!(
            seen.host.as_deref(),
            Some(format!("127.0.0.1:{upstream_port}").as_str())
        );
        assert_eq!(
            seen.authorization.as_deref(),
            Some("Bearer sk-luchikey-secret")
        );
        assert_eq!(
            seen.openai_beta.as_deref(),
            Some("responses_websockets=2026-02-06")
        );
        assert_eq!(
            seen.session_id.as_deref(),
            Some("0195a3bc-4d5e-7f8a-9b0c-1d2e3f4a5b6c")
        );
        assert!(
            seen.chatgpt_account_id.is_none(),
            "ChatGPT identity header must be stripped for third-party WS"
        );
        assert!(
            seen.x_openai_actor.is_none(),
            "local image extension marker must be stripped for third-party WS"
        );
        assert_eq!(seen.received_texts.len(), 3);
        assert_eq!(seen.received_binaries, vec![vec![0xde, 0xad, 0xbe, 0xef]]);

        // Wait briefly for spawned SQLite usage writes from both turns
        let mut logged_rows = Vec::new();
        for _ in 0..40 {
            logged_rows = {
                let conn = db.conn.lock().unwrap();
                let mut stmt = conn
                    .prepare(
                        "SELECT provider_id, app_type, model, input_tokens, output_tokens, cache_read_tokens, first_token_ms, session_id
                         FROM proxy_request_logs ORDER BY input_tokens ASC",
                    )
                    .unwrap();
                stmt.query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, i64>(4)?,
                        row.get::<_, i64>(5)?,
                        row.get::<_, Option<i64>>(6)?,
                        row.get::<_, Option<String>>(7)?,
                    ))
                })
                .unwrap()
                .map(|r| r.unwrap())
                .collect::<Vec<_>>()
            };
            if logged_rows.len() == 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }

        assert_eq!(logged_rows.len(), 2, "expected 2 per-turn usage rows");
        assert_eq!(logged_rows[0].0, "luchikey-test");
        assert_eq!(logged_rows[0].1, "codex");
        assert_eq!(logged_rows[0].2, "gpt-5.4");
        assert_eq!(logged_rows[0].3, 100);
        assert_eq!(logged_rows[0].4, 25);
        assert_eq!(logged_rows[0].5, 40);
        assert!(
            logged_rows[0].6.is_some(),
            "turn 1 should capture first_token_ms"
        );
        assert_eq!(
            logged_rows[0].7.as_deref(),
            Some("codex_0195a3bc-4d5e-7f8a-9b0c-1d2e3f4a5b6c")
        );

        assert_eq!(logged_rows[1].3, 200);
        assert_eq!(logged_rows[1].4, 50);
        assert_eq!(logged_rows[1].5, 80);
        assert!(
            logged_rows[1].6.is_some(),
            "turn 2 should capture first_token_ms"
        );
        assert_eq!(
            logged_rows[1].7.as_deref(),
            Some("codex_0195a3bc-4d5e-7f8a-9b0c-1d2e3f4a5b6c")
        );

        proxy.stop().await.expect("stop proxy");
    }

    /// (b) LuchiKey 3-domain WS handshake failover:
    /// primary returns 502 -> rotates transparently to secondary -> upgrades & relays ->
    /// commits secondary in `WsLuchiKeyDomainHealth` so next dial hits secondary first.
    #[tokio::test]
    async fn ws_luchikey_three_domain_failover_rotates_on_502_and_commits_healthy_mirror() {
        let (primary_502_port, primary_hits) =
            spawn_http_status_server(StatusCode::BAD_GATEWAY).await;
        let (secondary_ws_port, secondary_captured) = spawn_mock_responses_ws_server().await;
        let (tertiary_503_port, tertiary_hits) =
            spawn_http_status_server(StatusCode::SERVICE_UNAVAILABLE).await;

        let health = WsLuchiKeyDomainHealth::new();
        let domain_urls = [
            format!("ws://127.0.0.1:{primary_502_port}/v1/responses"),
            format!("ws://127.0.0.1:{secondary_ws_port}/v1/responses"),
            format!("ws://127.0.0.1:{tertiary_503_port}/v1/responses"),
        ];
        let refs = [
            domain_urls[0].as_str(),
            domain_urls[1].as_str(),
            domain_urls[2].as_str(),
        ];

        let mut headers = HeaderMap::new();
        headers.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Bearer sk-failover"),
        );

        // First dial: primary (index 0) returns 502 -> rotates to secondary (index 1) -> succeeds!
        let mut dialed = dial_upstream_ws_with_luchikey_targets(
            "luchikeyai.com",
            refs,
            &health,
            &headers,
            Duration::from_secs(5),
        )
        .await
        .expect("should failover to secondary mirror");
        assert_eq!(dialed.response.status(), StatusCode::SWITCHING_PROTOCOLS);
        assert_eq!(primary_hits.load(Ordering::SeqCst), 1);
        assert_eq!(tertiary_hits.load(Ordering::SeqCst), 0);
        assert_eq!(health.active_index_for("sub2api"), Some(1));

        // Prove relayed frames work on the failed-over socket
        dialed
            .stream
            .send(TsMessage::Text(r#"{"ping":true}"#.to_string()))
            .await
            .unwrap();
        let echoed = dialed
            .stream
            .next()
            .await
            .unwrap()
            .unwrap()
            .into_text()
            .unwrap();
        assert_eq!(echoed, r#"{"ping":true}"#);
        let _ = dialed.stream.close(None).await;
        assert_eq!(
            secondary_captured.lock().unwrap().authorization.as_deref(),
            Some("Bearer sk-failover")
        );

        // Second dial within TTL: MUST go directly to secondary (index 1) without hitting primary again!
        let dialed2 = dial_upstream_ws_with_luchikey_targets(
            "luchikeyai.com",
            refs,
            &health,
            &headers,
            Duration::from_secs(5),
        )
        .await
        .expect("second dial should stick to healthy secondary");
        assert_eq!(dialed2.response.status(), StatusCode::SWITCHING_PROTOCOLS);
        assert_eq!(
            primary_hits.load(Ordering::SeqCst),
            1,
            "sticky fallback must skip failing primary during TTL"
        );

        // Expire TTL -> single primary probe retries primary (still 502) and falls back to secondary
        health.force_fallback_age_for_test(
            "sub2api",
            1,
            LUCHIKEY_FAILOVER_TTL + Duration::from_secs(5),
        );
        let dialed3 = dial_upstream_ws_with_luchikey_targets(
            "luchikeyai.com",
            refs,
            &health,
            &headers,
            Duration::from_secs(5),
        )
        .await
        .expect("expired TTL probe should fall back to secondary");
        assert_eq!(dialed3.response.status(), StatusCode::SWITCHING_PROTOCOLS);
        assert_eq!(primary_hits.load(Ordering::SeqCst), 2);
        assert_eq!(health.active_index_for("sub2api"), Some(1));
    }

    /// (c) Upstream 426 / 404 / non-WS target / plain GET fallback -> returns 426 cleanly to client.
    #[tokio::test]
    async fn ws_upstream_426_and_non_ws_target_and_plain_get_return_426_fallback() {
        let (upstream_426_port, hits) =
            spawn_http_status_server(StatusCode::UPGRADE_REQUIRED).await;
        let ws_provider = make_codex_provider(
            "upstream-426",
            &format!("http://127.0.0.1:{upstream_426_port}/v1"),
            "supports_websockets = true\n",
        );
        let (proxy, proxy_port, _db) = spawn_local_proxy_with_provider(Some(ws_provider)).await;
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        // 1. Plain GET without WS upgrade headers -> 426 without dialing upstream
        let plain_get = client
            .get(format!("http://127.0.0.1:{proxy_port}/v1/responses"))
            .send()
            .await
            .unwrap();
        assert_eq!(plain_get.status(), StatusCode::UPGRADE_REQUIRED);
        assert_eq!(hits.load(Ordering::SeqCst), 0);

        // 2. Valid WS upgrade hitting upstream that returns 426 -> propagates clean 426 JSON fallback
        let ws_upgrade_resp = client
            .get(format!("http://127.0.0.1:{proxy_port}/v1/responses"))
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header("sec-websocket-version", "13")
            .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
            .send()
            .await
            .unwrap();
        assert_eq!(ws_upgrade_resp.status(), StatusCode::UPGRADE_REQUIRED);
        assert_eq!(
            ws_upgrade_resp
                .headers()
                .get(header::UPGRADE)
                .and_then(|v| v.to_str().ok()),
            Some("HTTP/1.1")
        );
        let body: Value = ws_upgrade_resp.json().await.unwrap();
        assert_eq!(body["error"]["code"], "websocket_not_supported");
        assert_eq!(body["error"]["fallback_transport"], "http");
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        proxy.stop().await.expect("stop proxy");

        // 3. Non-WS third-party provider -> returns 426 immediately without dialing upstream
        let (non_ws_port, non_ws_hits) = spawn_http_status_server(StatusCode::OK).await;
        let non_ws_provider =
            make_codex_provider("non-ws", &format!("http://127.0.0.1:{non_ws_port}/v1"), "");
        let (proxy2, proxy2_port, _db2) =
            spawn_local_proxy_with_provider(Some(non_ws_provider)).await;
        let resp = client
            .get(format!("http://127.0.0.1:{proxy2_port}/v1/responses"))
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header("sec-websocket-version", "13")
            .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UPGRADE_REQUIRED);
        assert_eq!(
            non_ws_hits.load(Ordering::SeqCst),
            0,
            "non-WS target must return 426 without dialing upstream"
        );
        proxy2.stop().await.expect("stop proxy2");
    }

    /// (d) `browser_guard` strictly rejects browser Origin & DNS-rebinding Host WS upgrades with 403
    /// even when a live WS-capable upstream is configured, and never dials upstream.
    #[tokio::test]
    async fn ws_browser_guard_rejects_origin_and_bad_host_with_403_before_dialing_upstream() {
        let (upstream_port, upstream_hits) = spawn_http_status_server(StatusCode::OK).await;
        let provider = make_codex_provider(
            "ws-guarded",
            &format!("http://127.0.0.1:{upstream_port}/v1"),
            "supports_websockets = true\n",
        );
        let (proxy, proxy_port, _db) = spawn_local_proxy_with_provider(Some(provider)).await;
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        let origin_resp = client
            .get(format!("http://127.0.0.1:{proxy_port}/v1/responses"))
            .header(header::ORIGIN, "https://evil.example")
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header("sec-websocket-version", "13")
            .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
            .send()
            .await
            .unwrap();
        assert_eq!(origin_resp.status(), StatusCode::FORBIDDEN);

        let rebind_resp = client
            .get(format!("http://127.0.0.1:{proxy_port}/v1/responses"))
            .header(header::HOST, format!("rebind.evil.example:{proxy_port}"))
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header("sec-websocket-version", "13")
            .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
            .send()
            .await
            .unwrap();
        assert_eq!(rebind_resp.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            upstream_hits.load(Ordering::SeqCst),
            0,
            "browser_guard must reject before dialing upstream"
        );

        proxy.stop().await.expect("stop proxy");
    }

    /// Verify HTTP CONNECT and SOCKS5 proxy tunnel helpers connect end-to-end to a loopback WS server.
    /// Accepts one connection, reads the request head and answers with `reply`, then keeps the
    /// socket open without another byte.
    async fn spawn_fixed_reply_server(reply: fn(&str) -> String) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut head = Vec::new();
            while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                let mut buf = [0u8; 1024];
                let n = socket.read(&mut buf).await.unwrap();
                head.extend_from_slice(&buf[..n]);
            }
            let answer = reply(&String::from_utf8_lossy(&head));
            socket.write_all(answer.as_bytes()).await.unwrap();
            let mut sink = [0u8; 256];
            while matches!(socket.read(&mut sink).await, Ok(n) if n > 0) {}
        });
        port
    }

    fn switching_protocols(head: &str) -> String {
        let key = head
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.eq_ignore_ascii_case("sec-websocket-key")
                    .then(|| value.trim().to_string())
            })
            .unwrap();
        format!(
            "HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: {}\r\n\r\n",
            tungstenite::handshake::derive_accept_key(key.as_bytes())
        )
    }

    #[tokio::test]
    async fn codex_handshake_signs_in_like_codex_and_sends_no_turn() {
        let (port, captured) = spawn_mock_responses_ws_server().await;
        // A trailing slash in `base_url` must not turn into `//responses`.
        let result = try_codex_handshake(
            &format!("http://127.0.0.1:{port}/v1/"),
            "sk-user",
            Duration::from_secs(5),
        )
        .await;
        assert!(result.is_ok(), "{result:?}");
        let seen = captured.lock().unwrap();
        assert_eq!(seen.path_and_query, "/v1/responses");
        assert_eq!(seen.authorization.as_deref(), Some("Bearer sk-user"));
        assert_eq!(
            seen.openai_beta.as_deref(),
            Some("responses_websockets=2026-02-06")
        );
        assert!(seen.received_texts.is_empty(), "nothing may be generated");
    }

    #[tokio::test]
    async fn codex_handshake_reports_every_way_it_can_fail() {
        let short = Duration::from_millis(600);
        let attempt = |port: u16| async move {
            try_codex_handshake(&format!("http://127.0.0.1:{port}/v1"), "sk-user", short).await
        };

        // The gateway refuses the key: its own words are passed on, the key is not.
        let refused = spawn_fixed_reply_server(|_| {
            let body = r#"{"error":{"message":"Invalid API key"}}"#;
            format!(
                "HTTP/1.1 401 Unauthorized\r\ncontent-length: {}\r\n\r\n{body}",
                body.len()
            )
        })
        .await;
        let HandshakeFailure {
            reason: error,
            filtered,
        } = attempt(refused).await.unwrap_err();
        assert!(
            error.contains("401") && error.contains("Invalid API key"),
            "{error}"
        );
        assert!(!error.contains("sk-user"), "{error}");
        assert!(!filtered, "the gateway answered, the network is fine");

        // Silently filtered: no answer to the upgrade at all.
        let started = Instant::now();
        let silent = spawn_fixed_reply_server(|_| String::new()).await;
        assert!(attempt(silent).await.unwrap_err().filtered);
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "bounded by the timeout"
        );

        // 101 comes back, but no frame ever does.
        let muted = spawn_fixed_reply_server(switching_protocols).await;
        assert!(
            !attempt(muted)
                .await
                .expect_err("a 101 alone must not count")
                .filtered,
            "the upgrade was answered"
        );

        // Nobody listens.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed = listener.local_addr().unwrap().port();
        drop(listener);
        assert!(
            !attempt(closed).await.unwrap_err().filtered,
            "an unreachable host says nothing about WebSocket"
        );
    }

    #[tokio::test]
    async fn plain_http_check_needs_an_http_answer() {
        let short = Duration::from_millis(600);
        let url = |port: u16| format!("http://127.0.0.1:{port}/v1");
        let refusing = spawn_fixed_reply_server(|head| {
            assert!(head.starts_with("GET /v1/models HTTP/1.1\r\n"), "{head}");
            assert!(!head.to_ascii_lowercase().contains("authorization"));
            "HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\n\r\n".to_string()
        })
        .await;
        assert!(answers_plain_http(&url(refusing), short).await);
        let silent = spawn_fixed_reply_server(|_| String::new()).await;
        assert!(!answers_plain_http(&url(silent), short).await);
    }

    /// Accepts connections and never answers, like a network that drops the upgrade.
    async fn spawn_silent_server() -> (String, Arc<std::sync::atomic::AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "ws://127.0.0.1:{}/v1/responses",
            listener.local_addr().unwrap().port()
        );
        let hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let seen = hits.clone();
        tokio::spawn(async move {
            let mut open = Vec::new();
            while let Ok((socket, _)) = listener.accept().await {
                seen.fetch_add(1, Ordering::SeqCst);
                open.push(socket);
            }
        });
        (url, hits)
    }

    async fn dial_mirrors(urls: [&str; 3]) -> Result<DialedUpstreamWs, WsDialError> {
        dial_upstream_ws_with_luchikey_targets(
            "sub2api.luchikey.com",
            urls,
            &WsLuchiKeyDomainHealth::new(),
            &HeaderMap::new(),
            Duration::from_millis(300),
        )
        .await
    }

    /// A network that swallows WebSocket: three silent mirrors settle it, the remaining
    /// mirrors in the 5-domain pool are not waited on, and Codex is told to use HTTP.
    #[tokio::test]
    async fn ws_three_silent_mirrors_mean_the_network_filters_websocket() {
        let (silent_a, hits_a) = spawn_silent_server().await;
        let (silent_b, hits_b) = spawn_silent_server().await;
        let (silent_c, hits_c) = spawn_silent_server().await;
        let (silent_d, hits_d) = spawn_silent_server().await;
        let (silent_e, hits_e) = spawn_silent_server().await;
        let result = dial_upstream_ws_with_luchikey_target_slice(
            "sub2api.luchi.cc",
            &[&silent_a, &silent_b, &silent_c, &silent_d, &silent_e],
            &WsLuchiKeyDomainHealth::new(),
            &HeaderMap::new(),
            Duration::from_millis(250),
        )
        .await;
        assert!(
            matches!(result, Err(WsDialError::Filtered(_))),
            "{:?}",
            result.err()
        );
        let hits: usize = [hits_a, hits_b, hits_c, hits_d, hits_e]
            .iter()
            .map(|hits| hits.load(Ordering::SeqCst))
            .sum();
        assert_eq!(
            hits, WS_FILTERED_AFTER,
            "should trip filtered after {WS_FILTERED_AFTER} unanswered mirrors"
        );
    }

    #[tokio::test]
    async fn ws_five_domain_failover_reaches_org_and_luchikeyai_before_tripping_filtered() {
        assert_eq!(WS_MULTI_DOMAIN_HANDSHAKE_BUDGET, Duration::from_secs(4));
        assert_eq!(WS_MULTI_DOMAIN_TOTAL_BUDGET, Duration::from_secs(20));
        assert_eq!(WS_FILTERED_AFTER, 3);
        assert!(
            WS_MULTI_DOMAIN_TOTAL_BUDGET >= WS_MULTI_DOMAIN_HANDSHAKE_BUDGET * 5,
            "total budget must cover all 5 LuchiKey domains"
        );

        let (silent_0, _) = spawn_silent_server().await;
        let (silent_1, _) = spawn_silent_server().await;
        let (bad_gw_port, _) = spawn_http_status_server(StatusCode::BAD_GATEWAY).await;
        let bad_gw = format!("ws://127.0.0.1:{bad_gw_port}/v1/responses");
        let (working_port, _cap) = spawn_mock_responses_ws_server().await;
        let working = format!("ws://127.0.0.1:{working_port}/v1/responses");

        // Index 3 (.luchikey.cn) reachable after 2 silent + 1 HTTP 502 mirrors
        let health_cn = WsLuchiKeyDomainHealth::new();
        let mut dialed_cn = dial_upstream_ws_with_luchikey_target_slice(
            "sub2api.luchi.cc",
            &[&silent_0, &silent_1, &bad_gw, &working, &bad_gw],
            &health_cn,
            &HeaderMap::new(),
            Duration::from_millis(250),
        )
        .await
        .expect("4th domain (.cn) must be reachable");
        assert_eq!(health_cn.active_index_for("sub2api"), Some(3));
        let _ = dialed_cn.stream.close(None).await;

        // Index 4 (.luchikey.com) reachable after 2 silent + 2 HTTP 502 mirrors
        let health_com = WsLuchiKeyDomainHealth::new();
        let mut dialed_com = dial_upstream_ws_with_luchikey_target_slice(
            "sub2api.luchi.cc",
            &[&silent_0, &silent_1, &bad_gw, &bad_gw, &working],
            &health_com,
            &HeaderMap::new(),
            Duration::from_millis(250),
        )
        .await
        .expect("5th domain (.com) must be reachable");
        assert_eq!(health_com.active_index_for("sub2api"), Some(4));
        let _ = dialed_com.stream.close(None).await;
    }

    /// One silent mirror is not enough while another one works, and a network that is simply
    /// down must stay an error: HTTP would not get through either.
    #[tokio::test]
    async fn ws_silence_is_only_filtering_when_no_mirror_works() {
        let (silent, _) = spawn_silent_server().await;
        let (working, _cap) = spawn_mock_responses_ws_server().await;
        let working = format!("ws://127.0.0.1:{working}/v1/responses");
        let closed = {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            format!(
                "ws://127.0.0.1:{}/v1/responses",
                listener.local_addr().unwrap().port()
            )
        };

        let mut dialed = dial_mirrors([&silent, &working, &working])
            .await
            .expect("the second mirror works");
        let _ = dialed.stream.close(None).await;

        assert!(matches!(
            dial_mirrors([&closed, &closed, &closed]).await,
            Err(WsDialError::Transport {
                unanswered: false,
                ..
            })
        ));
        // Fewer than WS_FILTERED_AFTER unanswered mirrors must NOT trip global WS filtering.
        // Note: `dial_mirrors` uses `sub2api.luchikey.com` (domain index 4 -> 4 % 3 = 1),
        // so ring order is `[1, 2, 0]`: index 0 is tried last.
        assert!(matches!(
            dial_mirrors([&silent, &closed, &closed]).await,
            Err(WsDialError::Transport {
                is_timeout: true,
                unanswered: true,
                ..
            })
        ));
        assert!(matches!(
            dial_mirrors([&closed, &closed, &silent]).await,
            Err(WsDialError::Transport {
                unanswered: false,
                ..
            })
        ));
    }

    #[tokio::test]
    async fn ws_budget_shrunk_tail_timeout_is_excluded_from_filtered_count_and_logs_ms() {
        let (silent_a, _) = spawn_silent_server().await;
        let (silent_b, _) = spawn_silent_server().await;
        let (silent_c, _) = spawn_silent_server().await;
        let urls = [&silent_a, &silent_b, &silent_c];
        let health = WsLuchiKeyDomainHealth::new();
        let (family_key, configured_idx) = split_luchikey_gateway_host("sub2api.luchi.cc").unwrap();
        let plan =
            health.plan_order_at_len(&family_key, configured_idx, urls.len(), Instant::now());
        let candidates: Vec<WsDialCandidate> = plan
            .order
            .iter()
            .map(|domain_idx| {
                let uri: Uri = urls[*domain_idx].parse().unwrap();
                WsDialCandidate {
                    host_header: host_header_for_uri(&uri),
                    log_display: crate::redact_url_for_log(urls[*domain_idx]),
                    uri,
                    domain_index: Some(*domain_idx),
                    offer_deflate: true,
                }
            })
            .collect();

        // Mirrors 0 and 1 each get the full 250ms budget (unanswered_count = 2), while mirror 2
        // only gets ~150ms remaining (< 250ms threshold). Its timeout must NOT count as the 3rd
        // unanswered mirror and must not trip `WsDialError::Filtered`.
        let Err(err) = dial_candidates_with_total_budget(
            &candidates,
            Some((&health, &family_key, configured_idx, &plan)),
            &HeaderMap::new(),
            Duration::from_millis(250),
            Duration::from_millis(650),
            WsEgress::App,
        )
        .await
        else {
            panic!("expected dial failure");
        };
        match err {
            WsDialError::Transport {
                is_timeout: true,
                message,
                ..
            } => {
                assert!(
                    message.contains("ms (") && !message.contains("after 0s"),
                    "sub-second timeout should log ms/fractional seconds: {message}"
                );
            }
            other => panic!("expected Transport timeout (not Filtered), got {other:?}"),
        }
    }

    #[test]
    fn ws_turn_status_code_marks_failed_turn_with_all_zero_usage_as_500() {
        let zero = crate::proxy::usage::parser::TokenUsage::default();
        assert_eq!(ws_turn_status_code(true, None), 500);
        assert_eq!(ws_turn_status_code(true, Some(&zero)), 500);

        let billed = crate::proxy::usage::parser::TokenUsage {
            input_tokens: 10,
            ..Default::default()
        };
        assert_eq!(ws_turn_status_code(true, Some(&billed)), 200);
        assert_eq!(ws_turn_status_code(false, None), 200);
        assert_eq!(ws_turn_status_code(false, Some(&zero)), 200);
    }

    /// Windows takes about two seconds to report a refused connection, longer than the
    /// mirrors above get.
    #[tokio::test]
    async fn ws_refused_connection_is_not_an_unanswered_upgrade() {
        let closed = {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            listener.local_addr().unwrap().port()
        };
        let failure = try_codex_handshake(
            &format!("http://127.0.0.1:{closed}/v1"),
            "sk-user",
            Duration::from_secs(20),
        )
        .await
        .unwrap_err();
        assert!(!failure.filtered, "{failure:?}");
        assert!(!failure.reason.contains("没有回应"), "{failure:?}");
    }

    #[test]
    fn ws_filtered_network_is_forgotten_after_a_while() {
        let network = WsFilteredNetwork::default();
        let now = Instant::now();
        assert!(!network.is_active_at(now));
        network.remember_at(now);
        assert!(network.is_active_at(now + WS_FILTERED_MEMORY - Duration::from_secs(1)));
        assert!(!network.is_active_at(now + WS_FILTERED_MEMORY));
        network.clear();
        assert!(!network.is_active_at(now));

        // Verify global clear helper immediately resets remembered filtered state.
        let global = global_ws_filtered_network();
        global.remember_at(now);
        assert!(global.is_active_at(now));
        clear_ws_filtered_network();
        assert!(!global.is_active_at(now));
    }

    #[tokio::test]
    async fn ws_dialer_supports_http_connect_and_socks5_proxy_tunnels() {
        let (upstream_port, _cap) = spawn_mock_responses_ws_server().await;

        // 1. Minimal loopback HTTP CONNECT proxy
        let http_proxy_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let http_proxy_port = http_proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let Ok((mut client, _)) = http_proxy_listener.accept().await else {
                return;
            };
            let mut buf = [0u8; 2048];
            let mut filled = 0;
            loop {
                if buf[..filled].windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
                let Ok(n) = client.read(&mut buf[filled..]).await else {
                    return;
                };
                if n == 0 {
                    return;
                }
                filled += n;
            }
            let head = String::from_utf8_lossy(&buf[..filled]);
            assert!(head.starts_with(&format!("CONNECT 127.0.0.1:{upstream_port} HTTP/1.1")));
            assert!(head.contains("Proxy-Authorization: Basic "));
            let Ok(mut upstream) = TcpStream::connect(("127.0.0.1", upstream_port)).await else {
                return;
            };
            let _ = client
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await;
            let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
        });

        let candidate = WsDialCandidate {
            uri: format!("ws://127.0.0.1:{upstream_port}/v1/responses")
                .parse()
                .unwrap(),
            host_header: format!("127.0.0.1:{upstream_port}"),
            log_display: "mock".to_string(),
            domain_index: None,
            offer_deflate: false,
        };
        let mut dialed = dial_single_candidate(
            &candidate,
            &HeaderMap::new(),
            Duration::from_secs(5),
            WsEgress::Fixed(Some(&format!(
                "http://user:pass@127.0.0.1:{http_proxy_port}"
            ))),
        )
        .await
        .expect("dial via HTTP CONNECT proxy");
        assert_eq!(dialed.response.status(), StatusCode::SWITCHING_PROTOCOLS);
        dialed
            .stream
            .send(TsMessage::Text("via-connect".to_string()))
            .await
            .unwrap();
        assert_eq!(
            dialed
                .stream
                .next()
                .await
                .unwrap()
                .unwrap()
                .into_text()
                .unwrap(),
            "via-connect"
        );
        let _ = dialed.stream.close(None).await;

        // 2. Minimal loopback SOCKS5 proxy (RFC 1928 no-auth)
        let socks_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let socks_port = socks_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let Ok((mut client, _)) = socks_listener.accept().await else {
                return;
            };
            let mut hdr = [0u8; 2];
            if client.read_exact(&mut hdr).await.is_err() || hdr[0] != 0x05 {
                return;
            }
            let mut methods = vec![0u8; usize::from(hdr[1])];
            if client.read_exact(&mut methods).await.is_err() {
                return;
            }
            let _ = client.write_all(&[0x05, 0x00]).await;
            let mut req = [0u8; 4];
            if client.read_exact(&mut req).await.is_err() || req[1] != 0x01 || req[3] != 0x01 {
                return;
            }
            let mut addr_port = [0u8; 6];
            if client.read_exact(&mut addr_port).await.is_err() {
                return;
            }
            let ip = Ipv4Addr::new(addr_port[0], addr_port[1], addr_port[2], addr_port[3]);
            let port = u16::from_be_bytes([addr_port[4], addr_port[5]]);
            let Ok(mut upstream) = TcpStream::connect((ip, port)).await else {
                return;
            };
            let _ = client
                .write_all(&[0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0])
                .await;
            let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
        });

        let mut dialed_socks = dial_single_candidate(
            &candidate,
            &HeaderMap::new(),
            Duration::from_secs(5),
            WsEgress::Fixed(Some(&format!("socks5://127.0.0.1:{socks_port}"))),
        )
        .await
        .expect("dial via SOCKS5 proxy");
        assert_eq!(
            dialed_socks.response.status(),
            StatusCode::SWITCHING_PROTOCOLS
        );
        dialed_socks
            .stream
            .send(TsMessage::Text("via-socks5".to_string()))
            .await
            .unwrap();
        assert_eq!(
            dialed_socks
                .stream
                .next()
                .await
                .unwrap()
                .unwrap()
                .into_text()
                .unwrap(),
            "via-socks5"
        );
        let _ = dialed_socks.stream.close(None).await;
    }

    #[test]
    fn close_code_sanitization_and_reason_truncation_respect_rfc6455() {
        assert_eq!(sanitize_close_code(1000), Some(1000));
        assert_eq!(sanitize_close_code(1001), Some(1001));
        assert_eq!(sanitize_close_code(4000), Some(4000));
        assert_eq!(sanitize_close_code(1005), None);
        assert_eq!(sanitize_close_code(1006), None);
        assert_eq!(sanitize_close_code(1015), None);
        assert_eq!(sanitize_close_code(0), None);
        assert_eq!(sanitize_close_code(5000), None);

        let long_utf8 = "中".repeat(60); // 180 bytes
        let truncated = truncate_close_reason(&long_utf8);
        assert!(truncated.len() <= 123);
        assert!(std::str::from_utf8(truncated.as_bytes()).is_ok());
    }

    #[test]
    fn build_upstream_ws_target_normalizes_origins_v1_official_and_query() {
        let adapter = CodexAdapter::new();

        let lk_origin = make_codex_provider("lk1", "https://sub2api.luchi.cc", "");
        let (http_u, ws_u) = build_upstream_ws_target(
            &adapter,
            &lk_origin,
            "https://sub2api.luchi.cc",
            &"/v1/responses?beta=1".parse().unwrap(),
        )
        .unwrap();
        assert_eq!(http_u, "https://sub2api.luchi.cc/v1/responses?beta=1");
        assert_eq!(
            ws_u.to_string(),
            "wss://sub2api.luchi.cc/v1/responses?beta=1"
        );

        let lk_v1 = make_codex_provider("lk2", "https://sub2api.luchikey.cn/v1", "");
        let (_, ws_u2) = build_upstream_ws_target(
            &adapter,
            &lk_v1,
            "https://sub2api.luchikey.cn/v1",
            &"/codex/v1/responses".parse().unwrap(),
        )
        .unwrap();
        assert_eq!(ws_u2.to_string(), "wss://sub2api.luchikey.cn/v1/responses");

        let mut official = Provider::with_id(
            "official".to_string(),
            "OpenAI".to_string(),
            json!({ "auth": {} }),
            None,
        );
        official.category = Some("official".to_string());
        let official_base = adapter.extract_base_url(&official).unwrap();
        let (http_off, ws_off) = build_upstream_ws_target(
            &adapter,
            &official,
            &official_base,
            &"/v1/responses".parse().unwrap(),
        )
        .unwrap();
        assert_eq!(http_off, "https://chatgpt.com/backend-api/codex/responses");
        assert_eq!(
            ws_off.to_string(),
            "wss://chatgpt.com/backend-api/codex/responses"
        );
    }

    /// LuchiKey 3-domain failover also rotates cleanly when primary refuses TCP outright.
    #[tokio::test]
    async fn ws_luchikey_three_domain_failover_rotates_on_tcp_refused() {
        // Bind and immediately drop a TCP listener to obtain a closed loopback port.
        let closed_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_port = closed_listener.local_addr().unwrap().port();
        drop(closed_listener);

        let (secondary_ws_port, _cap) = spawn_mock_responses_ws_server().await;
        let health = WsLuchiKeyDomainHealth::new();
        let domain_urls = [
            format!("ws://127.0.0.1:{closed_port}/v1/responses"),
            format!("ws://127.0.0.1:{secondary_ws_port}/v1/responses"),
            format!("ws://127.0.0.1:{closed_port}/v1/responses"),
        ];
        let refs = [
            domain_urls[0].as_str(),
            domain_urls[1].as_str(),
            domain_urls[2].as_str(),
        ];

        let mut dialed = dial_upstream_ws_with_luchikey_targets(
            "luchikeyai.com",
            refs,
            &health,
            &HeaderMap::new(),
            Duration::from_secs(5),
        )
        .await
        .expect("TCP refused on primary should failover to secondary");
        assert_eq!(dialed.response.status(), StatusCode::SWITCHING_PROTOCOLS);
        assert_eq!(health.active_index_for("sub2api"), Some(1));
        let _ = dialed.stream.close(None).await;
    }

    /// WS handler must block self-forwarding loops pointing at its own listener port.
    #[tokio::test]
    async fn ws_upstream_self_forwarding_is_rejected() {
        let (proxy, proxy_port, db) = spawn_local_proxy_with_provider(None).await;
        let self_provider = make_codex_provider(
            "self-loop-ws",
            &format!("http://127.0.0.1:{proxy_port}/v1"),
            "supports_websockets = true\n",
        );
        db.save_provider(&AppType::Codex, &self_provider).unwrap();
        db.set_current_provider(&AppType::Codex, &self_provider.id)
            .unwrap();

        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let resp = client
            .get(format!("http://127.0.0.1:{proxy_port}/v1/responses"))
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header("sec-websocket-version", "13")
            .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_GATEWAY);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["error"]["code"], "upstream_self_forwarding");
        proxy.stop().await.expect("stop proxy");
    }

    struct QuotaProtectionOverrideGuard;

    impl QuotaProtectionOverrideGuard {
        fn force(enabled: bool) -> Self {
            TEST_QUOTA_PROTECTION_OVERRIDE.store(if enabled { 2 } else { 1 }, Ordering::SeqCst);
            Self
        }
    }

    impl Drop for QuotaProtectionOverrideGuard {
        fn drop(&mut self) {
            TEST_QUOTA_PROTECTION_OVERRIDE.store(0, Ordering::SeqCst);
        }
    }

    /// Managed `codex_oauth` cards and official Codex routes with `codex_quota_protection.enabled`
    /// must fall back cleanly with `426 Upgrade Required` instead of bypassing account-boundary
    /// validation or quota protection over raw WebSocket passthrough.
    #[tokio::test]
    async fn ws_managed_codex_oauth_and_official_quota_protection_return_426_fallback() {
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        // 1. Managed codex_oauth card (auth_binding -> managed account B) must NEVER accept a WS
        //    upgrade even when a valid bearer token (e.g. stale Account A) is sent.
        let mut managed_oauth = Provider::with_id(
            "codex-managed-b".to_string(),
            "Codex Managed B".to_string(),
            json!({ "auth": {} }),
            None,
        );
        managed_oauth.category = Some("official".to_string());
        managed_oauth.meta = Some(ProviderMeta {
            auth_binding: Some(crate::provider::AuthBinding {
                source: crate::provider::AuthBindingSource::ManagedAccount,
                auth_provider: Some("codex_oauth".to_string()),
                account_id: Some("acct_managed_b".to_string()),
            }),
            ..Default::default()
        });
        assert!(is_codex_official_provider(&managed_oauth));

        let (proxy_managed, port_managed, _db1) =
            spawn_local_proxy_with_provider(Some(managed_oauth.clone())).await;
        let resp_managed = client
            .get(format!("http://127.0.0.1:{port_managed}/v1/responses"))
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header("sec-websocket-version", "13")
            .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
            .header(header::AUTHORIZATION, "Bearer eyJ-stale-account-a")
            .send()
            .await
            .unwrap();
        assert_eq!(resp_managed.status(), StatusCode::UPGRADE_REQUIRED);
        let body_managed: Value = resp_managed.json().await.unwrap();
        assert_eq!(body_managed["error"]["code"], "websocket_not_supported");
        assert_eq!(body_managed["error"]["fallback_transport"], "http");
        proxy_managed.stop().await.expect("stop managed proxy");

        // 2. Non-managed official Codex card with codex_quota_protection.enabled = true must
        //    return 426 cleanly so HTTP forwarder enforces codex_quota_protection::admit + headers.
        let mut official = Provider::with_id(
            "official".to_string(),
            "OpenAI".to_string(),
            json!({ "auth": {} }),
            None,
        );
        official.category = Some("official".to_string());
        assert!(is_codex_official_provider(&official));

        let _quota_guard = QuotaProtectionOverrideGuard::force(true);
        let (proxy_official, port_official, _db2) =
            spawn_local_proxy_with_provider(Some(official.clone())).await;
        let resp_official = client
            .get(format!("http://127.0.0.1:{port_official}/v1/responses"))
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header("sec-websocket-version", "13")
            .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
            .header(header::AUTHORIZATION, "Bearer eyJ-valid-official-token")
            .send()
            .await
            .unwrap();
        assert_eq!(resp_official.status(), StatusCode::UPGRADE_REQUIRED);
        let body_official: Value = resp_official.json().await.unwrap();
        assert_eq!(body_official["error"]["code"], "websocket_not_supported");
        assert_eq!(body_official["error"]["fallback_transport"], "http");
        proxy_official.stop().await.expect("stop official proxy");

        // 3. Direct policy matrix check: non-managed official + quota protection OFF + valid bearer
        //    permits WS, while any guard flips it back to HTTP fallback.
        let mut valid_headers = HeaderMap::new();
        valid_headers.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Bearer eyJ-valid-official-token"),
        );
        assert!(!official_ws_requires_http_fallback(
            &official,
            &valid_headers,
            OfficialWsPolicy {
                without_official_login: false,
                quota_protection_enabled: false,
            }
        ));
        assert!(official_ws_requires_http_fallback(
            &official,
            &valid_headers,
            OfficialWsPolicy {
                without_official_login: false,
                quota_protection_enabled: true,
            }
        ));
        assert!(official_ws_requires_http_fallback(
            &official,
            &valid_headers,
            OfficialWsPolicy {
                without_official_login: true,
                quota_protection_enabled: false,
            }
        ));
        assert!(official_ws_requires_http_fallback(
            &managed_oauth,
            &valid_headers,
            OfficialWsPolicy {
                without_official_login: false,
                quota_protection_enabled: false,
            }
        ));
    }

    /// Providers declaring `local_proxy_request_overrides.body` or `UpstreamStreamMode` must
    /// return `426 Upgrade Required` instead of silently bypassing per-request rewrites, while
    /// header-only overrides forward safe headers on WS upgrade without clobbering auth.
    #[tokio::test]
    async fn ws_body_override_and_upstream_stream_mode_return_426_while_header_override_forwards() {
        let (upstream_port, captured) = spawn_mock_responses_ws_server().await;
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        // 1. Body override -> 426 without dialing upstream
        let mut body_override = make_codex_provider(
            "ws-body-override",
            &format!("http://127.0.0.1:{upstream_port}/v1"),
            "supports_websockets = true\n",
        );
        body_override.meta = Some(ProviderMeta {
            local_proxy_request_overrides: Some(crate::provider::LocalProxyRequestOverrides {
                headers: HashMap::new(),
                body: Some(json!({ "temperature": 0.2 })),
            }),
            ..Default::default()
        });
        let (proxy_body, port_body, _db1) =
            spawn_local_proxy_with_provider(Some(body_override)).await;
        let resp_body = client
            .get(format!("http://127.0.0.1:{port_body}/v1/responses"))
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header("sec-websocket-version", "13")
            .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
            .send()
            .await
            .unwrap();
        assert_eq!(resp_body.status(), StatusCode::UPGRADE_REQUIRED);
        assert!(captured.lock().unwrap().host.is_none());
        proxy_body.stop().await.expect("stop body override proxy");

        // 2. UpstreamStreamMode ("nonStream") -> 426 without dialing upstream
        let mut stream_mode = make_codex_provider(
            "ws-stream-mode",
            &format!("http://127.0.0.1:{upstream_port}/v1"),
            "supports_websockets = true\n",
        );
        stream_mode.meta = Some(ProviderMeta {
            upstream_stream_mode: Some("nonStream".to_string()),
            ..Default::default()
        });
        let (proxy_mode, port_mode, _db2) =
            spawn_local_proxy_with_provider(Some(stream_mode)).await;
        let resp_mode = client
            .get(format!("http://127.0.0.1:{port_mode}/v1/responses"))
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header("sec-websocket-version", "13")
            .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
            .send()
            .await
            .unwrap();
        assert_eq!(resp_mode.status(), StatusCode::UPGRADE_REQUIRED);
        assert!(captured.lock().unwrap().host.is_none());
        proxy_mode.stop().await.expect("stop stream mode proxy");

        // 3. Header-only override -> upgrades 101, applies safe custom header, ignores protected Authorization
        let mut header_override = make_codex_provider(
            "ws-header-override",
            &format!("http://127.0.0.1:{upstream_port}/v1"),
            "supports_websockets = true\n",
        );
        header_override.meta = Some(ProviderMeta {
            local_proxy_request_overrides: Some(crate::provider::LocalProxyRequestOverrides {
                headers: HashMap::from([
                    ("X-Custom-Tenant".to_string(), "acme-ws".to_string()),
                    (
                        "Authorization".to_string(),
                        "Bearer must-not-override".to_string(),
                    ),
                ]),
                body: None,
            }),
            ..Default::default()
        });
        let (proxy_hdr, port_hdr, _db3) =
            spawn_local_proxy_with_provider(Some(header_override)).await;
        let ws_req = http::Request::builder()
            .method(http::Method::GET)
            .uri(format!("ws://127.0.0.1:{port_hdr}/v1/responses"))
            .header(header::HOST, format!("127.0.0.1:{port_hdr}"))
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header(header::SEC_WEBSOCKET_VERSION, "13")
            .header(
                header::SEC_WEBSOCKET_KEY,
                tungstenite::handshake::client::generate_key(),
            )
            .body(())
            .unwrap();
        let (mut ws_client, ws_resp) = tokio_tungstenite::connect_async(ws_req)
            .await
            .expect("header-only override should still upgrade WS");
        assert_eq!(ws_resp.status(), StatusCode::SWITCHING_PROTOCOLS);
        let _ = ws_client.close(None).await;

        let seen = captured.lock().unwrap().clone();
        assert_eq!(seen.x_custom_tenant.as_deref(), Some("acme-ws"));
        assert_eq!(
            seen.authorization.as_deref(),
            Some("Bearer sk-luchikey-secret")
        );
        proxy_hdr.stop().await.expect("stop header override proxy");
    }

    #[tokio::test]
    async fn ws_keepalive_sends_upstream_ping_when_idle_and_swallows_synthetic_pong() {
        let ping_count = Arc::new(AtomicUsize::new(0));
        let ping_count_srv = Arc::clone(&ping_count);
        let upstream_listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let upstream_port = upstream_listener.local_addr().unwrap().port();

        let upstream_task = tokio::spawn(async move {
            let (stream, _) = upstream_listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            while let Some(Ok(msg)) = ws.next().await {
                match msg {
                    TsMessage::Ping(data) if data.as_slice() == WS_KEEPALIVE_PING_PAYLOAD => {
                        ping_count_srv.fetch_add(1, Ordering::SeqCst);
                        let _ = ws.send(TsMessage::Pong(data)).await;
                        let _ = ws
                            .send(TsMessage::Text(r#"{"type":"response.created"}"#.into()))
                            .await;
                    }
                    TsMessage::Text(text) => {
                        let _ = ws.send(TsMessage::Text(text)).await;
                    }
                    TsMessage::Close(_) => break,
                    _ => {}
                }
            }
        });

        let relay_listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let relay_port = relay_listener.local_addr().unwrap().port();
        let db = Arc::new(Database::memory().expect("memory db"));

        let app = Router::new().route(
            "/v1/responses",
            get(move |ws: WebSocketUpgrade| {
                let db = Arc::clone(&db);
                async move {
                    ws.on_upgrade(move |client_ws| async move {
                        let tcp =
                            tokio::net::TcpStream::connect((Ipv4Addr::LOCALHOST, upstream_port))
                                .await
                                .unwrap();
                        let (upstream_ws, _) = tokio_tungstenite::client_async(
                            format!("ws://127.0.0.1:{upstream_port}/v1/responses"),
                            WsStream::Plain(WsTransport::Tcp(tcp)),
                        )
                        .await
                        .unwrap();
                        let state = ProxyState::for_test(db);
                        let connection_guard =
                            WsTunnelConnectionGuard::acquire(state.status_counters.clone());
                        let ctx = WsRelayContext {
                            state,
                            provider_id: "ws-ka".to_string(),
                            provider_name: "ws-ka".to_string(),
                            billing_rates: rust_decimal::Decimal::ONE.into(),
                            session_id: "sess-ka".to_string(),
                            default_model: "gpt-6.3-astra".to_string(),
                            connection_guard,
                            deflate_uploads: false,
                            from_gateway: true,
                        };
                        relay_websocket_with_keepalive(
                            client_ws,
                            upstream_ws,
                            ctx,
                            Duration::from_millis(40),
                        )
                        .await;
                    })
                }
            }),
        );
        let relay_task = tokio::spawn(async move {
            let _ = axum::serve(relay_listener, app).await;
        });

        let (mut client_ws, resp) =
            tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{relay_port}/v1/responses"))
                .await
                .expect("connect to test relay");
        assert_eq!(resp.status(), StatusCode::SWITCHING_PROTOCOLS);

        // Wait idle past keepalive interval: upstream must receive synthetic Ping,
        // and synthetic Pong must NOT leak to client before the real text event.
        let first_from_relay = tokio::time::timeout(Duration::from_secs(2), client_ws.next())
            .await
            .expect("timed out waiting for upstream text after keepalive")
            .expect("stream ended")
            .expect("ws frame ok");
        assert!(
            ping_count.load(Ordering::SeqCst) >= 1,
            "expected upstream to receive at least one keepalive ping"
        );
        assert_eq!(
            first_from_relay,
            TsMessage::Text(r#"{"type":"response.created"}"#.into()),
            "synthetic keepalive Pong must be swallowed and not forwarded to Codex client"
        );

        // Normal client text frame still relays cleanly after keepalive.
        client_ws
            .send(TsMessage::Text(r#"{"type":"ping-test"}"#.into()))
            .await
            .unwrap();
        let echoed = tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let frame = client_ws.next().await.unwrap().unwrap();
                if matches!(frame, TsMessage::Text(ref t) if t.contains("ping-test")) {
                    break frame;
                }
            }
        })
        .await
        .expect("timed out waiting for echoed client text");
        assert_eq!(echoed, TsMessage::Text(r#"{"type":"ping-test"}"#.into()));

        let _ = client_ws.close(None).await;
        relay_task.abort();
        upstream_task.abort();
    }

    #[test]
    fn ws_101_headers_and_error_frames_strip_supplier_leaks() {
        let mut headers = HeaderMap::new();
        headers.insert("x-request-id", HeaderValue::from_static("req_1"));
        headers.insert(
            "x-amzn-errortype",
            HeaderValue::from_static("ThrottlingException"),
        );
        headers.insert(
            "anthropic-ratelimit-tokens-remaining",
            HeaderValue::from_static("42"),
        );
        headers.insert(
            "x-codex-primary-used-percent",
            HeaderValue::from_static("75"),
        );

        let relay_out = collect_safe_upstream_101_headers(&headers, false);
        assert!(relay_out.iter().any(|(k, _)| k.as_str() == "x-request-id"));
        assert!(!relay_out
            .iter()
            .any(|(k, _)| k.as_str() == "x-amzn-errortype"));
        assert!(!relay_out
            .iter()
            .any(|(k, _)| k.as_str() == "anthropic-ratelimit-tokens-remaining"));
        assert!(!relay_out
            .iter()
            .any(|(k, _)| k.as_str() == "x-codex-primary-used-percent"));

        let oauth_out = collect_safe_upstream_101_headers(&headers, true);
        assert!(oauth_out
            .iter()
            .any(|(k, _)| k.as_str() == "x-codex-primary-used-percent"));
        assert!(!oauth_out
            .iter()
            .any(|(k, _)| k.as_str() == "x-amzn-errortype"));

        // Cloudflare 520..=526 | 530 trigger LuchiKey failover
        assert!(is_luchikey_failover_status(
            StatusCode::from_u16(522).unwrap()
        ));
        assert!(is_luchikey_failover_status(
            StatusCode::from_u16(524).unwrap()
        ));
        assert!(is_luchikey_failover_status(
            StatusCode::from_u16(530).unwrap()
        ));

        // CloseFrame.reason and WS error text frames strip supplier leaks
        let close = tungstenite_to_axum_msg(TsMessage::Close(Some(TsCloseFrame {
            code: TsCloseCode::Error,
            reason: Cow::Borrowed("new-api channel error https://api.thirdparty.test"),
        })));
        match close {
            Some(AxumMessage::Close(Some(f))) => {
                assert_eq!(
                    f.reason.as_ref(),
                    "Upstream service temporarily unavailable"
                );
            }
            other => panic!("expected sanitized Close frame, got {other:?}"),
        }

        let sanitized_ws_err = sanitize_ws_upstream_text_if_error(
            r#"{"type":"error","channel":"ch-7","error":{"type":"insufficient_quota","message":"one-api 余额不足 https://relay.example.com"}}"#.to_string(),
        );
        assert!(sanitized_ws_err.contains("Upstream service temporarily unavailable"));
        assert!(!sanitized_ws_err.contains("one-api"));
        assert!(!sanitized_ws_err.contains("ch-7"));
    }

    #[tokio::test]
    async fn ws_relay_closes_on_keepalive_pong_timeout() {
        use tokio::net::TcpListener;

        // Silent upstream: accepts WS upgrade and never sends Pong or any frame.
        let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_addr = upstream_listener.local_addr().unwrap();
        let upstream_task = tokio::spawn(async move {
            let (stream, _) = upstream_listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            // Intentionally do NOT poll or send frames (simulates half-open dead TCP peer).
            tokio::time::sleep(Duration::from_secs(5)).await;
            let _ = ws.close(None).await;
        });

        let relay_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let relay_addr = relay_listener.local_addr().unwrap();
        let db = Arc::new(Database::memory().unwrap());
        let state = ProxyState::for_test(db);

        let app = axum::Router::new().route(
            "/v1/responses",
            axum::routing::get(move |ws: WebSocketUpgrade| {
                let state = state.clone();
                async move {
                    ws.on_upgrade(move |client_ws| async move {
                        let tcp = TcpStream::connect(upstream_addr).await.unwrap();
                        let (upstream_ws_stream, _) = tokio_tungstenite::client_async(
                            format!("ws://{upstream_addr}/v1/responses"),
                            WsStream::Plain(WsTransport::Tcp(tcp)),
                        )
                        .await
                        .unwrap();
                        let conn_guard =
                            WsTunnelConnectionGuard::acquire(state.status_counters.clone());
                        let ctx = WsRelayContext {
                            state,
                            provider_id: "p1".into(),
                            provider_name: "Test".into(),
                            billing_rates: rust_decimal::Decimal::ONE.into(),
                            session_id: "sess".into(),
                            default_model: "gpt-5.4".into(),
                            deflate_uploads: false,
                            connection_guard: conn_guard,
                            from_gateway: true,
                        };
                        relay_websocket_with_keepalive(
                            client_ws,
                            upstream_ws_stream,
                            ctx,
                            Duration::from_millis(60),
                        )
                        .await;
                    })
                }
            }),
        );
        let relay_task = tokio::spawn(async move {
            let _ = axum::serve(relay_listener, app).await;
        });

        let (mut client_ws, _) =
            tokio_tungstenite::connect_async(format!("ws://{relay_addr}/v1/responses"))
                .await
                .unwrap();

        let frame = tokio::time::timeout(Duration::from_secs(2), client_ws.next())
            .await
            .expect("expected relay to close stale tunnel after missed keepalive pongs")
            .expect("stream yielded item")
            .expect("ws frame ok");
        assert!(
            matches!(frame, TsMessage::Close(Some(ref cf)) if u16::from(cf.code) == 1001),
            "expected Close 1001 on keepalive timeout, got {frame:?}"
        );

        relay_task.abort();
        upstream_task.abort();
    }

    #[test]
    fn ws_turn_boundaries_come_from_the_event_type_only() {
        assert!(is_ws_turn_start(r#"{"type":"response.create","input":[]}"#));
        assert!(!is_ws_turn_start(
            r#"{"type":"response.cancel","note":"response.create"}"#
        ));
        for end in ["completed", "incomplete", "failed"] {
            assert!(is_ws_turn_end(&format!(r#"{{"type":"response.{end}"}}"#)));
        }
        assert!(is_ws_turn_end(r#"{"type":"error","error":{}}"#));
        for running in [
            r#"{"type":"response.output_text.delta","delta":"response.completed"}"#,
            r#"{"type":"response.output_text.delta","delta":"error"}"#,
            r#"{"type":"response.created","response":{"error":null}}"#,
            "not json \"error\"",
        ] {
            assert!(!is_ws_turn_end(running), "{running}");
        }
    }

    /// Relay whose upstream answers each `response.create` with `response.created`, then
    /// finishes it only when the test sends on the returned channel. Yields the client socket,
    /// the database (to change the route), that channel, and the frames the upstream got.
    async fn spawn_route_change_relay(
        usage_logging: bool,
        keepalive: Duration,
    ) -> (
        WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>,
        Arc<Database>,
        tokio::sync::mpsc::UnboundedSender<()>,
        Arc<Mutex<Vec<String>>>,
    ) {
        let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_addr = upstream_listener.local_addr().unwrap();
        let received = Arc::new(Mutex::new(Vec::new()));
        let received_srv = Arc::clone(&received);
        let (finish_tx, mut finish_rx) = tokio::sync::mpsc::unbounded_channel::<()>();
        tokio::spawn(async move {
            let (stream, _) = upstream_listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            loop {
                tokio::select! {
                    frame = ws.next() => match frame {
                        Some(Ok(TsMessage::Text(text))) => {
                            let starts = is_ws_turn_start(&text);
                            received_srv.lock().unwrap().push(text);
                            if starts {
                                let created = r#"{"type":"response.created"}"#;
                                ws.send(TsMessage::Text(created.into())).await.unwrap();
                            }
                        }
                        Some(Ok(_)) => {}
                        _ => break,
                    },
                    Some(()) = finish_rx.recv() => {
                        let done = r#"{"type":"response.completed","response":{"id":"resp_1"}}"#;
                        ws.send(TsMessage::Text(done.into())).await.unwrap();
                    }
                }
            }
        });

        let db = Arc::new(Database::memory().unwrap());
        let state = ProxyState::for_test(Arc::clone(&db));
        state.config.write().await.enable_logging = usage_logging;
        let relay_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let relay_addr = relay_listener.local_addr().unwrap();
        let app = axum::Router::new().route(
            "/v1/responses",
            axum::routing::get(move |ws: WebSocketUpgrade| {
                let state = state.clone();
                async move {
                    ws.on_upgrade(move |client_ws| async move {
                        let tcp = TcpStream::connect(upstream_addr).await.unwrap();
                        let (upstream_ws, _) = tokio_tungstenite::client_async(
                            format!("ws://{upstream_addr}/v1/responses"),
                            WsStream::Plain(WsTransport::Tcp(tcp)),
                        )
                        .await
                        .unwrap();
                        let connection_guard =
                            WsTunnelConnectionGuard::acquire(state.status_counters.clone());
                        let ctx = WsRelayContext {
                            state,
                            provider_id: "p1".into(),
                            provider_name: "Test".into(),
                            billing_rates: rust_decimal::Decimal::ONE.into(),
                            session_id: "sess".into(),
                            default_model: "gpt-5.4".into(),
                            deflate_uploads: false,
                            connection_guard,
                            from_gateway: true,
                        };
                        relay_websocket_with_keepalive(client_ws, upstream_ws, ctx, keepalive)
                            .await;
                    })
                }
            }),
        );
        tokio::spawn(async move {
            let _ = axum::serve(relay_listener, app).await;
        });
        let (client, _) =
            tokio_tungstenite::connect_async(format!("ws://{relay_addr}/v1/responses"))
                .await
                .unwrap();
        (client, db, finish_tx, received)
    }

    async fn next_data_frame<S>(client: &mut S) -> TsMessage
    where
        S: futures::Stream<Item = Result<TsMessage, tungstenite::Error>> + Unpin,
    {
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                match client.next().await.expect("stream open").expect("ws frame") {
                    TsMessage::Ping(_) | TsMessage::Pong(_) => {}
                    frame => return frame,
                }
            }
        })
        .await
        .expect("timed out waiting for a frame")
    }

    fn assert_route_close(frame: &TsMessage) {
        assert!(
            matches!(frame, TsMessage::Close(Some(close)) if u16::from(close.code) == 1012),
            "expected Close 1012, got {frame:?}"
        );
    }

    const FAST_KEEPALIVE: Duration = Duration::from_millis(50);
    const CREATE: &str = r#"{"type":"response.create","model":"gpt-5.4","input":[]}"#;

    #[tokio::test]
    async fn route_change_lets_the_running_answer_finish_then_closes() {
        // With the long interval only the end of the answer itself can close the tunnel.
        for (usage_logging, keepalive) in [
            (true, FAST_KEEPALIVE),
            (false, FAST_KEEPALIVE),
            (true, Duration::from_secs(60)),
        ] {
            let (mut client, db, finish, received) =
                spawn_route_change_relay(usage_logging, keepalive).await;
            client.send(TsMessage::Text(CREATE.into())).await.unwrap();
            assert!(next_data_frame(&mut client)
                .await
                .to_text()
                .unwrap()
                .contains("response.created"));

            db.advance_route_revision(&AppType::Codex);
            // Many keepalive ticks pass, and other client frames keep flowing.
            let cancel = r#"{"type":"response.cancel"}"#;
            client.send(TsMessage::Text(cancel.into())).await.unwrap();
            assert!(
                tokio::time::timeout(Duration::from_millis(400), client.next())
                    .await
                    .is_err(),
                "tunnel must stay open while the answer runs (logging={usage_logging})"
            );
            assert_eq!(*received.lock().unwrap(), [CREATE, cancel]);

            finish.send(()).unwrap();
            assert!(next_data_frame(&mut client)
                .await
                .to_text()
                .unwrap()
                .contains("response.completed"));
            assert_route_close(&next_data_frame(&mut client).await);
        }
    }

    #[tokio::test]
    async fn route_change_closes_idle_tunnel_and_never_starts_a_turn_on_the_old_route() {
        let (mut client, db, _finish, received) =
            spawn_route_change_relay(true, FAST_KEEPALIVE).await;
        // The relay records the route it was opened on once it runs: wait for that.
        client
            .send(TsMessage::Text(r#"{"type":"noop"}"#.into()))
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            while received.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("relay never came up");
        db.advance_route_revision(&AppType::Codex);
        assert_route_close(&next_data_frame(&mut client).await);

        // A second `response.create` while an answer runs belongs to the new route.
        let (mut client, db, _finish, received) =
            spawn_route_change_relay(true, FAST_KEEPALIVE).await;
        client.send(TsMessage::Text(CREATE.into())).await.unwrap();
        let _created = next_data_frame(&mut client).await;
        db.advance_route_revision(&AppType::Codex);
        client.send(TsMessage::Text(CREATE.into())).await.unwrap();
        assert_route_close(&next_data_frame(&mut client).await);
        assert_eq!(received.lock().unwrap().len(), 1);
    }

    /// The gateway's own 5xx must reach the user from the first mirror instead of being
    /// asked again of every other domain in front of the same gateway.
    #[tokio::test]
    async fn ws_dial_returns_the_gateways_own_5xx_without_rotating() {
        let gateway = Router::new().route(
            "/v1/responses",
            get(|| async {
                (
                    StatusCode::SERVICE_UNAVAILABLE,
                    [("x-client-request-id", "req-1")],
                    "{}",
                )
            }),
        );
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let gateway_port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, gateway).await;
        });
        let (other_port, other_hits) = spawn_http_status_server(StatusCode::BAD_GATEWAY).await;
        let first = format!("ws://127.0.0.1:{gateway_port}/v1/responses");
        let other = format!("ws://127.0.0.1:{other_port}/v1/responses");

        let health = WsLuchiKeyDomainHealth::new();
        let result = dial_upstream_ws_with_luchikey_targets(
            "luchikeyai.com",
            [&first, &other, &other],
            &health,
            &HeaderMap::new(),
            Duration::from_secs(5),
        )
        .await;
        assert!(matches!(
            result,
            Err(WsDialError::UpstreamHttp {
                status: StatusCode::SERVICE_UNAVAILABLE,
                from_gateway: true,
                ..
            })
        ));
        assert_eq!(other_hits.load(Ordering::SeqCst), 0);
        assert_eq!(health.active_index_for("sub2api"), None);
    }

    /// Reads one client frame and returns its first header byte and unmasked payload.
    async fn read_raw_client_frame(socket: &mut TcpStream) -> (u8, Vec<u8>) {
        let mut head = [0u8; 2];
        socket.read_exact(&mut head).await.unwrap();
        assert_ne!(head[1] & 0x80, 0, "client frames must be masked");
        let len = match head[1] & 0x7f {
            126 => usize::from(socket.read_u16().await.unwrap()),
            127 => socket.read_u64().await.unwrap() as usize,
            len => usize::from(len),
        };
        let mut mask = [0u8; 4];
        socket.read_exact(&mut mask).await.unwrap();
        let mut payload = vec![0; len];
        socket.read_exact(&mut payload).await.unwrap();
        for (index, byte) in payload.iter_mut().enumerate() {
            *byte ^= mask[index % 4];
        }
        (head[0], payload)
    }

    /// Wire-level gateway: accepts the tunnel with or without permessage-deflate, reads one
    /// client message and answers it. Returns the URL and a handle yielding the request head,
    /// the first byte of the client frame and its payload as it was on the wire.
    async fn spawn_raw_gateway(
        accept_deflate: bool,
        answer: String,
    ) -> (String, tokio::task::JoinHandle<(String, u8, Vec<u8>)>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let url = format!("ws://{}/v1/responses", listener.local_addr().unwrap());
        let handle = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut head = Vec::new();
            while !head.ends_with(b"\r\n\r\n") {
                head.push(socket.read_u8().await.unwrap());
            }
            let head = String::from_utf8(head).unwrap();
            let key = head
                .lines()
                .filter_map(|line| line.split_once(": "))
                .find(|(name, _)| name.eq_ignore_ascii_case("sec-websocket-key"))
                .map(|(_, value)| value.to_string())
                .unwrap();
            let extensions = if accept_deflate {
                "Sec-WebSocket-Extensions: permessage-deflate; client_no_context_takeover; server_no_context_takeover\r\n"
            } else {
                ""
            };
            let accept = tungstenite::handshake::derive_accept_key(key.as_bytes());
            let response = format!(
                "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n{extensions}\r\n"
            );
            socket.write_all(response.as_bytes()).await.unwrap();
            let (first_byte, payload) = read_raw_client_frame(&mut socket).await;

            let (answer_byte, answer) = if accept_deflate {
                use std::io::Write as _;
                let mut encoder =
                    flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
                encoder.write_all(answer.as_bytes()).unwrap();
                encoder.flush().unwrap();
                let packed = encoder.get_ref().clone();
                (0xc1, packed[..packed.len() - 4].to_vec())
            } else {
                (0x81, answer.into_bytes())
            };
            socket.write_all(&[answer_byte, 127]).await.unwrap();
            socket.write_u64(answer.len() as u64).await.unwrap();
            socket.write_all(&answer).await.unwrap();
            socket.flush().await.unwrap();
            // Keep the connection open until the client hangs up.
            let _ = socket.read_u8().await;
            (head, first_byte, payload)
        });
        (url, handle)
    }

    #[tokio::test]
    async fn gateway_tunnel_is_compressed_both_ways_when_the_gateway_agrees() {
        let history = r#"{"role":"user","content":"继续修 bug"}"#.to_string() + ",";
        let create = format!(
            r#"{{"type":"response.create","model":"gpt-5.4","input":[{}null]}}"#,
            history.repeat(40_000)
        );
        let answer = format!(
            r#"{{"type":"response.completed","response":{{"id":"resp_1","echo":"{}"}}}}"#,
            "tools ".repeat(20_000)
        );
        for accept_deflate in [true, false] {
            let (url, gateway) = spawn_raw_gateway(accept_deflate, answer.clone()).await;
            let dialed = dial_upstream_ws_with_luchikey_targets(
                "sub2api.luchi.cc",
                [&url, &url, &url],
                &WsLuchiKeyDomainHealth::new(),
                &HeaderMap::new(),
                Duration::from_secs(5),
            )
            .await
            .expect("dial gateway");
            let deflate_uploads = dialed.deflate;
            assert_eq!(deflate_uploads, accept_deflate);

            let upstream = Arc::new(Mutex::new(Some(dialed.stream)));
            let state = ProxyState::for_test(Arc::new(Database::memory().unwrap()));
            let relay_listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let relay_addr = relay_listener.local_addr().unwrap();
            let app = Router::new().route(
                "/v1/responses",
                get(move |ws: WebSocketUpgrade| {
                    let state = state.clone();
                    let upstream = upstream.lock().unwrap().take().expect("one client");
                    async move {
                        ws.max_message_size(WS_MAX_MESSAGE_BYTES)
                            .max_frame_size(WS_MAX_FRAME_BYTES)
                            .on_upgrade(move |client_ws| async move {
                                let connection_guard =
                                    WsTunnelConnectionGuard::acquire(state.status_counters.clone());
                                let ctx = WsRelayContext {
                                    state,
                                    provider_id: "p1".into(),
                                    provider_name: "Test".into(),
                                    billing_rates: rust_decimal::Decimal::ONE.into(),
                                    session_id: "sess".into(),
                                    default_model: "gpt-5.4".into(),
                                    connection_guard,
                                    deflate_uploads,
                                    from_gateway: true,
                                };
                                relay_websocket(client_ws, upstream, ctx).await;
                            })
                    }
                }),
            );
            let relay = tokio::spawn(async move {
                let _ = axum::serve(relay_listener, app).await;
            });
            let (mut codex, _) =
                tokio_tungstenite::connect_async(format!("ws://{relay_addr}/v1/responses"))
                    .await
                    .unwrap();
            codex.send(TsMessage::Text(create.clone())).await.unwrap();
            let received = next_data_frame(&mut codex).await;
            assert!(
                received == TsMessage::Text(answer.clone()),
                "answer changed"
            );
            drop(codex);

            let (head, first_byte, wire) = gateway.await.unwrap();
            assert!(head.contains(DEFLATE_OFFER), "{head}");
            if accept_deflate {
                assert_eq!(first_byte, 0xc1);
                assert!(wire.len() * 10 < create.len(), "{} bytes", wire.len());
                let mut plain = Vec::with_capacity(create.len() + 1);
                flate2::Decompress::new(false)
                    .decompress_vec(&wire, &mut plain, flate2::FlushDecompress::Sync)
                    .unwrap();
                assert!(plain == create.as_bytes(), "upload changed");
            } else {
                assert_eq!(first_byte, 0x81);
                assert!(wire == create.as_bytes(), "upload changed");
            }
            relay.abort();
        }
    }

    /// Other relays get exactly the handshake they got before.
    #[tokio::test]
    async fn third_party_upstreams_are_never_offered_compression() {
        let (url, gateway) = spawn_raw_gateway(false, "{}".into()).await;
        let mut dialed = dial_upstream_ws_with_failover(
            &url.parse().unwrap(),
            &HeaderMap::new(),
            Duration::from_secs(5),
            &WsLuchiKeyDomainHealth::new(),
        )
        .await
        .unwrap();
        dialed
            .stream
            .send(TsMessage::Text("{}".into()))
            .await
            .unwrap();
        let _ = next_data_frame(&mut dialed.stream).await;
        drop(dialed);
        let (head, _, _) = gateway.await.unwrap();
        assert!(!head.to_ascii_lowercase().contains("extensions"), "{head}");
    }

    #[test]
    fn extracts_ws_reasoning_effort_from_client_turn_header() {
        let cases = [
            (
                r#"{"type":"response.create","reasoning":{"effort":" HIGH "}}"#,
                Some("high"),
            ),
            (
                r#"{"type":"response.create","reasoning_effort":"xhigh"}"#,
                Some("xhigh"),
            ),
            (
                r#"{"type":"response.create","reasoning":{"effort":" "},"reasoning_effort":"medium"}"#,
                Some("medium"),
            ),
            (
                r#"{"type":"response.create","reasoning":{"effort":" "}}"#,
                None,
            ),
            (r#"{"type":"response.create","model":"gpt-5.5"}"#, None),
        ];
        for (raw, expected) in cases {
            let header: WsClientTurnHeader = serde_json::from_str(raw).unwrap();
            assert_eq!(
                extract_ws_reasoning_effort(&header).as_deref(),
                expected,
                "raw={raw}"
            );
        }
    }

    #[tokio::test]
    async fn ws_client_turn_header_lenient_parsing_preserves_state_on_malformed_fields() {
        // Malformed `reasoning: "unexpected"` must not abort parsing or lose turn_in_flight/model/service_tier.
        let malformed = r#"{"type":"response.create","model":"gpt-5.4","service_tier":"priority","reasoning":"unexpected"}"#;
        let parsed = parse_ws_client_turn(malformed).expect("malformed reasoning must still parse");
        assert_eq!(
            parsed,
            ParsedWsClientTurn {
                model: Some("gpt-5.4".to_string()),
                requested_speed: crate::proxy::usage::codex_pricing::SpeedTier::Fast,
                reasoning_effort: None,
            }
        );

        let state = ProxyState::for_test(Arc::new(Database::memory().unwrap()));
        let connection_guard = WsTunnelConnectionGuard::acquire(state.status_counters.clone());
        let ctx = WsRelayContext {
            state,
            provider_id: "p1".into(),
            provider_name: "Test".into(),
            billing_rates: rust_decimal::Decimal::ONE.into(),
            session_id: "sess".into(),
            default_model: "gpt-default".into(),
            connection_guard,
            deflate_uploads: false,
            from_gateway: true,
        };
        let mut tracker = WsTurnTracker::new(&ctx);
        assert!(!tracker.turn_in_flight);
        let _ = tracker.on_client_turn(parsed);
        assert!(tracker.turn_in_flight);
        assert_eq!(tracker.last_model, "gpt-5.4");

        // Unexpected types for `service_tier` and `reasoning` still preserve `reasoning_effort` and `model`.
        let fallback_effort = r#"{"type":"response.create","model":"gpt-5.5","service_tier":123,"reasoning":["bad"],"reasoning_effort":" XHIGH "}"#;
        assert_eq!(
            parse_ws_client_turn(fallback_effort),
            Some(ParsedWsClientTurn {
                model: Some("gpt-5.5".to_string()),
                requested_speed: crate::proxy::usage::codex_pricing::SpeedTier::Standard,
                reasoning_effort: Some("xhigh".to_string()),
            })
        );

        // Non-string `model` and nested non-string `reasoning.effort` still preserve turn start.
        let weird_types = r#"{"type":"response.create","model":{"nested":1},"reasoning":{"effort":true,"summary":"auto"}}"#;
        assert_eq!(
            parse_ws_client_turn(weird_types),
            Some(ParsedWsClientTurn {
                model: None,
                requested_speed: crate::proxy::usage::codex_pricing::SpeedTier::Standard,
                reasoning_effort: None,
            })
        );
    }

    #[test]
    fn ws_client_turn_header_extracts_metadata_around_large_payload() {
        let huge_item = r#"{"role":"user","type":"response.cancel","model":"decoy","content":"abcdefghijklmnopqrstuvwxyz0123456789"}"#;
        let mut payload = String::with_capacity(700_000);
        payload.push_str(r#"{"input":["#);
        for i in 0..5_000 {
            if i > 0 {
                payload.push(',');
            }
            payload.push_str(huge_item);
        }
        payload.push_str(r#"],"tools":[{"type":"function","name":"run","parameters":{"a":1}}],"#);
        payload.push_str(
            r#""type":"response.create","model":"gpt-6.2-sol","service_tier":"fast","reasoning":{"effort":"HIGH"}}"#,
        );
        assert!(payload.len() > 512 * 1024);

        let parsed = parse_ws_client_turn(&payload).expect("large payload header must parse");
        assert_eq!(
            parsed,
            ParsedWsClientTurn {
                model: Some("gpt-6.2-sol".to_string()),
                requested_speed: crate::proxy::usage::codex_pricing::SpeedTier::Fast,
                reasoning_effort: Some("high".to_string()),
            }
        );
    }

    #[tokio::test]
    async fn ws_over_2mib_response_completed_bills_exact_tokens_and_ignores_non_terminal_substrings(
    ) {
        let db = Arc::new(Database::memory().unwrap());
        let state = ProxyState::for_test(db.clone());
        state.config.write().await.enable_logging = true;
        let connection_guard = WsTunnelConnectionGuard::acquire(state.status_counters.clone());
        let ctx = WsRelayContext {
            state: state.clone(),
            provider_id: "p1".into(),
            provider_name: "Test".into(),
            billing_rates: rust_decimal::Decimal::ONE.into(),
            session_id: "sess-large".into(),
            default_model: "gpt-default".into(),
            connection_guard,
            deflate_uploads: false,
            from_gateway: true,
        };
        let mut tracker = WsTurnTracker::new(&ctx);

        // Start turn with requested_speed = Fast.
        let turn_start = parse_ws_client_turn(
            r#"{"type":"response.create","model":"gpt-6.2-sol","service_tier":"priority"}"#,
        )
        .unwrap();
        assert!(tracker.on_client_turn(turn_start).is_none());
        assert!(tracker.turn_in_flight);

        // 1. >2 MiB non-terminal delta whose payload mentions `"response.completed"` and `"type":"error"`.
        let mut huge_delta = String::with_capacity(2_600_000);
        huge_delta.push_str(
            r#"{"type":"response.output_text.delta","delta":"mention \"response.completed\" and \"type\":\"error\" "#,
        );
        huge_delta.push_str(&"a".repeat(2_400_000));
        huge_delta.push_str(r#"","error":null}"#);
        assert!(huge_delta.len() > 2 * 1024 * 1024);

        let delta_frame = parse_ws_upstream_frame(&huge_delta).expect("delta frame parses");
        assert!(!delta_frame.is_terminal());
        assert!(!delta_frame.is_error_event());
        assert!(delta_frame.starts_output());
        let delta_action = tracker.on_upstream_frame(delta_frame, Instant::now());
        assert!(matches!(delta_action, UpstreamObserveAction::None));
        assert!(
            tracker.turn_in_flight && tracker.active_turn.is_some(),
            "non-terminal >2 MiB frame mentioning response.completed must not close active_turn"
        );

        // 2. >2 MiB `response.completed` containing multi-MiB `output` + `"error":null` + exact usage.
        let mut huge_completed = String::with_capacity(2_600_000);
        huge_completed.push_str(
            r#"{"type":"response.completed","response":{"id":"resp_big_1","model":"gpt-6.2-sol","service_tier":"priority","error":null,"output":[{"type":"message","content":[{"type":"output_text","text":""#,
        );
        huge_completed.push_str(&"b".repeat(2_400_000));
        huge_completed.push_str(
            r#""}]}],"usage":{"input_tokens":12345,"output_tokens":678,"input_tokens_details":{"cached_tokens":9000}}}}"#,
        );
        assert!(huge_completed.len() > 2 * 1024 * 1024);

        // Non-error frame with `"error":null` must bypass DOM sanitization untouched.
        let unchanged = sanitize_ws_upstream_text_if_error(huge_completed.clone());
        assert_eq!(unchanged.len(), huge_completed.len());

        let completed_frame =
            parse_ws_upstream_frame(&huge_completed).expect("completed frame parses");
        assert!(completed_frame.is_terminal());
        assert!(!completed_frame.is_error_event());
        let action = tracker.on_upstream_frame(completed_frame, Instant::now());
        assert!(!tracker.turn_in_flight && tracker.active_turn.is_none());
        assert!(matches!(
            action,
            UpstreamObserveAction::Push { finish: true, .. }
        ));
        run_observe_action(action).await;

        // Wait briefly for the spawned async DB usage insert to complete.
        let mut row: Option<(i64, i64, i64, String, Option<i64>, i64)> = None;
        for _ in 0..40 {
            let count: i64 = db
                .conn
                .lock()
                .unwrap()
                .query_row("SELECT COUNT(*) FROM proxy_request_logs", [], |r| r.get(0))
                .unwrap();
            if count > 0 {
                row = Some(
                    db.conn
                        .lock()
                        .unwrap()
                        .query_row(
                            "SELECT input_tokens, output_tokens, cache_read_tokens, model, first_token_ms, status_code FROM proxy_request_logs",
                            [],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
                        )
                        .unwrap(),
                );
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        let total_rows: i64 = db
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM proxy_request_logs", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            total_rows, 1,
            "must log exactly one turn with no double-log"
        );
        let (input_t, output_t, cached_t, model, first_token_ms, status_code) =
            row.expect("usage row must be written");
        assert_eq!(input_t, 12345);
        assert_eq!(output_t, 678);
        assert_eq!(cached_t, 9000);
        assert_eq!(model, "gpt-6.2-sol");
        assert!(
            first_token_ms.is_some(),
            "TTFT from delta frame must be preserved"
        );
        assert_eq!(status_code, 200);
    }

    #[tokio::test]
    async fn ws_primary_probe_failure_refreshes_fallback_timer_for_http_502_and_transport() {
        let (bad_gw_port, _) = spawn_http_status_server(StatusCode::BAD_GATEWAY).await;
        let bad_gw = format!("ws://127.0.0.1:{bad_gw_port}/v1/responses");
        let (working_port, _cap) = spawn_mock_responses_ws_server().await;
        let working = format!("ws://127.0.0.1:{working_port}/v1/responses");
        let closed = {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            format!(
                "ws://127.0.0.1:{}/v1/responses",
                listener.local_addr().unwrap().port()
            )
        };

        // Case 1: probe_primary fails with UpstreamHttp 502 on idx 0 -> falls back to idx 1 and
        // refreshes fallback timer so the next dial does NOT immediately re-probe dead primary.
        let health_http = WsLuchiKeyDomainHealth::new();
        health_http.force_fallback_age_for_test(
            "sub2api",
            1,
            LUCHIKEY_FAILOVER_TTL + Duration::from_secs(5),
        );
        let mut dialed = dial_upstream_ws_with_luchikey_targets(
            "luchikeyai.com",
            [&bad_gw, &working, &working],
            &health_http,
            &HeaderMap::new(),
            Duration::from_millis(500),
        )
        .await
        .expect("backup idx 1 should succeed after primary HTTP 502");
        let _ = dialed.stream.close(None).await;
        let next_plan_http =
            health_http.plan_order_at_len("sub2api", 0, 3, Instant::now() + Duration::from_secs(5));
        assert!(
            !next_plan_http.probe_primary,
            "failed primary probe (HTTP 502) must refresh fallback timer immediately"
        );
        assert_eq!(next_plan_http.order[0], 1);

        // Case 2: probe_primary fails with Transport error on idx 0 -> falls back to idx 1 and
        // refreshes fallback timer immediately.
        let health_transport = WsLuchiKeyDomainHealth::new();
        health_transport.force_fallback_age_for_test(
            "sub2api",
            1,
            LUCHIKEY_FAILOVER_TTL + Duration::from_secs(5),
        );
        let mut dialed2 = dial_upstream_ws_with_luchikey_targets(
            "luchikeyai.com",
            [&closed, &working, &working],
            &health_transport,
            &HeaderMap::new(),
            Duration::from_millis(500),
        )
        .await
        .expect("backup idx 1 should succeed after primary Transport failure");
        let _ = dialed2.stream.close(None).await;
        let next_plan_transport = health_transport.plan_order_at_len(
            "sub2api",
            0,
            3,
            Instant::now() + Duration::from_secs(5),
        );
        assert!(
            !next_plan_transport.probe_primary,
            "failed primary probe (Transport) must refresh fallback timer immediately"
        );
        assert_eq!(next_plan_transport.order[0], 1);
    }

    #[tokio::test]
    async fn ws_u2c_delta_fast_path_skips_pure_deltas_and_preserves_lifecycle_usage_error_and_multiturn_ttft(
    ) {
        // 1. Positive pure delta frames hit the zero-parse fast path.
        for delta_frame in [
            r#"{"type":"response.output_text.delta","item_id":"msg_1","output_index":0,"delta":"Hello "}"#,
            r#"{"type":"response.reasoning_summary_text.delta","delta":"step 1"}"#,
            r#"{"type":"response.reasoning_text.delta","delta":"thinking"}"#,
            r#"{"type":"response.reasoning.delta","delta":"..."}"#,
            r#"{"type":"response.function_call_arguments.delta","delta":"{\"path\":\"a\"}"}"#,
            r#"{"type":"response.custom_tool_call_input.delta","delta":"ls"}"#,
            r#"{"type":"response.refusal.delta","delta":"no"}"#,
        ] {
            assert!(
                can_fast_forward_ws_delta_frame(delta_frame),
                "expected pure delta to take fast path: {delta_frame}"
            );
        }

        // 2. Lifecycle, usage, tier, error, rate-limit, non-delta, and unicode-escaped frames
        // MUST stay on the full parser path (100% fidelity).
        for slow_frame in [
            r#"{"type":"response.created","response":{"id":"resp_1","model":"gpt-5.4","service_tier":"priority"}}"#,
            r#"{"type":"response.completed","response":{"id":"resp_1","status":"completed","usage":{"input_tokens":10,"output_tokens":5}}}"#,
            r#"{"type":"response.failed","response":{"id":"resp_1","error":{"message":"one-api"}}}"#,
            r#"{"type":"response.incomplete","response":{"id":"resp_1","status":"incomplete"}}"#,
            r#"{"type":"error","error":{"code":"rate_limit_exceeded","message":"one-api limit"}}"#,
            r#"{"type":"response.output_text.delta","delta":"x","usage":{"output_tokens":1}}"#,
            r#"{"type":"response.output_text.delta","delta":"x","service_tier":"priority"}"#,
            r#"{"type":"response.output_text.delta","delta":"x","error":{"message":"leak"}}"#,
            r#"{"type":"response.output_text.delta","delta":"\u0065rror"}"#,
            r#"{"type":"response.output_item.added","item":{"type":"function_call"}}"#,
            r#"{"type":"rate_limits.updated","rate_limits":{"primary":{"used_percent":42}}}"#,
        ] {
            assert!(
                !can_fast_forward_ws_delta_frame(slow_frame),
                "must NOT fast-skip frame: {slow_frame}"
            );
        }

        // 3. Tracker atomic fast_delta_allowed gate toggles cleanly across turns.
        let state = ProxyState::for_test(Arc::new(crate::database::Database::memory().unwrap()));
        state.config.write().await.enable_logging = true;
        let flag = Arc::new(AtomicBool::new(false));
        let guard = WsTunnelConnectionGuard::acquire(state.status_counters.clone());
        let ctx = WsRelayContext {
            state,
            provider_id: "p1".into(),
            provider_name: "P1".into(),
            billing_rates: rust_decimal::Decimal::ONE.into(),
            session_id: "sess-1".into(),
            default_model: "gpt-5.4".into(),
            connection_guard: guard,
            deflate_uploads: false,
            from_gateway: true,
        };
        let mut tracker = WsTurnTracker::with_fast_delta_flag(&ctx, Arc::clone(&flag));
        assert!(!flag.load(Ordering::Acquire), "idle starts false");

        let turn1 =
            parse_ws_client_turn(r#"{"type":"response.create","model":"gpt-5.4"}"#).expect("turn1");
        assert!(tracker.on_client_turn(turn1).is_none());
        assert!(
            !flag.load(Ordering::Acquire),
            "must remain false until first output records TTFT"
        );

        let created = parse_ws_upstream_frame(
            r#"{"type":"response.created","response":{"id":"resp_1","model":"gpt-5.4"}}"#,
        )
        .unwrap();
        let _ = tracker.on_upstream_frame(created, Instant::now());
        assert!(
            !flag.load(Ordering::Acquire),
            "response.created is metadata, not output"
        );

        let first_delta =
            parse_ws_upstream_frame(r#"{"type":"response.output_text.delta","delta":"Hi"}"#)
                .unwrap();
        let _ = tracker.on_upstream_frame(first_delta, Instant::now());
        assert!(
            flag.load(Ordering::Acquire),
            "first output delta must enable zero-parse fast path"
        );

        let completed = parse_ws_upstream_frame(
            r#"{"type":"response.completed","response":{"id":"resp_1","status":"completed","usage":{"input_tokens":5,"output_tokens":2}}}"#,
        )
        .unwrap();
        let _ = tracker.on_upstream_frame(completed, Instant::now());
        assert!(
            !flag.load(Ordering::Acquire),
            "terminal frame must reset fast_delta_allowed before next turn"
        );
    }

    async fn spawn_custom_http_response_server(
        status: StatusCode,
        extra_headers: Vec<(&'static str, &'static str)>,
        body: &'static str,
    ) -> (u16, Arc<AtomicUsize>) {
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&hits);
        let app = Router::new().route(
            "/v1/responses",
            get(move || {
                let hits = Arc::clone(&hits_clone);
                let extra_headers = extra_headers.clone();
                async move {
                    hits.fetch_add(1, Ordering::SeqCst);
                    let mut resp = (status, body).into_response();
                    for (k, v) in extra_headers {
                        resp.headers_mut()
                            .insert(HeaderName::from_static(k), HeaderValue::from_static(v));
                    }
                    resp
                }
            }),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (port, hits)
    }

    async fn spawn_local_proxy_with_failover_providers(
        providers: Vec<Provider>,
        auto_failover: bool,
    ) -> (ProxyServer, u16, Arc<Database>) {
        let db = Arc::new(Database::memory().expect("memory db"));
        let mut cfg = db.get_proxy_config_for_app(&AppType::Codex).await.unwrap();
        cfg.auto_failover_enabled = auto_failover;
        cfg.circuit_failure_threshold = 2;
        db.update_proxy_config_for_app(cfg).await.unwrap();

        for (idx, mut provider) in providers.into_iter().enumerate() {
            provider.sort_index = Some(idx);
            db.save_provider(&AppType::Codex, &provider).unwrap();
            if idx == 0 {
                db.set_current_provider(&AppType::Codex, &provider.id)
                    .unwrap();
            }
            if auto_failover {
                db.add_to_failover_queue(&AppType::Codex, &provider.id)
                    .unwrap();
            }
        }
        let proxy = ProxyServer::new(
            ProxyConfig {
                listen_address: "127.0.0.1".to_string(),
                listen_port: 0,
                enable_logging: false,
            },
            db.clone(),
            None,
        );
        let info = proxy.start().await.expect("start proxy");
        (proxy, info.port, db)
    }

    fn ws_client_request(proxy_port: u16) -> http::Request<()> {
        http::Request::builder()
            .method(http::Method::GET)
            .uri(format!("ws://127.0.0.1:{proxy_port}/v1/responses"))
            .header(header::HOST, format!("127.0.0.1:{proxy_port}"))
            .header(header::CONNECTION, "Upgrade")
            .header(header::UPGRADE, "websocket")
            .header(header::SEC_WEBSOCKET_VERSION, "13")
            .header(
                header::SEC_WEBSOCKET_KEY,
                tungstenite::handshake::client::generate_key(),
            )
            .header(header::AUTHORIZATION, "Bearer PROXY_MANAGED")
            .body(())
            .unwrap()
    }

    #[tokio::test]
    async fn ws_multi_provider_failover_switches_on_502_401_403_429_and_transport() {
        for failure_case in ["502", "401", "403", "429", "transport"] {
            let (backup_port, backup_captured) = spawn_mock_responses_ws_server().await;
            let (primary_port, primary_hits) = match failure_case {
                "502" => spawn_http_status_server(StatusCode::BAD_GATEWAY).await,
                "401" => spawn_http_status_server(StatusCode::UNAUTHORIZED).await,
                "403" => spawn_http_status_server(StatusCode::FORBIDDEN).await,
                "429" => spawn_http_status_server(StatusCode::TOO_MANY_REQUESTS).await,
                "transport" => {
                    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
                    let closed_port = listener.local_addr().unwrap().port();
                    drop(listener);
                    (closed_port, Arc::new(AtomicUsize::new(0)))
                }
                _ => unreachable!(),
            };

            let primary = make_codex_provider(
                "primary",
                &format!("http://127.0.0.1:{primary_port}/v1"),
                "supports_websockets = true\n",
            );
            let backup = make_codex_provider(
                "backup",
                &format!("http://127.0.0.1:{backup_port}/v1"),
                "supports_websockets = true\n",
            );

            let (proxy, proxy_port, db) =
                spawn_local_proxy_with_failover_providers(vec![primary, backup], true).await;

            let (mut ws_client, resp) =
                tokio_tungstenite::connect_async(ws_client_request(proxy_port))
                    .await
                    .unwrap_or_else(|e| {
                        panic!("case={failure_case} must fail over to backup: {e}")
                    });
            assert_eq!(resp.status(), StatusCode::SWITCHING_PROTOCOLS);

            ws_client
                .send(TsMessage::Text(
                    json!({"type":"response.create","model":"gpt-5.4","input":[]}).to_string(),
                ))
                .await
                .unwrap();
            let _ = ws_client.next().await;
            let _ = ws_client.close(None).await;

            if failure_case != "transport" {
                assert_eq!(
                    primary_hits.load(Ordering::SeqCst),
                    1,
                    "case={failure_case} must try primary once"
                );
            }
            assert!(
                backup_captured
                    .lock()
                    .unwrap()
                    .host
                    .as_deref()
                    .is_some_and(|h| h.ends_with(&format!(":{backup_port}"))),
                "case={failure_case} must connect to backup provider"
            );
            let primary_health = db
                .get_provider_health("primary", &AppType::Codex)
                .await
                .unwrap();
            assert_eq!(
                primary_health.consecutive_failures, 1,
                "case={failure_case} must record primary failure in circuit/DB health"
            );

            proxy.stop().await.unwrap();
        }
    }

    #[tokio::test]
    async fn ws_499_and_400_never_failover_or_penalize_circuit_breaker() {
        for status_code in [499u16, 400u16] {
            let status = StatusCode::from_u16(status_code).unwrap();
            let (primary_port, primary_hits) = spawn_custom_http_response_server(
                status,
                vec![
                    ("content-type", "application/json"),
                    ("x-client-request-id", "req-cancel"),
                ],
                r#"{"error":{"type":"invalid_request_error","code":"CLIENT_CLOSED_REQUEST","message":"client canceled"}}"#,
            )
            .await;
            let (backup_port, backup_hits) =
                spawn_http_status_server(StatusCode::SWITCHING_PROTOCOLS).await;

            let primary = make_codex_provider(
                "primary",
                &format!("http://127.0.0.1:{primary_port}/v1"),
                "supports_websockets = true\n",
            );
            let backup = make_codex_provider(
                "backup",
                &format!("http://127.0.0.1:{backup_port}/v1"),
                "supports_websockets = true\n",
            );

            let (proxy, proxy_port, db) =
                spawn_local_proxy_with_failover_providers(vec![primary, backup], true).await;

            let err = tokio_tungstenite::connect_async(ws_client_request(proxy_port))
                .await
                .expect_err("non-retryable status must not upgrade");
            match err {
                tungstenite::Error::Http(resp) => {
                    assert_eq!(resp.status().as_u16(), status_code);
                    let body: Value =
                        serde_json::from_slice(resp.body().as_deref().unwrap()).unwrap();
                    assert_eq!(body["error"]["code"], "CLIENT_CLOSED_REQUEST");
                }
                other => panic!("expected HTTP error {status_code}, got {other:?}"),
            }
            assert_eq!(primary_hits.load(Ordering::SeqCst), 1);
            assert_eq!(
                backup_hits.load(Ordering::SeqCst),
                0,
                "HTTP {status_code} must NEVER fail over onto backup provider"
            );
            let primary_health = db
                .get_provider_health("primary", &AppType::Codex)
                .await
                .unwrap();
            assert_eq!(
                primary_health.consecutive_failures, 0,
                "HTTP {status_code} must NEVER penalize circuit breaker"
            );

            proxy.stop().await.unwrap();
        }
    }

    #[tokio::test]
    async fn ws_handshake_rejection_preserves_json_code_type_retry_after_and_should_retry() {
        let quota_body = r#"{"error":{"type":"insufficient_quota","code":"insufficient_quota","message":"API key 额度已用完（请前往控制台 /keys 提高配额）"}}"#;
        let (upstream_port, _) = spawn_custom_http_response_server(
            StatusCode::TOO_MANY_REQUESTS,
            vec![
                ("content-type", "application/json"),
                ("x-client-request-id", "req-quota-1"),
                ("x-should-retry", "false"),
                ("retry-after", "42"),
            ],
            quota_body,
        )
        .await;
        let provider = make_codex_provider(
            "lk-ws",
            &format!("http://127.0.0.1:{upstream_port}/v1"),
            "supports_websockets = true\n",
        );
        let (proxy, proxy_port, _) =
            spawn_local_proxy_with_failover_providers(vec![provider], false).await;

        let err = tokio_tungstenite::connect_async(ws_client_request(proxy_port))
            .await
            .expect_err("429 handshake rejection must return HTTP error");
        match err {
            tungstenite::Error::Http(resp) => {
                assert_eq!(resp.status(), StatusCode::TOO_MANY_REQUESTS);
                assert_eq!(
                    resp.headers()
                        .get("x-should-retry")
                        .and_then(|v| v.to_str().ok()),
                    Some("false")
                );
                assert_eq!(
                    resp.headers()
                        .get(header::RETRY_AFTER)
                        .and_then(|v| v.to_str().ok()),
                    Some("42")
                );
                let body: Value = serde_json::from_slice(resp.body().as_deref().unwrap()).unwrap();
                assert_eq!(body["error"]["code"], "insufficient_quota");
                assert_eq!(body["error"]["type"], "insufficient_quota");
                assert!(body["error"]["message"]
                    .as_str()
                    .unwrap()
                    .contains("API key 额度已用完"));
            }
            other => panic!("expected Http 429 error, got {other:?}"),
        }

        proxy.stop().await.unwrap();
    }

    #[tokio::test]
    async fn ws_captive_portal_302_and_html_rotate_mirrors_and_499_never_locks_healthy() {
        let (portal_302_port, hits_302) = spawn_custom_http_response_server(
            StatusCode::FOUND,
            vec![("location", "http://portal.local/login")],
            "",
        )
        .await;
        let (portal_html_port, hits_html) = spawn_custom_http_response_server(
            StatusCode::OK,
            vec![("content-type", "text/html; charset=utf-8")],
            "<html><body>Captive Portal</body></html>",
        )
        .await;
        let (good_port, _) = spawn_mock_responses_ws_server().await;

        let health = WsLuchiKeyDomainHealth::new();
        let mut dialed = dial_upstream_ws_with_luchikey_targets(
            "luchikeyai.com",
            [
                &format!("ws://127.0.0.1:{portal_302_port}/v1/responses"),
                &format!("ws://127.0.0.1:{portal_html_port}/v1/responses"),
                &format!("ws://127.0.0.1:{good_port}/v1/responses"),
            ],
            &health,
            &HeaderMap::new(),
            Duration::from_secs(2),
        )
        .await
        .expect("captive portal 302 and HTML must rotate to healthy WS mirror");
        let _ = dialed.stream.close(None).await;
        assert_eq!(hits_302.load(Ordering::SeqCst), 1);
        assert_eq!(hits_html.load(Ordering::SeqCst), 1);
        assert_eq!(health.active_index_for("sub2api"), Some(2));

        // 499 from mirror 1 (even with x-client-request-id) must NEVER lock mirror 1 healthy.
        let (bad_gw_port, _) = spawn_http_status_server(StatusCode::BAD_GATEWAY).await;
        let (cancel_port, _) = spawn_custom_http_response_server(
            StatusCode::from_u16(499).unwrap(),
            vec![
                ("content-type", "application/json"),
                ("x-client-request-id", "req-ws-499"),
            ],
            r#"{"error":{"code":"CLIENT_CLOSED_REQUEST","message":"canceled"}}"#,
        )
        .await;
        let health_499 = WsLuchiKeyDomainHealth::new();
        let err = dial_upstream_ws_with_luchikey_targets(
            "luchikeyai.com",
            [
                &format!("ws://127.0.0.1:{bad_gw_port}/v1/responses"),
                &format!("ws://127.0.0.1:{cancel_port}/v1/responses"),
                &format!("ws://127.0.0.1:{good_port}/v1/responses"),
            ],
            &health_499,
            &HeaderMap::new(),
            Duration::from_secs(2),
        )
        .await
        .err()
        .expect("499 must return error");
        assert!(matches!(
            err,
            WsDialError::UpstreamHttp { status, .. } if status.as_u16() == 499
        ));
        assert_eq!(
            health_499.active_index_for("sub2api"),
            None,
            "WS 499 must NEVER commit mirror as sticky healthy"
        );
    }

    #[tokio::test]
    async fn ws_failover_disabled_does_not_switch_and_open_circuit_skips_to_healthy_backup() {
        // 1. auto_failover_enabled = false: primary 502 must NOT try backup.
        let (primary_port, primary_hits) = spawn_http_status_server(StatusCode::BAD_GATEWAY).await;
        let (backup_port, backup_captured) = spawn_mock_responses_ws_server().await;
        let primary = make_codex_provider(
            "primary-no-fo",
            &format!("http://127.0.0.1:{primary_port}/v1"),
            "supports_websockets = true\n",
        );
        let backup = make_codex_provider(
            "backup-no-fo",
            &format!("http://127.0.0.1:{backup_port}/v1"),
            "supports_websockets = true\n",
        );
        let (proxy, proxy_port, _) =
            spawn_local_proxy_with_failover_providers(vec![primary, backup], false).await;

        let err = tokio_tungstenite::connect_async(ws_client_request(proxy_port))
            .await
            .expect_err("502 with failover disabled must fail");
        assert!(matches!(
            err,
            tungstenite::Error::Http(resp) if resp.status() == StatusCode::BAD_GATEWAY
        ));
        assert_eq!(primary_hits.load(Ordering::SeqCst), 1);
        assert!(backup_captured.lock().unwrap().host.is_none());
        proxy.stop().await.unwrap();

        // 2. HalfOpen / circuit-open rejection on primary skips straight to healthy backup.
        let (p_port, p_hits) = spawn_http_status_server(StatusCode::BAD_GATEWAY).await;
        let (b_port, b_captured) = spawn_mock_responses_ws_server().await;
        let primary2 = make_codex_provider(
            "primary-cb",
            &format!("http://127.0.0.1:{p_port}/v1"),
            "supports_websockets = true\n",
        );
        let backup2 = make_codex_provider(
            "backup-cb",
            &format!("http://127.0.0.1:{b_port}/v1"),
            "supports_websockets = true\n",
        );
        let (proxy2, proxy_port2, _db2) =
            spawn_local_proxy_with_failover_providers(vec![primary2, backup2], true).await;

        // First 2 connections fail on primary (circuit_failure_threshold = 2) and succeed on backup,
        // tripping primary's circuit breaker to Open.
        for _ in 0..2 {
            let (mut ws, resp) = tokio_tungstenite::connect_async(ws_client_request(proxy_port2))
                .await
                .expect("should fail over to backup");
            assert_eq!(resp.status(), StatusCode::SWITCHING_PROTOCOLS);
            let _ = ws.close(None).await;
        }
        assert_eq!(p_hits.load(Ordering::SeqCst), 2);

        // Third connection must skip the open primary (zero new hits on primary!) and dial backup directly.
        let (mut ws3, resp3) = tokio_tungstenite::connect_async(ws_client_request(proxy_port2))
            .await
            .expect("open primary must skip directly to healthy backup");
        assert_eq!(resp3.status(), StatusCode::SWITCHING_PROTOCOLS);
        let _ = ws3.close(None).await;
        assert_eq!(
            p_hits.load(Ordering::SeqCst),
            2,
            "tripped primary must not be dialed again while circuit is open"
        );
        assert!(b_captured
            .lock()
            .unwrap()
            .host
            .as_deref()
            .is_some_and(|h| h.ends_with(&format!(":{b_port}"))));
        proxy2.stop().await.unwrap();
    }

    #[tokio::test]
    async fn ws_first_candidate_transport_failure_races_and_promotes_winner_without_retrying_failed(
    ) {
        let closed_0 = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_0_port = closed_0.local_addr().unwrap().port();
        drop(closed_0);

        let middle_hits = Arc::new(AtomicUsize::new(0));
        let middle_hits_srv = Arc::clone(&middle_hits);
        let middle_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let middle_port = middle_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = middle_listener.accept().await {
                middle_hits_srv.fetch_add(1, Ordering::SeqCst);
                let _ = stream.shutdown().await;
            }
        });

        let winner_app = Router::new().route(
            "/v1/responses",
            get(|ws: WebSocketUpgrade| async move {
                ws.on_upgrade(|socket| async move {
                    let _ = socket.close().await;
                })
            }),
        );
        let winner_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let winner_port = winner_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(winner_listener, winner_app).await;
        });

        let candidates = vec![
            WsDialCandidate {
                uri: format!("ws://127.0.0.1:{closed_0_port}/v1/responses")
                    .parse()
                    .unwrap(),
                host_header: format!("127.0.0.1:{closed_0_port}"),
                log_display: "mirror-0".into(),
                domain_index: Some(0),
                offer_deflate: false,
            },
            WsDialCandidate {
                uri: format!("ws://127.0.0.1:{middle_port}/v1/responses")
                    .parse()
                    .unwrap(),
                host_header: format!("127.0.0.1:{middle_port}"),
                log_display: "mirror-1".into(),
                domain_index: Some(1),
                offer_deflate: false,
            },
            WsDialCandidate {
                uri: format!("ws://127.0.0.1:{winner_port}/v1/responses")
                    .parse()
                    .unwrap(),
                host_header: format!("127.0.0.1:{winner_port}"),
                log_display: "mirror-2".into(),
                domain_index: Some(2),
                offer_deflate: false,
            },
        ];

        let health = WsLuchiKeyDomainHealth::new();
        let plan = health.plan_order_at("sub2api", 0, Instant::now());
        let race_calls = Arc::new(Mutex::new(Vec::new()));
        let race_calls_cb = Arc::clone(&race_calls);
        let dialed = dial_candidates_with_race(
            &candidates,
            Some((&health, "sub2api", 0, &plan)),
            &HeaderMap::new(),
            Duration::from_secs(2),
            Duration::from_secs(10),
            WsEgress::App,
            Some(
                move |family: String, cfg: usize, failed: usize, _left: Duration| {
                    let race_calls_cb = Arc::clone(&race_calls_cb);
                    async move {
                        race_calls_cb.lock().unwrap().push((family, cfg, failed));
                        // Attempt to return winner 2 (must skip middle mirror 1 and never retry 0).
                        Some(2)
                    }
                },
            ),
        )
        .await
        .expect("should jump directly to promoted winner mirror 2");
        assert_eq!(dialed.response.status(), StatusCode::SWITCHING_PROTOCOLS);
        assert_eq!(
            *race_calls.lock().unwrap(),
            vec![("sub2api".to_string(), 0, 0)],
            "health race must fire exactly once on first-candidate failure excluding failed domain 0"
        );
        assert_eq!(
            middle_hits.load(Ordering::SeqCst),
            0,
            "promoted winner must bypass unattempted middle mirror"
        );
        assert_eq!(
            health.preferred_host_for_host("luchikeyai.com").as_deref(),
            Some("app.luchikey.org")
        );
    }

    #[tokio::test]
    async fn ws_non_luchikey_host_never_invokes_mirror_racer() {
        let closed = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_port = closed.local_addr().unwrap().port();
        drop(closed);
        let single = WsDialCandidate {
            uri: format!("ws://127.0.0.1:{closed_port}/v1/responses")
                .parse()
                .unwrap(),
            host_header: format!("127.0.0.1:{closed_port}"),
            log_display: "non-lk".into(),
            domain_index: None,
            offer_deflate: false,
        };
        let race_hits = Arc::new(AtomicUsize::new(0));
        let race_hits_cb = Arc::clone(&race_hits);
        let res = dial_candidates_with_race(
            &[single],
            None,
            &HeaderMap::new(),
            Duration::from_secs(1),
            Duration::from_secs(3),
            WsEgress::App,
            Some(
                move |_family: String, _cfg: usize, _failed: usize, _left: Duration| {
                    let race_hits_cb = Arc::clone(&race_hits_cb);
                    async move {
                        race_hits_cb.fetch_add(1, Ordering::SeqCst);
                        Some(1)
                    }
                },
            ),
        )
        .await;
        assert!(res.is_err());
        assert_eq!(race_hits.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn active_ws_turns_in_flight_tracks_raii_lifecycle_including_abrupt_drop() {
        let db = Arc::new(Database::memory().expect("memory db"));
        let state = ProxyState::for_test(db);
        let conn_guard = WsTunnelConnectionGuard::acquire(state.status_counters.clone());
        let ctx = WsRelayContext {
            state,
            provider_id: "p-raii".into(),
            provider_name: "RAII".into(),
            billing_rates: rust_decimal::Decimal::ONE.into(),
            session_id: "sess-raii".into(),
            default_model: "gpt-5.4".into(),
            connection_guard: conn_guard,
            deflate_uploads: false,
            from_gateway: true,
        };
        let baseline = active_ws_turns_in_flight();
        {
            let mut tracker = WsTurnTracker::new(&ctx);
            let turn = parse_ws_client_turn(r#"{"type":"response.create","model":"gpt-5.4"}"#)
                .expect("valid turn");
            let _ = tracker.on_client_turn(turn.clone());
            assert_eq!(active_ws_turns_in_flight(), baseline + 1);
            // Repeated response.create while already in flight must not double-increment.
            let _ = tracker.on_client_turn(turn);
            assert_eq!(active_ws_turns_in_flight(), baseline + 1);

            // Terminal frame decrements cleanly.
            let done = parse_ws_upstream_frame(r#"{"type":"response.completed","response":{}}"#)
                .expect("terminal frame");
            let _ = tracker.on_upstream_frame(done, Instant::now());
            assert_eq!(active_ws_turns_in_flight(), baseline);

            // Abrupt drop mid-turn decrements automatically via ActiveWsTurnGuard::drop.
            let turn2 = parse_ws_client_turn(r#"{"type":"response.create","model":"gpt-5.4"}"#)
                .expect("valid turn 2");
            let _ = tracker.on_client_turn(turn2);
            assert_eq!(active_ws_turns_in_flight(), baseline + 1);
        }
        assert_eq!(
            active_ws_turns_in_flight(),
            baseline,
            "dropping WsTurnTracker mid-turn must release ActiveWsTurnGuard"
        );
    }

    #[tokio::test]
    async fn ws_network_epoch_closes_idle_immediately_and_probes_inflight_within_deadline() {
        assert_eq!(WS_UPSTREAM_KEEPALIVE_INTERVAL, Duration::from_secs(15));
        assert_eq!(WS_MAX_MISSED_KEEPALIVE_PINGS, 2);
        assert!(WS_NETWORK_CHANGE_PROBE_TIMEOUT <= Duration::from_secs(10));

        // Helper to spawn a relay wired to a controlled network_epoch watch channel.
        async fn spawn_epoch_relay(
            answer_pings: bool,
        ) -> (
            WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>,
            tokio::sync::watch::Sender<u64>,
            Arc<AtomicUsize>,
            tokio::task::JoinHandle<()>,
            tokio::task::JoinHandle<()>,
        ) {
            let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let upstream_addr = upstream_listener.local_addr().unwrap();
            let pings = Arc::new(AtomicUsize::new(0));
            let pings_srv = Arc::clone(&pings);
            let upstream_task = tokio::spawn(async move {
                let (stream, _) = upstream_listener.accept().await.unwrap();
                let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
                if !answer_pings {
                    // Simulate half-open dead upstream: accept frames only until response.create,
                    // then stall silently without answering Ping.
                    while let Some(Ok(frame)) = ws.next().await {
                        if let TsMessage::Text(text) = frame {
                            if is_ws_turn_start(&text) {
                                let _ = ws
                                    .send(TsMessage::Text(r#"{"type":"response.created"}"#.into()))
                                    .await;
                                break;
                            }
                        }
                    }
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    return;
                }
                while let Some(Ok(frame)) = ws.next().await {
                    match frame {
                        TsMessage::Ping(data) => {
                            pings_srv.fetch_add(1, Ordering::SeqCst);
                            let _ = ws.send(TsMessage::Pong(data)).await;
                        }
                        TsMessage::Text(text) if is_ws_turn_start(&text) => {
                            let _ = ws
                                .send(TsMessage::Text(r#"{"type":"response.created"}"#.into()))
                                .await;
                        }
                        TsMessage::Close(_) => break,
                        _ => {}
                    }
                }
            });

            let (epoch_tx, epoch_rx) = tokio::sync::watch::channel(0u64);
            let db = Arc::new(Database::memory().unwrap());
            let state = ProxyState::for_test(db);
            let relay_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let relay_addr = relay_listener.local_addr().unwrap();
            let app = Router::new().route(
                "/v1/responses",
                get(move |ws: WebSocketUpgrade| {
                    let state = state.clone();
                    let epoch_rx = epoch_rx.clone();
                    async move {
                        ws.on_upgrade(move |client_ws| async move {
                            let tcp = TcpStream::connect(upstream_addr).await.unwrap();
                            let (upstream_ws, _) = tokio_tungstenite::client_async(
                                format!("ws://{upstream_addr}/v1/responses"),
                                WsStream::Plain(WsTransport::Tcp(tcp)),
                            )
                            .await
                            .unwrap();
                            let connection_guard =
                                WsTunnelConnectionGuard::acquire(state.status_counters.clone());
                            let ctx = WsRelayContext {
                                state,
                                provider_id: "p-epoch".into(),
                                provider_name: "EpochTest".into(),
                                billing_rates: rust_decimal::Decimal::ONE.into(),
                                session_id: "sess-epoch".into(),
                                default_model: "gpt-5.4".into(),
                                connection_guard,
                                deflate_uploads: false,
                                from_gateway: true,
                            };
                            relay_websocket_with_keepalive_and_network(
                                client_ws,
                                upstream_ws,
                                ctx,
                                Duration::from_secs(60),
                                Some(epoch_rx),
                                Duration::from_millis(120),
                            )
                            .await;
                        })
                    }
                }),
            );
            let relay_task = tokio::spawn(async move {
                let _ = axum::serve(relay_listener, app).await;
            });
            let (client_ws, _) =
                tokio_tungstenite::connect_async(format!("ws://{relay_addr}/v1/responses"))
                    .await
                    .unwrap();
            (client_ws, epoch_tx, pings, relay_task, upstream_task)
        }

        // Case 1: Idle tunnel closes immediately with Close(1001) on network epoch bump.
        let (mut idle_client, idle_tx, _, idle_relay, idle_upstream) =
            spawn_epoch_relay(true).await;
        idle_tx.send(1).unwrap();
        let frame = tokio::time::timeout(Duration::from_secs(1), idle_client.next())
            .await
            .expect("idle tunnel must close immediately on network epoch change")
            .expect("frame")
            .expect("ok");
        assert!(
            matches!(frame, TsMessage::Close(Some(ref cf)) if u16::from(cf.code) == 1001),
            "expected Close(1001) on idle network change, got {frame:?}"
        );
        idle_relay.abort();
        idle_upstream.abort();

        // Case 2: In-flight turn on dead upstream sends Ping and closes within probe timeout (120ms << 60s keepalive).
        let (mut dead_client, dead_tx, _, dead_relay, dead_upstream) =
            spawn_epoch_relay(false).await;
        dead_client
            .send(TsMessage::Text(r#"{"type":"response.create"}"#.into()))
            .await
            .unwrap();
        let _ = next_data_frame(&mut dead_client).await;
        let started = Instant::now();
        dead_tx.send(1).unwrap();
        let frame = tokio::time::timeout(Duration::from_secs(1), dead_client.next())
            .await
            .expect("dead in-flight tunnel must close after probe timeout")
            .expect("frame")
            .expect("ok");
        assert!(
            matches!(frame, TsMessage::Close(Some(ref cf)) if u16::from(cf.code) == 1001),
            "expected Close(1001) after unresponsive probe, got {frame:?}"
        );
        assert!(
            started.elapsed() < Duration::from_millis(800),
            "dead-link probe took too long: {:?}",
            started.elapsed()
        );
        dead_relay.abort();
        dead_upstream.abort();

        // Case 3: In-flight turn on healthy upstream answers Ping and stays open past probe timeout.
        let (mut live_client, live_tx, live_pings, live_relay, live_upstream) =
            spawn_epoch_relay(true).await;
        live_client
            .send(TsMessage::Text(r#"{"type":"response.create"}"#.into()))
            .await
            .unwrap();
        let _ = next_data_frame(&mut live_client).await;
        live_tx.send(1).unwrap();
        tokio::time::sleep(Duration::from_millis(250)).await;
        assert!(
            live_pings.load(Ordering::SeqCst) >= 1,
            "in-flight network change must send an immediate probe Ping"
        );
        // Tunnel must still be alive: send another frame and expect response.created.
        live_client
            .send(TsMessage::Text(r#"{"type":"response.create"}"#.into()))
            .await
            .unwrap();
        let created = next_data_frame(&mut live_client).await;
        assert_eq!(
            created,
            TsMessage::Text(r#"{"type":"response.created"}"#.into())
        );
        live_relay.abort();
        live_upstream.abort();
    }

    #[test]
    fn ws_dial_error_chain_formats_chinese_root_cause_and_guidance() {
        let refused = std::io::Error::new(std::io::ErrorKind::ConnectionRefused, "refused");
        let msg = format_ws_dial_error_chain(&refused, None, "TCP connect failed");
        assert!(msg.contains("连接被拒绝"), "{msg}");
        assert!(msg.contains("代理"), "{msg}");
        assert!(msg.contains("TCP connect failed"), "{msg}");

        let tls_other = std::io::Error::other("unexpected eof");
        let tls_msg = format_ws_dial_error_chain(
            &tls_other,
            Some(crate::proxy::error::NetworkErrorKind::Tls),
            "WS TLS handshake failed",
        );
        assert!(tls_msg.contains("TLS 安全握手失败"), "{tls_msg}");
    }

    #[test]
    fn active_ws_tunnels_tracks_raii_lifecycle_alongside_active_connections() {
        let db = Arc::new(Database::memory().expect("memory db"));
        let state = ProxyState::for_test(db);
        let baseline_tunnels = active_ws_tunnels();
        let baseline_conns = state
            .status_counters
            .active_connections
            .load(Ordering::Acquire);
        {
            let _g1 = WsTunnelConnectionGuard::acquire(state.status_counters.clone());
            assert_eq!(active_ws_tunnels(), baseline_tunnels + 1);
            assert_eq!(
                state
                    .status_counters
                    .active_connections
                    .load(Ordering::Acquire),
                baseline_conns + 1
            );
            {
                let _g2 = WsTunnelConnectionGuard::acquire(state.status_counters.clone());
                assert_eq!(active_ws_tunnels(), baseline_tunnels + 2);
                assert_eq!(
                    state
                        .status_counters
                        .active_connections
                        .load(Ordering::Acquire),
                    baseline_conns + 2
                );
            }
            assert_eq!(active_ws_tunnels(), baseline_tunnels + 1);
            assert_eq!(
                state
                    .status_counters
                    .active_connections
                    .load(Ordering::Acquire),
                baseline_conns + 1
            );
        }
        assert_eq!(active_ws_tunnels(), baseline_tunnels);
        assert_eq!(
            state
                .status_counters
                .active_connections
                .load(Ordering::Acquire),
            baseline_conns
        );
    }

    #[tokio::test]
    async fn ws_shutdown_drain_waits_for_inflight_turn_while_stop_closes_immediately() {
        use super::super::server::ShutdownMode;

        async fn spawn_shutdown_relay(
            from_gateway: bool,
        ) -> (
            WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>,
            tokio::sync::watch::Sender<ShutdownMode>,
            tokio::sync::mpsc::UnboundedSender<String>,
            Arc<Mutex<Vec<String>>>,
            tokio::task::JoinHandle<()>,
            tokio::task::JoinHandle<()>,
        ) {
            let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let upstream_addr = upstream_listener.local_addr().unwrap();
            let (upstream_push_tx, mut upstream_push_rx) =
                tokio::sync::mpsc::unbounded_channel::<String>();
            let received = Arc::new(Mutex::new(Vec::new()));
            let received_srv = Arc::clone(&received);
            let upstream_task = tokio::spawn(async move {
                let (stream, _) = upstream_listener.accept().await.unwrap();
                let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
                loop {
                    tokio::select! {
                        frame = ws.next() => match frame {
                            Some(Ok(TsMessage::Text(text))) => {
                                let starts = is_ws_turn_start(&text);
                                received_srv.lock().unwrap().push(text);
                                if starts {
                                    let _ = ws
                                        .send(TsMessage::Text(r#"{"type":"response.created"}"#.into()))
                                        .await;
                                }
                            }
                            Some(Ok(TsMessage::Close(_))) | None => break,
                            _ => {}
                        },
                        Some(msg) = upstream_push_rx.recv() => {
                            if ws.send(TsMessage::Text(msg)).await.is_err() {
                                break;
                            }
                        }
                    }
                }
            });

            let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(ShutdownMode::Running);
            let db = Arc::new(Database::memory().unwrap());
            let state = ProxyState::for_test(db);
            *state.shutdown_rx.write().await = Some(shutdown_rx);

            let relay_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let relay_addr = relay_listener.local_addr().unwrap();
            let app = Router::new().route(
                "/v1/responses",
                get(move |ws: WebSocketUpgrade| {
                    let state = state.clone();
                    async move {
                        ws.on_upgrade(move |client_ws| async move {
                            let tcp = TcpStream::connect(upstream_addr).await.unwrap();
                            let (upstream_ws, _) = tokio_tungstenite::client_async(
                                format!("ws://{upstream_addr}/v1/responses"),
                                WsStream::Plain(WsTransport::Tcp(tcp)),
                            )
                            .await
                            .unwrap();
                            let connection_guard =
                                WsTunnelConnectionGuard::acquire(state.status_counters.clone());
                            let ctx = WsRelayContext {
                                state,
                                provider_id: "p-shutdown".into(),
                                provider_name: "ShutdownTest".into(),
                                billing_rates: rust_decimal::Decimal::ONE.into(),
                                session_id: "sess-shutdown".into(),
                                default_model: "gpt-5.4".into(),
                                connection_guard,
                                deflate_uploads: false,
                                from_gateway,
                            };
                            relay_websocket_with_keepalive_and_network(
                                client_ws,
                                upstream_ws,
                                ctx,
                                Duration::from_secs(60),
                                None,
                                WS_NETWORK_CHANGE_PROBE_TIMEOUT,
                            )
                            .await;
                        })
                    }
                }),
            );
            let relay_task = tokio::spawn(async move {
                let _ = axum::serve(relay_listener, app).await;
            });
            let (client_ws, _) =
                tokio_tungstenite::connect_async(format!("ws://{relay_addr}/v1/responses"))
                    .await
                    .unwrap();
            (
                client_ws,
                shutdown_tx,
                upstream_push_tx,
                received,
                relay_task,
                upstream_task,
            )
        }

        // Case 1: `Drain` while turn is in flight (even after `shutdown_tx` is dropped as in
        // `ProxyServer::begin_graceful_drain`) waits for `response.completed` before sending Close(1001).
        {
            let (mut client, shutdown_tx, push_tx, _, relay_task, upstream_task) =
                spawn_shutdown_relay(true).await;
            client
                .send(TsMessage::Text(r#"{"type":"response.create"}"#.into()))
                .await
                .unwrap();
            assert_eq!(
                next_data_frame(&mut client).await,
                TsMessage::Text(r#"{"type":"response.created"}"#.into())
            );

            shutdown_tx
                .send(ShutdownMode::Drain(Duration::from_secs(10)))
                .unwrap();
            // Simulate `begin_graceful_drain` taking & dropping `shutdown_tx`.
            drop(shutdown_tx);

            // Must NOT close prematurely while the turn is still streaming.
            assert!(
                tokio::time::timeout(Duration::from_millis(120), client.next())
                    .await
                    .is_err(),
                "ShutdownMode::Drain must not sever an in-flight turn"
            );

            // Mid-turn delta still arrives intact.
            let delta = r#"{"type":"response.output_text.delta","delta":"hello"}"#.to_string();
            push_tx.send(delta.clone()).unwrap();
            assert_eq!(next_data_frame(&mut client).await, TsMessage::Text(delta));

            // Completing the turn delivers `response.completed` and THEN closes with Close(1001).
            let done =
                r#"{"type":"response.completed","response":{"id":"resp_drain_1"}}"#.to_string();
            push_tx.send(done.clone()).unwrap();
            assert_eq!(next_data_frame(&mut client).await, TsMessage::Text(done));

            let close_frame = tokio::time::timeout(Duration::from_secs(1), client.next())
                .await
                .expect("tunnel must close after drained turn completes")
                .expect("frame")
                .expect("ok");
            assert!(
                matches!(close_frame, TsMessage::Close(Some(ref cf)) if u16::from(cf.code) == 1001),
                "expected Close(1001) after turn finished, got {close_frame:?}"
            );
            relay_task.abort();
            upstream_task.abort();
        }

        // Case 2: `Drain` while tunnel is idle closes immediately with Close(1001).
        {
            let (mut client, shutdown_tx, _, _, relay_task, upstream_task) =
                spawn_shutdown_relay(true).await;
            shutdown_tx
                .send(ShutdownMode::Drain(Duration::from_secs(10)))
                .unwrap();
            let frame = tokio::time::timeout(Duration::from_secs(1), client.next())
                .await
                .expect("idle tunnel must close immediately on Drain")
                .expect("frame")
                .expect("ok");
            assert!(
                matches!(frame, TsMessage::Close(Some(ref cf)) if u16::from(cf.code) == 1001),
                "expected Close(1001) for idle Drain, got {frame:?}"
            );
            relay_task.abort();
            upstream_task.abort();
        }

        // Case 3: `Drain` deadline expires if turn never finishes.
        {
            let (mut client, shutdown_tx, _, _, relay_task, upstream_task) =
                spawn_shutdown_relay(true).await;
            client
                .send(TsMessage::Text(r#"{"type":"response.create"}"#.into()))
                .await
                .unwrap();
            let _ = next_data_frame(&mut client).await;
            let started = Instant::now();
            shutdown_tx
                .send(ShutdownMode::Drain(Duration::from_millis(90)))
                .unwrap();
            let frame = tokio::time::timeout(Duration::from_secs(1), client.next())
                .await
                .expect("Drain deadline must close tunnel")
                .expect("frame")
                .expect("ok");
            assert!(
                matches!(frame, TsMessage::Close(Some(ref cf)) if u16::from(cf.code) == 1001),
                "expected Close(1001) on Drain deadline, got {frame:?}"
            );
            assert!(
                started.elapsed() >= Duration::from_millis(70),
                "Drain closed too early before deadline: {:?}",
                started.elapsed()
            );
            relay_task.abort();
            upstream_task.abort();
        }

        // Case 4: `Drain` upgraded to `Stop` closes immediately even mid-turn.
        {
            let (mut client, shutdown_tx, _, _, relay_task, upstream_task) =
                spawn_shutdown_relay(true).await;
            client
                .send(TsMessage::Text(r#"{"type":"response.create"}"#.into()))
                .await
                .unwrap();
            let _ = next_data_frame(&mut client).await;
            shutdown_tx
                .send(ShutdownMode::Drain(Duration::from_secs(10)))
                .unwrap();
            assert!(
                tokio::time::timeout(Duration::from_millis(60), client.next())
                    .await
                    .is_err()
            );
            shutdown_tx.send(ShutdownMode::Stop).unwrap();
            let frame = tokio::time::timeout(Duration::from_secs(1), client.next())
                .await
                .expect("upgrading Drain to Stop must close immediately")
                .expect("frame")
                .expect("ok");
            assert!(
                matches!(frame, TsMessage::Close(Some(ref cf)) if u16::from(cf.code) == 1001),
                "expected Close(1001) after Stop upgrade, got {frame:?}"
            );
            relay_task.abort();
            upstream_task.abort();
        }

        // Case 5: Client attempting a new `response.create` during `Drain` closes without forwarding it.
        {
            let (mut client, shutdown_tx, _, received, relay_task, upstream_task) =
                spawn_shutdown_relay(true).await;
            client
                .send(TsMessage::Text(
                    r#"{"type":"response.create","id":"turn1"}"#.into(),
                ))
                .await
                .unwrap();
            let _ = next_data_frame(&mut client).await;
            shutdown_tx
                .send(ShutdownMode::Drain(Duration::from_secs(10)))
                .unwrap();
            tokio::time::sleep(Duration::from_millis(30)).await;
            client
                .send(TsMessage::Text(
                    r#"{"type":"response.create","id":"turn2"}"#.into(),
                ))
                .await
                .unwrap();
            let frame = tokio::time::timeout(Duration::from_secs(1), client.next())
                .await
                .expect("new turn attempt during Drain must close tunnel")
                .expect("frame")
                .expect("ok");
            assert!(
                matches!(frame, TsMessage::Close(Some(ref cf)) if u16::from(cf.code) == 1001),
                "expected Close(1001) when client starts new turn during Drain, got {frame:?}"
            );
            let seen = received.lock().unwrap().clone();
            assert!(
                !seen.iter().any(|s| s.contains("turn2")),
                "second turn must not be forwarded to upstream during Drain: {seen:?}"
            );
            relay_task.abort();
            upstream_task.abort();
        }

        // Case 6: `Stop` while turn is in flight closes immediately with Close(1001).
        {
            let (mut client, shutdown_tx, _, _, relay_task, upstream_task) =
                spawn_shutdown_relay(true).await;
            client
                .send(TsMessage::Text(r#"{"type":"response.create"}"#.into()))
                .await
                .unwrap();
            let _ = next_data_frame(&mut client).await;
            shutdown_tx.send(ShutdownMode::Stop).unwrap();
            let frame = tokio::time::timeout(Duration::from_secs(1), client.next())
                .await
                .expect("Stop must close in-flight tunnel immediately")
                .expect("frame")
                .expect("ok");
            assert!(
                matches!(frame, TsMessage::Close(Some(ref cf)) if u16::from(cf.code) == 1001),
                "expected Close(1001) on immediate Stop, got {frame:?}"
            );
            relay_task.abort();
            upstream_task.abort();
        }
    }

    #[test]
    fn ws_stream_error_sanitization_respects_from_gateway_origin() {
        let byok_quota_failed = r#"{"type":"response.failed","response":{"id":"resp_q1","status":"failed","error":{"type":"insufficient_quota","code":"insufficient_quota","message":"You exceeded your current quota, please check your plan and billing details."}}}"#.to_string();
        let byok_credit_error = r#"{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}"#.to_string();

        // Third-party BYOK (`from_gateway = false`): billing/quota messages pass through verbatim.
        let passed_failed =
            sanitize_ws_upstream_text_if_error_for_origin(byok_quota_failed.clone(), false);
        assert!(
            passed_failed.contains("You exceeded your current quota"),
            "{passed_failed}"
        );
        let passed_credit =
            sanitize_ws_upstream_text_if_error_for_origin(byok_credit_error.clone(), false);
        assert!(
            passed_credit.contains("Your credit balance is too low"),
            "{passed_credit}"
        );

        // LuchiKey gateway (`from_gateway = true`): bare upstream quota/credit errors stay sanitized.
        let blocked_failed = sanitize_ws_upstream_text_if_error_for_origin(byok_quota_failed, true);
        assert!(
            blocked_failed.contains("Upstream service temporarily unavailable"),
            "{blocked_failed}"
        );
        assert!(!blocked_failed.contains("exceeded your current quota"));

        let blocked_credit = sanitize_ws_upstream_text_if_error_for_origin(byok_credit_error, true);
        assert!(
            blocked_credit.contains("Upstream service temporarily unavailable"),
            "{blocked_credit}"
        );
        assert!(!blocked_credit.contains("credit balance is too low"));

        // Relay panel fingerprint on third-party BYOK (`from_gateway = false`) is still sanitized.
        let relay_leak = r#"{"type":"error","channel":"ch-3","error":{"type":"insufficient_quota","message":"one-api 余额不足 https://relay.example.com"}}"#.to_string();
        let blocked_leak = sanitize_ws_upstream_text_if_error_for_origin(relay_leak, false);
        assert!(blocked_leak.contains("Upstream service temporarily unavailable"));
        assert!(!blocked_leak.contains("one-api"));
        assert!(!blocked_leak.contains("ch-3"));
    }
}
