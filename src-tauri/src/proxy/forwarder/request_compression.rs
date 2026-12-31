//! 发往 ChatGPT 官方上游的请求体 zstd 压缩。
//!
//! Codex 直连官方时自己会压缩请求体；经本地路由时入口要解压才能读写 JSON，出口再压回去，
//! 否则每轮都把整段历史按明文上传。压缩只改传输形态，解压后逐字节不变。
//!
//! 请求压缩没有协商机制，所以按「域名 + 端点」放行，不看客户端发来时压没压：聚合里同一个
//! Codex 的请求也可能发给不收压缩的第三方，Claude Code 用 ChatGPT 账号时发来的总是明文。

use super::*;
use crate::proxy::content_encoding::decompress_body_with_limit;
use crate::proxy::forwarder::send::UpstreamBody;
use std::collections::HashSet;
use std::sync::{LazyLock, Mutex};

/// 小于这个大小不压：省下的流量抵不上多一次被拒重发的风险。
const MIN_BODY_BYTES: usize = 64 * 1024;
/// 超过这个大小放到阻塞线程池压，不占用异步线程。
const OFFLOAD_BODY_BYTES: usize = 1024 * 1024;
/// 和 Codex 客户端一致（`zstd::stream::encode_all`，级别 3）。
const ZSTD_LEVEL: i32 = 3;
/// 等拒绝响应的正文最多多久。
const REJECTION_BODY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
const MAX_PLAIN_SESSIONS: usize = 1024;

/// 压缩请求被拒、原文却成功的会话。拒绝由历史里的某段内容引起，之后每轮都会重发它，
/// 所以这些会话直接发原文，不再每轮多传一次。
static PLAIN_SESSIONS: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

impl RequestForwarder {
    /// 发送一个准备好的请求。上游是 ChatGPT 官方 Responses 端点时压缩请求体。
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn send_upstream(
        &self,
        url: &str,
        target_for_log: &str,
        method: &http::Method,
        headers: http::HeaderMap,
        extensions: &Extensions,
        body_bytes: impl Into<UpstreamBody>,
        request_is_streaming: bool,
        preserve_exact_header_case: bool,
        deadline: Option<tokio::time::Instant>,
        provider_proxy_url: Option<&str>,
    ) -> Result<ProxyResponse, ProxyError> {
        let compress = method == http::Method::POST && accepts_zstd_request(url);
        self.send_maybe_compressed(
            compress,
            url,
            target_for_log,
            method,
            headers,
            extensions,
            body_bytes,
            request_is_streaming,
            preserve_exact_header_case,
            deadline,
            provider_proxy_url,
        )
        .await
    }

    /// `compress` 为真时先发压缩体；上游因为压缩拒绝就用原文重发一次。
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn send_maybe_compressed(
        &self,
        compress: bool,
        url: &str,
        target_for_log: &str,
        method: &http::Method,
        headers: http::HeaderMap,
        extensions: &Extensions,
        body_bytes: impl Into<UpstreamBody>,
        request_is_streaming: bool,
        preserve_exact_header_case: bool,
        deadline: Option<tokio::time::Instant>,
        provider_proxy_url: Option<&str>,
    ) -> Result<ProxyResponse, ProxyError> {
        let body = body_bytes.into();
        let send = |headers: http::HeaderMap, body: UpstreamBody| {
            self.send_without_chatgpt_compression(
                url,
                target_for_log,
                method,
                headers,
                extensions,
                body,
                request_is_streaming,
                preserve_exact_header_case,
                deadline,
                provider_proxy_url,
            )
        };
        if !compress
            || body.len() < MIN_BODY_BYTES
            || headers.contains_key(http::header::CONTENT_ENCODING)
            || self.sends_plain_body()
        {
            return send(headers, body).await;
        }

        let plain = match body {
            UpstreamBody::Owned(v) => Bytes::from(v),
            UpstreamBody::Shared(b) => b,
        };
        let Some(compressed) = zstd_body(&plain).await else {
            return send(headers, UpstreamBody::Shared(plain)).await;
        };
        log::info!(
            "[Forwarder] 请求体已用 zstd 压缩: {} -> {} 字节",
            plain.len(),
            compressed.len()
        );
        let mut zstd_headers = headers.clone();
        zstd_headers.insert(
            http::header::CONTENT_ENCODING,
            http::HeaderValue::from_static("zstd"),
        );
        let response = send(zstd_headers, UpstreamBody::Owned(compressed)).await?;
        let (response, rejected) = detect_compression_rejection(response).await;
        if !rejected {
            return Ok(response);
        }

        log::warn!(
            "[Forwarder] 上游拒绝了压缩的请求体（HTTP {}），改用原文重发一次",
            response.status().as_u16()
        );
        let retried = send(headers, UpstreamBody::Shared(plain)).await?;
        // 原文也失败说明问题不在压缩，下一轮照常压。
        if retried.status().is_success() {
            self.remember_plain_body();
        }
        Ok(retried)
    }

