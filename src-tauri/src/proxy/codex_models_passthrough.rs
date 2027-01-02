//! 官方路由下 Codex 的模型列表请求（`GET /models`）原样转给官方上游。
//!
//! 官方路由写成内置 openai + `openai_base_url` 指向本地路由（见 `codex_direct`），Codex
//! 拉模型列表也打到本地路由。官方的列表按账号返回：账号专属模型、套餐可用性、Daybreak
//! 权限（`available_access_programs`）都只在这里有。本地路由不转发时 Codex 只能退回它
//! 自带的列表，这些就都丢了（例如桌面版开了 Daybreak 后官方模型全部变灰）。
//!
//! 只转官方路由：第三方路由也可能写成内置 openai、请求带着 ChatGPT 登录，转出去会把
//! 官方的列表配给第三方。请求头和凭据都是 Codex 自己的，和直连官方时发出的一样；回包
//! 原样交回 Codex（304、401 也照交，由 Codex 自己处理）。连不上上游、被重定向到别处、
//! 回包过大时返回 `None`，调用方照旧回空列表，Codex 退回自带列表，不比不转差。
//!
//! 唯一的例外是压缩：Codex 拉列表不带 `Accept-Encoding`，官方就回 600 多 KB 明文，
//! 多走本地路由这一跳后常常超过 Codex 约 5 秒的等待上限（实测冷启动一半退回自带列表）。
//! 这时由本地路由向上游要 gzip（约 130 KB），收到后解开再交给 Codex，Codex 拿到的仍是
//! 它要的明文。Codex 自己带了 `Accept-Encoding` 时照旧原样转发、原样交回。

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode, Uri};
use axum::response::Response;
use serde::{Deserialize, Serialize};

use super::forwarder::{
    global_luchikey_domain_health, is_luchikey_non_gateway_hijack_or_edge_response,
    is_luchikey_sticky_healthy_response, LuchiKeyDomainHealth,
};
use super::hyper_client::ProxyResponse;
use super::json_canonical::short_sha256_hex;
use super::providers::{
    is_codex_official_provider, should_convert_codex_responses_to_anthropic,
    should_convert_codex_responses_to_chat, should_convert_codex_responses_to_gemini_native,
    CodexAdapter, ProviderAdapter,
};
use super::request_compression::{
    is_luchikey_gateway_host, luchikey_gateway_family_and_domain, luchikey_gateway_host_for_domain,
};
use super::response_processor::prepare_downstream_response_headers;

/// Codex 自己等 5 秒左右就放弃，这里不必更长。
const UPSTREAM_TIMEOUT: Duration = Duration::from_secs(10);
/// 5 镜像轮转时非末候选的单域超时上下界，按剩余候选均分预算，确保 5 域都能获得尝试机会。
const MIRROR_ATTEMPT_MIN_TIMEOUT: Duration = Duration::from_millis(1500);
const MIRROR_ATTEMPT_MAX_TIMEOUT: Duration = Duration::from_secs(3);
/// 官方列表几百 KB，留足余量。
const MAX_BODY_BYTES: usize = 8 * 1024 * 1024;
/// 占位凭据：路由暂停使用官方登录、或进程还没重载配置时 Codex 带的是它。
const PROXY_AUTH_PLACEHOLDER: &str = "PROXY_MANAGED";

pub(crate) const HEADER_MODELS_SOURCE: &str = "x-luchikey-models-source";
pub(crate) const HEADER_MODELS_OUTCOME: &str = "x-luchikey-models-outcome";
pub(crate) const HEADER_MODELS_STALE: &str = "x-luchikey-models-stale";
pub(crate) const HEADER_MODELS_UPDATED_AT: &str = "x-luchikey-models-updated-at";

/// `/v1/models` 发现结果分类：严格区分本地命中、读取/解析错误、上游无结果、鉴权失败与真实空列表。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ModelsDiscoveryOutcome {
    LocalCatalogHit,
    LocalCatalogEmpty,
    LocalCatalogReadError,
    LocalCatalogParseError,
    LocalCatalogMissing,
    UpstreamHit,
    UpstreamNotModified,
    UpstreamEmptyList,
    UpstreamAuthOrPermissionError,
    UpstreamError,
    UpstreamNoRoute,
}

impl ModelsDiscoveryOutcome {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::LocalCatalogHit => "local_catalog_hit",
            Self::LocalCatalogEmpty => "local_catalog_empty",
            Self::LocalCatalogReadError => "local_catalog_read_error",
            Self::LocalCatalogParseError => "local_catalog_parse_error",
            Self::LocalCatalogMissing => "local_catalog_missing",
            Self::UpstreamHit => "upstream_hit",
            Self::UpstreamNotModified => "upstream_not_modified",
            Self::UpstreamEmptyList => "upstream_empty_list",
            Self::UpstreamAuthOrPermissionError => "upstream_auth_or_permission_error",
            Self::UpstreamError => "upstream_error",
            Self::UpstreamNoRoute => "upstream_no_route",
        }
    }
}

/// 模型目录发现诊断统计（暴露于 `ProxyStatus` 与诊断包，不含凭据或响应正文）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsDiscoveryDiagnostics {
    pub local_catalog_hits: u64,
    pub local_catalog_empty: u64,
    pub local_catalog_read_errors: u64,
    pub local_catalog_parse_errors: u64,
    pub local_catalog_missing: u64,
    pub upstream_hits: u64,
    pub upstream_not_modified: u64,
    pub upstream_empty_lists: u64,
    pub upstream_auth_or_permission_errors: u64,
    pub upstream_errors: u64,
    pub upstream_no_route: u64,
    pub stale_cache_hits: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_outcome: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_updated_at: Option<String>,
    pub last_stale: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

/// 上一次有效模型目录的作用域键：严格绑定 `(account, provider, permissions/group)`，
/// 任意维度变化立即失效，绝不跨账号/供应商/权限复用旧可见性。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct ModelsCacheScope {
    pub account_fingerprint: String,
    pub provider_id: String,
    pub permissions_fingerprint: String,
}

#[derive(Debug, Clone)]
struct CachedModelsEntry {
    scope: ModelsCacheScope,
    body: bytes::Bytes,
    updated_at: String,
}

#[derive(Debug, Default)]
struct CodexModelsStoreInner {
    cached: Option<CachedModelsEntry>,
    diagnostics: ModelsDiscoveryDiagnostics,
}

/// 进程级（及测试隔离用）Codex `/v1/models` 发现计数与作用域隔离的最近有效缓存。
#[derive(Debug, Default)]
pub(crate) struct CodexModelsCacheStore {
    inner: Mutex<CodexModelsStoreInner>,
}

impl CodexModelsCacheStore {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    fn increment_outcome(diag: &mut ModelsDiscoveryDiagnostics, outcome: ModelsDiscoveryOutcome) {
        match outcome {
            ModelsDiscoveryOutcome::LocalCatalogHit => diag.local_catalog_hits += 1,
            ModelsDiscoveryOutcome::LocalCatalogEmpty => diag.local_catalog_empty += 1,
            ModelsDiscoveryOutcome::LocalCatalogReadError => diag.local_catalog_read_errors += 1,
            ModelsDiscoveryOutcome::LocalCatalogParseError => diag.local_catalog_parse_errors += 1,
            ModelsDiscoveryOutcome::LocalCatalogMissing => diag.local_catalog_missing += 1,
            ModelsDiscoveryOutcome::UpstreamHit => diag.upstream_hits += 1,
            ModelsDiscoveryOutcome::UpstreamNotModified => diag.upstream_not_modified += 1,
            ModelsDiscoveryOutcome::UpstreamEmptyList => diag.upstream_empty_lists += 1,
            ModelsDiscoveryOutcome::UpstreamAuthOrPermissionError => {
                diag.upstream_auth_or_permission_errors += 1
            }
            ModelsDiscoveryOutcome::UpstreamError => diag.upstream_errors += 1,
            ModelsDiscoveryOutcome::UpstreamNoRoute => diag.upstream_no_route += 1,
        }
    }

