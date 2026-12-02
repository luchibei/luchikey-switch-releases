//! Hyper-based HTTP client for proxy forwarding
//!
//! Uses raw TCP/TLS writes to preserve exact original header name casing.
//! Supports HTTP CONNECT tunneling through upstream proxies.
//! Falls back to hyper-util Client (title-case headers) when raw write is not feasible.

use super::ProxyError;
use bytes::Bytes;
use futures::{stream::Stream, StreamExt};
use http_body_util::BodyExt;
use hyper_rustls::HttpsConnectorBuilder;
use hyper_util::{client::legacy::Client, rt::TokioExecutor};
use std::collections::{HashMap, VecDeque};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

/// Our own header case map: maps lowercase header name → original wire-casing bytes.
///
/// This is a backup mechanism independent of hyper's internal `HeaderCaseMap` (which is
/// `pub(crate)` and cannot be directly inspected or constructed from outside hyper).
///
/// Populated in `server.rs` by peeking at raw TCP bytes before hyper parses them.
/// Used in `send_request` to manually write headers with original casing when hyper's
/// own mechanism fails.
#[derive(Clone, Debug, Default)]
pub(crate) struct OriginalHeaderCases {
    /// Ordered list of (lowercase_name, original_wire_bytes) pairs.
    /// Multiple entries with the same name are allowed (for repeated headers).
    pub cases: Vec<(String, Vec<u8>)>,
}

impl OriginalHeaderCases {
    /// Parse raw HTTP request bytes (from TcpStream::peek) to extract original header casings.
    pub fn from_raw_bytes(buf: &[u8]) -> Self {
        let mut headers_buf = [httparse::EMPTY_HEADER; 128];
        let mut req = httparse::Request::new(&mut headers_buf);
        // We don't care if parsing is partial — we just want the header names we can get
        let _ = req.parse(buf);

        let mut cases = Vec::new();
        for header in req.headers.iter() {
            if header.name.is_empty() {
                break;
            }
            cases.push((
                header.name.to_ascii_lowercase(),
                header.name.as_bytes().to_vec(),
            ));
        }

        Self { cases }
    }
}

type HyperClient = Client<
    hyper_rustls::HttpsConnector<hyper_util::client::legacy::connect::HttpConnector>,
    http_body_util::Full<Bytes>,
>;

fn global_tls_client_config() -> &'static Arc<rustls::ClientConfig> {
    static CONFIG: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
    CONFIG.get_or_init(|| {
        let mut root_store = rustls::RootCertStore::empty();
        // Baseline: Mozilla/webpki roots
        root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        // Native system certs (includes user-installed proxy CAs)
        let native = rustls_native_certs::load_native_certs();
        let (added, _errors) = root_store.add_parsable_certificates(native.certs);
        log::debug!("[HyperClient] TLS root store: webpki + {added} native certs");
        let config = rustls::ClientConfig::builder()
            .with_root_certificates(root_store)
            .with_no_client_auth();
        Arc::new(config)
    })
}

fn global_http_connector() -> &'static hyper_util::client::legacy::connect::HttpConnector {
    static CONNECTOR: OnceLock<hyper_util::client::legacy::connect::HttpConnector> =
        OnceLock::new();
    CONNECTOR.get_or_init(|| {
        let mut connector = hyper_util::client::legacy::connect::HttpConnector::new();
        connector.enforce_http(false);
        connector.set_nodelay(true);
        connector.set_keepalive(Some(Duration::from_secs(60)));
        connector.set_connect_timeout(Some(Duration::from_secs(30)));
        connector
    })
}

/// Lazily-initialized hyper client with header-case preservation enabled.
fn global_hyper_client() -> &'static HyperClient {
    static CLIENT: OnceLock<HyperClient> = OnceLock::new();
    CLIENT.get_or_init(|| {
        let connector = HttpsConnectorBuilder::new()
            .with_tls_config(global_tls_client_config().as_ref().clone())
            .https_or_http()
            .enable_http1()
            .wrap_connector(global_http_connector().clone());

        Client::builder(TokioExecutor::new())
            .http1_preserve_header_case(true)
            .http1_title_case_headers(true)
            .build(connector)
    })
}

/// 响应体读取上限（128 MiB）。正常非流式补全响应只有几十到几百 KiB；超过则视为
/// 上游异常或恶意 payload，直接拒绝，避免代理进程被超大响应体/压缩炸弹耗尽内存。
pub(crate) const MAX_RESPONSE_BODY_BYTES: usize = 128 * 1024 * 1024;

/// Unified response wrapper that can hold either a hyper or reqwest response.
///
/// The hyper variant is used for the main (direct) path with header-case preservation.
/// The reqwest variant is the fallback when an upstream HTTP/SOCKS5 proxy is configured.
pub enum ProxyResponse {
    Hyper(hyper::Response<hyper::body::Incoming>),
    Reqwest(reqwest::Response),
    Buffered {
        status: http::StatusCode,
        headers: http::HeaderMap,
        body: Bytes,
    },
    Streamed {
        status: http::StatusCode,
        headers: http::HeaderMap,
        stream: std::pin::Pin<Box<dyn Stream<Item = Result<Bytes, std::io::Error>> + Send>>,
    },
}

impl ProxyResponse {
    pub fn buffered(status: http::StatusCode, headers: http::HeaderMap, body: Bytes) -> Self {
        Self::Buffered {
            status,
            headers,
            body,
        }
    }

    pub fn streamed(
        status: http::StatusCode,
        headers: http::HeaderMap,
        stream: impl Stream<Item = Result<Bytes, std::io::Error>> + Send + 'static,
    ) -> Self {
        Self::Streamed {
            status,
            headers,
            stream: Box::pin(stream),
        }
    }

    pub fn status(&self) -> http::StatusCode {
        match self {
            Self::Hyper(r) => r.status(),
            Self::Reqwest(r) => r.status(),
            Self::Buffered { status, .. } | Self::Streamed { status, .. } => *status,
        }
    }

    pub fn headers(&self) -> &http::HeaderMap {
        match self {
            Self::Hyper(r) => r.headers(),
            Self::Reqwest(r) => r.headers(),
            Self::Buffered { headers, .. } | Self::Streamed { headers, .. } => headers,
        }
    }

    /// Shortcut: extract `content-type` header value as `&str`.
    pub fn content_type(&self) -> Option<&str> {
        self.headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
    }

    /// Check if the response is an SSE stream.
    pub fn is_sse(&self) -> bool {
        self.content_type()
            .map(|ct| ct.contains("text/event-stream"))
            .unwrap_or(false)
    }

    /// Check whether the response explicitly declares a JSON media type.
    pub fn is_json(&self) -> bool {
        self.content_type()
            .map(|content_type| {
                let media_type = content_type
                    .split(';')
                    .next()
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                media_type == "application/json" || media_type.ends_with("+json")
            })
            .unwrap_or(false)
    }

    /// Consume the response and collect the full body into `Bytes`, aborting the
    /// read as soon as the accumulated body exceeds `max_bytes`.
    ///
    /// 所有变体都在累积过程中逐块检查、超限即断开（drop stream 中止上游连接），
    /// 而不是先收满再比较——否则超大明文 body 仍会完整进入内存，限制形同虚设。
    pub async fn bytes_with_limit(self, max_bytes: usize) -> Result<Bytes, ProxyError> {
        match self {
            Self::Buffered { body, .. } => {
                // 调用方已把 body 完整缓冲，无法中途截停，只能事后比较
                if body.len() > max_bytes {
                    return Err(ProxyError::ResponseBodyTooLarge(body.len()));
                }
                Ok(body)
            }
            response => {
                // Hyper / Reqwest / Streamed 统一走逐块流式累积，超预算立即报错
                let mut stream = response.bytes_stream();
                let mut body = bytes::BytesMut::new();
                while let Some(chunk) = stream.next().await {
                    let chunk = chunk.map_err(|e| {
                        ProxyError::ForwardFailed(format!("Failed to read response body: {e}"))
                    })?;
                    if body.len() + chunk.len() > max_bytes {
                        return Err(ProxyError::ResponseBodyTooLarge(body.len() + chunk.len()));
                    }
                    body.extend_from_slice(&chunk);
                }
                Ok(body.freeze())
            }
        }
    }

    /// Consume the response and return a byte-chunk stream (for SSE pass-through).
    pub fn bytes_stream(self) -> impl Stream<Item = Result<Bytes, std::io::Error>> + Send {
        use futures::StreamExt;

        match self {
            Self::Hyper(r) => {
                let body = r.into_body();
                let stream = futures::stream::unfold(body, |mut body| async {
                    match body.frame().await {
                        Some(Ok(frame)) => {
                            if let Ok(data) = frame.into_data() {
                                if data.is_empty() {
                                    Some((Ok(Bytes::new()), body))
                                } else {
                                    Some((Ok(data), body))
                                }
                            } else {
                                Some((Ok(Bytes::new()), body))
                            }
                        }
                        Some(Err(e)) => Some((
                            Err(std::io::Error::other(super::error::describe_error_chain(
                                &e,
                            ))),
                            body,
                        )),
                        None => None,
                    }
                })
                .filter(|result| {
                    futures::future::ready(!matches!(result, Ok(ref b) if b.is_empty()))
                });
                Box::pin(stream)
                    as std::pin::Pin<Box<dyn Stream<Item = Result<Bytes, std::io::Error>> + Send>>
            }
            Self::Reqwest(r) => {
                let stream = r.bytes_stream().map(|r| {
                    r.map_err(|e| std::io::Error::other(super::error::describe_reqwest_error(e)))
                });
                Box::pin(stream)
            }
            Self::Buffered { body, .. } => Box::pin(futures::stream::once(async move { Ok(body) }))
                as std::pin::Pin<Box<dyn Stream<Item = Result<Bytes, std::io::Error>> + Send>>,
            Self::Streamed { stream, .. } => stream,
        }
    }
}

