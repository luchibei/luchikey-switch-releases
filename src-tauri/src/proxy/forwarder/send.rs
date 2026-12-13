//! Sending the prepared request upstream over the pooled reqwest client or
//! the header-case-preserving hyper path.

use super::*;

fn is_socks_proxy_url(url: &str) -> bool {
    url.trim()
        .get(..5)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("socks"))
}

impl RequestForwarder {
    /// Send one prepared request. Streaming requests bound only the wait for
    /// response headers (first-byte timeout); the body is left to the stream
    /// processor's idle timeout.
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn send_upstream(
        &self,
        url: &str,
        target_for_log: &str,
        method: &http::Method,
        headers: http::HeaderMap,
        extensions: &Extensions,
        body_bytes: Vec<u8>,
        request_is_streaming: bool,
        preserve_exact_header_case: bool,
        deadline: Option<tokio::time::Instant>,
    ) -> Result<ProxyResponse, ProxyError> {
        self.send_upstream_with_policy_host(
            url,
            target_for_log,
            method,
            headers,
            extensions,
            body_bytes,
            request_is_streaming,
            preserve_exact_header_case,
            deadline,
            None,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn send_upstream_with_policy_host(
        &self,
        url: &str,
        target_for_log: &str,
        method: &http::Method,
        headers: http::HeaderMap,
        extensions: &Extensions,
        body_bytes: Vec<u8>,
        request_is_streaming: bool,
        preserve_exact_header_case: bool,
        deadline: Option<tokio::time::Instant>,
        compression_policy_host_override: Option<&str>,
    ) -> Result<ProxyResponse, ProxyError> {
        // 确定超时
        let timeout = if self.non_streaming_timeout.is_zero() {
            std::time::Duration::from_secs(600) // 默认 600 秒
        } else {
            self.non_streaming_timeout
        };
        let started = tokio::time::Instant::now();
        if deadline.is_some_and(|at| at <= started) {
            return Err(ProxyError::Timeout(
                "Copilot Auto request deadline elapsed".into(),
            ));
        }
        // 两条传输路径都使用首包超时等待响应头，并受 Copilot Auto 总截止时间约束。
        let effective_deadline = if request_is_streaming {
            let configured = if self.streaming_first_byte_timeout.is_zero() {
                timeout
            } else {
                self.streaming_first_byte_timeout
            };
            let header_deadline = started + configured;
            Some(
                deadline
                    .map(|at| at.min(header_deadline))
                    .unwrap_or(header_deadline),
            )
        } else {
            deadline
        };

        let send_timeout = effective_deadline
            .map(|at| at.saturating_duration_since(started))
            .unwrap_or(timeout);

        // 获取有效代理 URL（显式全局代理优先，否则解析系统/环境变量代理；本机地址直连）
        let (upstream_proxy_url, _client) = crate::proxy::http_client::upstream_for_url(url);
        let effective_proxy_url =
            upstream_proxy_url.or_else(|| crate::proxy::http_client::effective_proxy_url_for(url));

        // SOCKS 代理不支持 HTTP CONNECT 隧道，需要用 reqwest
        let is_socks_proxy = effective_proxy_url
            .as_deref()
            .map(is_socks_proxy_url)
            .unwrap_or(false);

        let uri: http::Uri = url.parse().map_err(|e| {
            ProxyError::ForwardFailed(format!("Invalid upstream URL ({target_for_log}): {e}"))
        })?;
        let mut headers = headers;
        // 纵深防御：剥离 hop-by-hop 请求头（如客户端发来的 Connection: close），
        // 防止污染上游长连接池（reqwest HTTP/1.1 & HTTP/2 及 hyper_client raw 池）。
        strip_hop_by_hop_request_headers(&mut headers);

        let mut body_bytes = body_bytes;
        let policy_host = compression_policy_host_override.or_else(|| uri.host());
        // 统一在传输分叉前执行条件 Gzip 压缩，确保 Claude / Codex / Gemini / Antigravity / SOCKS5 均生效
        let compressed_by_proxy =
            crate::proxy::request_compression::maybe_compress_request_body_for_host_async(
                &uri,
                policy_host,
                method,
                &mut headers,
                &mut body_bytes,
            )
            .await?;

        let body = bytes::Bytes::from(body_bytes);
        let response = self
            .send_once(
                &uri,
                url,
                target_for_log,
                method,
                &headers,
                extensions,
                body.clone(),
                request_is_streaming,
                preserve_exact_header_case,
                is_socks_proxy,
                effective_proxy_url.as_deref(),
                effective_deadline,
                deadline,
                send_timeout,
            )
            .await?;

        // 若代理主动启用了 gzip 上传压缩而上游返回 415 Unsupported Media Type：
        // 立刻对该主机写入冷却期、无损还原原始请求体并去掉 Content-Encoding 后原地重试一次。
        if compressed_by_proxy && response.status() == http::StatusCode::UNSUPPORTED_MEDIA_TYPE {
            if let Some(host) = policy_host {
                crate::proxy::request_compression::record_host_gzip_415_for_host(host);
            }
            let now = tokio::time::Instant::now();
            let deadline_passed = effective_deadline.is_some_and(|at| at <= now);
            if !deadline_passed {
                match crate::proxy::request_compression::rollback_compressed_request_for_415(
                    &mut headers,
                    &body,
                ) {
                    Ok(restored) => {
                        log::warn!(
                            "[RequestCompression] Upstream {target_for_log} returned 415 for gzipped request; cooling down host and retrying uncompressed"
                        );
                        // 尽量排空小体积 415 响应体，保持底层长连接可复用
                        let _ = response.bytes_with_limit(16 * 1024).await;
                        let retry_timeout = effective_deadline
                            .map(|at| at.saturating_duration_since(tokio::time::Instant::now()))
                            .unwrap_or(timeout);
                        return self
                            .send_once(
                                &uri,
                                url,
                                target_for_log,
                                method,
                                &headers,
                                extensions,
                                bytes::Bytes::from(restored),
                                request_is_streaming,
                                preserve_exact_header_case,
                                is_socks_proxy,
                                effective_proxy_url.as_deref(),
                                effective_deadline,
                                deadline,
                                retry_timeout,
                            )
                            .await;
                    }
                    Err(err) => {
                        log::warn!(
                            "[RequestCompression] Failed to restore body after 415 for {target_for_log}: {err}"
                        );
                    }
                }
            }
        }

        Ok(response)
    }

    #[allow(clippy::too_many_arguments)]
    async fn send_once(
        &self,
        uri: &http::Uri,
        url: &str,
        target_for_log: &str,
        method: &http::Method,
        headers: &http::HeaderMap,
        extensions: &Extensions,
        body: bytes::Bytes,
        request_is_streaming: bool,
        preserve_exact_header_case: bool,
        is_socks_proxy: bool,
        effective_proxy_url: Option<&str>,
        effective_deadline: Option<tokio::time::Instant>,
        deadline: Option<tokio::time::Instant>,
        send_timeout: std::time::Duration,
    ) -> Result<ProxyResponse, ProxyError> {
        Ok(if is_socks_proxy || !preserve_exact_header_case {
            // OpenAI / Copilot / Codex 类后端不依赖原始 header 大小写；走 reqwest
            // 连接池，避免 raw TCP/TLS path 每次请求都重新握手。SOCKS5 也只能走 reqwest。
            log::debug!(
                "[Forwarder] Using pooled reqwest client (preserve_exact_header_case={preserve_exact_header_case}, socks_proxy={is_socks_proxy})"
            );
            let mut client = crate::proxy::http_client::forwarder_no_redirect_for_url(url)
                .map_err(ProxyError::ConfigError)?;
            // 最多发送两次。未配置显式代理时客户端按「跟随系统代理」构建，而系统代理只在
            // 构建时解析一次：系统代理在运行期退出或换端口后，全局客户端还往旧端口连、
            // 立刻被拒。连接被拒就换一个按当前系统代理状态新建的候选客户端再试一次，重试
            // 成功才替换全局客户端；重试也被拒说明与系统代理无关，别的上游的连接池不受影响。
            // 重试用的是候选客户端时，记下它新建时看到的全局代际，成功后据此判断能否替换全局客户端
            let mut candidate_generation = None;
            let response = loop {
                let mut request = client.request(method.clone(), url);
                if request_is_streaming {
                    // reqwest 的 timeout 是整请求超时；流式请求交给 response_processor
                    // 的首包/静默期超时控制，避免长流被总时长误杀。
                    // Only bound waiting for response headers here. Once headers arrive the
                    // stream owns its first-chunk and idle windows; a short total reqwest
                    // timeout would truncate otherwise healthy long completions.
                    request = request.timeout(std::time::Duration::from_secs(24 * 60 * 60));
                } else if deadline.is_some() || !self.non_streaming_timeout.is_zero() {
                    // 有总截止时间时只拿剩余时间，重试不会重新获得完整的 send_timeout
                    let remaining = effective_deadline.map_or(send_timeout, |at| {
                        at.saturating_duration_since(tokio::time::Instant::now())
                    });
                    request = request.timeout(remaining);
                }
                for (key, value) in headers {
                    request = request.header(key, value);
                }
                let header_deadline = if request_is_streaming {
                    Some(effective_deadline.expect("streaming requests have a header deadline"))
                } else {
                    None
                };
                let send = request.body(body.clone()).send();
                match send_awaiting_headers(send, header_deadline).await {
                    Ok(response) => break Ok(response),
                    Err(SendError::FirstByteTimeout) => {
                        break Err(ProxyError::Timeout(format!(
                            "流式响应首包超时: {}s（上游未返回响应头）",
                            send_timeout.as_secs()
                        )));
                    }
                    Err(SendError::Transport(error)) => {
                        // 截止时间已过就不再重试，保留原始连接错误
                        let deadline_passed =
                            effective_deadline.is_some_and(|at| at <= tokio::time::Instant::now());
                        let candidate = if candidate_generation.is_none()
                            && !deadline_passed
                            && is_stale_system_proxy_refusal(&error, url)
                        {
                            crate::proxy::http_client::invalidate_system_proxy_cache();
                            crate::proxy::http_client::system_proxy_no_redirect_candidate()
                        } else {
                            None
                        };
                        match candidate {
                            Some((fresh, seen_generation)) => {
                                log::warn!(
                                    "[Forwarder] System proxy connection refused for {target_for_log}, retrying with refreshed system-proxy client"
                                );
                                client = fresh;
                                candidate_generation = Some(seen_generation);
                            }
                            None => break Err(map_reqwest_send_error(error)),
                        }
                    }
                }
            };
            let response = response?;
            if let Some(seen_generation) = candidate_generation {
                crate::proxy::http_client::adopt_system_proxy_no_redirect_candidate(
                    client,
                    seen_generation,
                );
            }
            ProxyResponse::Reqwest(response)
        } else {
            // HTTP 代理或直连：走 hyper raw write（保持 header 大小写）
            // 如果有 HTTP 代理，hyper_client 会用 CONNECT 隧道穿过代理
            let send = crate::proxy::hyper_client::send_request(
                uri.clone(),
                target_for_log,
                method.clone(),
                headers.clone(),
                extensions.clone(),
                body,
                send_timeout,
                effective_proxy_url,
            );
            if let Some(deadline) = effective_deadline {
                tokio::time::timeout_at(deadline, send)
                    .await
                    .map_err(|_| {
                        ProxyError::Timeout("Upstream response header deadline elapsed".into())
                    })??
            } else {
                send.await?
            }
        })
    }
}

/// pooled reqwest 路径一次发送没拿到响应头
enum SendError {
    /// 流式请求在首包截止时间内没等到响应头
    FirstByteTimeout,
    /// 传输失败。保留 reqwest 原始错误，调用方据此判断要不要换客户端重试
    Transport(reqwest::Error),
}

/// 发送请求，只等响应头；响应体交给 response_processor 的首包/静默期超时控制
async fn send_awaiting_headers(
    send: impl std::future::Future<Output = Result<reqwest::Response, reqwest::Error>>,
    header_deadline: Option<tokio::time::Instant>,
) -> Result<reqwest::Response, SendError> {
    let response = match header_deadline {
        Some(deadline) => tokio::time::timeout_at(deadline, send)
            .await
            .map_err(|_| SendError::FirstByteTimeout)?,
        None => send.await,
    };
    response.map_err(SendError::Transport)
}

/// 连接失败是否值得换一个按当前系统代理状态新建的客户端重试
///
/// 系统代理在运行期退出或换端口后，按旧状态构建的客户端往旧端口建连接，会立刻被拒。
/// 其余连不上的原因（超时、DNS、TLS、被防火墙拦截）换个客户端也一样，重试只会把
/// failover 前的等待拖长。本机上游走的是直连客户端，与系统代理无关。
pub(super) fn is_stale_system_proxy_refusal(error: &reqwest::Error, url: &str) -> bool {
    use crate::proxy::error::{classify_reqwest_error, NetworkErrorKind};

    classify_reqwest_error(error) == NetworkErrorKind::Refused
        && !crate::proxy::http_client::is_loopback_url(url)
}

#[cfg(test)]
mod tests {
    use super::is_socks_proxy_url;
    use crate::proxy::forwarder::tests::test_forwarder;
    use crate::proxy::hyper_client::OriginalHeaderCases;
    use crate::proxy::request_compression::{
        global_host_cooldown, is_host_in_gzip_cooldown, MIN_COMPRESS_BYTES,
    };
    use flate2::read::GzDecoder;
    use std::io::Read;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    };
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn recognizes_socks_schemes_case_insensitively() {
        for url in [
            "socks5://127.0.0.1:1080",
            "socks5h://user:pass@127.0.0.1:1080",
            "SOCKS5://127.0.0.1:1080",
            "  Socks4a://127.0.0.1:1080  ",
        ] {
            assert!(is_socks_proxy_url(url), "expected socks scheme for {url}");
        }
        for url in [
            "http://127.0.0.1:7890",
            "https://proxy.example:443",
            "代理://127.0.0.1:1080",
            "",
        ] {
            assert!(!is_socks_proxy_url(url), "unexpected socks match for {url}");
        }
    }

    #[derive(Debug, Clone)]
    struct RecordedHttpRequest {
        headers_raw: String,
        content_encoding: Option<String>,
        content_length: usize,
        has_connection_header: bool,
        body: Vec<u8>,
    }

    /// Minimal HTTP/1.1 keep-alive capture server that counts accepted TCP sockets
    /// and returns `415 Unsupported Media Type` when `reject_gzip` is true and the
    /// request arrives with `Content-Encoding: gzip`.
    async fn spawn_capture_server(
        reject_gzip: bool,
    ) -> (
        String,
        Arc<AtomicUsize>,
        Arc<Mutex<Vec<RecordedHttpRequest>>>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let accepts = Arc::new(AtomicUsize::new(0));
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let accepts_srv = accepts.clone();
        let recorded_srv = recorded.clone();

        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                accepts_srv.fetch_add(1, Ordering::SeqCst);
                let recorded_conn = recorded_srv.clone();
                tokio::spawn(async move {
                    let mut pending = Vec::new();
                    let mut chunk = [0u8; 16 * 1024];
                    loop {
                        let header_end = loop {
                            if let Some(pos) = pending.windows(4).position(|w| w == b"\r\n\r\n") {
                                break pos + 4;
                            }
                            let Ok(n) = socket.read(&mut chunk).await else {
                                return;
                            };
                            if n == 0 {
                                return;
                            }
                            pending.extend_from_slice(&chunk[..n]);
                        };

                        let headers_raw =
                            String::from_utf8_lossy(&pending[..header_end]).into_owned();
                        let mut content_length = 0usize;
                        let mut content_encoding = None;
                        let mut has_connection_header = false;
                        for line in headers_raw.lines().skip(1) {
                            if let Some((name, val)) = line.split_once(':') {
                                let lower = name.trim().to_ascii_lowercase();
                                let trimmed = val.trim();
                                if lower == "content-length" {
                                    content_length = trimmed.parse().unwrap_or(0);
                                } else if lower == "content-encoding" {
                                    content_encoding = Some(trimmed.to_ascii_lowercase());
                                } else if lower == "connection" {
                                    has_connection_header = true;
                                }
                            }
                        }

                        while pending.len() < header_end + content_length {
                            let Ok(n) = socket.read(&mut chunk).await else {
                                return;
                            };
                            if n == 0 {
                                return;
                            }
                            pending.extend_from_slice(&chunk[..n]);
                        }

                        let body = pending[header_end..header_end + content_length].to_vec();
                        pending.drain(..header_end + content_length);

                        let is_gzip = content_encoding.as_deref() == Some("gzip");
                        recorded_conn.lock().unwrap().push(RecordedHttpRequest {
                            headers_raw,
                            content_encoding,
                            content_length,
                            has_connection_header,
                            body,
                        });

                        let (status_line, resp_body) = if reject_gzip && is_gzip {
                            (
                                "HTTP/1.1 415 Unsupported Media Type",
                                r#"{"error":"gzip_not_allowed"}"#,
                            )
                        } else {
                            ("HTTP/1.1 200 OK", r#"{"ok":true}"#)
                        };
                        let resp = format!(
                            "{status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n{resp_body}",
                            resp_body.len()
                        );
                        if socket.write_all(resp.as_bytes()).await.is_err() {
                            return;
                        }
                    }
                });
            }
        });