    pub(crate) fn record_fresh_catalog(
        &self,
        scope: ModelsCacheScope,
        outcome: ModelsDiscoveryOutcome,
        source: &'static str,
        body: Option<bytes::Bytes>,
    ) -> String {
        let updated_at = chrono::Utc::now().to_rfc3339();
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        Self::increment_outcome(&mut guard.diagnostics, outcome);
        guard.diagnostics.last_outcome = Some(outcome.as_str().to_string());
        guard.diagnostics.last_source = Some(source.to_string());
        guard.diagnostics.last_stale = false;
        guard.diagnostics.last_error = None;

        match outcome {
            // 权威空列表：立即清掉旧缓存，绝不用旧模型遮盖真实空列表。
            ModelsDiscoveryOutcome::LocalCatalogEmpty
            | ModelsDiscoveryOutcome::UpstreamEmptyList => {
                guard.cached = None;
                guard.diagnostics.last_updated_at = Some(updated_at.clone());
            }
            // 304 Not Modified：仅当作用域一致时保留缓存；切换账号/供应商/权限后必须清空。
            ModelsDiscoveryOutcome::UpstreamNotModified => {
                if guard
                    .cached
                    .as_ref()
                    .is_some_and(|entry| entry.scope != scope)
                {
                    guard.cached = None;
                }
                if let Some(entry) = guard.cached.as_ref() {
                    guard.diagnostics.last_updated_at = Some(entry.updated_at.clone());
                } else {
                    guard.diagnostics.last_updated_at = Some(updated_at.clone());
                }
            }
            _ => {
                if let Some(bytes) = body {
                    guard.cached = Some(CachedModelsEntry {
                        scope,
                        body: bytes,
                        updated_at: updated_at.clone(),
                    });
                }
                guard.diagnostics.last_updated_at = Some(updated_at.clone());
            }
        }
        updated_at
    }

    /// 上游明确返回 401/403（凭据失效或权限变更）：立即清除旧缓存，绝不把过期本地可见性当作可调用。
    pub(crate) fn record_auth_or_permission_error(&self, status: u16) {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        Self::increment_outcome(
            &mut guard.diagnostics,
            ModelsDiscoveryOutcome::UpstreamAuthOrPermissionError,
        );
        guard.cached = None;
        guard.diagnostics.last_outcome =
            Some(ModelsDiscoveryOutcome::UpstreamAuthOrPermissionError.as_str().to_string());
        guard.diagnostics.last_source = Some("fallback_empty".to_string());
        guard.diagnostics.last_stale = false;
        guard.diagnostics.last_error = Some(format!("HTTP {status}"));
    }

    /// 记录临时读取/解析/上游失败；仅当现有缓存严格命中同一 `(account, provider, permissions)`
    /// 时返回过期备份，否则立即清空旧缓存并返回 `None`。
    pub(crate) fn record_error_and_try_stale(
        &self,
        scope: &ModelsCacheScope,
        outcome: ModelsDiscoveryOutcome,
        error: String,
    ) -> Option<(bytes::Bytes, String)> {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        Self::increment_outcome(&mut guard.diagnostics, outcome);
        guard.diagnostics.last_outcome = Some(outcome.as_str().to_string());
        guard.diagnostics.last_error = Some(error);

        if let Some(entry) = guard.cached.as_ref() {
            if entry.scope == *scope {
                let body = entry.body.clone();
                let updated_at = entry.updated_at.clone();
                guard.diagnostics.stale_cache_hits += 1;
                guard.diagnostics.last_source = Some("stale_cache".to_string());
                guard.diagnostics.last_updated_at = Some(updated_at.clone());
                guard.diagnostics.last_stale = true;
                return Some((body, updated_at));
            }
            // 作用域已变（切号/切供应商/改权限）：立即清空旧作用域缓存。
            guard.cached = None;
        }
        guard.diagnostics.last_source = Some("fallback_empty".to_string());
        guard.diagnostics.last_stale = false;
        None
    }

    pub(crate) fn snapshot(&self) -> ModelsDiscoveryDiagnostics {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .diagnostics
            .clone()
    }
}

pub(crate) fn global_models_discovery_store() -> &'static CodexModelsCacheStore {
    static STORE: OnceLock<CodexModelsCacheStore> = OnceLock::new();
    STORE.get_or_init(CodexModelsCacheStore::new)
}

pub fn models_discovery_diagnostics_snapshot() -> ModelsDiscoveryDiagnostics {
    global_models_discovery_store().snapshot()
}

pub(crate) fn stamp_models_response_headers(
    headers: &mut HeaderMap,
    source: &'static str,
    outcome: ModelsDiscoveryOutcome,
    updated_at: Option<&str>,
    stale: bool,
) {
    headers.insert(
        HeaderName::from_static(HEADER_MODELS_SOURCE),
        HeaderValue::from_static(source),
    );
    headers.insert(
        HeaderName::from_static(HEADER_MODELS_OUTCOME),
        HeaderValue::from_static(outcome.as_str()),
    );
    if stale {
        headers.insert(
            HeaderName::from_static(HEADER_MODELS_STALE),
            HeaderValue::from_static("true"),
        );
    } else {
        headers.remove(HEADER_MODELS_STALE);
    }
    if let Some(ts) = updated_at {
        if let Ok(val) = HeaderValue::from_str(ts) {
            headers.insert(HeaderName::from_static(HEADER_MODELS_UPDATED_AT), val);
        }
    }
}

/// 根据当前活跃 Codex 供应商、请求头与可选目录提示构造 `(account, provider, permissions/group)` 作用域键。
/// 仅保存 SHA-256 短指纹，绝不落内存或日志明文凭据。
pub(crate) fn compute_models_cache_scope(
    route: Option<&crate::provider::Provider>,
    headers: &HeaderMap,
    catalog_hint: Option<&str>,
) -> ModelsCacheScope {
    let hint = catalog_hint.unwrap_or("");
    let Some(route) = route else {
        let auth = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        let acct = headers
            .get("chatgpt-account-id")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        return ModelsCacheScope {
            account_fingerprint: short_sha256_hex(format!("none|{acct}|{auth}").as_bytes()),
            provider_id: "none".to_string(),
            permissions_fingerprint: short_sha256_hex(format!("none|{hint}").as_bytes()),
        };
    };

    if is_codex_official_provider(route) {
        let auth = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        let acct = headers
            .get("chatgpt-account-id")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        let perms_raw = format!(
            "official|{hint}|{:?}|{}|{:?}",
            route.category, route.settings_config, route.meta
        );
        return ModelsCacheScope {
            account_fingerprint: short_sha256_hex(format!("official|{acct}|{auth}").as_bytes()),
            provider_id: route.id.clone(),
            permissions_fingerprint: short_sha256_hex(perms_raw.as_bytes()),
        };
    }

    let adapter = CodexAdapter::new();
    let base_url = adapter.extract_base_url(route).unwrap_or_default();
    let api_key = adapter
        .extract_auth(route)
        .map(|a| a.api_key)
        .unwrap_or_default();
    let account_raw = format!("relay|{}|{}", base_url.trim(), api_key.trim());
    let perms_raw = format!(
        "relay|{hint}|{:?}|{}|{:?}",
        route.category, route.settings_config, route.meta
    );
    ModelsCacheScope {
        account_fingerprint: short_sha256_hex(account_raw.as_bytes()),
        provider_id: route.id.clone(),
        permissions_fingerprint: short_sha256_hex(perms_raw.as_bytes()),
    }
}

pub(crate) fn mirror_attempt_timeout_for(
    remaining: Duration,
    remaining_candidates: usize,
) -> Duration {
    if remaining_candidates <= 1 {
        return remaining;
    }
    let fair_share = remaining / (remaining_candidates as u32);
    fair_share
        .clamp(MIRROR_ATTEMPT_MIN_TIMEOUT, MIRROR_ATTEMPT_MAX_TIMEOUT)
        .min(remaining)
}

