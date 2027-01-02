//! Error summaries and log formatting for forwarded requests.

use super::*;

/// 从 ProxyError 中提取错误消息
pub(super) fn extract_error_message(error: &ProxyError) -> Option<String> {
    match error {
        ProxyError::UpstreamError { body, .. } => body.clone(),
        _ => Some(error.to_string()),
    }
}

pub(super) fn build_retryable_failure_log(
    provider_name: &str,
    attempted_providers: usize,
    total_providers: usize,
    error: &ProxyError,
) -> (&'static str, String) {
    let error_summary = summarize_proxy_error(error);

    if total_providers <= 1 {
        (
            log_fwd::SINGLE_PROVIDER_FAILED,
            format!("Provider {provider_name} 请求失败: {error_summary}"),
        )
    } else {
        (
            log_fwd::PROVIDER_FAILED_RETRY,
            format!(
                "Provider {provider_name} 失败，继续尝试下一个 ({attempted_providers}/{total_providers}): {error_summary}"
            ),
        )
    }
}

pub(super) fn build_terminal_failure_log(
    attempted_providers: usize,
    total_providers: usize,
    last_error: Option<&ProxyError>,
) -> Option<(&'static str, String)> {
    if total_providers <= 1 {
        return None;
    }

    let error_summary = last_error
        .map(summarize_proxy_error)
        .unwrap_or_else(|| "未知错误".to_string());

    Some((
        log_fwd::ALL_PROVIDERS_FAILED,
        format!(
            "已尝试 {attempted_providers}/{total_providers} 个 Provider，均失败。最后错误: {error_summary}"
        ),
    ))
}

pub(super) fn summarize_proxy_error(error: &ProxyError) -> String {
    match error {
        ProxyError::UpstreamError { status, body, .. } => {
            let body_summary = body
                .as_deref()
                .map(summarize_upstream_body)
                .filter(|summary| !summary.is_empty());

            match body_summary {
                Some(summary) => format!("上游 HTTP {status}: {summary}"),
                None => format!("上游 HTTP {status}"),
            }
        }
        ProxyError::Timeout(message) => {
            format!("请求超时: {}", summarize_text_for_log(message, 180))
        }
        ProxyError::ForwardFailed(message) => {
            format!("请求转发失败: {}", summarize_text_for_log(message, 180))
        }
        ProxyError::TransformError(message) => {
            format!("响应转换失败: {}", summarize_text_for_log(message, 180))
        }
        ProxyError::ConfigError(message) => {
            format!("配置错误: {}", summarize_text_for_log(message, 180))
        }
        ProxyError::AuthError(message) => {
            format!("认证失败: {}", summarize_text_for_log(message, 180))
        }
        _ => summarize_text_for_log(&error.to_string(), 180),
    }
}

pub(super) fn summarize_upstream_body(body: &str) -> String {
    if let Ok(json_body) = serde_json::from_str::<Value>(body) {
        if let Some(message) = extract_json_error_message(&json_body) {
            return summarize_text_for_log(&message, 180);
        }

        if let Ok(compact_json) = serde_json::to_string(&json_body) {
            return summarize_text_for_log(&compact_json, 180);
        }
    }

    summarize_text_for_log(body, 180)
}

pub(super) fn extract_json_error_message(body: &Value) -> Option<String> {
    let candidates = [
        body.pointer("/error/message"),
        body.pointer("/message"),
        body.pointer("/detail"),
        body.pointer("/error"),
    ];

    candidates
        .into_iter()
        .flatten()
        .find_map(|value| value.as_str().map(ToString::to_string))
}

#[cfg(test)]
pub(super) fn map_reqwest_send_error(error: reqwest::Error) -> ProxyError {
    map_reqwest_send_error_with_scope(error, &crate::proxy::error::ProxyErrorScope::System(None))
}

