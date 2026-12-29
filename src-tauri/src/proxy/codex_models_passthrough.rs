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

use std::time::{Duration, Instant};

use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode, Uri};
use axum::response::Response;

use super::forwarder::{
    global_luchikey_domain_health, is_luchikey_non_gateway_hijack_or_edge_response,
    is_luchikey_sticky_healthy_response, LuchiKeyDomainHealth,
};
use super::hyper_client::ProxyResponse;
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
/// 5 镜像轮转时非末候选的单域超时预算，确保整体不超 Codex 等待上限。
const MIRROR_ATTEMPT_TIMEOUT: Duration = Duration::from_secs(4);
/// 官方列表几百 KB，留足余量。
const MAX_BODY_BYTES: usize = 8 * 1024 * 1024;
/// 占位凭据：路由暂停使用官方登录、或进程还没重载配置时 Codex 带的是它。
const PROXY_AUTH_PLACEHOLDER: &str = "PROXY_MANAGED";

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
pub(crate) async fn forward_codex_models(
    db: &crate::database::Database,
    uri: &Uri,
    headers: &HeaderMap,
    listen: Option<(&str, u16)>,
) -> Option<Response> {
    let route = crate::mode::current::provider_in_use(db, &crate::app_config::AppType::Codex)
        .ok()
        .flatten()?;
    forward_codex_models_for_provider(
        &route,
        uri,
        headers,
        listen,
        global_luchikey_domain_health(),
    )
    .await
}