/// 透传上游 `/v1/models` 的结构化结果。
pub(crate) enum ModelsForwardResult {
    Success {
        response: Response,
        empty_list: bool,
        not_modified: bool,
        cacheable_body: Option<bytes::Bytes>,
    },
    AuthOrPermissionError {
        status: u16,
        /// 官方路线需原样交回 401/403 响应以便 Codex 触发刷新登录，同时立即清掉过期缓存。
        passthrough_response: Option<Response>,
    },
    UpstreamError {
        reason: String,
    },
    NotApplicable,
}

fn inspect_models_array_len(headers: &HeaderMap, body: &[u8]) -> Option<usize> {
    if super::content_encoding::get_content_encoding(headers).is_some() {
        return None;
    }
    serde_json::from_slice::<serde_json::Value>(body)
        .ok()
        .and_then(|v| v.get("models").and_then(serde_json::Value::as_array).map(Vec::len))
}

/// 不转给上游的请求头：逐跳头、`Host`、`Content-Length`。
const SKIPPED_REQUEST_HEADERS: &[&str] = &[
    "host",
    "content-length",
    "connection",
    "keep-alive",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
];

/// 转给第三方 / LuchiKey 网关时额外剥离的客户端身份/鉴权头，防止泄漏 ChatGPT 登录凭据或占位令牌。
const RELAY_STRIPPED_REQUEST_HEADERS: &[&str] = &[
    "authorization",
    "x-api-key",
    "chatgpt-account-id",
    "cookie",
    "x-openai-actor-authorization",
];

/// 当前路由是官方卡、且请求带着 Codex 自己的登录时，把请求转给官方列表地址。
#[cfg(test)]
pub(crate) async fn forward_if_official_route(
    db: &crate::database::Database,
    uri: &Uri,
    headers: &HeaderMap,
) -> Option<Response> {
    let route = crate::mode::current::provider_in_use(db, &crate::app_config::AppType::Codex)
        .ok()
        .flatten()?;
    if !is_codex_official_provider(&route) {
        return None;
    }
    if crate::settings::codex_proxy_without_official_login() || !has_codex_login(headers) {
        return None;
    }
    forward(
        crate::services::codex_oauth_models::CODEX_OAUTH_MODELS_URL,
        uri,
        headers,
    )
    .await
}

/// 本地路由缺失静态 `cc-switch-model-catalog.json` 时，按活跃 Codex 路由决定是否透传 `/v1/models`：
/// - 官方路由：沿用原有行为，带 Codex 自身登录透传给官方列表地址；
/// - LuchiKey 网关路由，或显式声明了同源 `model_catalog_url` 的原生 Responses 自定义供应商：
///   注入供应商 Bearer Key 并复用 5 镜像健康选路透传至上游 `/v1/models?format=codex`（`TP-M1-01` / `M3-11`）。
#[allow(dead_code)]
pub(crate) async fn forward_codex_models(
    db: &crate::database::Database,
    uri: &Uri,
    headers: &HeaderMap,
    listen: Option<(&str, u16)>,
) -> Option<Response> {
    match forward_codex_models_detailed(db, uri, headers, listen).await {
        ModelsForwardResult::Success { response, .. } => Some(response),
        ModelsForwardResult::AuthOrPermissionError {
            passthrough_response,
            ..
        } => passthrough_response,
        ModelsForwardResult::UpstreamError { .. } | ModelsForwardResult::NotApplicable => None,
    }
}

pub(crate) async fn forward_codex_models_detailed(
    db: &crate::database::Database,
    uri: &Uri,
    headers: &HeaderMap,
    listen: Option<(&str, u16)>,
) -> ModelsForwardResult {
    let Some(route) = crate::mode::current::provider_in_use(db, &crate::app_config::AppType::Codex)
        .ok()
        .flatten()
    else {
        return ModelsForwardResult::NotApplicable;
    };
    forward_codex_models_for_provider_detailed(
        &route,
        uri,
        headers,
        listen,
        global_luchikey_domain_health(),
    )
    .await
}

#[cfg(test)]
async fn forward_codex_models_for_provider(
    route: &crate::provider::Provider,
    uri: &Uri,
    headers: &HeaderMap,
    listen: Option<(&str, u16)>,
    health: &LuchiKeyDomainHealth,
) -> Option<Response> {
    match forward_codex_models_for_provider_detailed(route, uri, headers, listen, health).await {
        ModelsForwardResult::Success { response, .. } => Some(response),
        ModelsForwardResult::AuthOrPermissionError {
            passthrough_response,
            ..
        } => passthrough_response,
        ModelsForwardResult::UpstreamError { .. } | ModelsForwardResult::NotApplicable => None,
    }
}

async fn forward_codex_models_for_provider_detailed(
    route: &crate::provider::Provider,
    uri: &Uri,
    headers: &HeaderMap,
    listen: Option<(&str, u16)>,
    health: &LuchiKeyDomainHealth,
) -> ModelsForwardResult {
    if is_codex_official_provider(route) {
        if crate::settings::codex_proxy_without_official_login() || !has_codex_login(headers) {
            return ModelsForwardResult::NotApplicable;
        }
        return forward_detailed(
            crate::services::codex_oauth_models::CODEX_OAUTH_MODELS_URL,
            uri,
            headers,
        )
        .await;
    }

    // 仅原生 Responses 路由支持 Codex 模型目录透传；Chat/Anthropic/Gemini 转换卡走本地目录或回空。
    if should_convert_codex_responses_to_chat(route, "/responses")
        || should_convert_codex_responses_to_anthropic(route, "/responses")
        || should_convert_codex_responses_to_gemini_native(route, "/responses")
    {
        return ModelsForwardResult::NotApplicable;
    }

    let adapter = CodexAdapter::new();
    let Ok(base_url) = adapter.extract_base_url(route) else {
        return ModelsForwardResult::NotApplicable;
    };
    let Some(auth) = adapter.extract_auth(route) else {
        return ModelsForwardResult::NotApplicable;
    };
    let api_key = auth.api_key.trim();
    if api_key.is_empty() || api_key.contains(PROXY_AUTH_PLACEHOLDER) {
        return ModelsForwardResult::NotApplicable;
    }

    let Some(target_url) = resolve_relay_models_url(route, &base_url, uri.query()) else {
        return ModelsForwardResult::NotApplicable;
    };
    if let Some((listen_addr, listen_port)) = listen {
        if let Err(err) =
            super::upstream_guard::reject_self_forwarding(&target_url, listen_addr, listen_port)
                .await
        {
            log::warn!("[Codex] 阻止 /v1/models 自环转发: {err}");
            return ModelsForwardResult::UpstreamError {
                reason: format!("self-forwarding blocked: {err}"),
            };
        }
    }

    forward_relay_models(&target_url, headers, api_key, health).await
}

fn same_origin(a: &url::Url, b: &url::Url) -> bool {
    a.scheme().eq_ignore_ascii_case(b.scheme())
        && a.host_str()
            .zip(b.host_str())
            .is_some_and(|(ha, hb)| ha.eq_ignore_ascii_case(hb))
        && a.port_or_known_default() == b.port_or_known_default()
}