pub(super) fn map_reqwest_send_error_with_scope(
    error: reqwest::Error,
    scope: &crate::proxy::error::ProxyErrorScope,
) -> ProxyError {
    let is_timeout = error.is_timeout();
    let is_connect = error.is_connect();
    let kind = crate::proxy::error::classify_reqwest_error(&error);
    let detail = crate::proxy::error::describe_reqwest_error(error);
    let formatted =
        crate::proxy::error::format_classified_network_error_for_scope(kind, scope, &detail);
    if is_timeout {
        ProxyError::Timeout(format!("上游请求超时：{formatted}"))
    } else if is_connect {
        ProxyError::ForwardFailed(format!("上游连接失败：{formatted}"))
    } else {
        ProxyError::ForwardFailed(format!("上游请求发送失败：{formatted}"))
    }
}

fn format_scope_tail(detail: &str) -> String {
    let tail = crate::proxy::error::bound_error_text(detail, 140);
    if tail.is_empty() {
        String::new()
    } else {
        format!("（{tail}）")
    }
}

/// 代理路由构建 / 客户端初始化失败（例如单供应商或全局代理 URL 格式无效）。
pub(super) fn map_route_build_error(
    detail: &str,
    scope: &crate::proxy::error::ProxyErrorScope,
) -> ProxyError {
    use crate::proxy::error::ProxyErrorScope;
    let tail = format_scope_tail(detail);
    let msg = match scope {
        ProxyErrorScope::Provider(addr) => format!(
            "供应商专属代理（{addr}）配置无效或初始化失败，请检查代理协议与地址格式（如 http:// 或 socks5://），或在供应商编辑页修改/清空代理{tail}"
        ),
        ProxyErrorScope::Global(addr) => format!(
            "全局代理（{addr}）配置无效或初始化失败，请在「设置 → 代理」核对地址格式或关闭全局代理{tail}"
        ),
        ProxyErrorScope::System(Some(addr)) => format!(
            "系统代理（{addr}）客户端初始化失败，请检查系统代理配置后重试{tail}"
        ),
        ProxyErrorScope::System(None) | ProxyErrorScope::Direct => {
            format!("上游 HTTP 客户端初始化失败，请检查代理设置后重试{tail}")
        }
    };
    ProxyError::ForwardFailed(msg)
}

/// 流式请求等待上游响应头首包超时。
pub(super) fn map_first_byte_timeout_error(
    timeout: std::time::Duration,
    scope: &crate::proxy::error::ProxyErrorScope,
) -> ProxyError {
    let hint = crate::proxy::error::format_scoped_network_error_hint(
        crate::proxy::error::NetworkErrorKind::Timeout,
        scope,
    );
    ProxyError::Timeout(format!(
        "流式响应首包超时（{}s，上游未返回响应头）：{hint}",
        timeout.as_secs()
    ))
}

/// Hyper 路径外层响应头截止时间超时。
pub(super) fn map_hyper_deadline_timeout_error(
    timeout: std::time::Duration,
    scope: &crate::proxy::error::ProxyErrorScope,
) -> ProxyError {
    let formatted = crate::proxy::error::format_classified_network_error_for_scope(
        crate::proxy::error::NetworkErrorKind::Timeout,
        scope,
        &format!(
            "Upstream response header deadline elapsed ({}s)",
            timeout.as_secs()
        ),
    );
    ProxyError::Timeout(format!("上游响应头超时：{formatted}"))
}

fn format_proxy_auth_error(detail: &str, scope: &crate::proxy::error::ProxyErrorScope) -> String {
    use crate::proxy::error::ProxyErrorScope;
    let tail = format_scope_tail(detail);
    match scope {
        ProxyErrorScope::Provider(addr) => format!(
            "供应商专属代理（{addr}）需要身份验证（HTTP 407），请在供应商编辑页核对代理用户名与密码{tail}"
        ),
        ProxyErrorScope::Global(addr) => format!(
            "全局代理（{addr}）需要身份验证（HTTP 407），请在「设置 → 代理」核对代理用户名与密码{tail}"
        ),
        ProxyErrorScope::System(Some(addr)) => format!(
            "系统代理（{addr}）需要身份验证（HTTP 407），请核对系统代理凭据或关闭需认证的系统代理后重试{tail}"
        ),
        ProxyErrorScope::System(None) | ProxyErrorScope::Direct => format!(
            "上游代理需要身份验证（HTTP 407），请核对代理用户名与密码后重试{tail}"
        ),
    }
}

