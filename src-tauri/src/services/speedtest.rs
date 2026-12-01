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
const MAX_WARMUP_DRAIN_BYTES: usize = 64 * 1024;

/// 端点测速结果
#[derive(Debug, Clone, Serialize)]
pub struct EndpointLatency {
    pub url: String,
    pub latency: Option<u128>,
    pub status: Option<u16>,
    pub error: Option<String>,
}

/// 网络测速相关业务
pub struct SpeedtestService;

impl SpeedtestService {
    /// 测试一组端点的响应延迟。
    #[cfg(test)]
    pub async fn test_endpoints(
        urls: Vec<String>,
        timeout_secs: Option<u64>,
    ) -> Result<Vec<EndpointLatency>, AppError> {
        Self::test_endpoints_with_listener(urls, timeout_secs, None).await
    }

    pub async fn test_endpoints_with_listener(
        urls: Vec<String>,
        timeout_secs: Option<u64>,
        proxy_listener: Option<(String, u16)>,
    ) -> Result<Vec<EndpointLatency>, AppError> {
        if urls.is_empty() {
            return Ok(vec![]);
        }

        let mut results: Vec<Option<EndpointLatency>> = vec![None; urls.len()];
        let mut valid_targets = Vec::new();

        for (idx, raw_url) in urls.into_iter().enumerate() {
            let trimmed = raw_url.trim().to_string();

            if trimmed.is_empty() {
                results[idx] = Some(EndpointLatency {
                    url: raw_url,
                    latency: None,
                    status: None,
                    error: Some("URL 不能为空".to_string()),
                });
                continue;
            }

            match Url::parse(&trimmed) {
                Ok(parsed_url) => {
                    if !matches!(parsed_url.scheme(), "http" | "https") {
                        results[idx] = Some(EndpointLatency {
                            url: trimmed,
                            latency: None,
                            status: None,
                            error: Some("仅支持 HTTP 或 HTTPS 端点".to_string()),
                        });
                    } else {
                        valid_targets.push((idx, trimmed, parsed_url));
                    }
                }
                Err(err) => {
                    results[idx] = Some(EndpointLatency {
                        url: trimmed,
                        latency: None,
                        status: None,
                        error: Some(format!("URL 无效: {err}")),
                    });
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

        let tasks = valid_targets.into_iter().map(|(idx, trimmed, parsed_url)| {
            let semaphore = Arc::clone(&semaphore);
            let listener_ref = Arc::clone(&listener_ref);
            async move {
                let _permit = match semaphore.acquire().await {
                    Ok(p) => p,
                    Err(_) => {
                        return (
                            idx,
                            EndpointLatency {
                                url: trimmed,
                                latency: None,
                                status: None,
                                error: Some("测速并发信号量已关闭".to_string()),
                            },
                        )
                    }
                };

                if let Err(reason) = Self::validate_target_url(
                    &parsed_url,
                    (*listener_ref).as_ref().map(|(a, p)| (a.as_str(), *p)),
                )
                .await
                {
                    return (
                        idx,
                        EndpointLatency {
                            url: trimmed,
                            latency: None,
                            status: None,
                            error: Some(reason),
                        },
                    );
                }

                // 不跟随重定向，防止开放重定向或跳往内网/本地元数据服务；本机地址直连
                let client = match crate::proxy::http_client::no_redirect_for_url(&trimmed) {
                    Ok(c) => c,
                    Err(e) => {
                        return (
                            idx,
                            EndpointLatency {
                                url: trimmed,
                                latency: None,
                                status: None,
                                error: Some(format!("HTTP 客户端构建失败: {e}")),
                            },
                        )
                    }
                };

                // 先进行一次热身请求（排空 <= 64 KiB 响应体以复用连接），失败则短路，不再盲等第二次超时。
                match client
                    .get(parsed_url.clone())
                    .timeout(request_timeout)
                    .send()
                    .await
                {
                    Ok(mut warmup_resp) => {
                        let mut drained = 0usize;
                        while let Ok(Some(chunk)) = warmup_resp.chunk().await {
                            drained = drained.saturating_add(chunk.len());
                            if drained >= MAX_WARMUP_DRAIN_BYTES {
                                break;
                            }
                        }
                    }
                    Err(err) => {
                        return (idx, Self::latency_from_error(trimmed, err));
                    }
                }

                // 第二次请求开始计时，并将其作为结果返回。
                let start = Instant::now();
                let latency = match client.get(parsed_url).timeout(request_timeout).send().await {
                    Ok(resp) => EndpointLatency {
                        url: trimmed,
                        latency: Some(start.elapsed().as_millis()),
                        status: Some(resp.status().as_u16()),
                        error: None,
                    },
                    Err(err) => Self::latency_from_error(trimmed, err),
                };

                (idx, latency)
            }
        });

        for (idx, latency) in join_all(tasks).await {
            results[idx] = Some(latency);
        }

        Ok(results.into_iter().flatten().collect::<Vec<_>>())
    }

    fn latency_from_error(url: String, err: reqwest::Error) -> EndpointLatency {
        let status = err.status().map(|s| s.as_u16());
        let error_message = if err.is_timeout() {
            "请求超时".to_string()
        } else if err.is_connect() {
            "连接失败".to_string()
        } else {
            err.to_string()
        };

        EndpointLatency {
            url,
            latency: None,
            status,
            error: Some(error_message),
        }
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
        let result =
            tauri::async_runtime::block_on(SpeedtestService::test_endpoints(Vec::new(), Some(5)))
                .expect("empty list should succeed");
        assert!(result.is_empty());
    }

    #[test]
    fn test_endpoints_reports_invalid_url() {
        let result = tauri::async_runtime::block_on(SpeedtestService::test_endpoints(
            vec!["not a url".into(), "".into()],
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

        let result =
            SpeedtestService::test_endpoints(vec![format!("http://127.0.0.1:{port}")], Some(2))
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
}