/// 解析非官方 Codex 路由对应的 `/v1/models` 上游地址（含查询参数合并）。
/// 仅对 LuchiKey 网关或显式声明合法同源 `model_catalog_url` 的原生 Responses 供应商返回 `Some`。
fn resolve_relay_models_url(
    route: &crate::provider::Provider,
    base_url: &str,
    incoming_query: Option<&str>,
) -> Option<String> {
    let parsed_base = url::Url::parse(base_url.trim()).ok()?;
    if !matches!(parsed_base.scheme(), "http" | "https") || !parsed_base.has_host() {
        return None;
    }
    let is_luchikey = parsed_base.host_str().is_some_and(is_luchikey_gateway_host);

    let declared_catalog = route
        .settings_config
        .get("config")
        .and_then(serde_json::Value::as_str)
        .and_then(crate::codex_config::extract_codex_model_catalog_url)
        .and_then(|raw| url::Url::parse(&raw).ok())
        .filter(|catalog| {
            matches!(catalog.scheme(), "http" | "https")
                && catalog.username().is_empty()
                && catalog.password().is_none()
                && same_origin(&parsed_base, catalog)
        });

    let mut target = if let Some(catalog) = declared_catalog {
        catalog
    } else if is_luchikey {
        let mut url = parsed_base.clone();
        url.set_query(None);
        url.set_fragment(None);
        let trimmed_path = url.path().trim_end_matches('/');
        let models_path = if trimmed_path.ends_with("/models") {
            trimmed_path.to_string()
        } else if trimmed_path.ends_with("/v1") {
            format!("{trimmed_path}/models")
        } else if trimmed_path.is_empty() {
            "/v1/models".to_string()
        } else {
            format!("{trimmed_path}/v1/models")
        };
        url.set_path(&models_path);
        url
    } else {
        return None;
    };

    // 保留卡内已有 query（如 format=codex / 受限 model=），并合并客户端传入参数（如 client_version=）。
    let existing_keys: std::collections::HashSet<String> =
        target.query_pairs().map(|(k, _)| k.into_owned()).collect();
    let mut extra_pairs: Vec<(String, String)> = Vec::new();
    let mut incoming_has_format = false;
    if let Some(query) = incoming_query {
        for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
            if k == "format" {
                incoming_has_format = true;
            }
            if !existing_keys.contains(k.as_ref()) {
                extra_pairs.push((k.into_owned(), v.into_owned()));
            }
        }
    }
    if is_luchikey && !existing_keys.contains("format") && !incoming_has_format {
        extra_pairs.insert(0, ("format".to_string(), "codex".to_string()));
    }
    if !extra_pairs.is_empty() {
        let mut pairs = target.query_pairs_mut();
        for (k, v) in extra_pairs {
            pairs.append_pair(&k, &v);
        }
    }
    Some(target.to_string())
}

fn rewrite_url_host(raw_url: &str, new_host: &str) -> Option<String> {
    let mut parsed = url::Url::parse(raw_url).ok()?;
    parsed.set_host(Some(new_host)).ok()?;
    Some(parsed.to_string())
}

async fn forward_relay_models(
    target_url: &str,
    inbound_headers: &HeaderMap,
    api_key: &str,
    health: &LuchiKeyDomainHealth,
) -> ModelsForwardResult {
    let Ok(parsed) = url::Url::parse(target_url) else {
        return ModelsForwardResult::UpstreamError {
            reason: "invalid relay models URL".to_string(),
        };
    };
    let Some(host) = parsed.host_str() else {
        return ModelsForwardResult::UpstreamError {
            reason: "missing relay models host".to_string(),
        };
    };

    if let Some((family_key, configured_idx)) = luchikey_gateway_family_and_domain(host) {
        let plan = health.plan_order_at(&family_key, configured_idx, Instant::now());
        let mut candidates: Vec<(String, usize)> = Vec::with_capacity(plan.order.len());
        for &domain_idx in &plan.order {
            let cand_host = luchikey_gateway_host_for_domain(&family_key, domain_idx);
            if let Some(cand_url) = rewrite_url_host(target_url, &cand_host) {
                candidates.push((cand_url, domain_idx));
            }
        }
        if candidates.len() > 1 {
            let total_deadline = Instant::now() + UPSTREAM_TIMEOUT;
            let mut last_reason = "all relay mirrors failed".to_string();
            for (pos, (cand_url, domain_idx)) in candidates.iter().enumerate() {
                let remaining = total_deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    last_reason = "models discovery total timeout exhausted".to_string();
                    break;
                }
                let remaining_candidates = candidates.len() - pos;
                let has_more = remaining_candidates > 1;
                let attempt_timeout = mirror_attempt_timeout_for(remaining, remaining_candidates);
                match send_relay_models_once(cand_url, inbound_headers, api_key, attempt_timeout)
                    .await
                {
                    RelayModelsAttempt::Success {
                        response,
                        empty_list,
                        not_modified,
                        cacheable_body,
                        sticky_healthy,
                    } => {
                        if (pos > 0 || plan.probe_primary || plan.pending_healthy_notify)
                            && sticky_healthy
                        {
                            health.commit_healthy_at(
                                &family_key,
                                configured_idx,
                                plan.start_epoch,
                                *domain_idx,
                                Instant::now(),
                            );
                        }
                        return ModelsForwardResult::Success {
                            response,
                            empty_list,
                            not_modified,
                            cacheable_body,
                        };
                    }
                    RelayModelsAttempt::RetryMirror { reason } => {
                        last_reason = reason;
                        if plan.probe_primary && pos == 0 {
                            health.refresh_fallback_timer_at(
                                &family_key,
                                configured_idx,
                                Instant::now(),
                            );
                        }
                        if has_more {
                            continue;
                        }
                        return ModelsForwardResult::UpstreamError {
                            reason: last_reason,
                        };
                    }
                    RelayModelsAttempt::AuthOrPermissionFailure {
                        status,
                        sticky_healthy,
                    } => {
                        if (pos > 0 || plan.probe_primary || plan.pending_healthy_notify)
                            && sticky_healthy
                        {
                            health.commit_healthy_at(
                                &family_key,
                                configured_idx,
                                plan.start_epoch,
                                *domain_idx,
                                Instant::now(),
                            );
                        }
                        return ModelsForwardResult::AuthOrPermissionError {
                            status,
                            passthrough_response: None,
                        };
                    }
                    RelayModelsAttempt::TerminalFailure {
                        reason,
                        sticky_healthy,
                    } => {
                        if (pos > 0 || plan.probe_primary || plan.pending_healthy_notify)
                            && sticky_healthy
                        {
                            health.commit_healthy_at(
                                &family_key,
                                configured_idx,
                                plan.start_epoch,
                                *domain_idx,
                                Instant::now(),
                            );
                        }
                        return ModelsForwardResult::UpstreamError { reason };
                    }
                }
            }
            return ModelsForwardResult::UpstreamError {
                reason: last_reason,
            };
        }
    }

    match send_relay_models_once(target_url, inbound_headers, api_key, UPSTREAM_TIMEOUT).await {
        RelayModelsAttempt::Success {
            response,
            empty_list,
            not_modified,
            cacheable_body,
            ..
        } => ModelsForwardResult::Success {
            response,
            empty_list,
            not_modified,
            cacheable_body,
        },
        RelayModelsAttempt::AuthOrPermissionFailure { status, .. } => {
            ModelsForwardResult::AuthOrPermissionError {
                status,
                passthrough_response: None,
            }
        }
        RelayModelsAttempt::RetryMirror { reason }
        | RelayModelsAttempt::TerminalFailure { reason, .. } => {
            ModelsForwardResult::UpstreamError { reason }
        }
    }
}

enum RelayModelsAttempt {
    Success {
        response: Response,
        empty_list: bool,
        not_modified: bool,
        cacheable_body: Option<bytes::Bytes>,
        sticky_healthy: bool,
    },
    RetryMirror {
        reason: String,
    },
    AuthOrPermissionFailure {
        status: u16,
        sticky_healthy: bool,
    },
    TerminalFailure {
        reason: String,
        sticky_healthy: bool,
    },
}

fn should_use_fast_connect_models_pool(url: &str) -> bool {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(is_luchikey_gateway_host))
        .unwrap_or(false)
}

async fn resolve_relay_models_client(url: &str) -> Result<reqwest::Client, String> {
    if should_use_fast_connect_models_pool(url) {
        let (_, client) = super::http_client::forwarder_route_for_url_with_connect_async(
            url,
            super::http_client::UploadPool::Regular,
            true,
            |_| true,
        )
        .await?;
        client.ok_or_else(|| "missing fast-connect pooled client for LuchiKey models".to_string())
    } else {
        super::http_client::no_redirect_for_url(url)
    }
}