/// Send an HTTP request with header-case preservation.
///
/// Uses a two-tier strategy:
/// 1. Primary: raw HTTP/1.1 write via TLS stream with exact original header casing
///    (from `OriginalHeaderCases` captured by peek in server.rs), then hand off to
///    hyper for response parsing.
/// 2. Fallback: hyper-util Client with `title_case_headers(true)` when raw write
///    isn't feasible (e.g., missing original cases).
///
/// The caller is expected to include `Host` in the supplied `headers` at the
/// correct position.
///
/// `proxy_url`: optional upstream HTTP proxy URL (e.g. `http://127.0.0.1:7890`).
/// When set, the raw write path uses HTTP CONNECT tunneling through the proxy,
/// so header-case preservation works even when an upstream proxy is configured.
///
/// `log_display` is a caller-supplied, already-sanitized string used only for
/// logging; this layer never derives a log value from the raw `uri`.
#[allow(clippy::too_many_arguments)]
pub async fn send_request(
    uri: http::Uri,
    log_display: &str,
    method: http::Method,
    mut headers: http::HeaderMap,
    original_extensions: http::Extensions,
    mut body: Vec<u8>,
    timeout: std::time::Duration,
    proxy_url: Option<&str>,
) -> Result<ProxyResponse, ProxyError> {
    super::request_compression::maybe_compress_request_body(&uri, &method, &mut headers, &mut body);
    // Extract our own OriginalHeaderCases if available
    let original_cases = original_extensions.get::<OriginalHeaderCases>().cloned();
    let has_cases = original_cases
        .as_ref()
        .map(|c| !c.cases.is_empty())
        .unwrap_or(false);
    log::debug!(
        "[HyperClient] Sending request: target={}, header_count={}, \
         has_host={}, has_original_cases={has_cases}, proxy={:?}",
        log_display,
        headers.len(),
        headers.contains_key(http::header::HOST),
        proxy_url.map(super::http_client::mask_url),
    );

    let deadline = tokio::time::Instant::now() + timeout;

    if let Some(original_cases) = original_cases
        .as_ref()
        .filter(|cases| !cases.cases.is_empty())
    {
        // Primary path: use raw write + hyper handshake for exact header casing.
        // Do NOT fall back to `global_hyper_client()` on I/O failure: the request may
        // already have reached a billing upstream, and retrying with a fresh timeout
        // would risk double-billing and 2x timeout amplification.
        return tokio::time::timeout_at(
            deadline,
            send_raw_request(&uri, &method, &headers, original_cases, &body, proxy_url),
        )
        .await
        .map_err(|_| ProxyError::Timeout(format!("请求超时: {}s", timeout.as_secs())))?;
    }

    if proxy_url.is_some() {
        return Err(ProxyError::ForwardFailed(
            "Proxy request requires original header cases for CONNECT tunnel".to_string(),
        ));
    }

    // Fallback when caller supplied no OriginalHeaderCases (direct only)
    let mut req = http::Request::builder()
        .method(method)
        .uri(&uri)
        .body(http_body_util::Full::new(Bytes::from(body)))
        .map_err(|e| ProxyError::ForwardFailed(format!("Failed to build request: {e}")))?;

    *req.headers_mut() = headers;
    *req.extensions_mut() = original_extensions;

    let client = global_hyper_client();
    let resp = tokio::time::timeout_at(deadline, client.request(req))
        .await
        .map_err(|_| ProxyError::Timeout(format!("请求超时: {}s", timeout.as_secs())))?
        .map_err(|e| {
            ProxyError::ForwardFailed(format!(
                "上游请求失败: {}",
                super::error::describe_error_chain(&e)
            ))
        })?;

    Ok(ProxyResponse::Hyper(resp))
}

/// TCP or TLS stream returned by `connect_via_proxy`.
///
/// When the proxy URL uses `https://`, the connection to the proxy itself is
/// TLS-wrapped before sending the CONNECT request.  The enum lets
/// `send_raw_request` work with either variant generically.
enum ProxyStream {
    Tcp(tokio::net::TcpStream),
    Tls(Box<tokio_rustls::client::TlsStream<tokio::net::TcpStream>>),
}

impl tokio::io::AsyncRead for ProxyStream {
    fn poll_read(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut() {
            ProxyStream::Tcp(s) => std::pin::Pin::new(s).poll_read(cx, buf),
            ProxyStream::Tls(s) => std::pin::Pin::new(s).poll_read(cx, buf),
        }
    }
}

impl tokio::io::AsyncWrite for ProxyStream {
    fn poll_write(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        match self.get_mut() {
            ProxyStream::Tcp(s) => std::pin::Pin::new(s).poll_write(cx, buf),
            ProxyStream::Tls(s) => std::pin::Pin::new(s).poll_write(cx, buf),
        }
    }

    fn poll_flush(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut() {
            ProxyStream::Tcp(s) => std::pin::Pin::new(s).poll_flush(cx),
            ProxyStream::Tls(s) => std::pin::Pin::new(s).poll_flush(cx),
        }
    }

    fn poll_shutdown(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut() {
            ProxyStream::Tcp(s) => std::pin::Pin::new(s).poll_shutdown(cx),
            ProxyStream::Tls(s) => std::pin::Pin::new(s).poll_shutdown(cx),
        }
    }
}

const POOL_IDLE_TIMEOUT: Duration = Duration::from_secs(45);
const POOL_MAX_IDLE_PER_KEY: usize = 16;
const POOL_MAX_IDLE_TOTAL: usize = 64;

enum UpstreamStream {
    Plain(ProxyStream),
    Tls(Box<tokio_rustls::client::TlsStream<ProxyStream>>),
}

impl tokio::io::AsyncRead for UpstreamStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            Self::Plain(s) => Pin::new(s).poll_read(cx, buf),
            Self::Tls(s) => Pin::new(s).poll_read(cx, buf),
        }
    }
}

impl tokio::io::AsyncWrite for UpstreamStream {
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

impl UpstreamStream {
    /// Non-blocking liveness probe through `UpstreamStream::poll_read`.
    /// Polling through `tokio_rustls` rather than raw `TcpStream::try_read` ensures
    /// post-handshake TLS 1.3 `NewSessionTicket` records are consumed transparently
    /// and never trigger false dirty-connection evictions.
    fn is_reusable_idle(&mut self) -> bool {
        use tokio::io::AsyncRead;

        let waker = futures::task::noop_waker_ref();
        let mut cx = Context::from_waker(waker);
        let mut probe = [0u8; 1];
        let mut buf = tokio::io::ReadBuf::new(&mut probe);
        match Pin::new(self).poll_read(&mut cx, &mut buf) {
            Poll::Pending => true,
            Poll::Ready(Ok(())) | Poll::Ready(Err(_)) => false,
        }
    }
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct PoolKey {
    scheme: String,
    host: String,
    port: u16,
    proxy_url: Option<String>,
}

impl PoolKey {
    fn new(scheme: &str, host: &str, port: u16, proxy_url: Option<&str>) -> Self {
        Self {
            scheme: scheme.to_ascii_lowercase(),
            host: host.to_ascii_lowercase(),
            port,
            proxy_url: proxy_url.map(|p| p.to_string()),
        }
    }
}

struct PooledConn {
    stream: UpstreamStream,
    returned_at: Instant,
}

struct RawConnectionPool {
    idle_timeout: Duration,
    max_idle_per_key: usize,
    max_idle_total: usize,
    inner: Mutex<HashMap<PoolKey, VecDeque<PooledConn>>>,
}

impl RawConnectionPool {
    fn with_config(idle_timeout: Duration, max_idle_per_key: usize, max_idle_total: usize) -> Self {
        Self {
            idle_timeout,
            max_idle_per_key,
            max_idle_total,
            inner: Mutex::new(HashMap::new()),
        }
    }

    fn evict_expired_locked(
        guard: &mut HashMap<PoolKey, VecDeque<PooledConn>>,
        now: Instant,
        idle_timeout: Duration,
    ) -> usize {
        let mut evicted = 0usize;
        guard.retain(|_, queue| {
            while queue
                .front()
                .is_some_and(|entry| now.duration_since(entry.returned_at) >= idle_timeout)
            {
                queue.pop_front();
                evicted += 1;
            }
            !queue.is_empty()
        });
        evicted
    }

    fn take(&self, key: &PoolKey) -> Option<UpstreamStream> {
        let now = Instant::now();
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let evicted = Self::evict_expired_locked(&mut guard, now, self.idle_timeout);
        if evicted > 0 {
            log::debug!("[HyperClient] Pool evicted {evicted} expired idle connection(s)");
        }
        let queue = guard.get_mut(key)?;
        let mut selected = None;
        while let Some(mut entry) = queue.pop_back() {
            if entry.stream.is_reusable_idle() {
                selected = Some(entry.stream);
                break;
            }
        }
        if queue.is_empty() {
            guard.remove(key);
        }
        if selected.is_some() {
            log::debug!("[HyperClient] Pool hit for {}:{}", key.host, key.port);
        }
        selected
    }

    fn put(&self, key: PoolKey, mut stream: UpstreamStream) {
        if self.max_idle_per_key == 0 || self.max_idle_total == 0 {
            return;
        }
        if !stream.is_reusable_idle() {
            return;
        }
        let now = Instant::now();
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        Self::evict_expired_locked(&mut guard, now, self.idle_timeout);

        let queue = guard.entry(key).or_default();
        while queue.len() >= self.max_idle_per_key {
            queue.pop_front();
        }
        queue.push_back(PooledConn {
            stream,
            returned_at: now,
        });

        let mut total: usize = guard.values().map(|q| q.len()).sum();
        while total > self.max_idle_total {
            let oldest_key = guard
                .iter()
                .filter_map(|(k, q)| q.front().map(|entry| (k.clone(), entry.returned_at)))
                .min_by_key(|(_, returned_at)| *returned_at)
                .map(|(k, _)| k);
            let Some(victim_key) = oldest_key else {
                break;
            };
            if let Some(victim_queue) = guard.get_mut(&victim_key) {
                if victim_queue.pop_front().is_some() {
                    total -= 1;
                }
                if victim_queue.is_empty() {
                    guard.remove(&victim_key);
                }
            }
        }
    }

    fn clear(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.clear();
    }