    fn sends_plain_body(&self) -> bool {
        self.session_client_provided
            && PLAIN_SESSIONS
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .contains(&self.session_id)
    }

    /// 会话 ID 是本地生成的就不记：下一轮对不上。
    fn remember_plain_body(&self) {
        if !self.session_client_provided {
            return;
        }
        let mut sessions = PLAIN_SESSIONS
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if sessions.len() >= MAX_PLAIN_SESSIONS {
            sessions.clear();
        }
        sessions.insert(self.session_id.clone());
    }
}

/// 确认收 zstd 请求体的端点。只有对话本身：Codex 对 `/responses/compact`、图片、搜索
/// 这些端点也发明文。
pub(super) fn accepts_zstd_request(url: &str) -> bool {
    let Ok(uri) = url.parse::<http::Uri>() else {
        return false;
    };
    uri.scheme_str() == Some("https")
        && uri
            .host()
            .is_some_and(|host| host.eq_ignore_ascii_case("chatgpt.com"))
        && uri.path() == "/backend-api/codex/responses"
}

/// 压缩请求体。压缩失败或没变小时返回 `None`，调用方发原文。
async fn zstd_body(plain: &Bytes) -> Option<Vec<u8>> {
    let source = plain.clone();
    let encode = move || zstd::stream::encode_all(std::io::Cursor::new(source), ZSTD_LEVEL);
    let encoded = if plain.len() > OFFLOAD_BODY_BYTES {
        match tokio::task::spawn_blocking(encode).await {
            Ok(encoded) => encoded,
            Err(error) => Err(std::io::Error::other(error)),
        }
    } else {
        encode()
    };
    match encoded {
        Ok(compressed) => (compressed.len() < plain.len()).then_some(compressed),
        Err(error) => {
            log::warn!("[Forwarder] 请求体压缩失败，改发原文: {error}");
            None
        }
    }
}

/// Read up to `max_bytes` from `response` within `timeout`, preserving already-read
/// prefix bytes if the body exceeds `max_bytes`, errors, or times out.
/// Returns `(body, truncated_or_incomplete)`.
async fn read_bounded_prefix_with_timeout(
    response: ProxyResponse,
    max_bytes: usize,
    timeout: std::time::Duration,
) -> (Bytes, bool) {
    let mut buf = bytes::BytesMut::new();
    let mut truncated_or_incomplete = false;
    let read_res = tokio::time::timeout(timeout, async {
        let mut stream = response.bytes_stream();
        while let Some(item) = stream.next().await {
            let chunk = match item {
                Ok(chunk) => chunk,
                Err(_) => {
                    truncated_or_incomplete = true;
                    return;
                }
            };
            let remaining = max_bytes.saturating_sub(buf.len());
            if chunk.len() > remaining {
                buf.extend_from_slice(&chunk[..remaining]);
                truncated_or_incomplete = true;
                return;
            }
            buf.extend_from_slice(&chunk);
        }
    })
    .await;
    if read_res.is_err() {
        truncated_or_incomplete = true;
    }
    (buf.freeze(), truncated_or_incomplete)
}