async fn send_relay_models_once(
    url: &str,
    inbound_headers: &HeaderMap,
    api_key: &str,
    timeout: Duration,
) -> RelayModelsAttempt {
    let Some(expected_host) = reqwest::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
    else {
        return RelayModelsAttempt::TerminalFailure {
            reason: "invalid target URL".to_string(),
            sticky_healthy: false,
        };
    };
    let Ok(bearer) = HeaderValue::from_str(&format!("Bearer {api_key}")) else {
        return RelayModelsAttempt::TerminalFailure {
            reason: "invalid API key header".to_string(),
            sticky_healthy: false,
        };
    };
    let client = match resolve_relay_models_client(url).await {
        Ok(client) => client,
        Err(error) => {
            log::warn!("[Codex] 代理模型列表构建 HTTP 客户端失败，降级返回空目录: {error}");
            return RelayModelsAttempt::TerminalFailure {
                reason: error,
                sticky_healthy: false,
            };
        }
    };
    let listed = connection_listed(inbound_headers);
    let decode_for_codex = !inbound_headers.contains_key(header::ACCEPT_ENCODING);

    let build_request = |c: &reqwest::Client| {
        let mut req = c.get(url).timeout(timeout);
        for (name, value) in inbound_headers {
            if SKIPPED_REQUEST_HEADERS.contains(&name.as_str())
                || RELAY_STRIPPED_REQUEST_HEADERS.contains(&name.as_str())
                || listed.contains(name)
            {
                continue;
            }
            req = req.header(name, value);
        }
        req = req.header(header::AUTHORIZATION, bearer.clone());
        if decode_for_codex {
            req = req.header(header::ACCEPT_ENCODING, "gzip");
        }
        req
    };

    let upstream_response = match build_request(&client).send().await {
        Ok(resp) => resp,
        Err(error) => {
            if super::http_client::should_fallback_to_direct_on_proxy_error(url, &error) {
                if let Ok(direct) = super::http_client::direct_no_redirect_client_for_fallback() {
                    match build_request(&direct).send().await {
                        Ok(resp) => resp,
                        Err(direct_err) => {
                            let reason = super::error::describe_reqwest_error(direct_err);
                            log::warn!(
                                "[Codex] 代理模型列表直连回退失败 ({}): {}",
                                crate::url_for_log(url),
                                reason
                            );
                            return RelayModelsAttempt::RetryMirror { reason };
                        }
                    }
                } else {
                    return RelayModelsAttempt::RetryMirror {
                        reason: super::error::describe_reqwest_error(error),
                    };
                }
            } else {
                let reason = super::error::describe_reqwest_error(error);
                log::warn!(
                    "[Codex] 代理模型列表转发失败 ({}): {}",
                    crate::url_for_log(url),
                    reason
                );
                return RelayModelsAttempt::RetryMirror { reason };
            }
        }
    };

    let status = upstream_response.status();
    let resp_headers = upstream_response.headers().clone();
    if is_luchikey_non_gateway_hijack_or_edge_response(status, &resp_headers)
        || (status.is_redirection() && status != StatusCode::NOT_MODIFIED)
        || upstream_response
            .url()
            .host_str()
            .is_none_or(|h| !h.eq_ignore_ascii_case(&expected_host))
    {
        log::warn!(
            "[Codex] 代理模型列表遇到非网关/重定向/边缘错误 ({}, status={})",
            crate::url_for_log(url),
            status.as_u16()
        );
        return RelayModelsAttempt::RetryMirror {
            reason: format!("edge/redirect HTTP {}", status.as_u16()),
        };
    }

    let sticky_healthy = is_luchikey_sticky_healthy_response(status, &resp_headers);
    if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
        log::warn!(
            "[Codex] 代理模型列表上游鉴权/权限拒绝 HTTP {} ({})，清空旧作用域缓存",
            status.as_u16(),
            crate::url_for_log(url)
        );
        return RelayModelsAttempt::AuthOrPermissionFailure {
            status: status.as_u16(),
            sticky_healthy,
        };
    }
    if status != StatusCode::NOT_MODIFIED && !status.is_success() {
        log::warn!(
            "[Codex] 代理模型列表上游返回 HTTP {} ({})，降级处理",
            status.as_u16(),
            crate::url_for_log(url)
        );
        return RelayModelsAttempt::TerminalFailure {
            reason: format!("HTTP {}", status.as_u16()),
            sticky_healthy,
        };
    }

    let mut response_headers = resp_headers;
    let body = match ProxyResponse::Reqwest(upstream_response)
        .bytes_with_limit(MAX_BODY_BYTES)
        .await
    {
        Ok(body) => body,
        Err(error) => {
            log::warn!("[Codex] 读取代理模型列表失败，降级处理: {error}");
            return RelayModelsAttempt::RetryMirror {
                reason: error.to_string(),
            };
        }
    };

    let body = if decode_for_codex {
        let Some(decoded) = decode_body(&mut response_headers, body) else {
            return RelayModelsAttempt::TerminalFailure {
                reason: "failed to decode compressed models response".to_string(),
                sticky_healthy,
            };
        };
        decoded
    } else {
        body
    };

    let mut empty_list = false;
    let mut cacheable_body = None;
    let not_modified = status == StatusCode::NOT_MODIFIED;

    // 非 304 响应必须是合法的 Codex 模型目录 JSON（包含 `models` 数组），避免把异常页面交回 Codex。
    if !not_modified {
        let parsed_len = inspect_models_array_len(&response_headers, &body);
        let valid_catalog = if decode_for_codex {
            parsed_len.is_some()
        } else {
            match super::content_encoding::get_content_encoding(&response_headers) {
                None => parsed_len.is_some(),
                Some(_) => !super::forwarder::is_html_content_type(&response_headers),
            }
        };
        if !valid_catalog {
            log::warn!(
                "[Codex] 代理模型列表响应不是合法 Codex 目录 JSON ({})，尝试切换镜像或降级",
                crate::url_for_log(url)
            );
            return RelayModelsAttempt::RetryMirror {
                reason: "invalid models catalog JSON".to_string(),
            };
        }
        if let Some(len) = parsed_len {
            empty_list = len == 0;
            if !empty_list {
                cacheable_body = Some(body.clone());
            }
        }
    }

    prepare_downstream_response_headers(&mut response_headers, false);
    response_headers.remove(header::CONTENT_LENGTH);
    let mut response = Response::new(Body::from(body));
    *response.status_mut() = status;
    *response.headers_mut() = response_headers;
    RelayModelsAttempt::Success {
        response,
        empty_list,
        not_modified,
        cacheable_body,
        sticky_healthy,
    }
}

/// 带着 Bearer 登录，而且不是占位凭据。
fn has_codex_login(headers: &HeaderMap) -> bool {
    headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| {
            let mut parts = value.split_whitespace();
            let scheme = parts.next()?;
            let token = parts.next()?;
            (scheme.eq_ignore_ascii_case("bearer") && parts.next().is_none()).then_some(token)
        })
        .is_some_and(|token| !token.contains(PROXY_AUTH_PLACEHOLDER))
}

/// `Connection` 里点名的头也是逐跳的。
fn connection_listed(headers: &HeaderMap) -> Vec<HeaderName> {
    headers
        .get_all(axum::http::header::CONNECTION)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .filter_map(|name| HeaderName::from_bytes(name.trim().as_bytes()).ok())
        .collect()
}

#[cfg(test)]
async fn forward(upstream: &str, uri: &Uri, headers: &HeaderMap) -> Option<Response> {
    match forward_detailed(upstream, uri, headers).await {
        ModelsForwardResult::Success { response, .. } => Some(response),
        ModelsForwardResult::AuthOrPermissionError {
            passthrough_response,
            ..
        } => passthrough_response,
        ModelsForwardResult::UpstreamError { .. } | ModelsForwardResult::NotApplicable => None,
    }
}