async fn forward_codex_models_for_provider(
    route: &crate::provider::Provider,
    uri: &Uri,
    headers: &HeaderMap,
    listen: Option<(&str, u16)>,
    health: &LuchiKeyDomainHealth,
) -> Option<Response> {
    if is_codex_official_provider(route) {
        if crate::settings::codex_proxy_without_official_login() || !has_codex_login(headers) {
            return None;
        }
        return forward(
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
        return None;
    }

    let adapter = CodexAdapter::new();
    let base_url = adapter.extract_base_url(route).ok()?;
    let auth = adapter.extract_auth(route)?;
    let api_key = auth.api_key.trim();
    if api_key.is_empty() || api_key.contains(PROXY_AUTH_PLACEHOLDER) {
        return None;
    }

    let target_url = resolve_relay_models_url(route, &base_url, uri.query())?;
    if let Some((listen_addr, listen_port)) = listen {
        if let Err(err) =
            super::upstream_guard::reject_self_forwarding(&target_url, listen_addr, listen_port)
                .await
        {
            log::warn!("[Codex] 阻止 /v1/models 自环转发: {err}");
            return None;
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
) -> Option<Response> {
    let parsed = url::Url::parse(target_url).ok()?;
    let host = parsed.host_str()?;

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
            for (pos, (cand_url, domain_idx)) in candidates.iter().enumerate() {
                let remaining = total_deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                let has_more = pos + 1 < candidates.len();
                let attempt_timeout = if has_more {
                    remaining.min(MIRROR_ATTEMPT_TIMEOUT)
                } else {
                    remaining
                };
                match send_relay_models_once(cand_url, inbound_headers, api_key, attempt_timeout)
                    .await
                {
                    RelayModelsAttempt::Success {
                        response,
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
                        return Some(response);
                    }
                    RelayModelsAttempt::RetryMirror => {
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
                        return None;
                    }
                    RelayModelsAttempt::TerminalFailure { sticky_healthy } => {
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
                        return None;
                    }
                }
            }
            return None;
        }
    }

    match send_relay_models_once(target_url, inbound_headers, api_key, UPSTREAM_TIMEOUT).await {
        RelayModelsAttempt::Success { response, .. } => Some(response),
        RelayModelsAttempt::RetryMirror | RelayModelsAttempt::TerminalFailure { .. } => None,
    }
}

enum RelayModelsAttempt {
    Success {
        response: Response,
        sticky_healthy: bool,
    },
    RetryMirror,
    TerminalFailure {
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
            sticky_healthy: false,
        };
    };
    let Ok(bearer) = HeaderValue::from_str(&format!("Bearer {api_key}")) else {
        return RelayModelsAttempt::TerminalFailure {
            sticky_healthy: false,
        };
    };
    let client = match resolve_relay_models_client(url).await {
        Ok(client) => client,
        Err(error) => {
            log::warn!("[Codex] 代理模型列表构建 HTTP 客户端失败，降级返回空目录: {error}");
            return RelayModelsAttempt::TerminalFailure {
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
                            log::warn!(
                                "[Codex] 代理模型列表直连回退失败 ({}): {}",
                                crate::url_for_log(url),
                                super::error::describe_reqwest_error(direct_err)
                            );
                            return RelayModelsAttempt::RetryMirror;
                        }
                    }
                } else {
                    return RelayModelsAttempt::RetryMirror;
                }
            } else {
                log::warn!(
                    "[Codex] 代理模型列表转发失败 ({}): {}",
                    crate::url_for_log(url),
                    super::error::describe_reqwest_error(error)
                );
                return RelayModelsAttempt::RetryMirror;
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
        return RelayModelsAttempt::RetryMirror;
    }

    let sticky_healthy = is_luchikey_sticky_healthy_response(status, &resp_headers);
    if status != StatusCode::NOT_MODIFIED && !status.is_success() {
        log::warn!(
            "[Codex] 代理模型列表上游返回 HTTP {} ({})，降级返回空目录",
            status.as_u16(),
            crate::url_for_log(url)
        );
        return RelayModelsAttempt::TerminalFailure { sticky_healthy };
    }

    let mut response_headers = resp_headers;
    let body = match ProxyResponse::Reqwest(upstream_response)
        .bytes_with_limit(MAX_BODY_BYTES)
        .await
    {
        Ok(body) => body,
        Err(error) => {
            log::warn!("[Codex] 读取代理模型列表失败，降级返回空目录: {error}");
            return RelayModelsAttempt::RetryMirror;
        }
    };

    let body = if decode_for_codex {
        let Some(decoded) = decode_body(&mut response_headers, body) else {
            return RelayModelsAttempt::TerminalFailure { sticky_healthy };
        };
        decoded
    } else {
        body
    };

    // 非 304 响应必须是合法的 Codex 模型目录 JSON（包含 `models` 数组），避免把异常页面交回 Codex。
    if status != StatusCode::NOT_MODIFIED {
        let valid_catalog = if decode_for_codex {
            serde_json::from_slice::<serde_json::Value>(&body)
                .ok()
                .is_some_and(|v| v.get("models").is_some_and(serde_json::Value::is_array))
        } else {
            // Codex 自己带了 Accept-Encoding：若未压缩则直接校验，否则按非 HTML 放行。
            match super::content_encoding::get_content_encoding(&response_headers) {
                None => serde_json::from_slice::<serde_json::Value>(&body)
                    .ok()
                    .is_some_and(|v| v.get("models").is_some_and(serde_json::Value::is_array)),
                Some(_) => !super::forwarder::is_html_content_type(&response_headers),
            }
        };
        if !valid_catalog {
            log::warn!(
                "[Codex] 代理模型列表响应不是合法 Codex 目录 JSON ({})，降级返回空目录",
                crate::url_for_log(url)
            );
            return RelayModelsAttempt::RetryMirror;
        }
    }

    prepare_downstream_response_headers(&mut response_headers, false);
    response_headers.remove(header::CONTENT_LENGTH);
    let mut response = Response::new(Body::from(body));
    *response.status_mut() = status;
    *response.headers_mut() = response_headers;
    RelayModelsAttempt::Success {
        response,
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

async fn forward(upstream: &str, uri: &Uri, headers: &HeaderMap) -> Option<Response> {
    let url = match uri.query() {
        Some(query) => format!("{upstream}?{query}"),
        None => upstream.to_string(),
    };
    let expected_host = reqwest::Url::parse(upstream).ok()?.host_str()?.to_string();
    let listed = connection_listed(headers);
    let client = match super::http_client::no_redirect_for_url(&url) {
        Ok(client) => client,
        Err(error) => {
            log::warn!("[Codex] 官方模型列表构建 HTTP 客户端失败，交给 Codex 用自带列表: {error}");
            return None;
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
            log::warn!(
                "[Codex] 官方模型列表转发失败，交给 Codex 用自带列表: {}",
                super::error::describe_reqwest_error(error)
            );
            return None;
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
        return None;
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
            return None;
        }
    };
    // Codex 自己要了压缩时，字节原样交回（照旧带着 Content-Encoding）；长度一律重新算。
    let body = if decode_for_codex {
        decode_body(&mut response_headers, body)?
    } else {
        body
    };
    prepare_downstream_response_headers(&mut response_headers, false);
    response_headers.remove(axum::http::header::CONTENT_LENGTH);
    let mut response = Response::new(Body::from(body));
    *response.status_mut() = status;
    *response.headers_mut() = response_headers;
    Some(response)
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
}
