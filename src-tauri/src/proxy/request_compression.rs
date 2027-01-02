//! Large-payload zstd request compression for LuchiKey upstream endpoints.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;

use crate::proxy::ProxyError;

/// `Content-Encoding` of the uploads compressed here.
///
/// zstd level 3 replaced gzip level 1: on 172 request bodies rebuilt from real Codex sessions it
/// was 24% smaller below 256 KB, 18% at 256 KB-1 MB and 13% at 1-4 MB, in about 60% of the time.
/// Its window is pinned to 2 MB (`window_log = 21`), strictly below the gateway's 8 MB limit.
pub(crate) const UPLOAD_ENCODING: &str = "zstd";
const UPLOAD_ZSTD_LEVEL: i32 = 3;
const UPLOAD_ZSTD_WINDOW_LOG: u32 = 21; // 2 MiB window <= 8 MiB gateway window_log_max(23)
pub(crate) const MIN_COMPRESS_BYTES: usize = 24 * 1024;
/// Above this uncompressed size, drop zstd level from 3 to 1 to avoid CPU spikes on huge prompts.
pub(crate) const FAST_UPLOAD_ZSTD_THRESHOLD_BYTES: usize = 4 * 1024 * 1024;
const FAST_UPLOAD_ZSTD_LEVEL: i32 = 1;
/// Above this size, run a fast multi-window compressibility pre-probe before allocating full output.
pub(crate) const PRE_PROBE_MIN_BYTES: usize = 1024 * 1024;
const PRE_PROBE_WINDOW_BYTES: usize = 32 * 1024;
/// Payloads at or above this threshold acquire multiple semaphore permits to bound peak memory.
pub(crate) const HUGE_COMPRESS_THRESHOLD_BYTES: usize = 16 * 1024 * 1024;
const HUGE_COMPRESS_PERMITS: u32 = 4;

/// Chooses zstd compression level by uncompressed payload size (3 up to 4 MiB, 1 above 4 MiB).
pub(crate) fn zstd_level_for_len(len: usize) -> i32 {
    if len > FAST_UPLOAD_ZSTD_THRESHOLD_BYTES {
        FAST_UPLOAD_ZSTD_LEVEL
    } else {
        UPLOAD_ZSTD_LEVEL
    }
}
pub(crate) const ASYNC_COMPRESS_THRESHOLD_BYTES: usize = 128 * 1024;
/// Upper bound aligned with gateway decompression limit and online large Responses payloads (68.7 MiB median).
pub(crate) const MAX_COMPRESS_INPUT_BYTES: usize = 96 * 1024 * 1024;
const MAX_CONCURRENT_ASYNC_COMPRESSIONS: usize = 8;
pub(crate) const HOST_GZIP_415_COOLDOWN: Duration = Duration::from_secs(15 * 60);
const MAX_COOLDOWN_ENTRIES: usize = 64;
pub(crate) static COMPRESS_SEMAPHORE: Semaphore =
    Semaphore::const_new(MAX_CONCURRENT_ASYNC_COMPRESSIONS);
const DISABLE_GZIP_ENV: &str = "LUCHIKEY_DISABLE_REQUEST_GZIP";

pub(crate) fn compression_permits_for_len(len: usize) -> u32 {
    if len >= HUGE_COMPRESS_THRESHOLD_BYTES {
        HUGE_COMPRESS_PERMITS
    } else {
        1
    }
}

/// Structured skip reason for request-compression diagnostics (never includes payload data).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompressionSkipReason {
    DisabledByEnv,
    UnsupportedMethod,
    BelowMinBytes,
    ExceedsMaxBytes,
    AlreadyEncoded,
    ChunkedTransfer,
    NonLuchikeyHost,
    NonJsonContentType,
    Host415Cooldown,
    HighEntropyProbe,
    NotSmaller,
    HeaderError,
    EncodeError,
}

/// Single upload-compression diagnostic record (strictly metadata only; zero payload content).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestCompressionDiagnostic {
    pub compressed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encoding: Option<String>,
    pub original_bytes: usize,
    pub final_bytes: usize,
    pub duration_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skip_reason: Option<CompressionSkipReason>,
    pub target_path: String,
    pub recorded_at: String,
}

/// Aggregate upload-compression diagnostics exposed via `ProxyStatus` and diagnostic export.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressionDiagnosticsSummary {
    pub compressed_requests: u64,
    pub skipped_requests: u64,
    pub total_original_bytes: u64,
    pub total_compressed_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_event: Option<RequestCompressionDiagnostic>,
}

struct CompressionDiagnosticsTracker {
    compressed_requests: AtomicU64,
    skipped_requests: AtomicU64,
    total_original_bytes: AtomicU64,
    total_compressed_bytes: AtomicU64,
    last_event: Mutex<Option<RequestCompressionDiagnostic>>,
}

impl CompressionDiagnosticsTracker {
    fn new() -> Self {
        Self {
            compressed_requests: AtomicU64::new(0),
            skipped_requests: AtomicU64::new(0),
            total_original_bytes: AtomicU64::new(0),
            total_compressed_bytes: AtomicU64::new(0),
            last_event: Mutex::new(None),
        }
    }

    fn record(
        &self,
        uri: &http::Uri,
        compressed: bool,
        original_bytes: usize,
        final_bytes: usize,
        duration: Duration,
        skip_reason: Option<CompressionSkipReason>,
    ) {
        if compressed {
            self.compressed_requests.fetch_add(1, Ordering::Relaxed);
            self.total_original_bytes
                .fetch_add(original_bytes as u64, Ordering::Relaxed);
            self.total_compressed_bytes
                .fetch_add(final_bytes as u64, Ordering::Relaxed);
        } else {
            self.skipped_requests.fetch_add(1, Ordering::Relaxed);
        }
        let duration_ms = duration.as_millis() as u64;
        // Path only (no query string, no headers, no payload contents).
        let target_path = uri.path().to_string();
        let event = RequestCompressionDiagnostic {
            compressed,
            encoding: compressed.then(|| UPLOAD_ENCODING.to_string()),
            original_bytes,
            final_bytes,
            duration_ms,
            skip_reason,
            target_path: target_path.clone(),
            recorded_at: chrono::Utc::now().to_rfc3339(),
        };
        if let Ok(mut guard) = self.last_event.lock() {
            *guard = Some(event);
        } else if let Err(poisoned) = self.last_event.lock() {
            *poisoned.into_inner() = Some(RequestCompressionDiagnostic {
                compressed,
                encoding: compressed.then(|| UPLOAD_ENCODING.to_string()),
                original_bytes,
                final_bytes,
                duration_ms,
                skip_reason,
                target_path: target_path.clone(),
                recorded_at: chrono::Utc::now().to_rfc3339(),
            });
        }
        if compressed {
            log::debug!(
                "[RequestCompression] compressed=true encoding={} orig_bytes={} final_bytes={} ratio={:.1}% duration_ms={} path={}",
                UPLOAD_ENCODING,
                original_bytes,
                final_bytes,
                (final_bytes as f64 * 100.0) / (original_bytes.max(1) as f64),
                duration_ms,
                target_path
            );
        } else {
            log::debug!(
                "[RequestCompression] compressed=false orig_bytes={} final_bytes={} duration_ms={} skip_reason={:?} path={}",
                original_bytes,
                final_bytes,
                duration_ms,
                skip_reason,
                target_path
            );
        }
    }

    fn snapshot(&self) -> CompressionDiagnosticsSummary {
        let last_event = self
            .last_event
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        CompressionDiagnosticsSummary {
            compressed_requests: self.compressed_requests.load(Ordering::Relaxed),
            skipped_requests: self.skipped_requests.load(Ordering::Relaxed),
            total_original_bytes: self.total_original_bytes.load(Ordering::Relaxed),
            total_compressed_bytes: self.total_compressed_bytes.load(Ordering::Relaxed),
            last_event,
        }
    }
}