    #[cfg(test)]
    fn idle_len(&self) -> usize {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.values().map(|q| q.len()).sum()
    }
}

fn global_raw_pool() -> &'static Arc<RawConnectionPool> {
    static POOL: OnceLock<Arc<RawConnectionPool>> = OnceLock::new();
    POOL.get_or_init(|| {
        Arc::new(RawConnectionPool::with_config(
            POOL_IDLE_TIMEOUT,
            POOL_MAX_IDLE_PER_KEY,
            POOL_MAX_IDLE_TOTAL,
        ))
    })
}

/// 全局代理配置变更时立刻清空 raw HTTP 连接池，避免后续请求复用旧代理隧道或旧直连句柄。
pub(crate) fn clear_raw_pool() {
    global_raw_pool().clear();
}

async fn open_upstream_stream(
    scheme: &str,
    host: &str,
    port: u16,
    proxy_url: Option<&str>,
) -> Result<UpstreamStream, ProxyError> {
    let stream = if let Some(proxy) = proxy_url {
        connect_via_proxy(proxy, host, port).await?
    } else {
        ProxyStream::Tcp(connect_direct(host, port).await?)
    };

    if scheme.eq_ignore_ascii_case("https") {
        let tls_connector = global_tls_connector();
        let clean_host = host
            .strip_prefix('[')
            .and_then(|s| s.strip_suffix(']'))
            .unwrap_or(host);
        let server_name = rustls::pki_types::ServerName::try_from(clean_host.to_string())
            .map_err(|e| ProxyError::ForwardFailed(format!("Invalid server name: {e}")))?;
        let tls_stream = tls_connector
            .connect(server_name, stream)
            .await
            .map_err(|e| {
                ProxyError::ForwardFailed(format!(
                    "TLS handshake failed: {}",
                    super::error::describe_error_chain(&e)
                ))
            })?;
        Ok(UpstreamStream::Tls(Box::new(tls_stream)))
    } else {
        Ok(UpstreamStream::Plain(stream))
    }
}

enum StreamSendError {
    /// Failed before any request byte left for non-idempotent requests, or before
    /// any response bytes were read for idempotent requests (safe to retry on a fresh socket).
    RetryableBeforeResponse(ProxyError),
    /// Upstream already received non-idempotent request bytes, began replying,
    /// or failed in a non-stale way: never retry.
    Final(ProxyError),
}

impl StreamSendError {
    fn into_proxy_error(self) -> ProxyError {
        match self {
            Self::RetryableBeforeResponse(e) | Self::Final(e) => e,
        }
    }
}

/// Returns whether an HTTP method is idempotent under RFC 9110 §9.2.2
/// and therefore safe to retry automatically when a reused keep-alive
/// connection drops before any response byte arrives.
fn is_idempotent_method(method: &http::Method) -> bool {
    matches!(
        *method,
        http::Method::GET
            | http::Method::HEAD
            | http::Method::OPTIONS
            | http::Method::TRACE
            | http::Method::PUT
            | http::Method::DELETE
    )
}

async fn send_on_stream(
    mut stream: UpstreamStream,
    raw: &[u8],
    method: http::Method,
    request_allows_reuse: bool,
    pool_key: PoolKey,
    pool: &Arc<RawConnectionPool>,
) -> Result<ProxyResponse, StreamSendError> {
    use tokio::io::AsyncWriteExt;

    let method_idempotent = is_idempotent_method(&method);
    let mut written = 0usize;
    while written < raw.len() {
        match stream.write(&raw[written..]).await {
            Ok(0) => {
                let err = ProxyError::ForwardFailed(
                    "Write failed: unexpected EOF (wrote 0 bytes)".into(),
                );
                return Err(if written == 0 || method_idempotent {
                    StreamSendError::RetryableBeforeResponse(err)
                } else {
                    StreamSendError::Final(err)
                });
            }
            Ok(n) => written += n,
            Err(e) => {
                let err = ProxyError::ForwardFailed(format!(
                    "Write failed: {}",
                    super::error::describe_error_chain(&e)
                ));
                return Err(if written == 0 || method_idempotent {
                    StreamSendError::RetryableBeforeResponse(err)
                } else {
                    StreamSendError::Final(err)
                });
            }
        }
    }
    stream.flush().await.map_err(|e| {
        let err = ProxyError::ForwardFailed(format!(
            "Flush failed: {}",
            super::error::describe_error_chain(&e)
        ));
        if written == 0 || method_idempotent {
            StreamSendError::RetryableBeforeResponse(err)
        } else {
            StreamSendError::Final(err)
        }
    })?;

    let read_any = Arc::new(AtomicBool::new(false));
    let filtered = WriteFilter::new(stream, Arc::clone(&read_any));
    do_hyper_response_pooled(
        filtered,
        method,
        request_allows_reuse,
        pool_key,
        Arc::clone(pool),
    )
    .await
    .map_err(|e| {
        if method_idempotent && !read_any.load(Ordering::Acquire) {
            StreamSendError::RetryableBeforeResponse(e)
        } else {
            StreamSendError::Final(e)
        }
    })
}

/// Send request via raw TCP/TLS with exact original header casing and pooled keep-alive reuse.
///
/// When `proxy_url` is provided, establishes an HTTP CONNECT tunnel through
/// the proxy first, then performs TLS + raw write through the tunnel.
/// This preserves header casing even when an upstream proxy is configured.
async fn send_raw_request(
    uri: &http::Uri,
    method: &http::Method,
    headers: &http::HeaderMap,
    original_cases: &OriginalHeaderCases,
    body: &[u8],
    proxy_url: Option<&str>,
) -> Result<ProxyResponse, ProxyError> {
    let resolved_proxy;
    let effective_proxy = match proxy_url {
        Some(explicit) => Some(explicit),
        None => {
            resolved_proxy = crate::proxy::http_client::effective_proxy_url_for(&uri.to_string());
            resolved_proxy.as_deref()
        }
    };
    send_raw_request_with_pool(
        uri,
        method,
        headers,
        original_cases,
        body,
        effective_proxy,
        global_raw_pool(),
    )
    .await
}

async fn send_raw_request_with_pool(
    uri: &http::Uri,
    method: &http::Method,
    headers: &http::HeaderMap,
    original_cases: &OriginalHeaderCases,
    body: &[u8],
    proxy_url: Option<&str>,
    pool: &Arc<RawConnectionPool>,
) -> Result<ProxyResponse, ProxyError> {
    let scheme = uri.scheme_str().unwrap_or("https");
    let host = uri
        .host()
        .ok_or_else(|| ProxyError::ForwardFailed("URI has no host".into()))?;
    let port = uri
        .port_u16()
        .unwrap_or(if scheme == "https" { 443 } else { 80 });
    let path_and_query = uri.path_and_query().map(|pq| pq.as_str()).unwrap_or("/");

    let request_allows_reuse = !is_upgrade_request(headers);
    let raw = build_raw_request_with_reuse(
        method,
        path_and_query,
        headers,
        original_cases,
        body,
        request_allows_reuse,
    );

    let pool_key = PoolKey::new(scheme, host, port, proxy_url);
    let (stream, reused) = if request_allows_reuse {
        if let Some(pooled) = pool.take(&pool_key) {
            (pooled, true)
        } else {
            (
                open_upstream_stream(scheme, host, port, proxy_url).await?,
                false,
            )
        }
    } else {
        (
            open_upstream_stream(scheme, host, port, proxy_url).await?,
            false,
        )
    };

    match send_on_stream(
        stream,
        &raw,
        method.clone(),
        request_allows_reuse,
        pool_key.clone(),
        pool,
    )
    .await
    {
        Ok(resp) => Ok(resp),
        Err(StreamSendError::RetryableBeforeResponse(err)) if reused => {
            log::debug!(
                "[HyperClient] Stale pooled connection failed before any response bytes, retrying fresh: {err}"
            );
            let fresh = open_upstream_stream(scheme, host, port, proxy_url).await?;
            send_on_stream(
                fresh,
                &raw,
                method.clone(),
                request_allows_reuse,
                pool_key,
                pool,
            )
            .await
            .map_err(StreamSendError::into_proxy_error)
        }
        Err(err) => Err(err.into_proxy_error()),
    }
}

/// Open a direct TCP connection to `host:port` with Happy Eyeballs.
///
/// `TcpStream::connect` tries every resolved address one after another and only
/// moves on when the OS gives up on the current one (about 75s per address on
/// macOS, about 21s on Windows). Hosts that publish AAAA records unreachable from
/// the user's network (e.g. two dead IPv6 addresses in front of a working IPv4)
/// then stall every request for minutes before the first byte goes out. Reuse
/// hyper-util's connector, which races the other address family after 300ms the
/// same way curl and browsers do.
async fn connect_direct(host: &str, port: u16) -> Result<tokio::net::TcpStream, ProxyError> {
    use tower::Service;

    // `host` comes from `http::Uri::host()` or `url::Url::host_str()`, which keeps IPv6 literals bracketed.
    let dst: http::Uri = format!("http://{host}:{port}/")
        .parse()
        .map_err(|e| ProxyError::ForwardFailed(format!("Invalid upstream address: {e}")))?;
    let mut connector = global_http_connector().clone();
    std::future::poll_fn(|cx| connector.poll_ready(cx))
        .await
        .map_err(|e| {
            ProxyError::ForwardFailed(format!(
                "TCP connect failed: {}",
                super::error::describe_error_chain(&e)
            ))
        })?;
    let io = connector.call(dst).await.map_err(|e| {
        ProxyError::ForwardFailed(format!(
            "TCP connect failed: {}",
            super::error::describe_error_chain(&e)
        ))
    })?;
    Ok(io.into_inner())
}

fn percent_decode_component(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Establish a connection through an HTTP CONNECT proxy tunnel.
///
/// 1. Connect TCP to the proxy server (TLS-wrapped when `https://` proxy)
/// 2. Send `CONNECT host:port HTTP/1.1` with optional `Proxy-Authorization`
/// 3. Read the proxy's 200 response (407 → `AuthError`)
/// 4. Return the tunneled stream (ready for target TLS handshake + raw write)
async fn connect_via_proxy(
    proxy_url: &str,
    target_host: &str,
    target_port: u16,
) -> Result<ProxyStream, ProxyError> {
    use base64::Engine;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    let parsed = url::Url::parse(proxy_url)
        .map_err(|e| ProxyError::ForwardFailed(format!("Invalid proxy URL: {e}")))?;

    let proxy_host = parsed
        .host_str()
        .ok_or_else(|| ProxyError::ForwardFailed("Proxy URL has no host".into()))?
        .to_string();
    let is_https = parsed.scheme() == "https";
    let proxy_port = parsed.port().unwrap_or(if is_https { 443 } else { 80 });

    // Build Proxy-Authorization header if credentials are present (percent-decoded per RFC 3986)
    let proxy_auth = if !parsed.username().is_empty() || parsed.password().is_some() {
        let user = percent_decode_component(parsed.username());
        let password = percent_decode_component(parsed.password().unwrap_or(""));
        let credentials = format!("{user}:{password}");
        let encoded = base64::engine::general_purpose::STANDARD.encode(credentials);
        Some(format!("Proxy-Authorization: Basic {encoded}\r\n"))
    } else {
        None
    };

    // Connect to the proxy using Happy Eyeballs + nodelay/keepalive
    let tcp = connect_direct(&proxy_host, proxy_port).await?;

    const PROXY_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(30);
    tokio::time::timeout(PROXY_HANDSHAKE_TIMEOUT, async move {
        // Wrap with TLS if the proxy URL uses https://
        let mut stream: ProxyStream = if is_https {
            let tls_connector = global_tls_connector();
            let clean_proxy_host = proxy_host
                .strip_prefix('[')
                .and_then(|s| s.strip_suffix(']'))
                .unwrap_or(&proxy_host);
            let server_name = rustls::pki_types::ServerName::try_from(clean_proxy_host.to_string())
                .map_err(|e| ProxyError::ForwardFailed(format!("Invalid proxy server name: {e}")))?;
            let tls_stream = tls_connector.connect(server_name, tcp).await.map_err(|e| {
                ProxyError::ForwardFailed(format!(
                    "Proxy TLS handshake failed: {}",
                    super::error::describe_error_chain(&e)
                ))
            })?;
            ProxyStream::Tls(Box::new(tls_stream))
        } else {
            ProxyStream::Tcp(tcp)
        };

        // Send CONNECT request
        let mut connect_req = format!(
            "CONNECT {target_host}:{target_port} HTTP/1.1\r\n\
             Host: {target_host}:{target_port}\r\n"
        );
        if let Some(auth) = &proxy_auth {
            connect_req.push_str(auth);
        }
        connect_req.push_str("\r\n");

        stream
            .write_all(connect_req.as_bytes())
            .await
            .map_err(|e| {
                ProxyError::ForwardFailed(format!(
                    "CONNECT write failed: {}",
                    super::error::describe_error_chain(&e)
                ))
            })?;
        stream.flush().await.map_err(|e| {
            ProxyError::ForwardFailed(format!(
                "CONNECT flush failed: {}",
                super::error::describe_error_chain(&e)
            ))
        })?;

        // Read the proxy's response status line
        let mut reader = BufReader::new(&mut stream);
        let mut status_line = String::new();
        let status_read = reader.read_line(&mut status_line).await.map_err(|e| {
            ProxyError::ForwardFailed(format!(
                "CONNECT read failed: {}",
                super::error::describe_error_chain(&e)
            ))
        })?;
        if status_read == 0 {
            return Err(ProxyError::ForwardFailed(
                "Proxy CONNECT closed before status line".to_string(),
            ));
        }

        // Expect "HTTP/1.1 200..." or "HTTP/1.0 200..." (reason-phrase optional)
        let status_code = status_line.split_whitespace().nth(1).unwrap_or("");
        if status_code != "200" {
            if status_code == "407" {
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

        // Drain remaining response headers (until empty line), bounded for safety
        const MAX_CONNECT_HEADER_LINES: usize = 64;
        const MAX_CONNECT_HEADER_BYTES: usize = 64 * 1024;
        let mut header_bytes = 0usize;
        let mut line_count = 0usize;
        loop {
            let mut line = String::new();
            let n = reader.read_line(&mut line).await.map_err(|e| {
                ProxyError::ForwardFailed(format!(
                    "CONNECT header read: {}",
                    super::error::describe_error_chain(&e)
                ))
            })?;
            if n == 0 {
                return Err(ProxyError::ForwardFailed(
                    "Proxy CONNECT closed unexpectedly while reading headers".to_string(),
                ));
            }
            header_bytes = header_bytes.saturating_add(n);
            line_count += 1;
            if line_count > MAX_CONNECT_HEADER_LINES || header_bytes > MAX_CONNECT_HEADER_BYTES {
                return Err(ProxyError::ForwardFailed(
                    "Proxy CONNECT response headers exceeded limit".to_string(),
                ));
            }
            if line.trim().is_empty() {
                break;
            }
        }
        // BufReader might have buffered data; drop it to get raw stream back.
        drop(reader);

        log::debug!(
            "[HyperClient] CONNECT tunnel established via {proxy_host}:{proxy_port} -> {target_host}:{target_port}"
        );

        Ok(stream)
    })
    .await
    .map_err(|_| ProxyError::Timeout("代理 CONNECT 握手超时 (30s)".to_string()))?
}

/// Lazily-initialized TLS connector for raw connections.
///
/// Loads both webpki roots AND native system certificates so that
/// proxy MITM CAs (e.g. Clash, mitmproxy) installed in the system
/// keychain are trusted through the CONNECT tunnel.
fn global_tls_connector() -> &'static tokio_rustls::TlsConnector {
    static CONNECTOR: OnceLock<tokio_rustls::TlsConnector> = OnceLock::new();
    CONNECTOR
        .get_or_init(|| tokio_rustls::TlsConnector::from(Arc::clone(global_tls_client_config())))
}

fn header_has_token(value: &http::HeaderValue, target: &str) -> bool {
    value
        .to_str()
        .ok()
        .map(|s| {
            s.split(',')
                .any(|tok| tok.trim().eq_ignore_ascii_case(target))
        })
        .unwrap_or(false)
}

fn is_upgrade_request(headers: &http::HeaderMap) -> bool {
    if headers.contains_key(http::header::UPGRADE) {
        return true;
    }
    headers
        .get_all(http::header::CONNECTION)
        .iter()
        .any(|v| header_has_token(v, "upgrade"))
}

fn filter_connection_header_value(value: &[u8]) -> Option<Vec<u8>> {
    let Ok(s) = std::str::from_utf8(value) else {
        return Some(value.to_vec());
    };
    let kept: Vec<&str> = s
        .split(',')
        .map(str::trim)
        .filter(|tok| !tok.is_empty() && !tok.eq_ignore_ascii_case("close"))
        .collect();
    if kept.is_empty() {
        None
    } else {
        Some(kept.join(", ").into_bytes())
    }
}

fn push_raw_header(
    raw: &mut Vec<u8>,
    lower: &str,
    wire_name: &[u8],
    value: &[u8],
    strip_close: bool,
) {
    if strip_close && (lower == "connection" || lower == "proxy-connection") {
        let Some(filtered) = filter_connection_header_value(value) else {
            return;
        };
        raw.extend_from_slice(wire_name);
        raw.extend_from_slice(b": ");
        raw.extend_from_slice(&filtered);
        raw.extend_from_slice(b"\r\n");
        return;
    }
    raw.extend_from_slice(wire_name);
    raw.extend_from_slice(b": ");
    raw.extend_from_slice(value);
    raw.extend_from_slice(b"\r\n");
}

fn build_raw_request_with_reuse(
    method: &http::Method,
    path_and_query: &str,
    headers: &http::HeaderMap,
    original_cases: &OriginalHeaderCases,
    body: &[u8],
    strip_close: bool,
) -> Vec<u8> {
    let mut raw = Vec::with_capacity(4096 + body.len());

    // Request line
    raw.extend_from_slice(method.as_str().as_bytes());
    raw.extend_from_slice(b" ");
    raw.extend_from_slice(path_and_query.as_bytes());
    raw.extend_from_slice(b" HTTP/1.1\r\n");

    let mut value_cursor: HashMap<String, usize> =
        HashMap::with_capacity(original_cases.cases.len());

    for (lower_name, orig_name_bytes) in &original_cases.cases {
        if let Ok(header_name) = http::header::HeaderName::from_bytes(lower_name.as_bytes()) {
            let all_values: Vec<_> = headers.get_all(&header_name).iter().collect();
            let cursor = value_cursor.entry(lower_name.clone()).or_insert(0);
            if let Some(value) = all_values.get(*cursor) {
                *cursor += 1;
                push_raw_header(
                    &mut raw,
                    lower_name,
                    orig_name_bytes,
                    value.as_bytes(),
                    strip_close,
                );
            }
        }
    }

    // Append proxy-added headers or additional values for multi-value headers.
    for name in headers.keys() {
        let lower = name.as_str().to_ascii_lowercase();
        let start = value_cursor.get(&lower).copied().unwrap_or(0);
        for value in headers.get_all(name).iter().skip(start) {
            push_raw_header(
                &mut raw,
                &lower,
                name.as_str().as_bytes(),
                value.as_bytes(),
                strip_close,
            );
        }
    }

    // Add Content-Length when appropriate and not framed with Transfer-Encoding
    let omit_empty_content_length = body.is_empty()
        && matches!(
            *method,
            http::Method::GET | http::Method::HEAD | http::Method::DELETE
        );
    if !headers.contains_key(http::header::CONTENT_LENGTH)
        && !headers.contains_key(http::header::TRANSFER_ENCODING)
        && !omit_empty_content_length
    {
        raw.extend_from_slice(b"Content-Length: ");
        raw.extend_from_slice(body.len().to_string().as_bytes());
        raw.extend_from_slice(b"\r\n");
    }

    // End of headers + body
    raw.extend_from_slice(b"\r\n");
    raw.extend_from_slice(body);

    raw
}

fn response_allows_reuse<B>(
    request_allows_reuse: bool,
    method: &http::Method,
    resp: &http::Response<B>,
) -> bool {
    if !request_allows_reuse {
        return false;
    }
    if resp.status() == http::StatusCode::SWITCHING_PROTOCOLS {
        return false;
    }
    let has_close = resp
        .headers()
        .get_all(http::header::CONNECTION)
        .iter()
        .any(|v| header_has_token(v, "close"));
    if has_close {
        return false;
    }
    let version_ok = match resp.version() {
        http::Version::HTTP_11 => true,
        http::Version::HTTP_10 => resp
            .headers()
            .get_all(http::header::CONNECTION)
            .iter()
            .any(|v| header_has_token(v, "keep-alive")),
        _ => false,
    };
    if !version_ok {
        return false;
    }
    let status = resp.status();
    let no_body_by_rule = *method == http::Method::HEAD
        || status.is_informational()
        || status == http::StatusCode::NO_CONTENT
        || status == http::StatusCode::NOT_MODIFIED;
    let delimited_body = resp.headers().contains_key(http::header::CONTENT_LENGTH)
        || resp.headers().contains_key(http::header::TRANSFER_ENCODING);
    no_body_by_rule || delimited_body
}

async fn do_hyper_response_pooled(
    stream: WriteFilter<UpstreamStream>,
    method: http::Method,
    request_allows_reuse: bool,
    pool_key: PoolKey,
    pool: Arc<RawConnectionPool>,
) -> Result<ProxyResponse, ProxyError> {
    let io = hyper_util::rt::TokioIo::new(stream);

    let (mut sender, conn) = hyper::client::conn::http1::Builder::new()
        .preserve_header_case(true)
        .handshake::<_, http_body_util::Full<Bytes>>(io)
        .await
        .map_err(|e| {
            ProxyError::ForwardFailed(format!(
                "Handshake failed: {}",
                super::error::describe_error_chain(&e)
            ))
        })?;

    let (done_tx, done_rx) = tokio::sync::oneshot::channel::<bool>();
    let (reuse_tx, reuse_rx) = tokio::sync::oneshot::channel::<bool>();

    tokio::spawn(async move {
        let mut conn = std::pin::pin!(conn.without_shutdown());
        let mut done_rx = done_rx;
        let mut reuse_rx = reuse_rx;
        let mut body_ok = false;
        let mut conn_parts: Option<
            hyper::client::conn::http1::Parts<hyper_util::rt::TokioIo<WriteFilter<UpstreamStream>>>,
        > = None;
        let mut allow_reuse = None;

        loop {
            if conn_parts.is_some() && body_ok && allow_reuse.is_some() {
                if allow_reuse == Some(true) {
                    if let Some(parts) = conn_parts {
                        if parts.read_buf.is_empty() {
                            let inner = parts.io.into_inner().into_inner();
                            pool.put(pool_key, inner);
                        }
                    }
                }
                return;
            }
            tokio::select! {
                res = &mut conn, if conn_parts.is_none() => {
                    match res {
                        Ok(parts) => conn_parts = Some(parts),
                        Err(e) => {
                            log::debug!("[HyperClient] raw conn driver error: {e}");
                            return;
                        }
                    }
                }
                res = &mut done_rx, if !body_ok => {
                    match res {
                        Ok(true) => body_ok = true,
                        Ok(false) | Err(_) => return,
                    }
                }
                res = &mut reuse_rx, if allow_reuse.is_none() => {
                    allow_reuse = Some(res.unwrap_or(false));
                }
            }
        }
    });

    let dummy_req = http::Request::builder()
        .method(method.clone())
        .uri("/")
        .body(http_body_util::Full::new(Bytes::new()))
        .map_err(|e| ProxyError::ForwardFailed(format!("Build dummy request: {e}")))?;

    let resp = sender.send_request(dummy_req).await.map_err(|e| {
        ProxyError::ForwardFailed(format!(
            "Response parse failed: {}",
            super::error::describe_error_chain(&e)
        ))
    })?;

    // Drop sender immediately so `conn.without_shutdown()` finishes once the response body ends.
    drop(sender);

    let can_reuse = response_allows_reuse(request_allows_reuse, &method, &resp);
    let _ = reuse_tx.send(can_reuse);

    let status = resp.status();
    let headers = resp.headers().clone();
    let body = resp.into_body();

    struct PooledBodyState {
        body: hyper::body::Incoming,
        done_tx: Option<tokio::sync::oneshot::Sender<bool>>,
    }

    let state = PooledBodyState {
        body,
        done_tx: Some(done_tx),
    };

    let byte_stream = futures::stream::unfold(state, |mut st| async move {
        loop {
            match st.body.frame().await {
                Some(Ok(frame)) => {
                    if let Ok(data) = frame.into_data() {
                        if !data.is_empty() {
                            return Some((Ok(data), st));
                        }
                    }
                }
                Some(Err(e)) => {
                    if let Some(tx) = st.done_tx.take() {
                        let _ = tx.send(false);
                    }
                    return Some((
                        Err(std::io::Error::other(super::error::describe_error_chain(
                            &e,
                        ))),
                        st,
                    ));
                }
                None => {
                    if let Some(tx) = st.done_tx.take() {
                        let _ = tx.send(true);
                    }
                    return None;
                }
            }
        }
    });

    Ok(ProxyResponse::streamed(status, headers, byte_stream))
}

/// A stream wrapper that discards all writes but passes reads through.
///
/// This lets hyper's connection driver think it sent a request (its encoded bytes
/// go to /dev/null), while correctly parsing the response that the upstream server
/// sends in reply to our raw-written request.
struct WriteFilter<S> {
    inner: S,
    read_any: Arc<AtomicBool>,
}

impl<S> WriteFilter<S> {
    fn new(inner: S, read_any: Arc<AtomicBool>) -> Self {
        Self { inner, read_any }
    }

    fn into_inner(self) -> S {
        self.inner
    }
}

impl<S: tokio::io::AsyncRead + Unpin> tokio::io::AsyncRead for WriteFilter<S> {
    fn poll_read(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        // Pass reads through to the underlying stream and mark whether any response byte arrived
        let me = self.get_mut();
        let before = buf.filled().len();
        let poll = std::pin::Pin::new(&mut me.inner).poll_read(cx, buf);
        if matches!(poll, std::task::Poll::Ready(Ok(()))) && buf.filled().len() > before {
            me.read_any.store(true, Ordering::Release);
        }
        poll
    }
}

impl<S: Unpin> tokio::io::AsyncWrite for WriteFilter<S> {
    fn poll_write(
        self: std::pin::Pin<&mut Self>,
        _cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        // Discard all writes — pretend they succeeded
        std::task::Poll::Ready(Ok(buf.len()))
    }

    fn poll_flush(
        self: std::pin::Pin<&mut Self>,
        _cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::task::Poll::Ready(Ok(()))
    }

    fn poll_shutdown(
        self: std::pin::Pin<&mut Self>,
        _cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::task::Poll::Ready(Ok(()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn buffered_with_content_type(content_type: Option<&str>) -> ProxyResponse {
        let mut headers = http::HeaderMap::new();
        if let Some(content_type) = content_type {
            headers.insert(
                http::header::CONTENT_TYPE,
                http::HeaderValue::from_str(content_type).unwrap(),
            );
        }
        ProxyResponse::buffered(http::StatusCode::OK, headers, Bytes::new())
    }

    #[test]
    fn json_content_type_detection_accepts_json_suffixes() {
        assert!(buffered_with_content_type(Some("application/json; charset=utf-8")).is_json());
        assert!(buffered_with_content_type(Some("application/problem+json")).is_json());
        assert!(!buffered_with_content_type(Some("text/event-stream")).is_json());
        assert!(!buffered_with_content_type(None).is_json());
    }

    #[tokio::test]
    async fn bytes_with_limit_rejects_oversized_buffered_response() {
        let oversized = Bytes::from(vec![0u8; MAX_RESPONSE_BODY_BYTES + 1]);
        let response =
            ProxyResponse::buffered(http::StatusCode::OK, http::HeaderMap::new(), oversized);

        let result = response.bytes_with_limit(MAX_RESPONSE_BODY_BYTES).await;
        assert!(matches!(result, Err(ProxyError::ResponseBodyTooLarge(_))));
    }

    #[tokio::test]
    async fn bytes_with_limit_rejects_oversized_streamed_response() {
        let (tx, rx) = tokio::sync::mpsc::channel::<Result<Bytes, std::io::Error>>(2);
        let stream = futures::stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|item| (item, rx))
        });
        let response =
            ProxyResponse::streamed(http::StatusCode::OK, http::HeaderMap::new(), stream);

        tokio::spawn(async move {
            let _ = tx.send(Ok(Bytes::from(vec![0u8; 64 * 1024]))).await;
            let _ = tx
                .send(Ok(Bytes::from(vec![0u8; MAX_RESPONSE_BODY_BYTES])))
                .await;
        });

        let result = response.bytes_with_limit(MAX_RESPONSE_BODY_BYTES).await;
        assert!(matches!(result, Err(ProxyError::ResponseBodyTooLarge(_))));
    }

    /// 启动一个最小 HTTP/1.1 服务器：响应 `Content-Length: body_len` 的全零 body，
    /// 分块写出并统计实际写成功的字节数（客户端断开后写入失败即停）。
    async fn spawn_fixed_body_server(
        body_len: usize,
    ) -> (u16, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let written = Arc::new(AtomicUsize::new(0));
        let written_report = written.clone();

        tokio::spawn(async move {
            let Ok((mut socket, _)) = listener.accept().await else {
                return;
            };
            // 读完请求头（内容不重要）
            let mut buf = [0u8; 4096];
            let mut filled = 0;
            loop {
                if buf[..filled].windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
                let Ok(n) = socket.read(&mut buf[filled..]).await else {
                    return;
                };
                if n == 0 {
                    return;
                }
                filled += n;
            }
            let header = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/octet-stream\r\ncontent-length: {body_len}\r\nconnection: close\r\n\r\n"
            );
            if socket.write_all(header.as_bytes()).await.is_err() {
                return;
            }
            let chunk = [0u8; 16 * 1024];
            let mut remaining = body_len;
            while remaining > 0 {
                let n = remaining.min(chunk.len());
                if socket.write_all(&chunk[..n]).await.is_err() {
                    break;
                }
                written.fetch_add(n, Ordering::SeqCst);
                remaining -= n;
            }
        });

        (port, written_report)
    }

    /// 客户端断开到服务器写入失败之间有时延（loopback 缓冲区会再吞一部分），
    /// 稍等再读计数。只要客户端真的中途截停，服务器绝不可能写出大半个 body。
    async fn assert_server_aborted_early(
        written: std::sync::Arc<std::sync::atomic::AtomicUsize>,
        body_len: usize,
    ) {
        use std::sync::atomic::Ordering;
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        let written = written.load(Ordering::SeqCst);
        assert!(
            written < body_len / 2,
            "客户端应在预算耗尽后立即断开，服务器不应写出大部分 body（实际已写 {written}/{body_len} 字节）"
        );
    }

    #[tokio::test]
    async fn bytes_with_limit_aborts_hyper_response_before_full_body_arrives() {
        const BODY_LEN: usize = 16 * 1024 * 1024;
        const LIMIT: usize = 64 * 1024;
        let (port, written) = spawn_fixed_body_server(BODY_LEN).await;

        // 构造真实的 hyper::Response<Incoming>：手工建立 http1 客户端连接
        let stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        let io = hyper_util::rt::TokioIo::new(stream);
        let (mut sender, conn) = hyper::client::conn::http1::handshake(io).await.unwrap();
        tokio::spawn(async move {
            let _ = conn.await;
        });
        let request = http::Request::builder()
            .uri(format!("http://127.0.0.1:{port}/"))
            .body(http_body_util::Empty::<Bytes>::new())
            .unwrap();
        let response = sender.send_request(request).await.unwrap();
        assert_eq!(response.status(), http::StatusCode::OK);

        let result = ProxyResponse::Hyper(response).bytes_with_limit(LIMIT).await;
        assert!(matches!(result, Err(ProxyError::ResponseBodyTooLarge(_))));

        // 关键断言：若退回"先 collect 收满再比较"，服务器会把 16 MiB 全部写完
        assert_server_aborted_early(written, BODY_LEN).await;
    }

    #[tokio::test]
    async fn bytes_with_limit_aborts_reqwest_response_before_full_body_arrives() {
        const BODY_LEN: usize = 16 * 1024 * 1024;
        const LIMIT: usize = 64 * 1024;
        let (port, written) = spawn_fixed_body_server(BODY_LEN).await;

        let response = reqwest::Client::new()
            .get(format!("http://127.0.0.1:{port}/"))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), reqwest::StatusCode::OK);

        let result = ProxyResponse::Reqwest(response)
            .bytes_with_limit(LIMIT)
            .await;
        assert!(matches!(result, Err(ProxyError::ResponseBodyTooLarge(_))));

        assert_server_aborted_early(written, BODY_LEN).await;
    }