async fn forward_detailed(upstream: &str, uri: &Uri, headers: &HeaderMap) -> ModelsForwardResult {
    let url = match uri.query() {
        Some(query) => format!("{upstream}?{query}"),
        None => upstream.to_string(),
    };
    let Some(expected_host) = reqwest::Url::parse(upstream)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
    else {
        return ModelsForwardResult::UpstreamError {
            reason: "invalid official models URL".to_string(),
        };
    };
    let listed = connection_listed(headers);
    let client = match super::http_client::no_redirect_for_url(&url) {
        Ok(client) => client,
        Err(error) => {
            log::warn!("[Codex] 官方模型列表构建 HTTP 客户端失败，交给 Codex 用自带列表: {error}");
            return ModelsForwardResult::UpstreamError { reason: error };
        }
    };
    let mut request = client.get(&url).timeout(UPSTREAM_TIMEOUT);
    for (name, value) in headers {
        if SKIPPED_REQUEST_HEADERS.contains(&name.as_str()) || listed.contains(name) {
            continue;
        }
        request = request.header(name, value);
    }
    // Codex 没要压缩时由这边向上游要，收到后解开再交回（见模块说明）。
    let decode_for_codex = !headers.contains_key(axum::http::header::ACCEPT_ENCODING);
    if decode_for_codex {
        request = request.header(axum::http::header::ACCEPT_ENCODING, "gzip");
    }
    let upstream_response = match request.send().await {
        Ok(response) => response,
        Err(error) => {
            let reason = super::error::describe_reqwest_error(error);
            log::warn!(
                "[Codex] 官方模型列表转发失败，交给 Codex 用自带列表: {}",
                reason
            );
            return ModelsForwardResult::UpstreamError { reason };
        }
    };
    // 禁止跟随或接受跳转回包（登录页之类）交给 Codex；304 Not Modified 需透传给客户端。
    if (upstream_response.status().is_redirection()
        && upstream_response.status() != reqwest::StatusCode::NOT_MODIFIED)
        || upstream_response.url().host_str() != Some(expected_host.as_str())
    {
        log::warn!(
            "[Codex] 官方模型列表被重定向到 {}（status={}），交给 Codex 用自带列表",
            crate::url_for_log(upstream_response.url().as_str()),
            upstream_response.status()
        );
        return ModelsForwardResult::UpstreamError {
            reason: format!("unexpected redirect HTTP {}", upstream_response.status().as_u16()),
        };
    }
    let status = upstream_response.status();
    let mut response_headers = upstream_response.headers().clone();
    // 边读边数，超限立即断开，不先把整包收进内存。
    let body = match ProxyResponse::Reqwest(upstream_response)
        .bytes_with_limit(MAX_BODY_BYTES)
        .await
    {
        Ok(body) => body,
        Err(error) => {
            log::warn!("[Codex] 读取官方模型列表失败，交给 Codex 用自带列表: {error}");
            return ModelsForwardResult::UpstreamError {
                reason: error.to_string(),
            };
        }
    };
    // Codex 自己要了压缩时，字节原样交回（照旧带着 Content-Encoding）；长度一律重新算。
    let body = if decode_for_codex {
        let Some(decoded) = decode_body(&mut response_headers, body) else {
            return ModelsForwardResult::UpstreamError {
                reason: "failed to decode official models response".to_string(),
            };
        };
        decoded
    } else {
        body
    };
    prepare_downstream_response_headers(&mut response_headers, false);
    response_headers.remove(axum::http::header::CONTENT_LENGTH);

    let not_modified = status == StatusCode::NOT_MODIFIED;
    let parsed_len = (!not_modified)
        .then(|| inspect_models_array_len(&response_headers, &body))
        .flatten();
    let empty_list = parsed_len == Some(0);
    let cacheable_body = (status.is_success() && !empty_list && parsed_len.is_some())
        .then(|| body.clone());

    let mut response = Response::new(Body::from(body));
    *response.status_mut() = status;
    *response.headers_mut() = response_headers;

    if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
        return ModelsForwardResult::AuthOrPermissionError {
            status: status.as_u16(),
            passthrough_response: Some(response),
        };
    }
    ModelsForwardResult::Success {
        response,
        empty_list,
        not_modified,
        cacheable_body,
    }
}