fn global_compression_diagnostics() -> &'static CompressionDiagnosticsTracker {
    static TRACKER: OnceLock<CompressionDiagnosticsTracker> = OnceLock::new();
    TRACKER.get_or_init(CompressionDiagnosticsTracker::new)
}

pub fn compression_diagnostics_snapshot() -> CompressionDiagnosticsSummary {
    global_compression_diagnostics().snapshot()
}

pub(crate) fn record_compression_diagnostic(
    uri: &http::Uri,
    compressed: bool,
    original_bytes: usize,
    final_bytes: usize,
    duration: Duration,
    skip_reason: Option<CompressionSkipReason>,
) {
    global_compression_diagnostics().record(
        uri,
        compressed,
        original_bytes,
        final_bytes,
        duration,
        skip_reason,
    );
}
pub(crate) const LUCHIKEY_DOMAIN_SUFFIXES: [&str; 5] = [
    ".luchikeyai.com",
    ".luchi.cc",
    ".luchikey.org",
    ".luchikey.cn",
    ".luchikey.com",
];

/// 将任意 LuchiKey 网关域名解析为 `(逻辑家族前缀, 域名索引)`。
/// 其中 `luchikeyai.com` 为无前缀 apex 域、`.luchikey.org` 的网关子域为 `app`（其余域为 `sub2api`），
/// 统一归一化为 `"sub2api"` 以便与 `luchikeyai.com` / `sub2api.luchi.cc` / `.cn` / `.com` 互相故障转移与粘滞。
pub(crate) fn luchikey_gateway_family_and_domain(host: &str) -> Option<(String, usize)> {
    if !is_luchikey_gateway_host(host) {
        return None;
    }
    let normalized = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if normalized == "luchikeyai.com" {
        return Some(("sub2api".to_string(), 0));
    }
    for (idx, suffix) in LUCHIKEY_DOMAIN_SUFFIXES.iter().enumerate() {
        if let Some(prefix) = normalized.strip_suffix(suffix) {
            let family = if (*suffix == ".luchikey.org" && prefix == "app")
                || (*suffix == ".luchikeyai.com" && prefix == "www")
            {
                "sub2api".to_string()
            } else {
                prefix.to_string()
            };
            return Some((family, idx));
        }
    }
    None
}

/// 根据逻辑家族前缀与目标域名索引生成真实的网关主机名。
/// 对 `.luchikey.org` 将 `"sub2api"` 映射为 `"app.luchikey.org"`；
/// 对 `.luchikeyai.com` 将 `"sub2api"` 映射为 `"luchikeyai.com"`。
pub(crate) fn luchikey_gateway_host_for_domain(family_key: &str, domain_idx: usize) -> String {
    let suffix = LUCHIKEY_DOMAIN_SUFFIXES[domain_idx % LUCHIKEY_DOMAIN_SUFFIXES.len()];
    if suffix == ".luchikey.org" && family_key == "sub2api" {
        return "app.luchikey.org".to_string();
    }
    if suffix == ".luchikeyai.com" && family_key == "sub2api" {
        return "luchikeyai.com".to_string();
    }
    format!("{family_key}{suffix}")
}

/// Per-host cooldown table populated when an upstream responds with `415 Unsupported Media Type`
/// to a proxy-compressed request body. Bounded to avoid unbounded growth.
pub(crate) struct HostGzipCooldown {
    entries: Mutex<HashMap<String, Instant>>,
}

impl HostGzipCooldown {
    fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
        }
    }

    fn normalize_key(host: &str) -> Option<String> {
        let normalized = host.trim().trim_end_matches('.').to_ascii_lowercase();
        (!normalized.is_empty()).then_some(normalized)
    }

    pub(crate) fn record_415_at(&self, host: &str, now: Instant, ttl: Duration) {
        let Some(key) = Self::normalize_key(host) else {
            return;
        };
        let until = now + ttl;
        let mut map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.retain(|_, exp| *exp > now);
        if !map.contains_key(&key) && map.len() >= MAX_COOLDOWN_ENTRIES {
            if let Some(oldest_key) = map
                .iter()
                .min_by_key(|(_, exp)| *exp)
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
        }
        map.insert(key, until);
    }

    pub(crate) fn is_cooling_down_at(&self, host: &str, now: Instant) -> bool {
        let Some(key) = Self::normalize_key(host) else {
            return false;
        };
        let mut map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        match map.get(&key).copied() {
            Some(until) if until > now => true,
            Some(_) => {
                map.remove(&key);
                false
            }
            None => false,
        }
    }

    #[cfg(test)]
    pub(crate) fn clear(&self) {
        let mut map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.clear();
    }
}

pub(crate) fn global_host_cooldown() -> &'static HostGzipCooldown {
    static COOLDOWN: OnceLock<HostGzipCooldown> = OnceLock::new();
    COOLDOWN.get_or_init(HostGzipCooldown::new)
}

/// Record a `415 Unsupported Media Type` response for the target host so subsequent
/// requests bypass compression during the cooldown window.
pub(crate) fn record_host_gzip_415_for_host(host: &str) {
    global_host_cooldown().record_415_at(host, Instant::now(), HOST_GZIP_415_COOLDOWN);
}

pub(crate) fn is_host_in_gzip_cooldown(host: &str) -> bool {
    global_host_cooldown().is_cooling_down_at(host, Instant::now())
}

/// `LUCHIKEY_DISABLE_REQUEST_GZIP=1` turns off upload compression on every transport.
pub(crate) fn upload_compression_disabled() -> bool {
    is_gzip_disabled_by_env(std::env::var(DISABLE_GZIP_ENV).ok().as_deref())
}

fn is_gzip_disabled_by_env(val: Option<&str>) -> bool {
    match val.map(str::trim) {
        Some("1") => true,
        Some(v) if v.eq_ignore_ascii_case("true") => true,
        _ => false,
    }
}

/// Returns true strictly for LuchiKey gateway hosts (`*.luchi.cc`, `*.luchikey.cn`,
/// `*.luchikey.com`), rejecting bare apex domains, malformed labels, IP literals,
/// and arbitrary third-party hosts.
pub(crate) fn is_luchikey_gateway_host(host: &str) -> bool {
    let normalized = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if normalized == "luchikeyai.com" {
        return true;
    }
    LUCHIKEY_DOMAIN_SUFFIXES.iter().any(|suffix| {
        normalized.strip_suffix(suffix).is_some_and(|prefix| {
            !prefix.is_empty()
                && !prefix.starts_with('.')
                && !prefix.ends_with('.')
                && !prefix.contains("..")
                && prefix
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
        })
    })
}

fn is_allowed_host(host: Option<&str>) -> bool {
    host.is_some_and(is_luchikey_gateway_host)
}

fn is_compressible_method(method: &http::Method) -> bool {
    matches!(
        *method,
        http::Method::POST | http::Method::PUT | http::Method::PATCH
    )
}

