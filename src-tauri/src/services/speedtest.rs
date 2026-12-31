use futures::future::join_all;
use reqwest::Url;
use serde::Serialize;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::Semaphore;

use crate::error::AppError;

const DEFAULT_TIMEOUT_SECS: u64 = 8;
const MAX_TIMEOUT_SECS: u64 = 30;
const MIN_TIMEOUT_SECS: u64 = 2;
const MAX_CONCURRENT_ENDPOINTS: usize = 8;
const MAX_PROBE_DRAIN_BYTES: usize = 256 * 1024;

/// 端点测速结果
#[derive(Debug, Clone, Serialize)]
pub struct EndpointLatency {
    pub url: String,
    pub latency: Option<u128>,
    pub status: Option<u16>,
    pub error: Option<String>,
    /// 本机代理连接被拒后自动回退直连测速时为 `Some(true)`（向前兼容：正常时省略）。
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        rename = "bypassedDeadProxy"
    )]
    pub bypassed_dead_proxy: Option<bool>,
}

impl EndpointLatency {
    fn err(url: String, status: Option<u16>, error: String) -> Self {
        Self {
            url,
            latency: None,
            status,
            error: Some(error),
            bypassed_dead_proxy: None,
        }
    }
}

/// 网络测速相关业务
pub struct SpeedtestService;

impl SpeedtestService {
    /// 测试一组端点的响应延迟。`provider_proxy` 为表单里当前填写的供应商代理，
    /// 按 [`no_redirect_for_provider`](crate::proxy::http_client::no_redirect_for_provider) 的优先级生效。
    #[cfg(test)]
    pub async fn test_endpoints(
        urls: Vec<String>,
        timeout_secs: Option<u64>,
        provider_proxy: Option<&str>,
    ) -> Result<Vec<EndpointLatency>, AppError> {
        Self::test_endpoints_with_listener_and_proxy(urls, timeout_secs, None, provider_proxy).await
    }

    #[cfg(test)]
    pub async fn test_endpoints_with_listener(
        urls: Vec<String>,
        timeout_secs: Option<u64>,
        proxy_listener: Option<(String, u16)>,
    ) -> Result<Vec<EndpointLatency>, AppError> {
        Self::test_endpoints_with_listener_and_proxy(urls, timeout_secs, proxy_listener, None).await
    }

    pub async fn test_endpoints_with_listener_and_proxy(
        urls: Vec<String>,
        timeout_secs: Option<u64>,
        proxy_listener: Option<(String, u16)>,
        provider_proxy: Option<&str>,
    ) -> Result<Vec<EndpointLatency>, AppError> {
        if urls.is_empty() {
            return Ok(vec![]);
        }

        let mut results: Vec<Option<EndpointLatency>> = vec![None; urls.len()];
        let mut valid_targets = Vec::new();

        for (idx, raw_url) in urls.into_iter().enumerate() {
            let trimmed = raw_url.trim().to_string();

            if trimmed.is_empty() {
                results[idx] = Some(EndpointLatency::err(
                    raw_url,
                    None,
                    "URL 不能为空".to_string(),
                ));
                continue;
            }

            match Url::parse(&trimmed) {
                Ok(parsed_url) => {
                    if !matches!(parsed_url.scheme(), "http" | "https") {
                        results[idx] = Some(EndpointLatency::err(
                            trimmed,
                            None,
                            "仅支持 HTTP 或 HTTPS 端点".to_string(),
                        ));
                    } else {
                        valid_targets.push((idx, trimmed, parsed_url));
                    }
                }
                Err(err) => {
                    results[idx] = Some(EndpointLatency::err(
                        trimmed,
                        None,
                        format!("URL 无效: {err}"),
                    ));
                }
            }
        }

        if valid_targets.is_empty() {
            return Ok(results.into_iter().flatten().collect::<Vec<_>>());
        }

        let timeout = Self::sanitize_timeout(timeout_secs);
        let request_timeout = std::time::Duration::from_secs(timeout);
        let semaphore = Arc::new(Semaphore::new(MAX_CONCURRENT_ENDPOINTS));
        let listener_ref = Arc::new(proxy_listener);

        let provider_proxy_ref = provider_proxy.map(str::to_owned);
        let tasks = valid_targets.into_iter().map(|(idx, trimmed, parsed_url)| {
            let semaphore = Arc::clone(&semaphore);
            let listener_ref = Arc::clone(&listener_ref);
            let provider_proxy_owned = provider_proxy_ref.clone();
            async move {
                let _permit = match semaphore.acquire().await {
                    Ok(p) => p,
                    Err(_) => {
                        return (
                            idx,
                            EndpointLatency::err(trimmed, None, "测速并发信号量已关闭".to_string()),
                        )
                    }
                };

                if let Err(reason) = Self::validate_target_url(
                    &parsed_url,
                    (*listener_ref).as_ref().map(|(a, p)| (a.as_str(), *p)),
                )
                .await
                {
                    return (idx, EndpointLatency::err(trimmed, None, reason));
                }

                // 不跟随重定向，防止开放重定向或跳往内网/本地元数据服务；
                // 本机地址直连 > 全局代理 > 供应商代理 > 系统代理
                let client = match crate::proxy::http_client::no_redirect_for_provider(
                    &trimmed,
                    provider_proxy_owned.as_deref(),
                ) {
                    Ok(c) => c,
                    Err(e) => {
                        return (
                            idx,
                            EndpointLatency::err(
                                trimmed,
                                None,
                                format!("HTTP 客户端构建失败: {e}"),
                            ),
                        )
                    }
                };

                let explicit_provider_proxy = provider_proxy_owned
                    .as_deref()
                    .map(str::trim)
                    .is_some_and(|s| !s.is_empty());
                let latency = Self::probe_endpoint_with_dead_proxy_fallback(
                    &client,
                    trimmed,
                    parsed_url,
                    request_timeout,
                    if explicit_provider_proxy {
                        Some(false)
                    } else {
                        None
                    },
                )
                .await;

                (idx, latency)
            }
        });

        for (idx, latency) in join_all(tasks).await {
            results[idx] = Some(latency);
        }

        Ok(results.into_iter().flatten().collect::<Vec<_>>())
    }