fn format_proxy_connect_rejected_error(
    detail: &str,
    scope: &crate::proxy::error::ProxyErrorScope,
) -> String {
    use crate::proxy::error::ProxyErrorScope;
    let tail = format_scope_tail(detail);
    match scope {
        ProxyErrorScope::Provider(addr) => format!(
            "经供应商专属代理（{addr}）建立 CONNECT 隧道失败，请确认代理支持 HTTPS 隧道且目标未被拦截，或在供应商编辑页更换/清空代理{tail}"
        ),
        ProxyErrorScope::Global(addr) => format!(
            "经全局代理（{addr}）建立 CONNECT 隧道失败，请确认代理支持 HTTPS 隧道，或在「设置 → 代理」更换节点/关闭全局代理{tail}"
        ),
        ProxyErrorScope::System(Some(addr)) => format!(
            "经系统代理（{addr}）建立 CONNECT 隧道失败，请检查系统代理节点是否支持 HTTPS 隧道或关闭系统代理后重试{tail}"
        ),
        ProxyErrorScope::System(None) | ProxyErrorScope::Direct => format!(
            "代理建立 CONNECT 隧道失败，请检查代理节点是否支持 HTTPS 隧道后重试{tail}"
        ),
    }
}

/// 将 `hyper_client` 返回的底层英文/原始错误按 `scope` 映射为一致中文根因 + 精准一步指引。
///
/// **调用约束**：调用方必须先对原始 `error` 判定 `hyper_client::is_upstream_connect_failure(&error)`
/// 以确定 `may_have_reached_upstream`，再调用本函数包装面向用户与日志的错误文本。
pub(super) fn map_hyper_send_error(
    error: ProxyError,
    scope: &crate::proxy::error::ProxyErrorScope,
) -> ProxyError {
    match error {
        ProxyError::AuthError(msg) => {
            let lower = msg.to_ascii_lowercase();
            if lower.contains("407") || lower.contains("proxy authentication") {
                ProxyError::AuthError(format_proxy_auth_error(&msg, scope))
            } else {
                ProxyError::AuthError(msg)
            }
        }
        ProxyError::Timeout(msg) => {
            let formatted = crate::proxy::error::format_classified_network_error_for_scope(
                crate::proxy::error::NetworkErrorKind::Timeout,
                scope,
                &msg,
            );
            ProxyError::Timeout(format!("上游请求超时：{formatted}"))
        }
        ProxyError::ForwardFailed(msg) => {
            let lower = msg.to_ascii_lowercase();
            if lower.starts_with("invalid proxy url")
                || lower.starts_with("proxy url missing host")
                || lower.starts_with("invalid proxy server name")
            {
                return map_route_build_error(&msg, scope);
            }
            if lower.starts_with("proxy connect rejected")
                || lower.starts_with("proxy closed connection before")
                || lower.starts_with("proxy connect response exceeded")
                || lower.starts_with("connect write failed")
                || lower.starts_with("connect flush failed")
            {
                return ProxyError::ForwardFailed(format_proxy_connect_rejected_error(&msg, scope));
            }
            let is_connect = crate::proxy::hyper_client::is_upstream_connect_failure(
                &ProxyError::ForwardFailed(msg.clone()),
            );
            let kind = crate::proxy::error::classify_error_message(&msg);
            let formatted =
                crate::proxy::error::format_classified_network_error_for_scope(kind, scope, &msg);
            if is_connect {
                ProxyError::ForwardFailed(format!("上游连接失败：{formatted}"))
            } else {
                ProxyError::ForwardFailed(format!("上游请求失败：{formatted}"))
            }
        }
        other => other,
    }
}

pub(super) fn summarize_text_for_log(text: &str, max_chars: usize) -> String {
    let normalized = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = normalized.trim();

    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }

    let truncated: String = trimmed.chars().take(max_chars).collect();
    let truncated = truncated.trim_end();
    format!("{truncated}...")
}