    #[tokio::test]
    async fn connect_direct_reaches_ipv4_and_bracketed_ipv6_hosts() {
        let v4 = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let v4_port = v4.local_addr().unwrap().port();
        let stream = connect_direct("127.0.0.1", v4_port).await.unwrap();
        assert_eq!(stream.peer_addr().unwrap().port(), v4_port);

        // `http::Uri::host()` hands IPv6 literals over with brackets.
        let Ok(v6) = tokio::net::TcpListener::bind(("::1", 0)).await else {
            return; // no IPv6 loopback on this machine
        };
        let v6_port = v6.local_addr().unwrap().port();
        let uri: http::Uri = format!("https://[::1]:{v6_port}/v1/messages")
            .parse()
            .unwrap();
        let stream = connect_direct(uri.host().unwrap(), v6_port).await.unwrap();
        assert!(stream.peer_addr().unwrap().is_ipv6());
    }
    async fn read_http1_request_raw(
        socket: &mut tokio::net::TcpStream,
    ) -> Option<(String, Vec<(String, String)>, Vec<u8>)> {
        use tokio::io::AsyncReadExt;

        let mut buf = Vec::new();
        let mut tmp = [0u8; 4096];
        let header_end;
        loop {
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                header_end = pos + 4;
                break;
            }
            let n = socket.read(&mut tmp).await.ok()?;
            if n == 0 {
                return None;
            }
            buf.extend_from_slice(&tmp[..n]);
        }