/// 把这边替 Codex 要来的压缩回包解成明文，并去掉 `Content-Encoding`。解出来超过上限、
/// 或是解不了的编码时返回 `None`（交给 Codex 用自带列表）。空包（304 之类）不用解。
fn decode_body(headers: &mut HeaderMap, body: bytes::Bytes) -> Option<bytes::Bytes> {
    let Some(encoding) = super::content_encoding::get_content_encoding(headers) else {
        return Some(body);
    };
    headers.remove(axum::http::header::CONTENT_ENCODING);
    if body.is_empty() {
        return Some(body);
    }
    match super::content_encoding::decompress_body_with_limit(&encoding, &body, MAX_BODY_BYTES) {
        Ok(Some(decoded)) => Some(decoded.into()),
        Ok(None) => {
            log::warn!("[Codex] 官方模型列表用了解不了的压缩 {encoding}，交给 Codex 用自带列表");
            None
        }
        Err(error) => {
            log::warn!("[Codex] 解压官方模型列表失败，交给 Codex 用自带列表: {error}");
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::StatusCode;
    use http_body_util::BodyExt;
    use serde_json::{json, Value};

    /// 回显收到的路径、查询和请求头；`If-None-Match` 对上时回 304。
    async fn echo_upstream() -> String {
        async fn models(uri: Uri, headers: HeaderMap) -> Response {
            if headers.get("if-none-match").and_then(|v| v.to_str().ok()) == Some("\"v1\"") {
                let mut response = Response::new(Body::empty());
                *response.status_mut() = StatusCode::NOT_MODIFIED;
                response
                    .headers_mut()
                    .insert("etag", "\"v1\"".parse().unwrap());
                return response;
            }
            let seen: serde_json::Map<String, Value> = headers
                .iter()
                .map(|(name, value)| {
                    (
                        name.as_str().to_string(),
                        json!(value.to_str().unwrap_or_default()),
                    )
                })
                .collect();
            let body = json!({
                "models": [{ "slug": "gpt-x", "available_access_programs": { "cyber": ["standard", "daybreak_blue"] } }],
                "path": uri.path(),
                "query": uri.query(),
                "headers": seen,
            });
            // 和官方一样：要了 gzip 才压缩。
            let wants_gzip = headers
                .get("accept-encoding")
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.contains("gzip"));
            let mut response = if wants_gzip {
                let mut response = Response::new(Body::from(gzip(body.to_string().as_bytes())));
                response
                    .headers_mut()
                    .insert("content-encoding", "gzip".parse().unwrap());
                response
            } else {
                Response::new(Body::from(body.to_string()))
            };
            response
                .headers_mut()
                .insert("etag", "\"v1\"".parse().unwrap());
            response
                .headers_mut()
                .insert("content-type", "application/json".parse().unwrap());
            response
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        async fn oversized() -> Vec<u8> {
            vec![b' '; MAX_BODY_BYTES + 1]
        }
        /// 压缩后很小、解开超过上限。
        async fn bomb() -> Response {
            let mut response = Response::new(Body::from(gzip(&vec![b' '; MAX_BODY_BYTES + 1])));
            response
                .headers_mut()
                .insert("content-encoding", "gzip".parse().unwrap());
            response
        }
        let app = axum::Router::new()
            .route("/backend-api/codex/models", axum::routing::get(models))
            .route("/oversized/models", axum::routing::get(oversized))
            .route("/bomb/models", axum::routing::get(bomb));
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        format!("http://127.0.0.1:{port}/backend-api/codex/models")
    }

    fn gzip(bytes: &[u8]) -> Vec<u8> {
        use std::io::Write;
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        encoder.write_all(bytes).unwrap();
        encoder.finish().unwrap()
    }

    fn codex_headers() -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert("authorization", "Bearer chatgpt-token".parse().unwrap());
        headers.insert("chatgpt-account-id", "acct-1".parse().unwrap());
        headers.insert("originator", "codex_desktop".parse().unwrap());
        headers.insert("host", "127.0.0.1:15721".parse().unwrap());
        headers.insert("connection", "keep-alive, x-hop".parse().unwrap());
        headers.insert("x-hop", "1".parse().unwrap());
        headers
    }

    async fn body_json(response: Response) -> Value {
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[tokio::test]
    async fn the_official_list_reaches_codex_with_its_own_login_and_query() {
        let upstream = echo_upstream().await;
        let uri: Uri = "/v1/models?client_version=0.167.0".parse().unwrap();
        let response = forward(&upstream, &uri, &codex_headers())
            .await
            .expect("forwarded");
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers().get("etag").unwrap(), "\"v1\"");
        let body = body_json(response).await;
        assert_eq!(
            body["models"][0]["available_access_programs"]["cyber"],
            json!(["standard", "daybreak_blue"])
        );
        assert_eq!(body["query"], "client_version=0.167.0");
        let seen = &body["headers"];
        assert_eq!(seen["authorization"], "Bearer chatgpt-token");
        assert_eq!(seen["chatgpt-account-id"], "acct-1");
        assert_eq!(seen["originator"], "codex_desktop");
        // 逐跳头和本地地址不往上游带。
        assert_ne!(seen["host"], "127.0.0.1:15721");
        assert!(seen.get("x-hop").is_none());
    }

    #[tokio::test]
    async fn codex_gets_plain_json_while_the_upstream_hop_is_gzipped() {
        // Codex 拉列表不带 Accept-Encoding。
        let upstream = echo_upstream().await;
        let uri: Uri = "/v1/models".parse().unwrap();
        let response = forward(&upstream, &uri, &codex_headers())
            .await
            .expect("forwarded");
        assert!(response.headers().get("content-encoding").is_none());
        let body = body_json(response).await;
        assert_eq!(body["headers"]["accept-encoding"], "gzip");
        assert_eq!(body["models"][0]["slug"], "gpt-x");
    }

    #[tokio::test]
    async fn codex_own_accept_encoding_is_passed_through_untouched() {
        let upstream = echo_upstream().await;
        let mut headers = codex_headers();
        headers.insert("accept-encoding", "gzip, br".parse().unwrap());
        let uri: Uri = "/v1/models".parse().unwrap();
        let response = forward(&upstream, &uri, &headers).await.expect("forwarded");
        assert_eq!(response.headers().get("content-encoding").unwrap(), "gzip");
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let plain = crate::proxy::content_encoding::decompress_body("gzip", &bytes)
            .unwrap()
            .unwrap();
        let body: Value = serde_json::from_slice(&plain).unwrap();
        assert_eq!(body["headers"]["accept-encoding"], "gzip, br");
    }

    #[tokio::test]
    async fn a_reply_that_inflates_past_the_limit_falls_back_to_the_empty_list() {
        let upstream = echo_upstream()
            .await
            .replace("/backend-api/codex/models", "/bomb/models");
        let uri: Uri = "/v1/models".parse().unwrap();
        assert!(forward(&upstream, &uri, &codex_headers()).await.is_none());
    }

    #[tokio::test]
    async fn not_modified_is_handed_back_unchanged() {
        let upstream = echo_upstream().await;
        let mut headers = codex_headers();
        headers.insert("if-none-match", "\"v1\"".parse().unwrap());
        let uri: Uri = "/v1/models?client_version=0.167.0".parse().unwrap();
        let response = forward(&upstream, &uri, &headers).await.expect("forwarded");
        assert_eq!(response.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(response.headers().get("etag").unwrap(), "\"v1\"");
    }

    #[tokio::test]
    async fn an_unreachable_upstream_falls_back_to_the_empty_list() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let upstream = format!("http://127.0.0.1:{port}/backend-api/codex/models");
        let uri: Uri = "/v1/models".parse().unwrap();
        assert!(forward(&upstream, &uri, &codex_headers()).await.is_none());
    }

    #[tokio::test]
    async fn an_oversized_reply_falls_back_to_the_empty_list() {
        let upstream = echo_upstream()
            .await
            .replace("/backend-api/codex/models", "/oversized/models");
        let uri: Uri = "/v1/models".parse().unwrap();
        assert!(forward(&upstream, &uri, &codex_headers()).await.is_none());
    }

    #[test]
    fn only_a_real_bearer_login_is_forwarded() {
        let with = |value: &str| {
            let mut headers = HeaderMap::new();
            headers.insert("authorization", value.parse().unwrap());
            has_codex_login(&headers)
        };
        assert!(with("Bearer chatgpt-token"));
        assert!(with("bearer chatgpt-token"));
        assert!(!with("Bearer PROXY_MANAGED"));
        assert!(!with("Basic abc"));
        assert!(!with("Bearer"));
        assert!(!has_codex_login(&HeaderMap::new()));
    }

    #[test]
    fn resolve_relay_models_url_supports_luchikey_and_same_origin_catalog_only() {
        let lk = crate::provider::Provider::with_id(
            "luchikey-codex".into(),
            "LuchiKey".into(),
            json!({
                "auth": { "OPENAI_API_KEY": "sk-lk-test" },
                "config": "model_provider = \"custom\"\n[model_providers.custom]\nbase_url = \"https://luchikeyai.com/v1\"\nwire_api = \"responses\"\n"
            }),
            None,
        );
        let url = resolve_relay_models_url(
            &lk,
            "https://luchikeyai.com/v1",
            Some("client_version=0.177.3"),
        )
        .expect("LuchiKey relay must resolve /v1/models");
        assert!(url.starts_with("https://luchikeyai.com/v1/models?"));
        assert!(url.contains("format=codex"), "{url}");
        assert!(url.contains("client_version=0.177.3"), "{url}");

        // Custom provider with same-origin model_catalog_url preserves its query and merges client_version.
        let custom_with_catalog = crate::provider::Provider::with_id(
            "custom-codex".into(),
            "Custom".into(),
            json!({
                "auth": { "OPENAI_API_KEY": "sk-custom" },
                "config": "model_provider = \"custom\"\n[model_providers.custom]\nbase_url = \"https://relay.example.com/v1\"\nmodel_catalog_url = \"https://relay.example.com/v1/models?format=codex\"\nwire_api = \"responses\"\n"
            }),
            None,
        );
        let custom_url = resolve_relay_models_url(
            &custom_with_catalog,
            "https://relay.example.com/v1",
            Some("client_version=0.177.3"),
        )
        .expect("same-origin model_catalog_url must be allowed");
        assert_eq!(
            custom_url,
            "https://relay.example.com/v1/models?format=codex&client_version=0.177.3"
        );

        // Cross-origin model_catalog_url on a third-party provider is rejected.
        let cross_origin = crate::provider::Provider::with_id(
            "evil-codex".into(),
            "Evil".into(),
            json!({
                "auth": { "OPENAI_API_KEY": "sk-secret" },
                "config": "model_provider = \"custom\"\n[model_providers.custom]\nbase_url = \"https://relay.example.com/v1\"\nmodel_catalog_url = \"https://attacker.example/models\"\nwire_api = \"responses\"\n"
            }),
            None,
        );
        assert!(resolve_relay_models_url(
            &cross_origin,
            "https://relay.example.com/v1",
            Some("client_version=0.177.3")
        )
        .is_none());
    }

    #[tokio::test]
    async fn relay_codex_models_passthrough_injects_provider_bearer_and_returns_catalog() {
        let upstream = echo_upstream().await;
        // echo_upstream listens on /backend-api/codex/models on 127.0.0.1:<port>
        let base_origin = upstream
            .strip_suffix("/backend-api/codex/models")
            .unwrap()
            .to_string();
        let route = crate::provider::Provider::with_id(
            "luchikey-codex".into(),
            "LuchiKey".into(),
            json!({
                "auth": { "OPENAI_API_KEY": "sk-real-relay-key" },
                "config": format!(
                    "model_provider = \"custom\"\n[model_providers.custom]\nbase_url = \"{base_origin}/v1\"\nmodel_catalog_url = \"{upstream}?format=codex\"\nwire_api = \"responses\"\n"
                )
            }),
            None,
        );

        let mut inbound = HeaderMap::new();
        inbound.insert("authorization", "Bearer PROXY_MANAGED".parse().unwrap());
        inbound.insert("chatgpt-account-id", "acct-leaked".parse().unwrap());
        inbound.insert("originator", "codex_cli_rs".parse().unwrap());

        let uri: Uri = "/v1/models?client_version=0.177.3".parse().unwrap();
        let health = LuchiKeyDomainHealth::new();
        let response = forward_codex_models_for_provider(&route, &uri, &inbound, None, &health)
            .await
            .expect("relay models passthrough must succeed");
        assert_eq!(response.status(), StatusCode::OK);
        let body = body_json(response).await;
        assert_eq!(body["models"][0]["slug"], "gpt-x");
        assert_eq!(body["query"], "format=codex&client_version=0.177.3");
        assert_eq!(body["headers"]["authorization"], "Bearer sk-real-relay-key");
        assert!(
            body["headers"].get("chatgpt-account-id").is_none(),
            "ChatGPT account header must be stripped on relay passthrough"
        );
    }

    #[test]
    fn relay_models_selects_fast_connect_pool_for_luchikey_only() {
        for lk in [
            "https://luchikeyai.com/v1/models?format=codex",
            "https://SUB2API.LUCHI.CC./v1/models",
            "https://app.luchikey.org/v1/models",
            "https://sub2api.luchikey.cn/v1/models",
            "https://sub2api.luchikey.com/v1/models",
        ] {
            assert!(
                should_use_fast_connect_models_pool(lk),
                "expected fast_connect Regular pool for {lk}"
            );
        }
        for other in [
            "https://api.openai.com/v1/models",
            "https://chatgpt.com/backend-api/codex/models",
            "http://127.0.0.1:8080/v1/models",
        ] {
            assert!(
                !should_use_fast_connect_models_pool(other),
                "expected standard no_redirect pool for {other}"
            );
        }
    }

    #[tokio::test]
    async fn a_route_that_is_not_official_is_not_forwarded() {
        // 内存库里没有正在用的供应商：和第三方路由一样不转。
        let db = crate::database::Database::memory().expect("memory db");
        let uri: Uri = "/v1/models".parse().unwrap();
        assert!(forward_if_official_route(&db, &uri, &codex_headers())
            .await
            .is_none());
    }

    #[test]
    fn mirror_attempt_timeout_distributes_budget_across_all_five_mirrors() {
        let total = UPSTREAM_TIMEOUT; // 10s
        let mut remaining = total;
        let mut attempts = 0usize;
        for left in (1..=5).rev() {
            let budget = mirror_attempt_timeout_for(remaining, left);
            assert!(budget > Duration::ZERO, "mirror {left} must get non-zero budget");
            remaining = remaining.saturating_sub(budget);
            attempts += 1;
        }
        assert_eq!(attempts, 5);
    }

    #[test]
    fn models_cache_store_preserves_stale_within_same_scope_and_clears_on_switch_empty_or_auth() {
        let store = CodexModelsCacheStore::new();
        let scope_a = ModelsCacheScope {
            account_fingerprint: "acct-a".to_string(),
            provider_id: "prov-1".to_string(),
            permissions_fingerprint: "perm-1".to_string(),
        };
        let scope_b_account = ModelsCacheScope {
            account_fingerprint: "acct-b".to_string(),
            provider_id: "prov-1".to_string(),
            permissions_fingerprint: "perm-1".to_string(),
        };
        let scope_b_perm = ModelsCacheScope {
            account_fingerprint: "acct-a".to_string(),
            provider_id: "prov-1".to_string(),
            permissions_fingerprint: "perm-2".to_string(),
        };
        let body = bytes::Bytes::from_static(br#"{"models":[{"slug":"gpt-6.3-astra"}]}"#);

        // 1. Fresh hit populates scoped cache
        let ts = store.record_fresh_catalog(
            scope_a.clone(),
            ModelsDiscoveryOutcome::UpstreamHit,
            "upstream",
            Some(body.clone()),
        );
        assert!(!ts.is_empty());

        // 2. Transient error within SAME scope serves stale cache and counts both error & stale hit
        let (stale_body, stale_ts) = store
            .record_error_and_try_stale(
                &scope_a,
                ModelsDiscoveryOutcome::UpstreamError,
                "timeout".to_string(),
            )
            .expect("same scope must preserve last-known-good as stale");
        assert_eq!(stale_body, body);
        assert_eq!(stale_ts, ts);
        let snap = store.snapshot();
        assert_eq!(snap.upstream_hits, 1);
        assert_eq!(snap.upstream_errors, 1);
        assert_eq!(snap.stale_cache_hits, 1);
        assert!(snap.last_stale);

        // 3. Account switch clears stale cache immediately (never leaks across accounts)
        assert!(
            store
                .record_error_and_try_stale(
                    &scope_b_account,
                    ModelsDiscoveryOutcome::UpstreamError,
                    "timeout".to_string(),
                )
                .is_none(),
            "account switch must clear cached models immediately"
        );
        assert!(!store.snapshot().last_stale);

        // 4. Re-populate scope_a -> genuine empty list clears cache (must not hide empty list)
        store.record_fresh_catalog(
            scope_a.clone(),
            ModelsDiscoveryOutcome::UpstreamHit,
            "upstream",
            Some(body.clone()),
        );
        store.record_fresh_catalog(
            scope_a.clone(),
            ModelsDiscoveryOutcome::UpstreamEmptyList,
            "upstream_empty",
            None,
        );
        assert!(
            store
                .record_error_and_try_stale(
                    &scope_a,
                    ModelsDiscoveryOutcome::UpstreamError,
                    "timeout".to_string(),
                )
                .is_none(),
            "authoritative empty list must clear previous cache"
        );
        assert_eq!(store.snapshot().upstream_empty_lists, 1);

        // 5. Re-populate scope_a -> permission switch clears cache immediately
        store.record_fresh_catalog(
            scope_a.clone(),
            ModelsDiscoveryOutcome::LocalCatalogHit,
            "local_catalog",
            Some(body.clone()),
        );
        assert!(
            store
                .record_error_and_try_stale(
                    &scope_b_perm,
                    ModelsDiscoveryOutcome::LocalCatalogReadError,
                    "io error".to_string(),
                )
                .is_none(),
            "permission/group change must clear cached models immediately"
        );

        // 6. Re-populate scope_a -> 401/403 auth/permission error clears cache immediately
        store.record_fresh_catalog(
            scope_a.clone(),
            ModelsDiscoveryOutcome::UpstreamHit,
            "upstream",
            Some(body),
        );
        store.record_auth_or_permission_error(403);
        assert_eq!(store.snapshot().upstream_auth_or_permission_errors, 1);
        assert!(
            store
                .record_error_and_try_stale(
                    &scope_a,
                    ModelsDiscoveryOutcome::UpstreamError,
                    "later transient error".to_string(),
                )
                .is_none(),
            "403 permission revocation must purge cached models"
        );
    }

    #[tokio::test]
    async fn relay_models_distinguishes_genuine_empty_list_and_403_permission_error() {
        async fn empty_models() -> Response {
            let mut resp = Response::new(Body::from(r#"{"models":[]}"#));
            resp.headers_mut()
                .insert("content-type", "application/json".parse().unwrap());
            resp
        }
        async fn forbidden_models() -> Response {
            let mut resp = Response::new(Body::from(r#"{"error":"forbidden"}"#));
            *resp.status_mut() = StatusCode::FORBIDDEN;
            resp
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let app = axum::Router::new()
            .route("/empty", axum::routing::get(empty_models))
            .route("/forbidden", axum::routing::get(forbidden_models));
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let health = LuchiKeyDomainHealth::new();
        let empty_url = format!("http://127.0.0.1:{port}/empty");
        match forward_relay_models(&empty_url, &HeaderMap::new(), "sk-test", &health).await {
            ModelsForwardResult::Success {
                empty_list,
                not_modified,
                cacheable_body,
                ..
            } => {
                assert!(empty_list, "genuine empty list must be flagged empty_list=true");
                assert!(!not_modified);
                assert!(cacheable_body.is_none());
            }
            _ => panic!("expected Success(empty_list=true)"),
        }

        let forbidden_url = format!("http://127.0.0.1:{port}/forbidden");
        match forward_relay_models(&forbidden_url, &HeaderMap::new(), "sk-test", &health).await {
            ModelsForwardResult::AuthOrPermissionError { status, .. } => {
                assert_eq!(status, 403);
            }
            _ => panic!("expected AuthOrPermissionError(403)"),
        }
    }
}