/// Buffer up to `max_bytes` of an HTTP 400 response within `timeout` to inspect
/// whether the upstream rejected a proxy-compressed request body.
///
/// Keeps already-read prefix bytes when the body exceeds `max_bytes`, errors, or
/// times out, and strips `content-encoding`, `content-length`, and `transfer-encoding`
/// whenever the buffered body is truncated or replaced so downstream framing and
/// decompression never see mismatched headers.
pub(super) async fn buffer_400_for_rejection_check<F>(
    response: ProxyResponse,
    max_bytes: usize,
    timeout: std::time::Duration,
    is_rejection: F,
) -> (ProxyResponse, bool)
where
    F: FnOnce(&[u8]) -> bool,
{
    let status = response.status();
    let mut headers = response.headers().clone();
    let (mut body, truncated_or_incomplete) =
        read_bounded_prefix_with_timeout(response, max_bytes, timeout).await;

    let decoded_for_check = if truncated_or_incomplete {
        let has_content_encoding = get_content_encoding(&headers).is_some();
        let decoded_prefix =
            match get_content_encoding(&headers) {
                Some(encoding) if !body.is_empty() => {
                    match crate::proxy::content_encoding::read_stream_decoded_prefix(
                        &encoding,
                        futures::stream::once(futures::future::ready(Ok::<Bytes, std::io::Error>(
                            body.clone(),
                        ))),
                        max_bytes,
                        max_bytes,
                    )
                    .await
                    {
                        Ok(crate::proxy::content_encoding::PrefixDecompressResult::Decoded(
                            plain,
                        )) if !plain.is_empty() => Some(plain),
                        _ => None,
                    }
                }
                _ => None,
            };
        crate::proxy::response_processor::strip_entity_headers_for_rebuilt_body(&mut headers);
        if let Some(plain) = decoded_prefix {
            body = Bytes::from(plain);
        } else if has_content_encoding {
            // Never strip `content-encoding` while forwarding raw compressed/undecodable bytes.
            body = Bytes::new();
        }
        None
    } else {
        get_content_encoding(&headers).and_then(|encoding| {
            decompress_body_with_limit(&encoding, &body, max_bytes)
                .ok()
                .flatten()
        })
    };

    let rejected = is_rejection(decoded_for_check.as_deref().unwrap_or(&body));
    (ProxyResponse::buffered(status, headers, body), rejected)
}

/// 判断响应是不是在拒绝压缩体。要看正文时会读完它，所以连同可继续使用的响应一起返回。
async fn detect_compression_rejection(response: ProxyResponse) -> (ProxyResponse, bool) {
    match response.status() {
        http::StatusCode::UNSUPPORTED_MEDIA_TYPE => return (response, true),
        http::StatusCode::BAD_REQUEST => {}
        _ => return (response, false),
    }
    buffer_400_for_rejection_check(
        response,
        MAX_RESPONSE_BODY_BYTES,
        REJECTION_BODY_TIMEOUT,
        is_compression_rejection,
    )
    .await
}