        (
            format!("http://{addr}/v1/responses"),
            accepts,
            recorded,
            handle,
        )
    }

    fn large_json_bytes(min_len: usize) -> Vec<u8> {
        let item = r#"{"role":"user","content":"persistent keep-alive and upload gzip benchmark payload "},"#;
        let mut s = String::from(r#"{"model":"gpt-5.4","input":["#);
        while s.len() + item.len() < min_len {
            s.push_str(item);
        }
        s.push_str(r#"{"role":"user","content":"end"}]}"#);
        s.into_bytes()
    }

    #[tokio::test]
    async fn send_upstream_strips_connection_close_and_reuses_pool_on_both_paths() {
        let _ = rustls::crypto::ring::default_provider().install_default();

        for preserve_exact_header_case in [false, true] {
            let (url, accepts, recorded, server) = spawn_capture_server(false).await;
            let forwarder = test_forwarder(Duration::from_secs(10), Duration::from_secs(10));
            let host_authority = url
                .strip_prefix("http://")
                .unwrap()
                .split('/')
                .next()
                .unwrap()
                .to_string();

            let mut extensions = http::Extensions::new();
            if preserve_exact_header_case {
                extensions.insert(OriginalHeaderCases {
                    cases: vec![
                        ("host".into(), b"Host".to_vec()),
                        ("connection".into(), b"Connection".to_vec()),
                        ("content-type".into(), b"Content-Type".to_vec()),
                    ],
                });
            }

            for _ in 0..4 {
                let mut headers = http::HeaderMap::new();
                headers.insert(
                    http::header::HOST,
                    http::HeaderValue::from_str(&host_authority).unwrap(),
                );
                headers.insert(
                    http::header::CONNECTION,
                    http::HeaderValue::from_static("close"),
                );
                headers.insert("keep-alive", http::HeaderValue::from_static("timeout=1"));
                headers.insert("proxy-connection", http::HeaderValue::from_static("close"));
                headers.insert(
                    http::header::CONTENT_TYPE,
                    http::HeaderValue::from_static("application/json"),
                );

                let resp = forwarder
                    .send_upstream(
                        &url,
                        "loopback-pool-test",
                        &http::Method::POST,
                        headers,
                        &extensions,
                        br#"{"ping":true}"#.to_vec(),
                        false,
                        preserve_exact_header_case,
                        None,
                    )
                    .await
                    .expect("send_upstream must succeed");
                assert_eq!(resp.status(), http::StatusCode::OK);
                let bytes = resp.bytes_with_limit(64 * 1024).await.unwrap();
                assert_eq!(bytes.as_ref(), br#"{"ok":true}"#);
            }

            server.abort();

            let reqs = recorded.lock().unwrap();
            assert_eq!(reqs.len(), 4);
            for (idx, req) in reqs.iter().enumerate() {
                assert!(
                    !req.has_connection_header,
                    "preserve_exact_header_case={preserve_exact_header_case} req#{idx} leaked Connection header: {}",
                    req.headers_raw
                );
            }
            assert_eq!(
                accepts.load(Ordering::SeqCst),
                1,
                "preserve_exact_header_case={preserve_exact_header_case} must reuse 1 TCP connection after stripping Connection: close"
            );
        }
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn send_upstream_gzip_415_retries_uncompressed_and_cools_down_host_only() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let payload = large_json_bytes(MIN_COMPRESS_BYTES + 8192);

        for (preserve_exact_header_case, test_host, sibling_host) in [
            (
                false,
                "retry415-reqwest.luchi.cc",
                "sibling-reqwest.luchikey.cn",
            ),
            (
                true,
                "retry415-hyper.luchi.cc",
                "sibling-hyper.luchikey.com",
            ),
        ] {
            global_host_cooldown().clear();
            let (url, accepts, recorded, server) = spawn_capture_server(true).await;
            let forwarder = test_forwarder(Duration::from_secs(10), Duration::from_secs(10));
            let host_authority = url
                .strip_prefix("http://")
                .unwrap()
                .split('/')
                .next()
                .unwrap()
                .to_string();

            let mut extensions = http::Extensions::new();
            if preserve_exact_header_case {
                extensions.insert(OriginalHeaderCases {
                    cases: vec![
                        ("host".into(), b"Host".to_vec()),
                        ("content-type".into(), b"Content-Type".to_vec()),
                    ],
                });
            }

            let make_headers = || {
                let mut h = http::HeaderMap::new();
                h.insert(
                    http::header::HOST,
                    http::HeaderValue::from_str(&host_authority).unwrap(),
                );
                h.insert(
                    http::header::CONTENT_TYPE,
                    http::HeaderValue::from_static("application/json"),
                );
                h
            };

            // Request #1: sent gzipped -> upstream rejects with 415 -> automatic lossless
            // uncompressed retry succeeds with 200 OK and places host in cooldown.
            let resp1 = forwarder
                .send_upstream_with_policy_host(
                    &url,
                    test_host,
                    &http::Method::POST,
                    make_headers(),
                    &extensions,
                    payload.clone(),
                    false,
                    preserve_exact_header_case,
                    None,
                    Some(test_host),
                )
                .await
                .expect("415 retry should transparently recover");
            assert_eq!(resp1.status(), http::StatusCode::OK);
            let _ = resp1.bytes_with_limit(64 * 1024).await.unwrap();
            assert!(is_host_in_gzip_cooldown(test_host));
            assert!(!is_host_in_gzip_cooldown(sibling_host));

            // Request #2 to same host during cooldown: sent uncompressed immediately (1 wire request).
            let resp2 = forwarder
                .send_upstream_with_policy_host(
                    &url,
                    test_host,
                    &http::Method::POST,
                    make_headers(),
                    &extensions,
                    payload.clone(),
                    false,
                    preserve_exact_header_case,
                    None,
                    Some(test_host),
                )
                .await
                .expect("cooldown bypass request should succeed");
            assert_eq!(resp2.status(), http::StatusCode::OK);
            let _ = resp2.bytes_with_limit(64 * 1024).await.unwrap();

            // Request #3 to sibling LuchiKey host (using a server that accepts gzip):
            // unaffected by test_host cooldown -> arrives compressed and decodes cleanly.
            let (ok_url, _ok_accepts, ok_recorded, ok_server) = spawn_capture_server(false).await;
            let ok_authority = ok_url
                .strip_prefix("http://")
                .unwrap()
                .split('/')
                .next()
                .unwrap()
                .to_string();
            let mut ok_headers = http::HeaderMap::new();
            ok_headers.insert(
                http::header::HOST,
                http::HeaderValue::from_str(&ok_authority).unwrap(),
            );
            ok_headers.insert(
                http::header::CONTENT_TYPE,
                http::HeaderValue::from_static("application/json"),
            );
            let resp3 = forwarder
                .send_upstream_with_policy_host(
                    &ok_url,
                    sibling_host,
                    &http::Method::POST,
                    ok_headers,
                    &extensions,
                    payload.clone(),
                    false,
                    preserve_exact_header_case,
                    None,
                    Some(sibling_host),
                )
                .await
                .expect("sibling host gzip upload must succeed");
            assert_eq!(resp3.status(), http::StatusCode::OK);
            let _ = resp3.bytes_with_limit(64 * 1024).await.unwrap();

            server.abort();
            ok_server.abort();

            let reqs = recorded.lock().unwrap();
            assert_eq!(
                reqs.len(),
                3,
                "preserve_exact_header_case={preserve_exact_header_case}: expected gzip(415) + retry(200) + cooldown-bypass(200)"
            );
            assert_eq!(reqs[0].content_encoding.as_deref(), Some("gzip"));
            assert_eq!(reqs[0].content_length, reqs[0].body.len());
            assert!(reqs[0].body.len() < payload.len());
            let mut decoded0 = Vec::new();
            GzDecoder::new(&reqs[0].body[..])
                .read_to_end(&mut decoded0)
                .unwrap();
            assert_eq!(decoded0, payload);

            assert_eq!(reqs[1].content_encoding, None);
            assert_eq!(reqs[1].content_length, payload.len());
            assert_eq!(reqs[1].body, payload);

            assert_eq!(reqs[2].content_encoding, None);
            assert_eq!(reqs[2].content_length, payload.len());
            assert_eq!(reqs[2].body, payload);

            assert_eq!(
                accepts.load(Ordering::SeqCst),
                1,
                "preserve_exact_header_case={preserve_exact_header_case}: 415 drain + retry + follow-up must reuse the pooled TCP connection"
            );

            let ok_reqs = ok_recorded.lock().unwrap();
            assert_eq!(ok_reqs.len(), 1);
            assert_eq!(ok_reqs[0].content_encoding.as_deref(), Some("gzip"));
            let mut decoded_ok = Vec::new();
            GzDecoder::new(&ok_reqs[0].body[..])
                .read_to_end(&mut decoded_ok)
                .unwrap();
            assert_eq!(decoded_ok, payload);
        }

        global_host_cooldown().clear();
    }
}