pub(super) fn log_prompt_cache_trace(
    app_type: &AppType,
    provider: &Provider,
    endpoint: &str,
    api_format: Option<&str>,
    body: &Value,
    session_client_provided: bool,
) {
    if !log::log_enabled!(log::Level::Debug) {
        return;
    }

    let prompt_cache_key = body
        .get("prompt_cache_key")
        .and_then(|value| value.as_str())
        .map(|key| format!("present(len={})", key.len()))
        .unwrap_or_else(|| "absent".to_string());
    let store = body
        .get("store")
        .map(value_for_log)
        .unwrap_or_else(|| "absent".to_string());
    let stream = body
        .get("stream")
        .map(value_for_log)
        .unwrap_or_else(|| "absent".to_string());
    let cache_controls = cache_control_summary(body);

    log::debug!(
        "[CacheTrace] app={}, provider={}, endpoint={}, api_format={}, session_client_provided={}, prompt_cache_key={}, store={}, stream={}, instructions_hash={}, system_hash={}, tools_hash={}, input_hash={}, messages_hash={}, include_hash={}, cache_controls={}, body_hash={}",
        app_type.as_str(),
        provider.id,
        // Gemini 的 endpoint 带 ?key=<API_KEY>；脱敏剥掉 query 再落盘。
        crate::redact_url_for_log(endpoint),
        api_format.unwrap_or("native"),
        session_client_provided,
        prompt_cache_key,
        store,
        stream,
        short_value_hash(body.get("instructions")),
        short_value_hash(body.get("system")),
        short_value_hash(body.get("tools")),
        short_value_hash(body.get("input")),
        short_value_hash(body.get("messages")),
        short_value_hash(body.get("include")),
        cache_controls,
        short_value_hash(Some(body)),
    );
}

pub(super) fn cache_control_summary(value: &Value) -> String {
    fn walk(value: &Value, count: &mut usize, ttls: &mut std::collections::BTreeSet<String>) {
        match value {
            Value::Object(object) => {
                if let Some(cache_control) = object.get("cache_control") {
                    *count += 1;
                    let ttl = cache_control
                        .get("ttl")
                        .and_then(Value::as_str)
                        .unwrap_or("default");
                    ttls.insert(ttl.to_string());
                }
                for child in object.values() {
                    walk(child, count, ttls);
                }
            }
            Value::Array(items) => {
                for child in items {
                    walk(child, count, ttls);
                }
            }
            _ => {}
        }
    }

    let mut count = 0;
    let mut ttls = std::collections::BTreeSet::new();
    walk(value, &mut count, &mut ttls);
    format!(
        "count={count},ttls={}",
        if ttls.is_empty() {
            "none".to_string()
        } else {
            ttls.into_iter().collect::<Vec<_>>().join("|")
        }
    )
}