    /// 探测单个端点；若本机代理端口未监听（`ConnectionRefused` 且当前生效代理指向 loopback），
    /// 自动降级直连重试并标记 `bypassed_dead_proxy = Some(true)`，同时保留全部本地化错误细节（`TP-M3-03`）。
    async fn probe_endpoint_with_dead_proxy_fallback(
        client: &reqwest::Client,
        trimmed: String,
        parsed_url: Url,
        request_timeout: std::time::Duration,
        force_dead_proxy_check: Option<bool>,
    ) -> EndpointLatency {
        match Self::probe_endpoint_once(client, &trimmed, &parsed_url, request_timeout).await {
            Ok(latency) => latency,
            Err(err) => {
                let should_fallback = force_dead_proxy_check.unwrap_or_else(|| {
                    crate::proxy::http_client::should_fallback_to_direct_on_proxy_error(
                        &trimmed, &err,
                    )
                });
                if should_fallback {
                    log::warn!(
                        "[Speedtest] 本地代理连接被拒，尝试直连回退测速: {}",
                        crate::url_for_log(&trimmed)
                    );
                    if let Ok(direct_client) =
                        crate::proxy::http_client::direct_no_redirect_client_for_fallback()
                    {
                        match Self::probe_endpoint_once(
                            &direct_client,
                            &trimmed,
                            &parsed_url,
                            request_timeout,
                        )
                        .await
                        {
                            Ok(mut direct_latency) => {
                                direct_latency.bypassed_dead_proxy = Some(true);
                                return direct_latency;
                            }
                            Err(direct_err) => {
                                let detail = Self::localized_error_text(&direct_err);
                                return EndpointLatency {
                                    url: trimmed,
                                    latency: None,
                                    status: direct_err.status().map(|s| s.as_u16()),
                                    error: Some(format!(
                                        "本地代理连接被拒，直连回退失败：{detail}"
                                    )),
                                    bypassed_dead_proxy: Some(true),
                                };
                            }
                        }
                    }
                }
                Self::latency_from_error(trimmed, err)
            }
        }
    }

