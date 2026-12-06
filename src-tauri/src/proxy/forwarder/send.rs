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
        let mut body_bytes = body_bytes;
        // 统一在传输分叉前执行条件 Gzip 压缩，确保 Codex / Gemini / Antigravity / SOCKS5 均生效
        crate::proxy::request_compression::maybe_compress_request_body_async(
            &uri,
            method,
            &mut headers,
            &mut body_bytes,
        )
        .await?;

        // 发送请求
        Ok(if is_socks_proxy || !preserve_exact_header_case {
            // OpenAI / Copilot / Codex 类后端不依赖原始 header 大小写；走 reqwest
            // 连接池，避免 raw TCP/TLS path 每次请求都重新握手。SOCKS5 也只能走 reqwest。
            log::debug!(
                "[Forwarder] Using pooled reqwest client (preserve_exact_header_case={preserve_exact_header_case}, socks_proxy={is_socks_proxy})"
            );
            let mut client = crate::proxy::http_client::no_redirect_for_url(url)
                .map_err(ProxyError::ConfigError)?;
            let body = bytes::Bytes::from(body_bytes);
            let mut retried = false;
            let reqwest_resp = loop {
                let mut request = client.request(method.clone(), url);
                if request_is_streaming {
                    // reqwest 的 timeout 是整请求超时；流式请求交给 response_processor
                    // 的首包/静默期超时控制，避免长流被总时长误杀。
                    // Only bound waiting for response headers here. Once headers arrive the
                    // stream owns its first-chunk and idle windows; a short total reqwest
                    // timeout would truncate otherwise healthy long completions.
                    request = request.timeout(std::time::Duration::from_secs(24 * 60 * 60));
                } else if deadline.is_some() || !self.non_streaming_timeout.is_zero() {
                    let remaining = effective_deadline.map_or(send_timeout, |at| {
                        at.saturating_duration_since(tokio::time::Instant::now())
                    });
                    request = request.timeout(remaining);
                }
                for (key, value) in &headers {
                    request = request.header(key, value);
                }
                let header_deadline = if request_is_streaming {
                    Some(effective_deadline.expect("streaming requests have a header deadline"))
                } else {
                    None
                };
                let send = request.body(body.clone()).send();
                match send_awaiting_headers(send, header_deadline).await {
                    Ok(response) => break response,
                    Err(SendError::FirstByteTimeout) => {
                        return Err(ProxyError::Timeout(format!(
                            "流式响应首包超时: {}s（上游未返回响应头）",
                            send_timeout.as_secs()
                        )));
                    }
                    Err(SendError::Transport(err)) => {
                        let deadline_passed =
                            effective_deadline.is_some_and(|at| at <= tokio::time::Instant::now());
                        let can_retry = !retried
                            && !deadline_passed
                            && crate::proxy::http_client::get_current_proxy_url().is_none()
                            && !crate::proxy::http_client::is_loopback_url(url);
                        if can_retry {
                            if crate::proxy::http_client::should_fallback_to_direct_on_proxy_error(
                                url, &err,
                            ) {
                                if let Ok(direct_client) =
                                    crate::proxy::http_client::direct_no_redirect_client_for_fallback()
                                {
                                    log::warn!(
                                        "[Forwarder] Local proxy refused connection for {target_for_log}, falling back to direct"
                                    );
                                    client = direct_client;
                                    retried = true;
                                    continue;
                                }
                            } else if crate::proxy::error::classify_reqwest_error(&err)
                                == crate::proxy::error::NetworkErrorKind::Refused
                            {
                                crate::proxy::http_client::invalidate_system_proxy_cache();
                                if crate::proxy::http_client::refresh_if_system_proxy_changed() {
                                    if let Ok(fresh) =
                                        crate::proxy::http_client::no_redirect_for_url(url)
                                    {
                                        log::warn!(
                                            "[Forwarder] System proxy changed after refused connect for {target_for_log}, retrying"
                                        );
                                        client = fresh;
                                        retried = true;
                                        continue;
                                    }
                                }
                            }
                        }
                        return Err(map_reqwest_send_error(err));
                    }
                }
            };
            ProxyResponse::Reqwest(reqwest_resp)
        } else {
            // HTTP 代理或直连：走 hyper raw write（保持 header 大小写）
            // 如果有 HTTP 代理，hyper_client 会用 CONNECT 隧道穿过代理
            let send = crate::proxy::hyper_client::send_request(
                uri,
                target_for_log,
                method.clone(),
                headers,
                extensions.clone(),
                body_bytes,
                send_timeout,
                effective_proxy_url.as_deref(),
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

#[cfg(test)]
mod tests {
    use super::is_socks_proxy_url;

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
}