/// 400 的正文是不是说压缩体有问题。
///
/// ChatGPT 后端对部分合法的 zstd 体只回 `{"detail":"Bad Request"}`，同样的内容发原文就成功
/// （openai/codex#60594、#61489，像是局部膨胀比过高），正常的参数错误都带具体说明。
pub(super) fn is_compression_rejection(body: &[u8]) -> bool {
    let Ok(body) = serde_json::from_slice::<Value>(body) else {
        return false;
    };
    if body.get("detail").and_then(Value::as_str) == Some("Bad Request") {
        return true;
    }
    let error = body.get("error").unwrap_or(&body);
    ["code", "message", "detail"]
        .iter()
        .filter_map(|field| error.get(field).and_then(Value::as_str))
        .map(str::to_ascii_lowercase)
        .any(|text| {
            ["content-encoding", "body_encoding", "zstd", "decompress"]
                .iter()
                .any(|marker| text.contains(marker))
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;
    use std::time::Duration;

    #[tokio::test]
    async fn buffer_400_preserves_prefix_and_strips_stale_headers_over_cap() {
        let full = vec![b'x'; 80 * 1024];
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::CONTENT_LENGTH,
            http::HeaderValue::from_str(&full.len().to_string()).unwrap(),
        );
        headers.insert(
            http::header::CONTENT_TYPE,
            http::HeaderValue::from_static("text/plain"),
        );
        let chunks: Vec<Result<Bytes, std::io::Error>> = full
            .chunks(16 * 1024)
            .map(|c| Ok(Bytes::copy_from_slice(c)))
            .collect();
        let resp = ProxyResponse::streamed(
            http::StatusCode::BAD_REQUEST,
            headers,
            futures::stream::iter(chunks),
        );

        let (buffered, rejected) = buffer_400_for_rejection_check(
            resp,
            64 * 1024,
            Duration::from_secs(5),
            is_compression_rejection,
        )
        .await;
        assert!(!rejected);
        assert!(buffered
            .headers()
            .get(http::header::CONTENT_LENGTH)
            .is_none());
        assert!(buffered
            .headers()
            .get(http::header::CONTENT_ENCODING)
            .is_none());
        assert_eq!(
            buffered.headers().get(http::header::CONTENT_TYPE).unwrap(),
            "text/plain"
        );
        let body = buffered.bytes_with_limit(128 * 1024).await.unwrap();
        assert_eq!(body.len(), 64 * 1024);
        assert_eq!(body.as_ref(), &full[..64 * 1024]);
    }

    #[tokio::test]
    async fn buffer_400_strips_content_encoding_and_length_on_truncated_gzip_or_timeout() {
        // Case 1: gzip response exceeding the 64 KiB compressed cap -> strips stale headers and
        // preserves decoded plaintext prefix.
        let mut plain = Vec::with_capacity(140 * 1024);
        plain.extend_from_slice(b"err-line-000000-payload-data\n");
        let mut state: u64 = 0x9e37_79b9_7f4a_7c15;
        while plain.len() < 128 * 1024 {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            // High-entropy printable ASCII so gzip output reliably exceeds 64 KiB.
            plain.push(b'!' + ((state % 94) as u8));
        }
        let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(&plain).unwrap();
        let compressed = encoder.finish().unwrap();
        assert!(compressed.len() > 64 * 1024);

        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::CONTENT_ENCODING,
            http::HeaderValue::from_static("gzip"),
        );
        headers.insert(
            http::header::CONTENT_LENGTH,
            http::HeaderValue::from_str(&compressed.len().to_string()).unwrap(),
        );
        let resp = ProxyResponse::buffered(
            http::StatusCode::BAD_REQUEST,
            headers,
            Bytes::from(compressed),
        );

        let (buffered, rejected) = buffer_400_for_rejection_check(
            resp,
            64 * 1024,
            Duration::from_secs(5),
            is_compression_rejection,
        )
        .await;
        assert!(!rejected);
        assert!(buffered
            .headers()
            .get(http::header::CONTENT_ENCODING)
            .is_none());
        assert!(buffered
            .headers()
            .get(http::header::CONTENT_LENGTH)
            .is_none());
        let body = buffered.bytes_with_limit(128 * 1024).await.unwrap();
        assert!(!body.is_empty());
        assert!(body.starts_with(b"err-line-000000-payload-data\n"));

        // Case 2: stalled gzip stream whose partial compressed prefix cannot be decoded ->
        // strips stale entity headers and clears body instead of forwarding raw compressed bytes
        // as plaintext.
        let mut stalled_headers = http::HeaderMap::new();
        stalled_headers.insert(
            http::header::CONTENT_ENCODING,
            http::HeaderValue::from_static("gzip"),
        );
        stalled_headers.insert(
            http::header::CONTENT_LENGTH,
            http::HeaderValue::from_static("9999"),
        );
        let stalled_stream = async_stream::stream! {
            yield Ok::<Bytes, std::io::Error>(Bytes::from_static(&[0x1f, 0x8b, 0x08, 0x00, 0xde, 0xad]));
            futures::future::pending::<()>().await;
        };
        let stalled = ProxyResponse::streamed(
            http::StatusCode::BAD_REQUEST,
            stalled_headers,
            stalled_stream,
        );
        let (buffered, rejected) = buffer_400_for_rejection_check(
            stalled,
            64 * 1024,
            Duration::from_millis(30),
            is_compression_rejection,
        )
        .await;
        assert!(!rejected);
        assert!(buffered
            .headers()
            .get(http::header::CONTENT_ENCODING)
            .is_none());
        assert!(buffered
            .headers()
            .get(http::header::CONTENT_LENGTH)
            .is_none());
        let body = buffered.bytes_with_limit(64 * 1024).await.unwrap();
        assert!(
            body.is_empty(),
            "undecodable compressed prefix must not be forwarded as plaintext"
        );

        // Case 3: stalled uncompressed stream timeout -> keeps plaintext prefix & strips stale length.
        let mut plain_stalled_headers = http::HeaderMap::new();
        plain_stalled_headers.insert(
            http::header::CONTENT_LENGTH,
            http::HeaderValue::from_static("9999"),
        );
        let plain_stalled_stream = async_stream::stream! {
            yield Ok::<Bytes, std::io::Error>(Bytes::from_static(b"partial-error"));
            futures::future::pending::<()>().await;
        };
        let plain_stalled = ProxyResponse::streamed(
            http::StatusCode::BAD_REQUEST,
            plain_stalled_headers,
            plain_stalled_stream,
        );
        let (buffered, rejected) = buffer_400_for_rejection_check(
            plain_stalled,
            64 * 1024,
            Duration::from_millis(30),
            is_compression_rejection,
        )
        .await;
        assert!(!rejected);
        assert!(buffered
            .headers()
            .get(http::header::CONTENT_LENGTH)
            .is_none());
        let body = buffered.bytes_with_limit(64 * 1024).await.unwrap();
        assert_eq!(body.as_ref(), b"partial-error");
    }
}