    async fn probe_endpoint_once(
        client: &reqwest::Client,
        trimmed: &str,
        parsed_url: &Url,
        request_timeout: std::time::Duration,
    ) -> Result<EndpointLatency, reqwest::Error> {
        // 先发轻量 HEAD 热身（零响应体，不会因 >64 KiB HTML 截断破坏 HTTP/1.1 keep-alive）；
        // 失败则短路，若服务端不支持 HEAD（405/501）则在已热身的连接上安全回退 GET。
        let warmup_resp = client
            .head(parsed_url.clone())
            .timeout(request_timeout)
            .send()
            .await?;
        let status = warmup_resp.status();
        drop(warmup_resp);
        let use_get_fallback = matches!(
            status,
            reqwest::StatusCode::METHOD_NOT_ALLOWED | reqwest::StatusCode::NOT_IMPLEMENTED
        );
        if !use_get_fallback && status.as_u16() >= 500 {
            return Ok(Self::latency_from_server_status(
                trimmed.to_string(),
                status.as_u16(),
            ));
        }

        // 第二次请求在复用长连接上计时，对 >= 500 显式标异常。
        let start = Instant::now();
        let probe_req = if use_get_fallback {
            client.get(parsed_url.clone())
        } else {
            client.head(parsed_url.clone())
        };
        let mut resp = probe_req.timeout(request_timeout).send().await?;
        let elapsed = start.elapsed().as_millis();
        let status_code = resp.status().as_u16();
        if use_get_fallback {
            // 排空小体积回退响应体，保证底层 HTTP/1.1 keep-alive 连接可洁净归还池中
            let mut drained = 0usize;
            while let Ok(Some(chunk)) = resp.chunk().await {
                drained = drained.saturating_add(chunk.len());
                if drained >= MAX_PROBE_DRAIN_BYTES {
                    break;
                }
            }
        }
        if status_code >= 500 {
            Ok(Self::latency_from_server_status(
                trimmed.to_string(),
                status_code,
            ))
        } else {
            Ok(EndpointLatency {
                url: trimmed.to_string(),
                latency: Some(elapsed),
                status: Some(status_code),
                error: None,
                bypassed_dead_proxy: None,
            })
        }
    }

    fn server_error_message(status_code: u16) -> String {
        match status_code {
            500 => "服务端内部错误 (HTTP 500)".to_string(),
            502 => "上游网关错误 (HTTP 502)".to_string(),
            503 => "服务暂不可用 (HTTP 503)".to_string(),
            504 => "网关响应超时 (HTTP 504)".to_string(),
            code => format!("服务端异常 (HTTP {code})"),
        }
    }

    fn latency_from_server_status(url: String, status_code: u16) -> EndpointLatency {
        EndpointLatency::err(
            url,
            Some(status_code),
            Self::server_error_message(status_code),
        )
    }

    fn localized_error_text(err: &reqwest::Error) -> String {
        use crate::proxy::error::{classify_reqwest_error, NetworkErrorKind};

        match classify_reqwest_error(err) {
            NetworkErrorKind::Timeout => "请求超时".to_string(),
            NetworkErrorKind::Dns => "域名解析失败".to_string(),
            NetworkErrorKind::Tls => "TLS 握手或证书校验失败".to_string(),
            NetworkErrorKind::Refused => "连接被拒绝".to_string(),
            NetworkErrorKind::Blocked => "连接被本机防火墙或安全软件拦截".to_string(),
            NetworkErrorKind::Other => {
                if err.is_connect() {
                    "连接失败".to_string()
                } else if err.is_decode() || err.is_body() {
                    "读取响应失败".to_string()
                } else {
                    "网络请求失败".to_string()
                }
            }
        }
    }

    fn latency_from_error(url: String, err: reqwest::Error) -> EndpointLatency {
        let status = err.status().map(|s| s.as_u16());
        let error_message = Self::localized_error_text(&err);
        EndpointLatency::err(url, status, error_message)
    }