fn is_json_content_type(headers: &http::HeaderMap) -> bool {
    let Some(ct) = headers
        .get(http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
    else {
        return false;
    };
    let media_type = ct
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    media_type == "application/json" || media_type.ends_with("+json")
}

pub(crate) fn compression_skip_reason_for_host(
    host: Option<&str>,
    method: &http::Method,
    headers: &http::HeaderMap,
    body_len: usize,
    disabled: bool,
    cooldown: &HostGzipCooldown,
    now: Instant,
) -> Option<CompressionSkipReason> {
    if disabled {
        return Some(CompressionSkipReason::DisabledByEnv);
    }
    if !is_compressible_method(method) {
        return Some(CompressionSkipReason::UnsupportedMethod);
    }
    if body_len < MIN_COMPRESS_BYTES {
        return Some(CompressionSkipReason::BelowMinBytes);
    }
    if body_len > MAX_COMPRESS_INPUT_BYTES {
        return Some(CompressionSkipReason::ExceedsMaxBytes);
    }
    if headers.contains_key(http::header::CONTENT_ENCODING) {
        return Some(CompressionSkipReason::AlreadyEncoded);
    }
    if headers.contains_key(http::header::TRANSFER_ENCODING) {
        return Some(CompressionSkipReason::ChunkedTransfer);
    }
    if !is_allowed_host(host) {
        return Some(CompressionSkipReason::NonLuchikeyHost);
    }
    if !is_json_content_type(headers) {
        return Some(CompressionSkipReason::NonJsonContentType);
    }
    if host.is_some_and(|h| cooldown.is_cooling_down_at(h, now)) {
        return Some(CompressionSkipReason::Host415Cooldown);
    }
    None
}

fn should_attempt_compression_for_host(
    host: Option<&str>,
    method: &http::Method,
    headers: &http::HeaderMap,
    body_len: usize,
    disabled: bool,
    cooldown: &HostGzipCooldown,
    now: Instant,
) -> bool {
    compression_skip_reason_for_host(host, method, headers, body_len, disabled, cooldown, now)
        .is_none()
}

#[cfg(test)]
fn should_attempt_compression(
    uri: &http::Uri,
    method: &http::Method,
    headers: &http::HeaderMap,
    body_len: usize,
    disabled: bool,
) -> bool {
    should_attempt_compression_for_host(
        uri.host(),
        method,
        headers,
        body_len,
        disabled,
        global_host_cooldown(),
        Instant::now(),
    )
}

/// Bounded writer that aborts compression early as soon as compressed bytes would no longer beat
/// the original payload size, capping peak output memory strictly below `body.len()`.
struct BoundedVecWriter {
    buf: Vec<u8>,
    max_len: usize,
}

impl BoundedVecWriter {
    fn new(init_cap: usize, max_len: usize) -> Self {
        Self {
            buf: Vec::with_capacity(init_cap.min(max_len)),
            max_len,
        }
    }

    fn into_inner(self) -> Vec<u8> {
        self.buf
    }
}

impl Write for BoundedVecWriter {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        if self.buf.len().saturating_add(data.len()) > self.max_len {
            return Err(std::io::Error::new(
                std::io::ErrorKind::WriteZero,
                "compressed payload exceeded uncompressed length",
            ));
        }
        self.buf.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Multi-window compressibility pre-probe for large payloads (`>= 1 MiB`).
///
/// Samples three 32 KiB windows across the payload (1/6, 1/2, 5/6) and checks that zstd level 1
/// achieves at least a 5% reduction before allocating/encoding up to 96 MiB.
pub(crate) fn probe_compressible_multi_window(body: &[u8]) -> bool {
    if body.len() < PRE_PROBE_MIN_BYTES {
        return true;
    }
    let w = PRE_PROBE_WINDOW_BYTES.min(body.len() / 3);
    if w == 0 {
        return true;
    }
    let max_start = body.len() - w;
    let starts = [
        (body.len() / 6).min(max_start),
        (body.len() / 2).saturating_sub(w / 2).min(max_start),
        (body.len() * 5 / 6).saturating_sub(w).min(max_start),
    ];
    let raw_len = w * starts.len();
    let Ok(mut encoder) = zstd::stream::write::Encoder::new(
        Vec::with_capacity(raw_len / 2),
        FAST_UPLOAD_ZSTD_LEVEL,
    ) else {
        return true;
    };
    let _ = encoder.window_log(19);
    for start in starts {
        if encoder.write_all(&body[start..start + w]).is_err() {
            return true;
        }
    }
    let Ok(compressed) = encoder.finish() else {
        return true;
    };
    // Require >= 5% savings on sampled windows so high-entropy / base64 payloads skip immediately.
    compressed.len().saturating_mul(100) <= raw_len.saturating_mul(95)
}

/// Compresses an upload as [`UPLOAD_ENCODING`], returning an explicit skip reason when skipped.
pub(crate) fn compress_upload_detailed(body: &[u8]) -> Result<Vec<u8>, CompressionSkipReason> {
    if body.len() >= PRE_PROBE_MIN_BYTES && !probe_compressible_multi_window(body) {
        return Err(CompressionSkipReason::HighEntropyProbe);
    }
    let max_compressed = body.len().saturating_sub(1);
    if max_compressed == 0 {
        return Err(CompressionSkipReason::NotSmaller);
    }
    let init_cap = (body.len() / 8).clamp(4096, 2 * 1024 * 1024);
    let writer = BoundedVecWriter::new(init_cap, max_compressed);
    let mut encoder = zstd::stream::write::Encoder::new(writer, zstd_level_for_len(body.len()))
        .map_err(|_| CompressionSkipReason::EncodeError)?;
    encoder
        .window_log(UPLOAD_ZSTD_WINDOW_LOG)
        .map_err(|_| CompressionSkipReason::EncodeError)?;
    encoder
        .set_pledged_src_size(Some(body.len() as u64))
        .map_err(|_| CompressionSkipReason::EncodeError)?;
    if let Err(err) = encoder.write_all(body) {
        return Err(if err.kind() == std::io::ErrorKind::WriteZero {
            CompressionSkipReason::NotSmaller
        } else {
            CompressionSkipReason::EncodeError
        });
    }
    let writer = encoder.finish().map_err(|err| {
        if err.kind() == std::io::ErrorKind::WriteZero {
            CompressionSkipReason::NotSmaller
        } else {
            CompressionSkipReason::EncodeError
        }
    })?;
    let compressed = writer.into_inner();
    if compressed.len() < body.len() {
        Ok(compressed)
    } else {
        Err(CompressionSkipReason::NotSmaller)
    }
}

/// Compresses an upload as [`UPLOAD_ENCODING`], or `None` when that does not make it smaller.
pub(crate) fn compress_upload(body: &[u8]) -> Option<Vec<u8>> {
    compress_upload_detailed(body).ok()
}

fn apply_compressed_body(
    uri: &http::Uri,
    headers: &mut http::HeaderMap,
    body: &mut Vec<u8>,
    orig_len: usize,
    compressed: Vec<u8>,
    started: Instant,
) -> bool {
    let Ok(len_header) = http::HeaderValue::from_str(&compressed.len().to_string()) else {
        record_compression_diagnostic(
            uri,
            false,
            orig_len,
            orig_len,
            started.elapsed(),
            Some(CompressionSkipReason::HeaderError),
        );
        return false;
    };
    let comp_len = compressed.len();
    headers.insert(
        http::header::CONTENT_ENCODING,
        http::HeaderValue::from_static(UPLOAD_ENCODING),
    );
    headers.insert(http::header::CONTENT_LENGTH, len_header);
    *body = compressed;
    record_compression_diagnostic(uri, true, orig_len, comp_len, started.elapsed(), None);
    true
}

/// Decompresses a request body from [`compress_upload`] back to its exact original uncompressed bytes
/// and updates `headers` (removing `Content-Encoding` and setting accurate `Content-Length`)
/// so the forwarder can transparently retry after a `415 Unsupported Media Type` response.
pub(crate) fn rollback_compressed_request_for_415(
    headers: &mut http::HeaderMap,
    compressed_body: &[u8],
) -> Result<Vec<u8>, ProxyError> {
    let mut decoded = Vec::with_capacity(compressed_body.len().saturating_mul(2));
    zstd::stream::read::Decoder::new(compressed_body)
        .and_then(|decoder| {
            decoder
                .take((MAX_COMPRESS_INPUT_BYTES + 1) as u64)
                .read_to_end(&mut decoded)
        })
        .map_err(|e| {
            ProxyError::ForwardFailed(format!(
                "Failed to decompress request body for 415 retry: {e}"
            ))
        })?;
    if decoded.len() > MAX_COMPRESS_INPUT_BYTES {
        return Err(ProxyError::ForwardFailed(
            "Decompressed request body exceeded safety limit during 415 retry".into(),
        ));
    }
    let len_header = http::HeaderValue::from_str(&decoded.len().to_string()).map_err(|e| {
        ProxyError::ForwardFailed(format!("Invalid restored Content-Length header: {e}"))
    })?;
    headers.remove(http::header::CONTENT_ENCODING);
    headers.insert(http::header::CONTENT_LENGTH, len_header);
    Ok(decoded)
}

/// Returns true when an HTTP 400 response body indicates the upstream rejected a
/// proxy-compressed `zstd` request body (as opposed to a normal validation error).
pub(crate) fn is_zstd_400_rejection_body(body: &[u8]) -> bool {
    let Ok(parsed) = serde_json::from_slice::<serde_json::Value>(body) else {
        return false;
    };
    if parsed.get("detail").and_then(serde_json::Value::as_str) == Some("Bad Request") {
        let has_specific_field = parsed
            .as_object()
            .is_some_and(|obj| obj.keys().any(|k| k != "detail"));
        if !has_specific_field {
            return true;
        }
    }
    let error = parsed.get("error").unwrap_or(&parsed);
    ["code", "message", "detail"]
        .iter()
        .filter_map(|field| error.get(field).and_then(serde_json::Value::as_str))
        .chain(
            ["code", "message", "detail"]
                .iter()
                .filter_map(|field| parsed.get(field).and_then(serde_json::Value::as_str)),
        )
        .map(str::to_ascii_lowercase)
        .any(|text| {
            ["content-encoding", "body_encoding", "zstd", "decompress"]
                .iter()
                .any(|marker| text.contains(marker))
        })
}

/// Conditionally compresses large (`>= 24 KiB`) JSON `POST`/`PUT`/`PATCH` request bodies
/// targeting LuchiKey gateway hosts (`*.luchi.cc`, `*.luchikey.cn`, `*.luchikey.com`).
///
/// Payloads `>= 128 KiB` (and `<= 96 MiB`) are compressed on Tokio's blocking
/// pool under a concurrency semaphore to avoid stalling async worker threads;
/// smaller payloads compress inline. Hosts that recently returned `415 Unsupported Media Type`
/// are bypassed during cooldown.
pub(crate) async fn maybe_compress_request_body_for_host_async(
    uri: &http::Uri,
    policy_host: Option<&str>,
    method: &http::Method,
    headers: &mut http::HeaderMap,
    body: &mut Vec<u8>,
) -> Result<bool, ProxyError> {
    maybe_compress_request_body_async_with_policy(
        uri,
        policy_host,
        method,
        headers,
        body,
        upload_compression_disabled(),
        global_host_cooldown(),
        Instant::now(),
    )
    .await
}

/// Compress a shared `bytes::Bytes` request body without cloning it into a `Vec<u8>`,
/// sharing eligibility rules, huge-body semaphore permits, high-entropy skip guard, and
/// structured diagnostics with [`maybe_compress_request_body_for_host_async`].
pub(crate) async fn maybe_compress_shared_body_for_host_async(
    uri: &http::Uri,
    policy_host: Option<&str>,
    method: &http::Method,
    headers: &mut http::HeaderMap,
    plain: &bytes::Bytes,
) -> Result<(bytes::Bytes, bool), ProxyError> {
    let started = Instant::now();
    let orig_len = plain.len();
    if let Some(reason) = compression_skip_reason_for_host(
        policy_host,
        method,
        headers,
        orig_len,
        upload_compression_disabled(),
        global_host_cooldown(),
        started,
    ) {
        record_compression_diagnostic(uri, false, orig_len, orig_len, started.elapsed(), Some(reason));
        return Ok((plain.clone(), false));
    }

    let result = if orig_len < ASYNC_COMPRESS_THRESHOLD_BYTES {
        compress_upload_detailed(plain)
    } else {
        let permits = compression_permits_for_len(orig_len);
        let _permit = COMPRESS_SEMAPHORE
            .acquire_many(permits)
            .await
            .map_err(|e| {
                ProxyError::ForwardFailed(format!("Request compression semaphore closed: {e}"))
            })?;
        let raw = plain.clone();
        tokio::task::spawn_blocking(move || compress_upload_detailed(&raw))
            .await
            .map_err(|e| {
                log::warn!("[RequestCompression] spawn_blocking failed: {e}");
                ProxyError::ForwardFailed(format!("Request compression failed: {e}"))
            })?
    };

    let compressed = match result {
        Ok(compressed) => compressed,
        Err(reason) => {
            record_compression_diagnostic(
                uri,
                false,
                orig_len,
                orig_len,
                started.elapsed(),
                Some(reason),
            );
            return Ok((plain.clone(), false));
        }
    };
    let Ok(len_header) = http::HeaderValue::from_str(&compressed.len().to_string()) else {
        record_compression_diagnostic(
            uri,
            false,
            orig_len,
            orig_len,
            started.elapsed(),
            Some(CompressionSkipReason::HeaderError),
        );
        return Ok((plain.clone(), false));
    };
    let comp_len = compressed.len();
    headers.insert(
        http::header::CONTENT_ENCODING,
        http::HeaderValue::from_static(UPLOAD_ENCODING),
    );
    headers.insert(http::header::CONTENT_LENGTH, len_header);
    record_compression_diagnostic(uri, true, orig_len, comp_len, started.elapsed(), None);
    Ok((bytes::Bytes::from(compressed), true))
}

fn restore_body_from_arc(body: &mut Vec<u8>, orig_arc: Arc<Vec<u8>>) {
    *body = match Arc::try_unwrap(orig_arc) {
        Ok(orig) => orig,
        Err(shared) => (*shared).clone(),
    };
}

#[allow(clippy::too_many_arguments)]
async fn maybe_compress_request_body_async_with_policy(
    uri: &http::Uri,
    policy_host: Option<&str>,
    method: &http::Method,
    headers: &mut http::HeaderMap,
    body: &mut Vec<u8>,
    disabled: bool,
    cooldown: &HostGzipCooldown,
    now: Instant,
) -> Result<bool, ProxyError> {
    maybe_compress_request_body_async_with_runner(
        uri,
        policy_host,
        method,
        headers,
        body,
        disabled,
        cooldown,
        now,
        |raw| {
            tokio::task::spawn_blocking(move || {
                let compressed = compress_upload_detailed(&raw);
                drop(raw);
                compressed
            })
        },
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn maybe_compress_request_body_async_with_runner<F>(
    uri: &http::Uri,
    policy_host: Option<&str>,
    method: &http::Method,
    headers: &mut http::HeaderMap,
    body: &mut Vec<u8>,
    disabled: bool,
    cooldown: &HostGzipCooldown,
    now: Instant,
    spawn_compress: F,
) -> Result<bool, ProxyError>
where
    F: FnOnce(Arc<Vec<u8>>) -> tokio::task::JoinHandle<Result<Vec<u8>, CompressionSkipReason>>,
{
    let started = Instant::now();
    let orig_len = body.len();
    if let Some(reason) = compression_skip_reason_for_host(
        policy_host,
        method,
        headers,
        orig_len,
        disabled,
        cooldown,
        now,
    ) {
        record_compression_diagnostic(
            uri,
            false,
            orig_len,
            orig_len,
            started.elapsed(),
            Some(reason),
        );
        return Ok(false);
    }

    if orig_len < ASYNC_COMPRESS_THRESHOLD_BYTES {
        let compressed = match compress_upload_detailed(body) {
            Ok(compressed) => compressed,
            Err(reason) => {
                record_compression_diagnostic(
                    uri,
                    false,
                    orig_len,
                    orig_len,
                    started.elapsed(),
                    Some(reason),
                );
                return Ok(false);
            }
        };
        return Ok(apply_compressed_body(
            uri, headers, body, orig_len, compressed, started,
        ));
    }

    let permits = compression_permits_for_len(orig_len);
    let _permit = COMPRESS_SEMAPHORE
        .acquire_many(permits)
        .await
        .map_err(|e| {
            ProxyError::ForwardFailed(format!("Request compression semaphore closed: {e}"))
        })?;

    let orig_arc = Arc::new(std::mem::take(body));
    let raw_for_task = Arc::clone(&orig_arc);
    match spawn_compress(raw_for_task).await {
        Ok(Ok(compressed)) => {
            if apply_compressed_body(uri, headers, body, orig_len, compressed, started) {
                drop(orig_arc);
                Ok(true)
            } else {
                restore_body_from_arc(body, orig_arc);
                Ok(false)
            }
        }
        Ok(Err(reason)) => {
            restore_body_from_arc(body, orig_arc);
            record_compression_diagnostic(
                uri,
                false,
                orig_len,
                orig_len,
                started.elapsed(),
                Some(reason),
            );
            Ok(false)
        }
        Err(e) => {
            restore_body_from_arc(body, orig_arc);
            record_compression_diagnostic(
                uri,
                false,
                orig_len,
                orig_len,
                started.elapsed(),
                Some(CompressionSkipReason::EncodeError),
            );
            log::warn!("[RequestCompression] spawn_blocking failed: {e}");
            Err(ProxyError::ForwardFailed(format!(
                "Request compression failed: {e}"
            )))
        }
    }
}

#[cfg(test)]
fn maybe_compress_request_body_with_disabled(
    uri: &http::Uri,
    method: &http::Method,
    headers: &mut http::HeaderMap,
    body: &mut Vec<u8>,
    disabled: bool,
) -> bool {
    let cooldown = HostGzipCooldown::new();
    maybe_compress_request_body_with_cooldown(
        uri,
        method,
        headers,
        body,
        disabled,
        &cooldown,
        Instant::now(),
    )
}

#[cfg(test)]
fn maybe_compress_request_body_with_cooldown(
    uri: &http::Uri,
    method: &http::Method,
    headers: &mut http::HeaderMap,
    body: &mut Vec<u8>,
    disabled: bool,
    cooldown: &HostGzipCooldown,
    now: Instant,
) -> bool {
    let started = Instant::now();
    let orig_len = body.len();
    if let Some(reason) = compression_skip_reason_for_host(
        uri.host(),
        method,
        headers,
        orig_len,
        disabled,
        cooldown,
        now,
    ) {
        record_compression_diagnostic(
            uri,
            false,
            orig_len,
            orig_len,
            started.elapsed(),
            Some(reason),
        );
        return false;
    }
    let compressed = match compress_upload_detailed(body) {
        Ok(compressed) => compressed,
        Err(reason) => {
            record_compression_diagnostic(
                uri,
                false,
                orig_len,
                orig_len,
                started.elapsed(),
                Some(reason),
            );
            return false;
        }
    };
    apply_compressed_body(uri, headers, body, orig_len, compressed, started)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn large_json_payload(len_hint: usize) -> Vec<u8> {
        let chunk = r#"{"role":"user","content":"repetitive context window text for compression benchmark "},"#;
        let mut s = String::from(r#"{"model":"gpt-5.4","input":["#);
        while s.len() + chunk.len() < len_hint {
            s.push_str(chunk);
        }
        s.push_str(r#"{"role":"user","content":"done"}]}"#);
        s.into_bytes()
    }

    fn incompressible_json_payload(len_hint: usize) -> Vec<u8> {
        // Deterministic PRNG bytes encoded as hex-ish printable ASCII inside JSON string
        // -> high entropy that does not shrink under compression? Use raw pseudo-random UTF-8
        // characters / pre-compressed-like byte stream to guarantee it never shrinks.
        // Note: the frame header adds bytes; pseudo-random bytes with uniform distribution
        // over all 256 byte values are strictly incompressible (compressed.len() > orig.len()).
        let mut state: u64 = 0x9e37_79b9_7f4a_7c15;
        let mut out = Vec::with_capacity(len_hint);
        while out.len() < len_hint {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            out.extend_from_slice(&state.to_le_bytes());
        }
        out.truncate(len_hint);
        out
    }

    fn json_headers(len: usize) -> http::HeaderMap {
        let mut h = http::HeaderMap::new();
        h.insert(
            http::header::CONTENT_TYPE,
            http::HeaderValue::from_static("application/json; charset=utf-8"),
        );
        h.insert(
            http::header::CONTENT_LENGTH,
            http::HeaderValue::from_str(&len.to_string()).unwrap(),
        );
        h
    }

    #[test]
    fn host_matcher_strictly_allows_luchikey_subdomains_only() {
        for allowed in [
            "luchikeyai.com",
            "LUCHIKEYAI.COM.",
            "sub2api.luchi.cc",
            "api.luchi.cc",
            "edge.us.luchi.cc",
            "app.luchikey.org",
            "APP.LUCHIKEY.ORG.",
            "SUB2API.LUCHIKEY.CN.",
            "api.luchikey.cn",
            "sub2api.luchikey.com",
            "hk-01.luchikey.com",
        ] {
            assert!(
                is_luchikey_gateway_host(allowed),
                "expected LuchiKey gateway host to be allowed: {allowed}"
            );
        }

        for rejected in [
            "luchi.cc",
            "luchikey.cn",
            "luchikey.com",
            ".luchi.cc",
            "..luchi.cc",
            "a..b.luchi.cc",
            "evilluchi.cc",
            "evilluchikey.com",
            "sub2api.luchi.cc.evil.com",
            "sub2api.luchikey.com.attacker.net",
            "api.openai.com",
            "api.anthropic.com",
            "generativelanguage.googleapis.com",
            "127.0.0.1",
            "[::1]",
            "localhost",
            "",
        ] {
            assert!(
                !is_luchikey_gateway_host(rejected),
                "expected non-LuchiKey or malformed host to be rejected: {rejected}"
            );
        }
    }

    #[test]
    fn compresses_24kib_plus_luchikey_post_put_patch_and_roundtrips() {
        let orig = large_json_payload(MIN_COMPRESS_BYTES + 1024);
        assert!(orig.len() >= MIN_COMPRESS_BYTES);

        for (url, method) in [
            (
                "https://SUB2API.LuchiKey.com/v1/responses",
                http::Method::POST,
            ),
            ("https://edge.luchi.cc/v1/messages", http::Method::POST),
            (
                "https://api.luchikey.cn/v1/chat/completions",
                http::Method::PUT,
            ),
            (
                "https://sub2api.luchi.cc/v1/threads/t1",
                http::Method::PATCH,
            ),
        ] {
            let uri: http::Uri = url.parse().unwrap();
            let mut headers = json_headers(orig.len());
            let mut body = orig.clone();

            assert!(
                maybe_compress_request_body_with_disabled(
                    &uri,
                    &method,
                    &mut headers,
                    &mut body,
                    false
                ),
                "expected compression for {method} {url}"
            );
            assert_eq!(headers_ce(&headers), Some(UPLOAD_ENCODING));
            assert_eq!(
                headers
                    .get(http::header::CONTENT_LENGTH)
                    .unwrap()
                    .to_str()
                    .unwrap(),
                body.len().to_string()
            );
            assert!(body.len() < orig.len());

            let decoded = zstd::decode_all(&body[..]).unwrap();
            assert_eq!(decoded, orig);
        }
    }

    /// The gateway refuses zstd frames that need a window above 8 MB.
    #[test]
    fn large_uploads_stay_within_the_gateway_window_limit() {
        let orig = large_json_payload(MAX_COMPRESS_INPUT_BYTES);
        let compressed = compress_upload(&orig).unwrap();
        let mut decoder = zstd::stream::read::Decoder::new(&compressed[..]).unwrap();
        decoder.window_log_max(23).unwrap();
        let mut decoded = Vec::new();
        decoder.read_to_end(&mut decoded).unwrap();
        assert!(decoded == orig);
    }

    #[test]
    fn enforces_exact_24kib_threshold_boundary() {
        assert_eq!(MIN_COMPRESS_BYTES, 24 * 1024);
        assert_eq!(ASYNC_COMPRESS_THRESHOLD_BYTES, 128 * 1024);
        assert_eq!(zstd_level_for_len(24 * 1024), 3);
        assert_eq!(zstd_level_for_len(FAST_UPLOAD_ZSTD_THRESHOLD_BYTES), 3);
        assert_eq!(zstd_level_for_len(FAST_UPLOAD_ZSTD_THRESHOLD_BYTES + 1), 1);

        let uri: http::Uri = "https://sub2api.luchi.cc/v1/responses".parse().unwrap();

        // 24 KiB - 1 byte must be bypassed
        let below = vec![b'a'; MIN_COMPRESS_BYTES - 1];
        let mut h_below = json_headers(below.len());
        let mut b_below = below.clone();
        assert!(!maybe_compress_request_body_with_disabled(
            &uri,
            &http::Method::POST,
            &mut h_below,
            &mut b_below,
            false
        ));
        assert!(h_below.get(http::header::CONTENT_ENCODING).is_none());
        assert_eq!(b_below, below);

        // Exactly 24 KiB must be compressed
        let exact = vec![b'a'; MIN_COMPRESS_BYTES];
        let mut h_exact = json_headers(exact.len());
        let mut b_exact = exact.clone();
        assert!(maybe_compress_request_body_with_disabled(
            &uri,
            &http::Method::POST,
            &mut h_exact,
            &mut b_exact,
            false
        ));
        assert_eq!(headers_ce(&h_exact), Some(UPLOAD_ENCODING));
        assert!(b_exact.len() < exact.len());
        let decoded = zstd::decode_all(&b_exact[..]).unwrap();
        assert_eq!(decoded, exact);

        // >4 MiB payload compresses cleanly with level-1 and round-trips identically
        let huge = large_json_payload(FAST_UPLOAD_ZSTD_THRESHOLD_BYTES + 64 * 1024);
        let compressed_huge = compress_upload(&huge).expect("huge payload must compress");
        assert!(compressed_huge.len() < huge.len());
        let decoded_huge = zstd::decode_all(&compressed_huge[..]).unwrap();
        assert_eq!(decoded_huge, huge);
    }

    #[test]
    fn skips_small_body_non_luchikey_host_existing_encoding_non_json_methods_and_disabled_flag() {
        let orig = large_json_payload(MIN_COMPRESS_BYTES + 4096);
        let uri_ok: http::Uri = "https://api.luchikey.com/v1/chat/completions"
            .parse()
            .unwrap();

        // < 24 KiB skipped (16 KiB stays plain)
        let small = large_json_payload(16 * 1024);
        let mut h_small = json_headers(small.len());
        let mut b_small = small.clone();
        assert!(!maybe_compress_request_body_with_disabled(
            &uri_ok,
            &http::Method::POST,
            &mut h_small,
            &mut b_small,
            false
        ));
        assert!(h_small.get(http::header::CONTENT_ENCODING).is_none());
        assert_eq!(b_small, small);

        // Non-LuchiKey third-party hosts strictly skipped
        for foreign in [
            "https://api.openai.com/v1/responses",
            "https://api.anthropic.com/v1/messages",
            "https://sub2api.luchi.cc.evil.com/v1/responses",
            "https://evilluchikey.com/v1/responses",
        ] {
            let uri_other: http::Uri = foreign.parse().unwrap();
            let mut h_other = json_headers(orig.len());
            let mut b_other = orig.clone();
            assert!(
                !maybe_compress_request_body_with_disabled(
                    &uri_other,
                    &http::Method::POST,
                    &mut h_other,
                    &mut b_other,
                    false
                ),
                "foreign host must never be compressed: {foreign}"
            );
            assert!(h_other.get(http::header::CONTENT_ENCODING).is_none());
            assert_eq!(b_other, orig);
        }

        // Already Content-Encoding present skipped
        for existing in ["zstd", "gzip", "br", "identity"] {
            let mut h_enc = json_headers(orig.len());
            h_enc.insert(
                http::header::CONTENT_ENCODING,
                http::HeaderValue::from_static(existing),
            );
            let mut b_enc = orig.clone();
            assert!(!maybe_compress_request_body_with_disabled(
                &uri_ok,
                &http::Method::POST,
                &mut h_enc,
                &mut b_enc,
                false
            ));
            assert_eq!(headers_ce(&h_enc), Some(existing));
            assert_eq!(b_enc, orig);
        }

        // Non-POST/PUT/PATCH methods skipped
        for method in [http::Method::GET, http::Method::HEAD, http::Method::DELETE] {
            let mut h_m = json_headers(orig.len());
            let mut b_m = orig.clone();
            assert!(!maybe_compress_request_body_with_disabled(
                &uri_ok, &method, &mut h_m, &mut b_m, false
            ));
            assert_eq!(b_m, orig);
        }

        // Non-JSON content types skipped
        let mut h_text = http::HeaderMap::new();
        h_text.insert(
            http::header::CONTENT_TYPE,
            http::HeaderValue::from_static("text/plain"),
        );
        let mut b_text = orig.clone();
        assert!(!maybe_compress_request_body_with_disabled(
            &uri_ok,
            &http::Method::POST,
            &mut h_text,
            &mut b_text,
            false
        ));
        assert_eq!(b_text, orig);

        // Disabled flag skips
        let mut h_dis = json_headers(orig.len());
        let mut b_dis = orig.clone();
        assert!(!maybe_compress_request_body_with_disabled(
            &uri_ok,
            &http::Method::POST,
            &mut h_dis,
            &mut b_dis,
            true
        ));
        assert_eq!(b_dis, orig);
    }

    #[test]
    fn skips_when_compressed_payload_is_not_smaller_than_original() {
        let uri: http::Uri = "https://sub2api.luchi.cc/v1/responses".parse().unwrap();
        let orig = incompressible_json_payload(MIN_COMPRESS_BYTES + 2048);
        let mut headers = json_headers(orig.len());
        let mut body = orig.clone();

        assert!(!maybe_compress_request_body_with_disabled(
            &uri,
            &http::Method::POST,
            &mut headers,
            &mut body,
            false
        ));
        assert!(headers.get(http::header::CONTENT_ENCODING).is_none());
        assert_eq!(
            headers
                .get(http::header::CONTENT_LENGTH)
                .unwrap()
                .to_str()
                .unwrap(),
            orig.len().to_string()
        );
        assert_eq!(body, orig);
    }

    #[test]
    fn compresses_all_luchikey_api_paths_including_count_tokens_and_antigravity() {
        let orig = large_json_payload(MIN_COMPRESS_BYTES + 4096);
        for path in [
            "https://sub2api.luchi.cc/v1/messages",
            "https://sub2api.luchi.cc/v1/messages/count_tokens",
            "https://sub2api.luchikey.com/antigravity/v1/messages",
            "https://sub2api.luchikey.com/antigravity/v1/chat/completions",
            "https://sub2api.luchikey.com/antigravity/v1/responses/compact",
            "https://sub2api.luchikey.com/v1/responses/compact",
            "https://api.luchikey.com/responses/compact",
            "https://sub2api.luchikey.com/openai/v1/responses",
            "https://sub2api.luchikey.com/openai/v1/chat/completions",
            "https://sub2api.luchikey.com/v1beta/models/gemini-2.5-pro:generateContent",
            "https://sub2api.luchikey.com/gemini/v1beta/models/gemini-2.5-flash:streamGenerateContent",
            "https://sub2api.luchikey.cn/v1beta/models/gemini-2.5-pro:countTokens",
        ] {
            let uri: http::Uri = path.parse().unwrap();
            let mut headers = json_headers(orig.len());
            let mut body = orig.clone();
            assert!(
                maybe_compress_request_body_with_disabled(
                    &uri,
                    &http::Method::POST,
                    &mut headers,
                    &mut body,
                    false
                ),
                "expected compression for {path}"
            );
            assert_eq!(headers_ce(&headers), Some(UPLOAD_ENCODING));
            assert!(body.len() < orig.len());
        }
    }

    #[test]
    fn compresses_all_five_luchikey_domains_across_conversation_post_paths() {
        let orig = large_json_payload(MIN_COMPRESS_BYTES + 2048);
        let hosts = [
            "luchikeyai.com",
            "LUCHIKEYAI.COM.",
            "sub2api.luchi.cc",
            "app.luchikey.org",
            "sub2api.luchikey.cn",
            "sub2api.luchikey.com",
        ];
        let paths = [
            "/v1/responses",
            "/responses",
            "/v1/messages",
            "/messages",
            "/v1/chat/completions",
            "/chat/completions",
        ];
        let suffixes = ["", "?stream=true", "/"];

        for host in hosts {
            for path in paths {
                for suffix in suffixes {
                    let url = format!("https://{host}{path}{suffix}");
                    let uri: http::Uri = url.parse().expect("valid URI");
                    let mut headers = json_headers(orig.len());
                    let mut body = orig.clone();
                    assert!(
                        maybe_compress_request_body_with_disabled(
                            &uri,
                            &http::Method::POST,
                            &mut headers,
                            &mut body,
                            false,
                        ),
                        "expected zstd compression for POST {url}"
                    );
                    assert_eq!(headers_ce(&headers), Some(UPLOAD_ENCODING));
                    assert_eq!(
                        headers
                            .get(http::header::CONTENT_LENGTH)
                            .unwrap()
                            .to_str()
                            .unwrap(),
                        body.len().to_string()
                    );
                    assert!(body.len() < orig.len());
                    let decoded = zstd::decode_all(&body[..]).expect("valid zstd frame");
                    assert_eq!(decoded, orig, "round-trip mismatch for {url}");
                }
            }
        }
    }

    #[test]
    fn host_415_cooldown_bypasses_only_affected_host_and_recovers_after_ttl() {
        let cooldown = HostGzipCooldown::new();
        let now = Instant::now();
        let ttl = Duration::from_secs(60);
        let uri_cc: http::Uri = "https://sub2api.luchi.cc/v1/responses".parse().unwrap();
        let uri_cc_upper: http::Uri = "https://SUB2API.LUCHI.CC./v1/messages".parse().unwrap();
        let uri_cn: http::Uri = "https://sub2api.luchikey.cn/v1/responses".parse().unwrap();
        let orig = large_json_payload(MIN_COMPRESS_BYTES + 4096);

        // Record 415 for sub2api.luchi.cc
        cooldown.record_415_at("sub2api.luchi.cc", now, ttl);

        // Affected host (and uppercase/trailing-dot variant) bypassed during cooldown
        for blocked in [&uri_cc, &uri_cc_upper] {
            let mut h = json_headers(orig.len());
            let mut b = orig.clone();
            assert!(!maybe_compress_request_body_with_cooldown(
                blocked,
                &http::Method::POST,
                &mut h,
                &mut b,
                false,
                &cooldown,
                now + Duration::from_secs(30),
            ));
            assert!(h.get(http::header::CONTENT_ENCODING).is_none());
            assert_eq!(b, orig);
        }

        // Unrelated LuchiKey host is unaffected and still compresses
        let mut h_cn = json_headers(orig.len());
        let mut b_cn = orig.clone();
        assert!(maybe_compress_request_body_with_cooldown(
            &uri_cn,
            &http::Method::POST,
            &mut h_cn,
            &mut b_cn,
            false,
            &cooldown,
            now + Duration::from_secs(30),
        ));
        assert_eq!(headers_ce(&h_cn), Some(UPLOAD_ENCODING));

        // After cooldown expires, sub2api.luchi.cc resumes compression automatically
        let mut h_after = json_headers(orig.len());
        let mut b_after = orig.clone();
        assert!(maybe_compress_request_body_with_cooldown(
            &uri_cc,
            &http::Method::POST,
            &mut h_after,
            &mut b_after,
            false,
            &cooldown,
            now + ttl + Duration::from_secs(1),
        ));
        assert_eq!(headers_ce(&h_after), Some(UPLOAD_ENCODING));
        assert!(b_after.len() < orig.len());
    }

    #[test]
    fn rollback_for_415_restores_exact_body_and_headers() {
        let uri: http::Uri = "https://sub2api.luchi.cc/v1/responses".parse().unwrap();
        let orig = large_json_payload(MIN_COMPRESS_BYTES + 8192);
        let mut headers = json_headers(orig.len());
        let mut body = orig.clone();

        assert!(maybe_compress_request_body_with_disabled(
            &uri,
            &http::Method::POST,
            &mut headers,
            &mut body,
            false
        ));
        assert_eq!(headers_ce(&headers), Some(UPLOAD_ENCODING));
        assert!(body.len() < orig.len());

        let restored = rollback_compressed_request_for_415(&mut headers, &body)
            .expect("rollback must decompress cleanly");
        assert_eq!(restored, orig);
        assert!(headers.get(http::header::CONTENT_ENCODING).is_none());
        assert_eq!(
            headers
                .get(http::header::CONTENT_LENGTH)
                .unwrap()
                .to_str()
                .unwrap(),
            orig.len().to_string()
        );
    }

    #[tokio::test]
    async fn compresses_large_128kib_body_via_spawn_blocking_and_cn_host() {
        let uri: http::Uri = "https://sub2api.luchikey.cn/v1/responses".parse().unwrap();
        let orig = large_json_payload(ASYNC_COMPRESS_THRESHOLD_BYTES + 64 * 1024);
        assert!(orig.len() >= ASYNC_COMPRESS_THRESHOLD_BYTES);
        let mut headers = json_headers(orig.len());
        let mut body = orig.clone();
        let cooldown = HostGzipCooldown::new();

        assert!(maybe_compress_request_body_async_with_policy(
            &uri,
            uri.host(),
            &http::Method::POST,
            &mut headers,
            &mut body,
            false,
            &cooldown,
            Instant::now(),
        )
        .await
        .unwrap());
        assert_eq!(headers_ce(&headers), Some(UPLOAD_ENCODING));
        assert!(body.len() < orig.len());

        let decoded = zstd::decode_all(&body[..]).unwrap();
        assert_eq!(decoded, orig);
    }

    #[tokio::test]
    async fn spawn_blocking_failure_preserves_body_and_returns_error() {
        let uri: http::Uri = "https://sub2api.luchikey.cn/v1/responses".parse().unwrap();
        let orig = large_json_payload(ASYNC_COMPRESS_THRESHOLD_BYTES + 1024);
        let mut headers = json_headers(orig.len());
        let mut body = orig.clone();
        let cooldown = HostGzipCooldown::new();

        let result = maybe_compress_request_body_async_with_runner(
            &uri,
            uri.host(),
            &http::Method::POST,
            &mut headers,
            &mut body,
            false,
            &cooldown,
            Instant::now(),
            |_raw| {
                tokio::task::spawn_blocking(
                    || -> Result<Vec<u8>, CompressionSkipReason> { panic!("boom") },
                )
            },
        )
        .await;

        assert!(matches!(result, Err(ProxyError::ForwardFailed(_))));
        assert_eq!(body, orig);
        assert_eq!(headers_ce(&headers), None);
    }

    #[test]
    fn enforces_96mib_cap_and_compresses_68_7mib_payload_within_gateway_window_limit() {
        assert_eq!(MAX_COMPRESS_INPUT_BYTES, 96 * 1024 * 1024);
        assert_eq!(compression_permits_for_len(4 * 1024 * 1024), 1);
        assert_eq!(compression_permits_for_len(HUGE_COMPRESS_THRESHOLD_BYTES), 4);

        let uri: http::Uri = "https://sub2api.luchikey.com/v1/responses".parse().unwrap();
        let headers = json_headers(MAX_COMPRESS_INPUT_BYTES + 1);
        assert!(!should_attempt_compression(
            &uri,
            &http::Method::POST,
            &headers,
            MAX_COMPRESS_INPUT_BYTES + 1,
            false
        ));
        assert_eq!(
            compression_skip_reason_for_host(
                uri.host(),
                &http::Method::POST,
                &headers,
                MAX_COMPRESS_INPUT_BYTES + 1,
                false,
                global_host_cooldown(),
                Instant::now(),
            ),
            Some(CompressionSkipReason::ExceedsMaxBytes)
        );
        assert!(should_attempt_compression(
            &uri,
            &http::Method::POST,
            &headers,
            MAX_COMPRESS_INPUT_BYTES,
            false
        ));

        // 68.7 MiB (online median large Responses payload) must compress rapidly with level 1
        // and stay strictly within gateway's 8 MiB zstd window_log_max(23).
        let target_len = (68 * 1024 + 716) * 1024;
        let orig = large_json_payload(target_len);
        assert!(orig.len() > 32 * 1024 * 1024 && orig.len() <= MAX_COMPRESS_INPUT_BYTES);
        assert_eq!(zstd_level_for_len(orig.len()), 1);

        let compressed =
            compress_upload_detailed(&orig).expect("68.7 MiB JSON payload must compress");
        assert!(
            compressed.len() < orig.len() / 10,
            "expected >90% reduction on repetitive large JSON, got {} -> {}",
            orig.len(),
            compressed.len()
        );
        let mut decoder = zstd::stream::read::Decoder::new(&compressed[..]).unwrap();
        decoder.window_log_max(23).unwrap();
        let mut decoded = Vec::with_capacity(orig.len());
        decoder.read_to_end(&mut decoded).unwrap();
        assert_eq!(decoded.len(), orig.len());
        assert!(decoded == orig);
    }

    #[test]
    fn high_entropy_large_payload_skips_immediately_via_pre_probe_without_oom() {
        // 36 MiB pseudo-random incompressible payload (> old 32 MiB cap, <= 96 MiB cap)
        let orig = incompressible_json_payload(36 * 1024 * 1024);
        let started = Instant::now();
        let err = compress_upload_detailed(&orig)
            .expect_err("high-entropy 36 MiB payload must be skipped");
        assert_eq!(err, CompressionSkipReason::HighEntropyProbe);
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "high-entropy pre-probe must reject rapidly without compressing full 36 MiB, elapsed={:?}",
            started.elapsed()
        );
    }

    #[test]
    fn diagnostics_expose_compression_metrics_and_skip_reason_without_payload_or_query() {
        let tracker = CompressionDiagnosticsTracker::new();

        let uri: http::Uri =
            "https://sub2api.luchi.cc/v1/responses?secret_token=never_log_this"
                .parse()
                .unwrap();
        let mut orig = large_json_payload(MIN_COMPRESS_BYTES + 4096);
        let secret_marker = b"SUPER_SECRET_USER_PROMPT_PAYLOAD_999";
        orig.splice(20..20, secret_marker.iter().copied());
        let orig_len = orig.len();
        let mut headers = json_headers(orig_len);
        let mut body = orig.clone();

        let started = Instant::now();
        assert!(maybe_compress_request_body_with_disabled(
            &uri,
            &http::Method::POST,
            &mut headers,
            &mut body,
            false
        ));
        tracker.record(&uri, true, orig_len, body.len(), started.elapsed(), None);

        let snap = tracker.snapshot();
        assert_eq!(snap.compressed_requests, 1);
        assert_eq!(snap.total_original_bytes, orig_len as u64);
        assert_eq!(snap.total_compressed_bytes, body.len() as u64);
        let event = snap.last_event.expect("last compression event");
        assert!(event.compressed);
        assert_eq!(event.encoding.as_deref(), Some(UPLOAD_ENCODING));
        assert_eq!(event.original_bytes, orig_len);
        assert_eq!(event.final_bytes, body.len());
        assert_eq!(event.skip_reason, None);
        assert_eq!(event.target_path, "/v1/responses");
        let serialized = serde_json::to_string(&event).unwrap();
        assert!(!serialized.contains("never_log_this"));
        assert!(!serialized.contains("SUPER_SECRET_USER_PROMPT_PAYLOAD_999"));

        // Verify global snapshot also recorded at least one compressed event without leaking secrets.
        let global_snap = compression_diagnostics_snapshot();
        assert!(global_snap.compressed_requests >= 1);
        if let Some(ref global_ev) = global_snap.last_event {
            let global_json = serde_json::to_string(global_ev).unwrap();
            assert!(!global_json.contains("never_log_this"));
            assert!(!global_json.contains("SUPER_SECRET_USER_PROMPT_PAYLOAD_999"));
        }

        // Now test a skip event records explicit skip_reason and original == final bytes.
        let small = vec![b'x'; 1024];
        let h_small = json_headers(small.len());
        let skip_reason = compression_skip_reason_for_host(
            uri.host(),
            &http::Method::POST,
            &h_small,
            small.len(),
            false,
            global_host_cooldown(),
            Instant::now(),
        );
        assert_eq!(skip_reason, Some(CompressionSkipReason::BelowMinBytes));
        tracker.record(
            &uri,
            false,
            small.len(),
            small.len(),
            Duration::from_millis(0),
            skip_reason,
        );
        let snap2 = tracker.snapshot();
        assert_eq!(snap2.skipped_requests, 1);
        let skip_event = snap2.last_event.expect("last skip event");
        assert!(!skip_event.compressed);
        assert_eq!(skip_event.encoding, None);
        assert_eq!(skip_event.original_bytes, 1024);
        assert_eq!(skip_event.final_bytes, 1024);
        assert_eq!(
            skip_event.skip_reason,
            Some(CompressionSkipReason::BelowMinBytes)
        );
    }

    #[test]
    fn luchikey_gateway_org_maps_app_and_sub2api_interchangeably() {
        assert_eq!(
            luchikey_gateway_family_and_domain("luchikeyai.com"),
            Some(("sub2api".to_string(), 0))
        );
        assert_eq!(
            luchikey_gateway_family_and_domain("sub2api.luchi.cc"),
            Some(("sub2api".to_string(), 1))
        );
        assert_eq!(
            luchikey_gateway_family_and_domain("app.luchikey.org"),
            Some(("sub2api".to_string(), 2))
        );
        assert_eq!(
            luchikey_gateway_family_and_domain("sub2api.luchikey.cn"),
            Some(("sub2api".to_string(), 3))
        );
        assert_eq!(
            luchikey_gateway_family_and_domain("sub2api.luchikey.com"),
            Some(("sub2api".to_string(), 4))
        );

        assert_eq!(
            luchikey_gateway_host_for_domain("sub2api", 0),
            "luchikeyai.com"
        );
        assert_eq!(
            luchikey_gateway_host_for_domain("sub2api", 1),
            "sub2api.luchi.cc"
        );
        assert_eq!(
            luchikey_gateway_host_for_domain("sub2api", 2),
            "app.luchikey.org"
        );
        assert_eq!(
            luchikey_gateway_host_for_domain("sub2api", 3),
            "sub2api.luchikey.cn"
        );
        assert_eq!(
            luchikey_gateway_host_for_domain("sub2api", 4),
            "sub2api.luchikey.com"
        );
        assert_eq!(luchikey_gateway_host_for_domain("api", 1), "api.luchi.cc");
    }

    #[test]
    fn zstd_400_rejection_matches_compression_errors_only() {
        assert!(is_zstd_400_rejection_body(br#"{"detail":"Bad Request"}"#));
        assert!(is_zstd_400_rejection_body(
            br#"{"error":{"message":"failed to decompress zstd body"}}"#
        ));
        assert!(is_zstd_400_rejection_body(
            br#"{"error":{"code":"unsupported_content-encoding"}}"#
        ));
        assert!(is_zstd_400_rejection_body(
            br#"{"message":"invalid body_encoding"}"#
        ));
        assert!(!is_zstd_400_rejection_body(
            br#"{"error":{"message":"invalid model parameter"}}"#
        ));
        assert!(!is_zstd_400_rejection_body(
            br#"{"detail":"Bad Request","error":{"message":"max_tokens too large"}}"#
        ));
        assert!(!is_zstd_400_rejection_body(b"Bad Request"));
    }

    fn headers_ce(h: &http::HeaderMap) -> Option<&str> {
        h.get(http::header::CONTENT_ENCODING)
            .and_then(|v| v.to_str().ok())
    }
}