        let head = std::str::from_utf8(&buf[..header_end - 4]).ok()?;
        let mut lines = head.split("\r\n");
        let req_line = lines.next()?.to_string();
        let mut hdrs = Vec::new();
        let mut content_len = 0usize;
        for line in lines {
            if let Some((k, v)) = line.split_once(':') {
                let k_trim = k.to_string();
                let v_trim = v.trim().to_string();
                if k_trim.eq_ignore_ascii_case("content-length") {
                    content_len = v_trim.parse::<usize>().unwrap_or(0);
                }
                hdrs.push((k_trim, v_trim));
            }
        }
        while buf.len() - header_end < content_len {
            let n = socket.read(&mut tmp).await.ok()?;
            if n == 0 {
                return None;
            }
            buf.extend_from_slice(&tmp[..n]);
        }
        let body = buf[header_end..header_end + content_len].to_vec();
        Some((req_line, hdrs, body))
    }

    async fn read_full_body(resp: ProxyResponse) -> Vec<u8> {
        resp.bytes_with_limit(MAX_RESPONSE_BODY_BYTES)
            .await
            .unwrap()
            .to_vec()
    }

    #[tokio::test]
    async fn pooled_direct_reuses_connection_and_preserves_header_case() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::AsyncWriteExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let accept_count = Arc::new(AtomicUsize::new(0));
        type HeaderPairs = Vec<(String, String)>;
        let seen_headers: Arc<Mutex<Vec<HeaderPairs>>> = Arc::new(Mutex::new(Vec::new()));
        let accept_clone = Arc::clone(&accept_count);
        let hdr_clone = Arc::clone(&seen_headers);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                accept_clone.fetch_add(1, Ordering::SeqCst);
                let hdr_inner = Arc::clone(&hdr_clone);
                tokio::spawn(async move {
                    let mut seq = 0;
                    while let Some((_, hdrs, _)) = read_http1_request_raw(&mut socket).await {
                        seq += 1;
                        hdr_inner.lock().unwrap().push(hdrs);
                        let body = format!("ok-{seq}");
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                            body.len()
                        );
                        if socket.write_all(resp.as_bytes()).await.is_err() {
                            break;
                        }
                    }
                });
            }
        });

        let pool = Arc::new(RawConnectionPool::with_config(
            Duration::from_secs(45),
            16,
            64,
        ));
        let uri: http::Uri = format!("http://127.0.0.1:{port}/v1/responses")
            .parse()
            .unwrap();
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::HeaderName::from_static("x-custom-mixed"),
            http::HeaderValue::from_static("abc"),
        );
        headers.insert(
            http::header::AUTHORIZATION,
            http::HeaderValue::from_static("Bearer tok"),
        );
        headers.insert(
            http::header::HOST,
            http::HeaderValue::from_str(&format!("127.0.0.1:{port}")).unwrap(),
        );
        let cases = OriginalHeaderCases {
            cases: vec![
                ("x-custom-mixed".into(), b"X-Custom-Mixed".to_vec()),
                ("authorization".into(), b"Authorization".to_vec()),
                ("host".into(), b"Host".to_vec()),
            ],
        };

        let r1 = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"req1",
            None,
            &pool,
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(r1).await, b"ok-1");
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert_eq!(pool.idle_len(), 1);

        let r2 = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"req2",
            None,
            &pool,
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(r2).await, b"ok-2");

        assert_eq!(accept_count.load(Ordering::SeqCst), 1);
        let recorded = seen_headers.lock().unwrap();
        assert_eq!(recorded.len(), 2);
        assert_eq!(recorded[0][0].0, "X-Custom-Mixed");
        assert_eq!(recorded[1][0].0, "X-Custom-Mixed");
    }

    #[tokio::test]
    async fn pooled_strips_client_connection_close_for_keepalive() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::AsyncWriteExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let accept_count = Arc::new(AtomicUsize::new(0));
        let seen_conn_close = Arc::new(AtomicUsize::new(0));
        let a_clone = Arc::clone(&accept_count);
        let c_clone = Arc::clone(&seen_conn_close);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                a_clone.fetch_add(1, Ordering::SeqCst);
                let c_inner = Arc::clone(&c_clone);
                tokio::spawn(async move {
                    while let Some((_, hdrs, _)) = read_http1_request_raw(&mut socket).await {
                        if hdrs.iter().any(|(k, v)| {
                            k.eq_ignore_ascii_case("connection")
                                && v.to_ascii_lowercase().contains("close")
                        }) {
                            c_inner.fetch_add(1, Ordering::SeqCst);
                        }
                        if socket
                            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                });
            }
        });

        let pool = Arc::new(RawConnectionPool::with_config(
            Duration::from_secs(45),
            16,
            64,
        ));
        let uri: http::Uri = format!("http://127.0.0.1:{port}/v1/chat").parse().unwrap();
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::CONNECTION,
            http::HeaderValue::from_static("close"),
        );
        headers.insert(
            http::header::HOST,
            http::HeaderValue::from_str(&format!("127.0.0.1:{port}")).unwrap(),
        );
        let cases = OriginalHeaderCases {
            cases: vec![
                ("connection".into(), b"Connection".to_vec()),
                ("host".into(), b"Host".to_vec()),
            ],
        };

        for _ in 0..2 {
            let r = send_raw_request_with_pool(
                &uri,
                &http::Method::POST,
                &headers,
                &cases,
                b"hi",
                None,
                &pool,
            )
            .await
            .unwrap();
            assert_eq!(read_full_body(r).await, b"ok");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(seen_conn_close.load(Ordering::SeqCst), 0);
        assert_eq!(accept_count.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn pooled_does_not_return_connection_when_server_sends_close() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::AsyncWriteExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let accept_count = Arc::new(AtomicUsize::new(0));
        let a_clone = Arc::clone(&accept_count);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                a_clone.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    if read_http1_request_raw(&mut socket).await.is_some() {
                        let _ = socket
                            .write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 2\r\n\r\nok")
                            .await;
                    }
                });
            }
        });

        let pool = Arc::new(RawConnectionPool::with_config(
            Duration::from_secs(45),
            16,
            64,
        ));
        let uri: http::Uri = format!("http://127.0.0.1:{port}/v1/test").parse().unwrap();
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::HOST,
            http::HeaderValue::from_str(&format!("127.0.0.1:{port}")).unwrap(),
        );
        let cases = OriginalHeaderCases {
            cases: vec![("host".into(), b"Host".to_vec())],
        };

        let r1 = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"1",
            None,
            &pool,
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(r1).await, b"ok");
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert_eq!(pool.idle_len(), 0);

        let r2 = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"2",
            None,
            &pool,
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(r2).await, b"ok");
        assert_eq!(accept_count.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn is_idempotent_method_classification() {
        assert!(is_idempotent_method(&http::Method::GET));
        assert!(is_idempotent_method(&http::Method::HEAD));
        assert!(is_idempotent_method(&http::Method::OPTIONS));
        assert!(is_idempotent_method(&http::Method::TRACE));
        assert!(is_idempotent_method(&http::Method::PUT));
        assert!(is_idempotent_method(&http::Method::DELETE));
        assert!(!is_idempotent_method(&http::Method::POST));
        assert!(!is_idempotent_method(&http::Method::PATCH));
    }

    #[tokio::test]
    async fn pooled_retries_once_on_stale_reused_connection_for_idempotent_method() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let accept_count = Arc::new(AtomicUsize::new(0));
        let a_clone = Arc::clone(&accept_count);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let conn_id = a_clone.fetch_add(1, Ordering::SeqCst) + 1;
                tokio::spawn(async move {
                    if conn_id == 1 {
                        if read_http1_request_raw(&mut socket).await.is_some() {
                            let _ = socket
                                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\none")
                                .await;
                            let mut byte = [0u8; 1];
                            let _ = socket.read(&mut byte).await;
                        }
                    } else if read_http1_request_raw(&mut socket).await.is_some() {
                        let _ = socket
                            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nretry")
                            .await;
                    }
                });
            }
        });

        let pool = Arc::new(RawConnectionPool::with_config(
            Duration::from_secs(45),
            16,
            64,
        ));
        let uri: http::Uri = format!("http://127.0.0.1:{port}/v1/retry").parse().unwrap();
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::HOST,
            http::HeaderValue::from_str(&format!("127.0.0.1:{port}")).unwrap(),
        );
        let cases = OriginalHeaderCases {
            cases: vec![("host".into(), b"Host".to_vec())],
        };

        let r1 = send_raw_request_with_pool(
            &uri,
            &http::Method::GET,
            &headers,
            &cases,
            b"",
            None,
            &pool,
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(r1).await, b"one");
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert_eq!(pool.idle_len(), 1);

        let r2 = send_raw_request_with_pool(
            &uri,
            &http::Method::GET,
            &headers,
            &cases,
            b"",
            None,
            &pool,
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(r2).await, b"retry");
        assert_eq!(accept_count.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn pooled_does_not_retry_non_idempotent_post_after_request_written() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::AsyncWriteExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let accept_count = Arc::new(AtomicUsize::new(0));
        let post_handled_count = Arc::new(AtomicUsize::new(0));
        let a_clone = Arc::clone(&accept_count);
        let p_clone = Arc::clone(&post_handled_count);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                a_clone.fetch_add(1, Ordering::SeqCst);
                let p_inner = Arc::clone(&p_clone);
                tokio::spawn(async move {
                    if read_http1_request_raw(&mut socket).await.is_some() {
                        p_inner.fetch_add(1, Ordering::SeqCst);
                        let _ = socket
                            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\none")
                            .await;
                        // Wait for POST #2, read its full request, record execution, then drop
                        // without writing any response bytes (simulating upstream closing during TTFT).
                        if let Some((_, _, body)) = read_http1_request_raw(&mut socket).await {
                            assert_eq!(body, b"charge-once");
                            p_inner.fetch_add(1, Ordering::SeqCst);
                        }
                    }
                });
            }
        });

        let pool = Arc::new(RawConnectionPool::with_config(
            Duration::from_secs(45),
            16,
            64,
        ));
        let uri: http::Uri = format!("http://127.0.0.1:{port}/v1/messages")
            .parse()
            .unwrap();
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::HOST,
            http::HeaderValue::from_str(&format!("127.0.0.1:{port}")).unwrap(),
        );
        let cases = OriginalHeaderCases {
            cases: vec![("host".into(), b"Host".to_vec())],
        };

        let r1 = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"1",
            None,
            &pool,
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(r1).await, b"one");
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert_eq!(pool.idle_len(), 1);

        let r2 = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"charge-once",
            None,
            &pool,
        )
        .await;
        assert!(
            r2.is_err(),
            "non-idempotent POST must not retry after request bytes were written"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert_eq!(accept_count.load(Ordering::SeqCst), 1);
        assert_eq!(post_handled_count.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn pooled_evicts_peer_closed_connection_before_non_idempotent_post() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::AsyncWriteExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let accept_count = Arc::new(AtomicUsize::new(0));
        let post_handled_count = Arc::new(AtomicUsize::new(0));
        let close_first = Arc::new(tokio::sync::Notify::new());
        let a_clone = Arc::clone(&accept_count);
        let p_clone = Arc::clone(&post_handled_count);
        let close_clone = Arc::clone(&close_first);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let conn_id = a_clone.fetch_add(1, Ordering::SeqCst) + 1;
                let p_inner = Arc::clone(&p_clone);
                let close_wait = Arc::clone(&close_clone);
                tokio::spawn(async move {
                    if conn_id == 1 {
                        if read_http1_request_raw(&mut socket).await.is_some() {
                            p_inner.fetch_add(1, Ordering::SeqCst);
                            let _ = socket
                                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\none")
                                .await;
                            // Wait until the client has returned this socket to the pool, then close.
                            close_wait.notified().await;
                        }
                    } else if read_http1_request_raw(&mut socket).await.is_some() {
                        p_inner.fetch_add(1, Ordering::SeqCst);
                        let _ = socket
                            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nfresh")
                            .await;
                    }
                });
            }
        });

        let pool = Arc::new(RawConnectionPool::with_config(
            Duration::from_secs(45),
            16,
            64,
        ));
        let uri: http::Uri = format!("http://127.0.0.1:{port}/v1/messages")
            .parse()
            .unwrap();
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::HOST,
            http::HeaderValue::from_str(&format!("127.0.0.1:{port}")).unwrap(),
        );
        let cases = OriginalHeaderCases {
            cases: vec![("host".into(), b"Host".to_vec())],
        };

        let r1 = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"1",
            None,
            &pool,
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(r1).await, b"one");
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert_eq!(pool.idle_len(), 1);

        // Close idle connection from server side and allow FIN to arrive before POST #2.
        close_first.notify_one();
        tokio::time::sleep(Duration::from_millis(30)).await;

        let r2 = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"2",
            None,
            &pool,
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(r2).await, b"fresh");
        assert_eq!(accept_count.load(Ordering::SeqCst), 2);
        assert_eq!(post_handled_count.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn pooled_does_not_return_connection_on_aborted_body() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::AsyncWriteExt;

        const BODY_LEN: usize = 16 * 1024 * 1024;
        const LIMIT: usize = 64 * 1024;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let accept_count = Arc::new(AtomicUsize::new(0));
        let written = Arc::new(AtomicUsize::new(0));
        let a_clone = Arc::clone(&accept_count);
        let w_clone = Arc::clone(&written);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let idx = a_clone.fetch_add(1, Ordering::SeqCst);
                let w_inner = Arc::clone(&w_clone);
                tokio::spawn(async move {
                    if read_http1_request_raw(&mut socket).await.is_some() {
                        if idx == 0 {
                            let hdr =
                                format!("HTTP/1.1 200 OK\r\nContent-Length: {BODY_LEN}\r\n\r\n");
                            if socket.write_all(hdr.as_bytes()).await.is_err() {
                                return;
                            }
                            let chunk = [0u8; 16 * 1024];
                            let mut rem = BODY_LEN;
                            while rem > 0 {
                                let n = rem.min(chunk.len());
                                if socket.write_all(&chunk[..n]).await.is_err() {
                                    break;
                                }
                                w_inner.fetch_add(n, Ordering::SeqCst);
                                rem -= n;
                            }
                        } else {
                            let _ = socket
                                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
                                .await;
                        }
                    }
                });
            }
        });

        let pool = Arc::new(RawConnectionPool::with_config(
            Duration::from_secs(45),
            16,
            64,
        ));
        let uri: http::Uri = format!("http://127.0.0.1:{port}/v1/big").parse().unwrap();
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::HOST,
            http::HeaderValue::from_str(&format!("127.0.0.1:{port}")).unwrap(),
        );
        let cases = OriginalHeaderCases {
            cases: vec![("host".into(), b"Host".to_vec())],
        };

        let r1 = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"1",
            None,
            &pool,
        )
        .await
        .unwrap();
        let res = r1.bytes_with_limit(LIMIT).await;
        assert!(matches!(res, Err(ProxyError::ResponseBodyTooLarge(_))));
        assert_server_aborted_early(written, BODY_LEN).await;
        assert_eq!(pool.idle_len(), 0);

        let r2 = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"2",
            None,
            &pool,
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(r2).await, b"ok");
        assert_eq!(accept_count.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn pooled_evicts_idle_connection_after_timeout() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::AsyncWriteExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let accept_count = Arc::new(AtomicUsize::new(0));
        let a_clone = Arc::clone(&accept_count);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                a_clone.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    while read_http1_request_raw(&mut socket).await.is_some() {
                        if socket
                            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                });
            }
        });

        let pool = Arc::new(RawConnectionPool::with_config(
            Duration::from_millis(80),
            16,
            64,
        ));
        let uri: http::Uri = format!("http://127.0.0.1:{port}/v1/ttl").parse().unwrap();
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::HOST,
            http::HeaderValue::from_str(&format!("127.0.0.1:{port}")).unwrap(),
        );
        let cases = OriginalHeaderCases {
            cases: vec![("host".into(), b"Host".to_vec())],
        };

        let r1 = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"1",
            None,
            &pool,
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(r1).await, b"ok");
        tokio::time::sleep(Duration::from_millis(130)).await;

        let r2 = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"2",
            None,
            &pool,
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(r2).await, b"ok");
        assert_eq!(accept_count.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn pooled_connect_proxy_reuses_tunnel() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::AsyncWriteExt;

        let up_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        let up_accepts = Arc::new(AtomicUsize::new(0));
        let up_clone = Arc::clone(&up_accepts);
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = up_listener.accept().await else {
                    break;
                };
                up_clone.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    let mut n = 0;
                    while read_http1_request_raw(&mut socket).await.is_some() {
                        n += 1;
                        let body = format!("p{n}");
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                            body.len()
                        );
                        if socket.write_all(resp.as_bytes()).await.is_err() {
                            break;
                        }
                    }
                });
            }
        });

        let proxy_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        let connect_count = Arc::new(AtomicUsize::new(0));
        let conn_clone = Arc::clone(&connect_count);
        tokio::spawn(async move {
            use tokio::io::{AsyncBufReadExt, BufReader};
            loop {
                let Ok((client_sock, _)) = proxy_listener.accept().await else {
                    break;
                };
                conn_clone.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    let mut reader = BufReader::new(client_sock);
                    let mut req_line = String::new();
                    if reader.read_line(&mut req_line).await.unwrap_or(0) == 0 {
                        return;
                    }
                    let target = req_line.split_whitespace().nth(1).unwrap_or("").to_string();
                    loop {
                        let mut line = String::new();
                        if reader.read_line(&mut line).await.unwrap_or(0) == 0
                            || line.trim().is_empty()
                        {
                            break;
                        }
                    }
                    let mut client_sock = reader.into_inner();
                    let Ok(mut upstream_sock) = tokio::net::TcpStream::connect(&target).await
                    else {
                        return;
                    };
                    let _ = client_sock
                        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                        .await;
                    let _ =
                        tokio::io::copy_bidirectional(&mut client_sock, &mut upstream_sock).await;
                });
            }
        });

        let pool = Arc::new(RawConnectionPool::with_config(
            Duration::from_secs(45),
            16,
            64,
        ));
        let uri: http::Uri = format!("http://127.0.0.1:{up_port}/v1/proxy")
            .parse()
            .unwrap();
        let proxy_url = format!("http://127.0.0.1:{proxy_port}");
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::HOST,
            http::HeaderValue::from_str(&format!("127.0.0.1:{up_port}")).unwrap(),
        );
        let cases = OriginalHeaderCases {
            cases: vec![("host".into(), b"Host".to_vec())],
        };

        let r1 = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"1",
            Some(proxy_url.as_str()),
            &pool,
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(r1).await, b"p1");
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert_eq!(pool.idle_len(), 1);

        let r2 = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"2",
            Some(proxy_url.as_str()),
            &pool,
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(r2).await, b"p2");

        assert_eq!(connect_count.load(Ordering::SeqCst), 1);
        assert_eq!(up_accepts.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn send_request_gzip_compresses_large_luchikey_json_and_preserves_header_case() {
        use flate2::read::GzDecoder;
        use std::io::Read;
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

        type CapturedRequest = (Vec<(String, String)>, Vec<u8>);
        let captured: Arc<Mutex<Option<CapturedRequest>>> = Arc::new(Mutex::new(None));
        let cap_clone = Arc::clone(&captured);

        let up_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            if let Ok((mut socket, _)) = up_listener.accept().await {
                if let Some((_, hdrs, body)) = read_http1_request_raw(&mut socket).await {
                    *cap_clone.lock().unwrap() = Some((hdrs, body));
                    let _ = socket
                        .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
                        .await;
                }
            }
        });

        let proxy_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy_port = proxy_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            if let Ok((client_sock, _)) = proxy_listener.accept().await {
                let mut reader = BufReader::new(client_sock);
                let mut line = String::new();
                while reader.read_line(&mut line).await.unwrap_or(0) > 0 {
                    if line.trim().is_empty() {
                        break;
                    }
                    line.clear();
                }
                let mut client_sock = reader.into_inner();
                let mut upstream_sock = tokio::net::TcpStream::connect(("127.0.0.1", up_port))
                    .await
                    .unwrap();
                let _ = client_sock
                    .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                    .await;
                let _ = tokio::io::copy_bidirectional(&mut client_sock, &mut upstream_sock).await;
            }
        });

        let chunk =
            r#"{"role":"user","content":"repetitive prompt text for wire gzip roundtrip "},"#;
        let mut orig = String::from(r#"{"model":"gpt-5.4","input":["#);
        while orig.len() + chunk.len() < 24 * 1024 {
            orig.push_str(chunk);
        }
        orig.push_str(r#"{"role":"user","content":"end"}]}"#);
        let orig_bytes = orig.into_bytes();

        let uri: http::Uri = "http://sub2api.luchikey.com/v1/responses".parse().unwrap();
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::HOST,
            http::HeaderValue::from_static("sub2api.luchikey.com"),
        );
        headers.insert(
            http::header::CONTENT_TYPE,
            http::HeaderValue::from_static("application/json"),
        );
        headers.insert(
            http::HeaderName::from_static("x-custom-mixed"),
            http::HeaderValue::from_static("v1"),
        );
        let mut ext = http::Extensions::new();
        ext.insert(OriginalHeaderCases {
            cases: vec![
                ("host".into(), b"Host".to_vec()),
                ("content-type".into(), b"Content-Type".to_vec()),
                ("x-custom-mixed".into(), b"X-Custom-Mixed".to_vec()),
            ],
        });

        let proxy_url = format!("http://127.0.0.1:{proxy_port}");
        let resp = send_request(
            uri,
            "sub2api.luchikey.com/v1/responses",
            http::Method::POST,
            headers,
            ext,
            orig_bytes.clone(),
            Duration::from_secs(10),
            Some(proxy_url.as_str()),
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(resp).await, b"ok");

        let (seen_hdrs, wire_body) = captured.lock().unwrap().take().expect("upstream captured");
        assert!(seen_hdrs.iter().any(|(k, _)| k == "X-Custom-Mixed"));
        assert!(seen_hdrs
            .iter()
            .any(|(k, v)| k.eq_ignore_ascii_case("content-encoding") && v == "gzip"));
        assert!(wire_body.len() < orig_bytes.len());
        let cl = seen_hdrs
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
            .map(|(_, v)| v.parse::<usize>().unwrap())
            .unwrap();
        assert_eq!(cl, wire_body.len());

        let mut decoded = Vec::new();
        GzDecoder::new(&wire_body[..])
            .read_to_end(&mut decoded)
            .unwrap();
        assert_eq!(decoded, orig_bytes);
    }

    #[tokio::test]
    async fn send_request_does_not_retry_or_fallback_after_partial_upstream_response() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::AsyncWriteExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let req_count = Arc::new(AtomicUsize::new(0));
        let req_clone = Arc::clone(&req_count);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let counter = Arc::clone(&req_clone);
                tokio::spawn(async move {
                    if read_http1_request_raw(&mut socket).await.is_some() {
                        let n = counter.fetch_add(1, Ordering::SeqCst) + 1;
                        if n == 1 {
                            let _ = socket
                                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
                                .await;
                        }
                        if read_http1_request_raw(&mut socket).await.is_some() {
                            counter.fetch_add(1, Ordering::SeqCst);
                            // Send malformed partial HTTP bytes so upstream already received & replied
                            let _ = socket.write_all(b"HTTP/1.1 ").await;
                            drop(socket);
                        }
                    }
                });
            }
        });

        let pool = Arc::new(RawConnectionPool::with_config(
            Duration::from_secs(45),
            16,
            64,
        ));
        let uri: http::Uri = format!("http://127.0.0.1:{port}/v1/messages")
            .parse()
            .unwrap();
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::HOST,
            http::HeaderValue::from_str(&format!("127.0.0.1:{port}")).unwrap(),
        );
        let cases = OriginalHeaderCases {
            cases: vec![("host".into(), b"Host".to_vec())],
        };

        let r1 = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"1",
            None,
            &pool,
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(r1).await, b"ok");
        tokio::time::sleep(Duration::from_millis(20)).await;

        let err = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"2",
            None,
            &pool,
        )
        .await;
        assert!(err.is_err());
        assert_eq!(req_count.load(Ordering::SeqCst), 2);

        // Also ensure top-level `send_request` does NOT double-send via hyper-util fallback
        let mut ext = http::Extensions::new();
        ext.insert(cases);
        let err_top = send_request(
            uri,
            "127.0.0.1/v1/messages",
            http::Method::POST,
            headers,
            ext,
            b"3".to_vec(),
            Duration::from_secs(5),
            None,
        )
        .await;
        assert!(err_top.is_err());
        assert_eq!(req_count.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn build_raw_request_keeps_multi_value_headers_and_omits_empty_get_cl() {
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::HOST,
            http::HeaderValue::from_static("api.test"),
        );
        headers.append("x-tag", http::HeaderValue::from_static("first"));
        headers.append("x-tag", http::HeaderValue::from_static("second"));
        let cases = OriginalHeaderCases {
            cases: vec![
                ("host".into(), b"Host".to_vec()),
                ("x-tag".into(), b"X-Tag".to_vec()),
            ],
        };

        let get_raw = String::from_utf8(build_raw_request_with_reuse(
            &http::Method::GET,
            "/v1/models",
            &headers,
            &cases,
            b"",
            true,
        ))
        .unwrap();
        assert!(get_raw.contains("X-Tag: first\r\n"));
        assert!(get_raw.contains("x-tag: second\r\n"));
        assert!(!get_raw.contains("Content-Length:"));

        let mut te_headers = headers.clone();
        te_headers.insert(
            http::header::TRANSFER_ENCODING,
            http::HeaderValue::from_static("chunked"),
        );
        let post_te = String::from_utf8(build_raw_request_with_reuse(
            &http::Method::POST,
            "/v1/messages",
            &te_headers,
            &cases,
            b"5\r\nhello\r\n0\r\n\r\n",
            true,
        ))
        .unwrap();
        assert!(!post_te.contains("Content-Length:"));
    }

    #[tokio::test]
    async fn connect_via_proxy_decodes_credentials_and_accepts_no_reason_phrase_200() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

        let seen_auth = Arc::new(Mutex::new(None::<String>));
        let seen_clone = Arc::clone(&seen_auth);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            if let Ok((sock, _)) = listener.accept().await {
                let mut reader = BufReader::new(sock);
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).await.unwrap_or(0) == 0 || line.trim().is_empty()
                    {
                        break;
                    }
                    if line
                        .to_ascii_lowercase()
                        .starts_with("proxy-authorization:")
                    {
                        *seen_clone.lock().unwrap() = Some(line.trim().to_string());
                    }
                }
                let mut sock = reader.into_inner();
                let _ = sock.write_all(b"HTTP/1.1 200\r\n\r\n").await;
            }
        });

        let proxy_url = format!("http://user%40corp:p%40ss%3A1@127.0.0.1:{port}");
        let _stream = connect_via_proxy(&proxy_url, "sub2api.luchikey.com", 443)
            .await
            .unwrap();
        let auth_hdr = seen_auth.lock().unwrap().clone().unwrap();
        // Base64("user@corp:p@ss:1") = "dXNlckBjb3JwOnBAc3M6MQ=="
        assert_eq!(
            auth_hdr,
            "Proxy-Authorization: Basic dXNlckBjb3JwOnBAc3M6MQ=="
        );
    }

    #[tokio::test]
    async fn raw_pool_clear_drops_idle_connections() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let srv = tokio::spawn(async move {
            let _ = listener.accept().await;
            tokio::time::sleep(Duration::from_secs(2)).await;
        });
        let stream = connect_direct("127.0.0.1", port).await.unwrap();
        let pool = RawConnectionPool::with_config(Duration::from_secs(60), 4, 8);
        pool.put(
            PoolKey::new("http", "127.0.0.1", port, None),
            UpstreamStream::Plain(ProxyStream::Tcp(stream)),
        );
        assert_eq!(pool.idle_len(), 1);
        pool.clear();
        assert_eq!(pool.idle_len(), 0);
        srv.abort();
    }

    #[tokio::test]
    async fn pooled_does_not_retry_post_when_upstream_closes_late() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::AsyncWriteExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let accept_count = Arc::new(AtomicUsize::new(0));
        let a_clone = Arc::clone(&accept_count);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                a_clone.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    // 1st request: reply OK on keep-alive connection.
                    if read_http1_request_raw(&mut socket).await.is_none() {
                        return;
                    }
                    if socket
                        .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
                        .await
                        .is_err()
                    {
                        return;
                    }
                    // 2nd request (POST): read request, hold past 250ms, then drop without response.
                    if read_http1_request_raw(&mut socket).await.is_some() {
                        tokio::time::sleep(Duration::from_millis(350)).await;
                    }
                    drop(socket);
                });
            }
        });

        let pool = Arc::new(RawConnectionPool::with_config(
            Duration::from_secs(45),
            16,
            64,
        ));
        let uri: http::Uri = format!("http://127.0.0.1:{port}/v1/messages")
            .parse()
            .unwrap();
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::HOST,
            http::HeaderValue::from_str(&format!("127.0.0.1:{port}")).unwrap(),
        );
        let cases = OriginalHeaderCases {
            cases: vec![("host".into(), b"Host".to_vec())],
        };

        let first = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"1",
            None,
            &pool,
        )
        .await
        .unwrap();
        assert_eq!(read_full_body(first).await, b"ok");
        for _ in 0..40 {
            if pool.idle_len() == 1 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(pool.idle_len(), 1);

        let second = send_raw_request_with_pool(
            &uri,
            &http::Method::POST,
            &headers,
            &cases,
            b"2",
            None,
            &pool,
        )
        .await;
        assert!(second.is_err(), "late close on POST must not retry");
        assert_eq!(accept_count.load(Ordering::SeqCst), 1);
    }
}