pub(super) fn value_for_log(value: &Value) -> String {
    match value {
        Value::Bool(value) => value.to_string(),
        Value::Number(value) => value.to_string(),
        Value::String(value) => value.clone(),
        Value::Null => "null".to_string(),
        Value::Array(values) => format!("array(len={})", values.len()),
        Value::Object(values) => format!("object(len={})", values.len()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn map_reqwest_send_error_includes_chinese_root_cause_guidance_and_strips_url() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let target = format!("http://127.0.0.1:{port}/v1/responses?key=sk-secret-value");
        let err = crate::proxy::http_client::get_for_url(&target)
            .get(&target)
            .send()
            .await
            .expect_err("closed port must refuse connection");

        let mapped = map_reqwest_send_error(err);
        let msg = mapped.to_string();
        assert!(matches!(mapped, ProxyError::ForwardFailed(_)), "{msg}");
        assert!(msg.contains("连接被拒绝"), "{msg}");
        assert!(msg.contains("系统代理"), "{msg}");
        assert!(msg.contains("error sending request"), "{msg}");
        assert!(!msg.contains("sk-secret-value"), "{msg}");
    }

    #[tokio::test]
    async fn provider_scoped_reqwest_refused_points_to_provider_proxy_not_system_proxy() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let target = format!("http://127.0.0.1:{port}/v1/messages");
        let err = crate::proxy::http_client::get_for_url(&target)
            .get(&target)
            .send()
            .await
            .expect_err("closed port must refuse connection");

        let masked = crate::proxy::http_client::mask_url("http://user:secretpass@127.0.0.1:17890");
        let scope = crate::proxy::error::ProxyErrorScope::Provider(masked);
        let mapped = map_reqwest_send_error_with_scope(err, &scope);
        let msg = mapped.to_string();
        assert!(msg.contains("供应商专属代理"), "{msg}");
        assert!(msg.contains("127.0.0.1:17890"), "{msg}");
        assert!(msg.contains("供应商编辑页"), "{msg}");
        assert!(!msg.contains("系统代理"), "{msg}");
        assert!(!msg.contains("secretpass"), "{msg}");
    }

    #[test]
    fn hyper_send_error_maps_connect_407_rejected_and_timeout_with_scope_after_connect_check() {
        use crate::proxy::error::ProxyErrorScope;

        let provider_scope = ProxyErrorScope::Provider("http://***:***@127.0.0.1:7891".to_string());
        let global_scope = ProxyErrorScope::Global("http://127.0.0.1:7890".to_string());

        // 1. Proxy TCP connect refused -> connect failure preserved before mapping, mapped to Chinese provider hint.
        let raw_refused =
            ProxyError::ForwardFailed("Proxy TCP connect refused: connection refused".into());
        assert!(crate::proxy::hyper_client::is_upstream_connect_failure(
            &raw_refused
        ));
        let mapped_refused = map_hyper_send_error(raw_refused, &provider_scope);
        let msg = mapped_refused.to_string();
        assert!(msg.contains("上游连接失败"), "{msg}");
        assert!(msg.contains("供应商专属代理"), "{msg}");
        assert!(msg.contains("127.0.0.1:7891"), "{msg}");
        assert!(!msg.contains("系统代理"), "{msg}");

        // 2. Proxy TLS handshake failed -> connect failure preserved before mapping, mapped to TLS hint.
        let raw_tls = ProxyError::ForwardFailed(
            "Proxy TLS handshake failed: invalid peer certificate".into(),
        );
        assert!(crate::proxy::hyper_client::is_upstream_connect_failure(
            &raw_tls
        ));
        let mapped_tls = map_hyper_send_error(raw_tls, &global_scope);
        let msg_tls = mapped_tls.to_string();
        assert!(msg_tls.contains("全局代理"), "{msg_tls}");
        assert!(msg_tls.contains("TLS 安全握手失败"), "{msg_tls}");

        // 3. HTTP 407 proxy auth -> AuthError with scoped guidance.
        let raw_407 = ProxyError::AuthError(
            "Proxy authentication required (407): HTTP/1.1 407 Proxy Authentication Required"
                .into(),
        );
        let mapped_407 = map_hyper_send_error(raw_407, &provider_scope);
        assert!(matches!(mapped_407, ProxyError::AuthError(_)));
        let msg_407 = mapped_407.to_string();
        assert!(msg_407.contains("HTTP 407"), "{msg_407}");
        assert!(msg_407.contains("供应商专属代理"), "{msg_407}");
        assert!(msg_407.contains("供应商编辑页"), "{msg_407}");

        // 4. CONNECT rejected -> Chinese tunnel guidance.
        let raw_connect =
            ProxyError::ForwardFailed("Proxy CONNECT rejected: HTTP/1.1 403 Forbidden".into());
        let mapped_connect = map_hyper_send_error(raw_connect, &global_scope);
        let msg_connect = mapped_connect.to_string();
        assert!(msg_connect.contains("CONNECT 隧道失败"), "{msg_connect}");
        assert!(msg_connect.contains("全局代理"), "{msg_connect}");

        // 5. Outer hyper header deadline timeout -> Chinese timeout guidance.
        let deadline_err =
            map_hyper_deadline_timeout_error(std::time::Duration::from_secs(30), &provider_scope);
        assert!(matches!(deadline_err, ProxyError::Timeout(_)));
        let msg_deadline = deadline_err.to_string();
        assert!(msg_deadline.contains("上游响应头超时"), "{msg_deadline}");
        assert!(msg_deadline.contains("供应商专属代理"), "{msg_deadline}");

        // 6. Invalid route/client build error -> Chinese config guidance.
        let route_err = map_route_build_error(
            "Failed to build provider proxy HTTP client: invalid url",
            &provider_scope,
        );
        let msg_route = route_err.to_string();
        assert!(msg_route.contains("供应商专属代理"), "{msg_route}");
        assert!(msg_route.contains("配置无效或初始化失败"), "{msg_route}");
    }
}