    fn is_disallowed_ip(ip: IpAddr) -> bool {
        fn is_disallowed_v4(v4: Ipv4Addr) -> bool {
            v4.is_link_local() || v4.is_unspecified()
        }
        fn is_disallowed_v6(v6: Ipv6Addr) -> bool {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_disallowed_v4(mapped);
            }
            let seg0 = v6.segments()[0];
            v6.is_unspecified() || (seg0 & 0xffc0) == 0xfe80
        }
        match ip {
            IpAddr::V4(v4) => is_disallowed_v4(v4),
            IpAddr::V6(v6) => is_disallowed_v6(v6),
        }
    }

    async fn validate_target_url(
        parsed_url: &Url,
        proxy_listener: Option<(&str, u16)>,
    ) -> Result<(), String> {
        if let Some((addr, port)) = proxy_listener {
            crate::proxy::upstream_guard::reject_self_forwarding(parsed_url.as_str(), addr, port)
                .await
                .map_err(|e| e.to_string())?;
        } else {
            let active_port = crate::proxy::http_client::get_proxy_port();
            if active_port > 0
                && crate::proxy::http_client::is_loopback_url(parsed_url.as_str())
                && parsed_url.port_or_known_default() == Some(active_port)
            {
                return Err("测速目标不能指向本地代理端口".to_string());
            }
        }

        match parsed_url.host() {
            Some(url::Host::Ipv4(ip)) if Self::is_disallowed_ip(IpAddr::V4(ip)) => {
                Err("禁止对链路本地或未指定地址测速".to_string())
            }
            Some(url::Host::Ipv6(ip)) if Self::is_disallowed_ip(IpAddr::V6(ip)) => {
                Err("禁止对链路本地或未指定地址测速".to_string())
            }
            Some(url::Host::Domain(host)) => {
                let port = parsed_url.port_or_known_default().unwrap_or(80);
                if let Ok(mut addrs) = tokio::net::lookup_host((host, port)).await {
                    if addrs.any(|addr| Self::is_disallowed_ip(addr.ip())) {
                        return Err("测速域名解析到链路本地或未指定地址".to_string());
                    }
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }

    fn sanitize_timeout(timeout_secs: Option<u64>) -> u64 {
        let secs = timeout_secs.unwrap_or(DEFAULT_TIMEOUT_SECS);
        secs.clamp(MIN_TIMEOUT_SECS, MAX_TIMEOUT_SECS)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_timeout_clamps_values() {
        assert_eq!(
            SpeedtestService::sanitize_timeout(Some(1)),
            MIN_TIMEOUT_SECS
        );
        assert_eq!(
            SpeedtestService::sanitize_timeout(Some(999)),
            MAX_TIMEOUT_SECS
        );
        assert_eq!(
            SpeedtestService::sanitize_timeout(Some(10)),
            10.clamp(MIN_TIMEOUT_SECS, MAX_TIMEOUT_SECS)
        );
        assert_eq!(
            SpeedtestService::sanitize_timeout(None),
            DEFAULT_TIMEOUT_SECS
        );
    }

    #[test]
    fn test_endpoints_handles_empty_list() {
        let result = tauri::async_runtime::block_on(SpeedtestService::test_endpoints(
            Vec::new(),
            Some(5),
            None,
        ))
        .expect("empty list should succeed");
        assert!(result.is_empty());
    }

    #[test]
    fn test_endpoints_reports_invalid_url() {
        let result = tauri::async_runtime::block_on(SpeedtestService::test_endpoints(
            vec!["not a url".into(), "".into()],
            None,
            None,
        ))
        .expect("invalid inputs should still succeed");

        assert_eq!(result.len(), 2);
        assert!(
            result[0]
                .error
                .as_deref()
                .unwrap_or_default()
                .starts_with("URL 无效"),
            "invalid url should yield parse error"
        );
        assert_eq!(
            result[1].error.as_deref(),
            Some("URL 不能为空"),
            "empty url should report validation error"
        );
    }

    #[tokio::test]
    async fn test_endpoints_blocks_link_local_metadata_and_self_proxy() {
        let result = SpeedtestService::test_endpoints_with_listener(
            vec![
                "http://169.254.169.254/latest/meta-data/".into(),
                "http://127.0.0.1:25721/v1".into(),
                "file:///etc/passwd".into(),
            ],
            Some(2),
            Some(("127.0.0.1".into(), 25721)),
        )
        .await
        .expect("should return per-item errors");

        assert_eq!(result.len(), 3);
        assert!(result[0].error.is_some());
        assert!(result[1]
            .error
            .as_deref()
            .unwrap_or("")
            .contains("own proxy"));
        assert!(result[2].error.is_some());
    }

    #[tokio::test]
    async fn test_endpoints_short_circuits_after_warmup_failure() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&hits);
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                hits_clone.fetch_add(1, Ordering::SeqCst);
                drop(socket);
            }
        });

        let result = SpeedtestService::test_endpoints(
            vec![format!("http://127.0.0.1:{port}")],
            Some(2),
            None,
        )
        .await
        .unwrap();
        assert_eq!(result.len(), 1);
        assert!(result[0].error.is_some());
        assert_eq!(
            hits.load(Ordering::SeqCst),
            1,
            "warmup failure must skip second request"
        );
    }

    async fn spawn_speedtest_mock(
        head_status: u16,
        get_status: u16,
        get_body_len: usize,
    ) -> (
        String,
        Arc<std::sync::atomic::AtomicUsize>,
        Arc<std::sync::Mutex<Vec<String>>>,
        tokio::task::JoinHandle<()>,
    ) {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let accepts = Arc::new(AtomicUsize::new(0));
        let methods = Arc::new(std::sync::Mutex::new(Vec::new()));
        let accepts_srv = Arc::clone(&accepts);
        let methods_srv = Arc::clone(&methods);

        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                accepts_srv.fetch_add(1, Ordering::SeqCst);
                let methods_conn = Arc::clone(&methods_srv);
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 4096];
                    loop {
                        let header_end = loop {
                            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                                break pos + 4;
                            }
                            let Ok(n) = socket.read(&mut tmp).await else {
                                return;
                            };
                            if n == 0 {
                                return;
                            }
                            buf.extend_from_slice(&tmp[..n]);
                        };
                        let head_str = String::from_utf8_lossy(&buf[..header_end]).into_owned();
                        buf.drain(..header_end);
                        let method = head_str
                            .lines()
                            .next()
                            .and_then(|line| line.split_whitespace().next())
                            .unwrap_or("")
                            .to_string();
                        methods_conn.lock().unwrap().push(method.clone());

                        let (status, send_body) = if method == "HEAD" {
                            (head_status, false)
                        } else {
                            (get_status, true)
                        };
                        let reason = reqwest::StatusCode::from_u16(status)
                            .ok()
                            .and_then(|s| s.canonical_reason())
                            .unwrap_or("Status");
                        let header = format!(
                            "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html\r\nContent-Length: {get_body_len}\r\nConnection: keep-alive\r\n\r\n"
                        );
                        if socket.write_all(header.as_bytes()).await.is_err() {
                            return;
                        }
                        if send_body && get_body_len > 0 {
                            let body = vec![b'x'; get_body_len];
                            if socket.write_all(&body).await.is_err() {
                                return;
                            }
                        }
                    }
                });
            }
        });

        (format!("http://{addr}/"), accepts, methods, handle)
    }

    #[tokio::test]
    async fn test_endpoints_head_reuses_keep_alive_even_when_get_body_exceeds_64kib() {
        use std::sync::atomic::Ordering;

        let (url, accepts, methods, srv) = spawn_speedtest_mock(200, 200, 128 * 1024).await;
        let result = SpeedtestService::test_endpoints(vec![url], Some(5), None)
            .await
            .unwrap();
        srv.abort();

        assert_eq!(result.len(), 1);
        assert!(result[0].latency.is_some());
        assert_eq!(result[0].status, Some(200));
        assert_eq!(result[0].error, None);
        assert_eq!(
            accepts.load(Ordering::SeqCst),
            1,
            "HEAD warmup + timed HEAD must reuse 1 HTTP/1.1 keep-alive connection"
        );
        assert_eq!(
            *methods.lock().unwrap(),
            vec!["HEAD".to_string(), "HEAD".to_string()]
        );
    }

    #[tokio::test]
    async fn test_endpoints_falls_back_to_get_on_head_405_and_reuses_keep_alive() {
        use std::sync::atomic::Ordering;

        let (url, accepts, methods, srv) = spawn_speedtest_mock(405, 200, 256).await;
        let result = SpeedtestService::test_endpoints(vec![url], Some(5), None)
            .await
            .unwrap();
        srv.abort();

        assert_eq!(result.len(), 1);
        assert!(result[0].latency.is_some());
        assert_eq!(result[0].status, Some(200));
        assert_eq!(result[0].error, None);
        assert_eq!(
            accepts.load(Ordering::SeqCst),
            1,
            "HEAD 405 warmup + GET fallback must reuse 1 HTTP/1.1 keep-alive connection"
        );
        assert_eq!(
            *methods.lock().unwrap(),
            vec!["HEAD".to_string(), "GET".to_string()]
        );
    }

    #[tokio::test]
    async fn test_endpoints_marks_5xx_as_unhealthy_with_localized_error() {
        for (head_status, get_status, expected_code) in [
            (500u16, 500u16, 500u16),
            (502, 502, 502),
            (503, 503, 503),
            (504, 504, 504),
            (405, 502, 502),
        ] {
            let (url, _accepts, _methods, srv) =
                spawn_speedtest_mock(head_status, get_status, 64).await;
            let result = SpeedtestService::test_endpoints(vec![url], Some(5), None)
                .await
                .unwrap();
            srv.abort();

            assert_eq!(result.len(), 1);
            assert_eq!(
                result[0].latency, None,
                "HTTP {expected_code} must NOT report healthy latency"
            );
            assert_eq!(result[0].status, Some(expected_code));
            let err = result[0].error.as_deref().unwrap_or("");
            assert!(
                err.contains(&format!("HTTP {expected_code}")),
                "expected localized HTTP {expected_code} error, got: {err}"
            );
        }
    }

    #[tokio::test]
    async fn test_endpoints_localizes_non_timeout_non_connect_reqwest_errors() {
        use tokio::io::AsyncWriteExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                // 返回非法 HTTP 字节以触发非超时、非连接阶段的 reqwest 解析错误
                let _ = socket.write_all(b"NOT_A_VALID_HTTP_RESPONSE\r\n\r\n").await;
                let _ = socket.shutdown().await;
            }
        });

        let result = SpeedtestService::test_endpoints(
            vec![format!("http://{addr}/?key=secret-token")],
            Some(5),
            None,
        )
        .await
        .unwrap();
        srv.abort();

        assert_eq!(result.len(), 1);
        assert_eq!(result[0].latency, None);
        let err = result[0].error.as_deref().unwrap_or("");
        assert!(!err.is_empty());
        assert!(
            !err.contains("error sending request")
                && !err.contains("invalid HTTP")
                && !err.contains("secret-token"),
            "must localize reqwest error without leaking raw English or URL: {err}"
        );
        assert!(
            err.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)),
            "expected localized Chinese error message, got: {err}"
        );
    }

    #[tokio::test]
    async fn test_speedtest_dead_local_proxy_falls_back_to_direct_and_preserves_localized_errors() {
        let (target_url, _accepts, _methods, srv) = spawn_speedtest_mock(200, 200, 64).await;
        let dead_proxy = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_proxy_addr = dead_proxy.local_addr().unwrap();
        drop(dead_proxy);

        let proxied_client = reqwest::Client::builder()
            .use_rustls_tls()
            .proxy(reqwest::Proxy::all(format!("http://{dead_proxy_addr}")).unwrap())
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();

        let parsed = Url::parse(&target_url).unwrap();
        let res = SpeedtestService::probe_endpoint_with_dead_proxy_fallback(
            &proxied_client,
            target_url.clone(),
            parsed,
            std::time::Duration::from_secs(3),
            Some(true),
        )
        .await;
        srv.abort();

        assert!(
            res.latency.is_some(),
            "direct fallback must succeed: {res:?}"
        );
        assert_eq!(res.status, Some(200));
        assert_eq!(res.error, None);
        assert_eq!(res.bypassed_dead_proxy, Some(true));

        // When direct fallback ALSO fails (target port closed), localized Chinese error is preserved.
        let closed_target = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_addr = closed_target.local_addr().unwrap();
        drop(closed_target);
        let closed_url = format!("http://{closed_addr}/");
        let closed_parsed = Url::parse(&closed_url).unwrap();
        let failed = SpeedtestService::probe_endpoint_with_dead_proxy_fallback(
            &proxied_client,
            closed_url,
            closed_parsed,
            std::time::Duration::from_secs(3),
            Some(true),
        )
        .await;
        assert_eq!(failed.latency, None);
        assert_eq!(failed.bypassed_dead_proxy, Some(true));
        let err = failed.error.as_deref().unwrap_or("");
        assert!(
            err.contains("本地代理连接被拒") && err.contains("连接被拒绝"),
            "expected localized dead-proxy + direct failure detail, got: {err}"
        );
    }

    #[test]
    fn test_endpoints_uses_provider_proxy() {
        // 供应商代理无效时，远端地址应报代理错误（说明确实用了供应商代理），
        // 本机地址不受影响、仍然直连。
        let result = tauri::async_runtime::block_on(SpeedtestService::test_endpoints(
            vec![
                "https://api.example.com".into(),
                "http://127.0.0.1:9".into(),
            ],
            Some(2),
            Some("ftp://127.0.0.1:1"),
        ))
        .expect("speedtest should succeed");

        assert_eq!(result.len(), 2);
        assert!(
            result[0]
                .error
                .as_deref()
                .unwrap_or_default()
                .contains("Invalid proxy scheme"),
            "remote endpoint should go through the provider proxy: {:?}",
            result[0].error
        );
        assert!(
            !result[1]
                .error
                .as_deref()
                .unwrap_or_default()
                .contains("proxy"),
            "loopback endpoint should bypass the provider proxy: {:?}",
            result[1].error
        );
    }
}
