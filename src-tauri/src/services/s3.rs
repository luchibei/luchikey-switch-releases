//! S3 HTTP transport layer.
//!
//! Low-level HTTP primitives for S3 operations (PUT, GET, HEAD).
//! Implements AWS Signature Version 4 request signing.
//! The sync protocol logic lives in the upcoming `s3_sync` module.

use reqwest::StatusCode;
use std::time::Duration;
use url::Url;

use crate::error::AppError;
use crate::proxy::http_client;
use crate::services::sync_protocol::{
    extract_xml_elements, parse_http_or_iso_timestamp, transfer_timeout, transport_failure_reason,
    unescape_xml_entities, TRANSFER_IDLE_TIMEOUT,
};
use futures::StreamExt;

const DEFAULT_TIMEOUT_SECS: u64 = 30;
const MAX_LIST_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const MAX_LIST_PAGES: usize = 50;
const DELETE_CONCURRENCY: usize = 4;

/// An object entry returned by S3 `ListObjectsV2`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct S3ListedObject {
    pub key: String,
    pub last_modified: Option<i64>,
}

// ─── Credentials ─────────────────────────────────────────────

/// S3-compatible storage credentials.
pub(crate) struct S3Credentials {
    pub access_key_id: String,
    pub secret_access_key: String,
    pub region: String,
    pub bucket: String,
    /// Custom endpoint host (e.g. `minio.example.com:9000`).
    /// Empty string means AWS official endpoint.
    pub endpoint: String,
}

// ─── URL construction ────────────────────────────────────────

/// Returns `true` for AWS official endpoints (empty or exact `amazonaws.com` domain suffix).
fn is_aws_endpoint(endpoint: &str) -> bool {
    let trimmed = endpoint.trim();
    if trimmed.is_empty() {
        return true;
    }
    let (scheme, host_part) = split_scheme_host(trimmed);
    let candidate = format!("{scheme}://{host_part}");
    let Ok(parsed) = Url::parse(&candidate) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let host = host.to_ascii_lowercase();
    host == "amazonaws.com" || host.ends_with(".amazonaws.com")
}

/// Split an endpoint into its scheme and host-with-port parts.
///
/// Preserves the original scheme when one is provided, defaulting to `"https"`
/// when the endpoint is bare (no `://` prefix).
///
/// ```text
/// "http://minio:9000"           → ("http",  "minio:9000")
/// "https://storage.example.com" → ("https", "storage.example.com")
/// "minio:9000"                  → ("https", "minio:9000")
/// "storage.example.com"         → ("https", "storage.example.com")
/// ```
fn split_scheme_host(endpoint: &str) -> (&str, &str) {
    let trimmed = endpoint.trim();
    if trimmed
        .get(..7)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("http://"))
    {
        ("http", trimmed[7..].trim_end_matches('/'))
    } else if trimmed
        .get(..8)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("https://"))
    {
        ("https", trimmed[8..].trim_end_matches('/'))
    } else {
        ("https", trimmed.trim_end_matches('/'))
    }
}

/// Cloud vendors whose S3-compatible endpoints reject path-style requests for
/// newly created buckets: Alibaba Cloud OSS, Tencent Cloud COS, Huawei Cloud OBS.
/// They answer path-style URLs with 403, which reads as a wrong access key.
const VIRTUAL_HOSTED_ONLY_DOMAINS: [&str; 3] =
    [".aliyuncs.com", ".myqcloud.com", ".myhuaweicloud.com"];

/// Returns `true` when the endpoint belongs to a vendor that only serves
/// virtual-hosted URLs. Everything else (MinIO, R2, self-hosted) keeps path style.
fn requires_virtual_hosted(host: &str) -> bool {
    let host = host
        .split(':')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    VIRTUAL_HOSTED_ONLY_DOMAINS
        .iter()
        .any(|domain| host.ends_with(domain))
}

/// Base URL addressing the bucket, without a trailing slash.
///
/// - AWS endpoints use virtual-hosted style:  `https://{bucket}.s3.{region}.amazonaws.com`
/// - OSS / COS / OBS use virtual-hosted style: `https://{bucket}.{endpoint}`
///   (an endpoint copied from the console that already starts with the bucket
///   is used as is)
/// - Other custom endpoints use path style:   `https://{endpoint}/{bucket}`
fn bucket_base_url(creds: &S3Credentials) -> String {
    if is_aws_endpoint(&creds.endpoint) {
        return format!("https://{}.s3.{}.amazonaws.com", creds.bucket, creds.region);
    }
    let (scheme, host) = split_scheme_host(&creds.endpoint);
    if !requires_virtual_hosted(host) {
        return format!("{}://{}/{}", scheme, host, creds.bucket);
    }
    let bucket_prefix = format!("{}.", creds.bucket.to_ascii_lowercase());
    if host.to_ascii_lowercase().starts_with(&bucket_prefix) {
        format!("{}://{}", scheme, host)
    } else {
        format!("{}://{}.{}", scheme, creds.bucket, host)
    }
}

/// Encode each `/`-delimited S3 object key segment using AWS SigV4 RFC 3986 rules.
fn encode_s3_key_path(key: &str) -> String {
    key.trim_start_matches('/')
        .split('/')
        .map(|seg| uri_encode(seg, true))
        .collect::<Vec<_>>()
        .join("/")
}

/// Build the full URL for an S3 object.
fn build_object_url(creds: &S3Credentials, key: &str) -> String {
    format!("{}/{}", bucket_base_url(creds), encode_s3_key_path(key))
}

/// Build the bucket-level URL (for HEAD bucket / test connection).
fn build_bucket_url(creds: &S3Credentials) -> String {
    format!("{}/", bucket_base_url(creds))
}

// ─── Cryptographic helpers ───────────────────────────────────

fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    use hmac::{Hmac, Mac};
    type HmacSha256 = Hmac<sha2::Sha256>;
    let mut mac = HmacSha256::new_from_slice(key).expect("HMAC accepts any key length");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

fn sha256_hex(data: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(data))
}

/// Percent-encode raw bytes following AWS Sig V4 rules (RFC 3986 unreserved characters only).
fn uri_encode_bytes(input: &[u8], encode_slash: bool) -> String {
    let mut out = String::with_capacity(input.len());
    for &byte in input {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            b'/' if !encode_slash => out.push('/'),
            _ => {
                use std::fmt::Write;
                let _ = write!(out, "%{:02X}", byte);
            }
        }
    }
    out
}

/// Percent-encode following AWS Sig V4 rules (RFC 3986 unreserved characters only).
fn uri_encode(input: &str, encode_slash: bool) -> String {
    uri_encode_bytes(input.as_bytes(), encode_slash)
}

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_bytes(raw: &str) -> Vec<u8> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    out
}

/// Build an AWS SigV4 `CanonicalURI` from a URL path:
/// decodes existing percent-escapes per `/`-segment and re-encodes every byte outside
/// RFC 3986 unreserved (`[A-Za-z0-9\-_.~]`) in uppercase `%XX`, preserving `/` separators.
fn canonicalize_uri_path(raw_path: &str) -> String {
    if raw_path.is_empty() {
        return "/".to_string();
    }
    raw_path
        .split('/')
        .map(|seg| uri_encode_bytes(&percent_decode_bytes(seg), true))
        .collect::<Vec<_>>()
        .join("/")
}

/// Build an AWS SigV4 `CanonicalQueryString` from a raw URL query string:
/// splits on `&` and first `=`, RFC 3986 percent-decodes (without turning `+` into space),
/// RFC 3986 percent-encodes keys and values, and sorts the encoded `(key, value)` pairs by
/// code point BEFORE joining with `&`.
fn canonicalize_query_string(raw_query: Option<&str>) -> String {
    let Some(raw) = raw_query else {
        return String::new();
    };
    if raw.is_empty() {
        return String::new();
    }
    let mut encoded_pairs: Vec<(String, String)> = raw
        .split('&')
        .filter(|pair| !pair.is_empty())
        .map(|pair| {
            let (raw_k, raw_v) = pair.split_once('=').unwrap_or((pair, ""));
            (
                uri_encode_bytes(&percent_decode_bytes(raw_k), true),
                uri_encode_bytes(&percent_decode_bytes(raw_v), true),
            )
        })
        .collect();
    encoded_pairs.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    encoded_pairs
        .into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&")
}

// ─── AWS Signature V4 signing ────────────────────────────────

fn header_value(name: &str, raw: &str) -> Result<reqwest::header::HeaderValue, AppError> {
    raw.parse::<reqwest::header::HeaderValue>().map_err(|e| {
        AppError::localized(
            "s3.header.invalid",
            format!("S3 请求头 {name} 无效: {e}"),
            format!("Invalid S3 header {name}: {e}"),
        )
    })
}

/// Sign an HTTP request using AWS Signature Version 4.
///
/// Includes `host` in the canonical signed headers, then strips `host` from `headers`
/// after computing `authorization` so `reqwest` emits only `:authority` on HTTP/2
/// (avoiding duplicate `:authority` + `host` 400 on Nginx/strict H2 gateways) while
/// `hyper-util` auto-populates the matching `Host` header on HTTP/1.1.
fn sign_request(
    method: &str,
    url: &Url,
    headers: &mut reqwest::header::HeaderMap,
    body_hash: &str,
    creds: &S3Credentials,
    now: chrono::DateTime<chrono::Utc>,
) -> Result<(), AppError> {
    let timestamp = now.format("%Y%m%dT%H%M%SZ").to_string();
    let datestamp = now.format("%Y%m%d").to_string();

    // ── Step 1: Add required headers ──
    let host_value = match url.port() {
        Some(port) => format!("{}:{}", url.host_str().unwrap_or_default(), port),
        None => url.host_str().unwrap_or_default().to_string(),
    };
    headers.insert("host", header_value("host", &host_value)?);
    headers.insert("x-amz-date", header_value("x-amz-date", &timestamp)?);
    headers.insert(
        "x-amz-content-sha256",
        header_value("x-amz-content-sha256", body_hash)?,
    );

    // ── Step 2: Build canonical request ──

    // Canonical URI — strictly RFC 3986 percent-encoded per segment (handles spaces,
    // sub-delims like `+`, `:`, `@`, `(`, `)`, `#`, `?`, `%`, and UTF-8 without double-encoding).
    let canonical_uri = canonicalize_uri_path(url.path());

    // Canonical query string — RFC 3986 decoded/encoded BEFORE sorting per SigV4 Step 3.
    let canonical_query = canonicalize_query_string(url.query());

    // Canonical headers — sorted by lowercase name.
    let mut header_names: Vec<String> = headers.keys().map(|k| k.as_str().to_lowercase()).collect();
    header_names.sort();
    header_names.dedup();

    let canonical_headers: String = header_names
        .iter()
        .map(|name| {
            let value = headers
                .get(name.as_str())
                .map(|v| v.to_str().unwrap_or("").trim().to_string())
                .unwrap_or_default();
            format!("{}:{}\n", name, value)
        })
        .collect();

    let signed_headers = header_names.join(";");

    let canonical_request = format!(
        "{}\n{}\n{}\n{}\n{}\n{}",
        method, canonical_uri, canonical_query, canonical_headers, signed_headers, body_hash
    );

    // ── Step 3: Build string to sign ──
    let scope = format!("{}/{}/s3/aws4_request", datestamp, creds.region);
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{}\n{}\n{}",
        timestamp,
        scope,
        sha256_hex(canonical_request.as_bytes())
    );

    // ── Step 4: Derive signing key ──
    //   HMAC(HMAC(HMAC(HMAC("AWS4"+secret, date), region), "s3"), "aws4_request")
    let k_date = hmac_sha256(
        format!("AWS4{}", creds.secret_access_key).as_bytes(),
        datestamp.as_bytes(),
    );
    let k_region = hmac_sha256(&k_date, creds.region.as_bytes());
    let k_service = hmac_sha256(&k_region, b"s3");
    let k_signing = hmac_sha256(&k_service, b"aws4_request");

    // ── Step 5: Compute signature ──
    let sig_bytes = hmac_sha256(&k_signing, string_to_sign.as_bytes());
    let signature: String = sig_bytes.iter().map(|b| format!("{:02x}", b)).collect();

    // ── Step 6: Add Authorization header ──
    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={}/{}, SignedHeaders={}, Signature={}",
        creds.access_key_id, scope, signed_headers, signature
    );
    headers.insert(
        "authorization",
        header_value("authorization", &authorization)?,
    );
    // Avoid sending an explicit `host` header alongside HTTP/2 `:authority` via reqwest;
    // hyper-util still emits the matching `Host` header automatically on HTTP/1.1.
    headers.remove(reqwest::header::HOST);
    Ok(())
}

// ─── Error helpers ───────────────────────────────────────────

/// Redact a URL for safe inclusion in error messages (strips userinfo and query parameters).
fn redact_url(raw: &str) -> String {
    crate::redact_url_for_log(raw)
}

fn s3_transport_error(
    key: &'static str,
    op_zh: &str,
    op_en: &str,
    err: reqwest::Error,
) -> AppError {
    let (zh_reason, en_reason) = transport_failure_reason(err);

    AppError::localized(
        key,
        format!("S3 {op_zh}失败（{zh_reason}）"),
        format!("S3 {op_en} failed ({en_reason})"),
    )
}

fn s3_stalled_error(key: &'static str, op_zh: &str, op_en: &str) -> AppError {
    let secs = TRANSFER_IDLE_TIMEOUT.as_secs();
    AppError::localized(
        key,
        format!("S3 {op_zh}失败（{secs} 秒未收到数据）"),
        format!("S3 {op_en} failed (no data received for {secs}s)"),
    )
}

fn s3_status_error(op: &str, status: StatusCode, url: &str) -> AppError {
    let safe_url = redact_url(url);
    let mut zh = format!("S3 {op} 失败: {status} ({safe_url})");
    let mut en = format!("S3 {op} failed: {status} ({safe_url})");

    if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
        zh.push_str("。请检查 Access Key ID 和 Secret Access Key。");
        en.push_str(". Please verify your Access Key ID and Secret Access Key.");
    } else if status == StatusCode::NOT_FOUND && op == "HEAD bucket" {
        zh.push_str("。请检查存储桶名称和区域是否正确。");
        en.push_str(". Please check the bucket name and region.");
    }

    AppError::localized("s3.http.status", zh, en)
}

fn response_too_large_error(url: &str, max_bytes: usize) -> AppError {
    let max_mb = max_bytes / 1024 / 1024;
    AppError::localized(
        "s3.response_too_large",
        format!("S3 响应体超过上限（{} MB）: {}", max_mb, redact_url(url)),
        format!(
            "S3 response body exceeds limit ({} MB): {}",
            max_mb,
            redact_url(url)
        ),
    )
}

fn ensure_content_length_within_limit(
    headers: &reqwest::header::HeaderMap,
    max_bytes: usize,
    url: &str,
) -> Result<(), AppError> {
    let Some(cl) = headers.get(reqwest::header::CONTENT_LENGTH) else {
        return Ok(());
    };
    let Ok(raw) = cl.to_str() else {
        return Ok(());
    };
    let Ok(value) = raw.parse::<u64>() else {
        return Ok(());
    };
    if value > max_bytes as u64 {
        return Err(response_too_large_error(url, max_bytes));
    }
    Ok(())
}

// ─── Transport functions ─────────────────────────────────────

/// Test S3 connectivity by sending HEAD to the bucket root.
pub(crate) async fn test_connection(creds: &S3Credentials) -> Result<(), AppError> {
    let url_str = build_bucket_url(creds);
    let url = Url::parse(&url_str).map_err(|e| {
        AppError::localized(
            "s3.url.invalid",
            format!("S3 URL 无效: {e}"),
            format!("Invalid S3 URL: {e}"),
        )
    })?;

    let client = http_client::no_redirect_for_url(&url_str).map_err(|e| {
        AppError::localized(
            "s3.client_init_failed",
            format!("创建 S3 HTTP 客户端失败: {e}"),
            format!("Failed to initialize S3 HTTP client: {e}"),
        )
    })?;
    let body_hash = sha256_hex(b"");
    let mut headers = reqwest::header::HeaderMap::new();
    sign_request(
        "HEAD",
        &url,
        &mut headers,
        &body_hash,
        creds,
        chrono::Utc::now(),
    )?;

    let resp = client
        .head(url.as_str())
        .headers(headers)
        .timeout(Duration::from_secs(DEFAULT_TIMEOUT_SECS))
        .send()
        .await
        .map_err(|e| s3_transport_error("s3.connection_failed", "连接", "connection", e))?;

    if resp.status().is_success() {
        return Ok(());
    }
    Err(s3_status_error("HEAD bucket", resp.status(), &url_str))
}

/// Upload bytes to an S3 object.
pub(crate) async fn put_object(
    creds: &S3Credentials,
    key: &str,
    bytes: Vec<u8>,
    content_type: &str,
) -> Result<(), AppError> {
    let url_str = build_object_url(creds, key);
    let url = Url::parse(&url_str).map_err(|e| {
        AppError::localized(
            "s3.url.invalid",
            format!("S3 URL 无效: {e}"),
            format!("Invalid S3 URL: {e}"),
        )
    })?;

    let client = http_client::no_redirect_for_url(&url_str).map_err(|e| {
        AppError::localized(
            "s3.client_init_failed",
            format!("创建 S3 HTTP 客户端失败: {e}"),
            format!("Failed to initialize S3 HTTP client: {e}"),
        )
    })?;
    let body_hash = sha256_hex(&bytes);
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert("content-type", header_value("content-type", content_type)?);
    sign_request(
        "PUT",
        &url,
        &mut headers,
        &body_hash,
        creds,
        chrono::Utc::now(),
    )?;

    let resp = client
        .put(url.as_str())
        .headers(headers)
        .timeout(transfer_timeout(bytes.len() as u64))
        .body(bytes)
        .send()
        .await
        .map_err(|e| s3_transport_error("s3.put_failed", "PUT 请求", "PUT request", e))?;

    if resp.status().is_success() {
        return Ok(());
    }
    Err(s3_status_error("PUT", resp.status(), &url_str))
}

/// Download an S3 object. Returns `None` if the object does not exist (404).
///
/// On success returns `(body_bytes, optional_etag)`.
pub(crate) async fn get_object(
    creds: &S3Credentials,
    key: &str,
    max_bytes: usize,
) -> Result<Option<(Vec<u8>, Option<String>)>, AppError> {
    let url_str = build_object_url(creds, key);
    let url = Url::parse(&url_str).map_err(|e| {
        AppError::localized(
            "s3.url.invalid",
            format!("S3 URL 无效: {e}"),
            format!("Invalid S3 URL: {e}"),
        )
    })?;

    let client = http_client::no_redirect_for_url(&url_str).map_err(|e| {
        AppError::localized(
            "s3.client_init_failed",
            format!("创建 S3 HTTP 客户端失败: {e}"),
            format!("Failed to initialize S3 HTTP client: {e}"),
        )
    })?;
    let body_hash = sha256_hex(b"");
    let mut headers = reqwest::header::HeaderMap::new();
    sign_request(
        "GET",
        &url,
        &mut headers,
        &body_hash,
        creds,
        chrono::Utc::now(),
    )?;

    let request = client
        .get(url.as_str())
        .headers(headers)
        .timeout(transfer_timeout(max_bytes as u64));
    let resp = tokio::time::timeout(TRANSFER_IDLE_TIMEOUT, request.send())
        .await
        .map_err(|_| s3_stalled_error("s3.get_failed", "GET 请求", "GET request"))?
        .map_err(|e| s3_transport_error("s3.get_failed", "GET 请求", "GET request", e))?;

    if resp.status() == StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !resp.status().is_success() {
        return Err(s3_status_error("GET", resp.status(), &url_str));
    }
    ensure_content_length_within_limit(resp.headers(), max_bytes, &url_str)?;

    let etag = resp
        .headers()
        .get("etag")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let mut bytes = Vec::new();
    let mut stream = resp.bytes_stream();
    // Slow transfers may run long; only a stretch without any data fails them.
    while let Some(chunk) = tokio::time::timeout(TRANSFER_IDLE_TIMEOUT, stream.next())
        .await
        .map_err(|_| s3_stalled_error("s3.response_read_failed", "读取响应", "response read"))?
    {
        let chunk = chunk.map_err(|e| {
            AppError::localized(
                "s3.response_read_failed",
                format!("读取 S3 响应失败: {e}"),
                format!("Failed to read S3 response: {e}"),
            )
        })?;
        if bytes.len().saturating_add(chunk.len()) > max_bytes {
            return Err(response_too_large_error(&url_str, max_bytes));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(Some((bytes, etag)))
}

/// Retrieve the ETag of an S3 object via HEAD. Returns `None` on 404.
pub(crate) async fn head_object(
    creds: &S3Credentials,
    key: &str,
) -> Result<Option<String>, AppError> {
    let url_str = build_object_url(creds, key);
    let url = Url::parse(&url_str).map_err(|e| {
        AppError::localized(
            "s3.url.invalid",
            format!("S3 URL 无效: {e}"),
            format!("Invalid S3 URL: {e}"),
        )
    })?;

    let client = http_client::no_redirect_for_url(&url_str).map_err(|e| {
        AppError::localized(
            "s3.client_init_failed",
            format!("创建 S3 HTTP 客户端失败: {e}"),
            format!("Failed to initialize S3 HTTP client: {e}"),
        )
    })?;
    let body_hash = sha256_hex(b"");
    let mut headers = reqwest::header::HeaderMap::new();
    sign_request(
        "HEAD",
        &url,
        &mut headers,
        &body_hash,
        creds,
        chrono::Utc::now(),
    )?;

    let resp = client
        .head(url.as_str())
        .headers(headers)
        .timeout(Duration::from_secs(DEFAULT_TIMEOUT_SECS))
        .send()
        .await
        .map_err(|e| s3_transport_error("s3.head_failed", "HEAD 请求", "HEAD request", e))?;

    if resp.status() == StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !resp.status().is_success() {
        return Err(s3_status_error("HEAD", resp.status(), &url_str));
    }
    Ok(resp
        .headers()
        .get("etag")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string()))
}

/// List objects under `prefix` via S3 `ListObjectsV2` (bounded pagination).
/// Returns `Ok(Vec::new())` on 404.
pub(crate) async fn list_objects(
    creds: &S3Credentials,
    prefix: &str,
) -> Result<Vec<S3ListedObject>, AppError> {
    let bucket_url = build_bucket_url(creds);
    let client = http_client::no_redirect_for_url(&bucket_url).map_err(|e| {
        AppError::localized(
            "s3.client_init_failed",
            format!("创建 S3 HTTP 客户端失败: {e}"),
            format!("Failed to initialize S3 HTTP client: {e}"),
        )
    })?;

    let mut all_objects = Vec::new();
    let mut continuation_token: Option<String> = None;

    for _page in 0..MAX_LIST_PAGES {
        let mut query_parts: Vec<(&str, String)> = vec![
            ("list-type", "2".to_string()),
            ("prefix", prefix.to_string()),
        ];
        if let Some(ref token) = continuation_token {
            query_parts.push(("continuation-token", token.clone()));
        }
        query_parts.sort_by(|a, b| a.0.cmp(b.0));
        let query_str = query_parts
            .iter()
            .map(|(k, v)| format!("{}={}", uri_encode(k, true), uri_encode(v, true)))
            .collect::<Vec<_>>()
            .join("&");

        let url_str = format!("{bucket_url}?{query_str}");
        let url = Url::parse(&url_str).map_err(|e| {
            AppError::localized(
                "s3.url.invalid",
                format!("S3 URL 无效: {e}"),
                format!("Invalid S3 URL: {e}"),
            )
        })?;

        let body_hash = sha256_hex(b"");
        let mut headers = reqwest::header::HeaderMap::new();
        sign_request(
            "GET",
            &url,
            &mut headers,
            &body_hash,
            creds,
            chrono::Utc::now(),
        )?;

        let resp = client
            .get(url.as_str())
            .headers(headers)
            .timeout(Duration::from_secs(DEFAULT_TIMEOUT_SECS))
            .send()
            .await
            .map_err(|e| {
                s3_transport_error(
                    "s3.list_failed",
                    "ListObjectsV2 请求",
                    "ListObjectsV2 request",
                    e,
                )
            })?;

        if resp.status() == StatusCode::NOT_FOUND {
            return Ok(Vec::new());
        }
        if !resp.status().is_success() {
            return Err(s3_status_error("ListObjectsV2", resp.status(), &url_str));
        }
        ensure_content_length_within_limit(resp.headers(), MAX_LIST_RESPONSE_BYTES, &url_str)?;

        let mut bytes = Vec::new();
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = tokio::time::timeout(TRANSFER_IDLE_TIMEOUT, stream.next())
            .await
            .map_err(|_| s3_stalled_error("s3.response_read_failed", "读取响应", "response read"))?
        {
            let chunk = chunk.map_err(|e| {
                AppError::localized(
                    "s3.response_read_failed",
                    format!("读取 S3 响应失败: {e}"),
                    format!("Failed to read S3 response: {e}"),
                )
            })?;
            if bytes.len().saturating_add(chunk.len()) > MAX_LIST_RESPONSE_BYTES {
                return Err(response_too_large_error(&url_str, MAX_LIST_RESPONSE_BYTES));
            }
            bytes.extend_from_slice(&chunk);
        }

        let xml = String::from_utf8_lossy(&bytes);
        let (page_objects, next_token) = parse_list_objects_v2_xml(&xml);
        all_objects.extend(page_objects);
        match next_token {
            Some(token) if !token.is_empty() => continuation_token = Some(token),
            _ => break,
        }
    }

    Ok(all_objects)
}

/// Delete a single S3 object. Treats 404 as idempotent success.
pub(crate) async fn delete_object(creds: &S3Credentials, key: &str) -> Result<(), AppError> {
    let url_str = build_object_url(creds, key);
    let url = Url::parse(&url_str).map_err(|e| {
        AppError::localized(
            "s3.url.invalid",
            format!("S3 URL 无效: {e}"),
            format!("Invalid S3 URL: {e}"),
        )
    })?;

    let client = http_client::no_redirect_for_url(&url_str).map_err(|e| {
        AppError::localized(
            "s3.client_init_failed",
            format!("创建 S3 HTTP 客户端失败: {e}"),
            format!("Failed to initialize S3 HTTP client: {e}"),
        )
    })?;
    let body_hash = sha256_hex(b"");
    let mut headers = reqwest::header::HeaderMap::new();
    sign_request(
        "DELETE",
        &url,
        &mut headers,
        &body_hash,
        creds,
        chrono::Utc::now(),
    )?;

    let resp = client
        .delete(url.as_str())
        .headers(headers)
        .timeout(Duration::from_secs(DEFAULT_TIMEOUT_SECS))
        .send()
        .await
        .map_err(|e| s3_transport_error("s3.delete_failed", "DELETE 请求", "DELETE request", e))?;

    if resp.status().is_success() || resp.status() == StatusCode::NOT_FOUND {
        return Ok(());
    }
    Err(s3_status_error("DELETE", resp.status(), &url_str))
}

/// Delete a set of S3 objects with bounded concurrency; returns any failed `(key, error)` pairs.
pub(crate) async fn delete_objects(
    creds: &S3Credentials,
    keys: &[String],
) -> Vec<(String, AppError)> {
    let results: Vec<(String, Result<(), AppError>)> = futures::stream::iter(keys.iter().cloned())
        .map(|key| async move {
            let res = delete_object(creds, &key).await;
            (key, res)
        })
        .buffer_unordered(DELETE_CONCURRENCY)
        .collect()
        .await;

    results
        .into_iter()
        .filter_map(|(key, res)| res.err().map(|err| (key, err)))
        .collect()
}

fn parse_list_objects_v2_xml(xml: &str) -> (Vec<S3ListedObject>, Option<String>) {
    let mut objects = Vec::new();
    for contents in extract_xml_elements(xml, "Contents") {
        let Some(raw_key) = extract_xml_elements(contents, "Key").into_iter().next() else {
            continue;
        };
        let key = unescape_xml_entities(raw_key.trim());
        if key.is_empty() {
            continue;
        }
        let last_modified = extract_xml_elements(contents, "LastModified")
            .into_iter()
            .next()
            .and_then(|raw| parse_http_or_iso_timestamp(&unescape_xml_entities(raw)));
        objects.push(S3ListedObject { key, last_modified });
    }

    let is_truncated = extract_xml_elements(xml, "IsTruncated")
        .into_iter()
        .next()
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("true"));
    let next_token = if is_truncated {
        extract_xml_elements(xml, "NextContinuationToken")
            .into_iter()
            .next()
            .map(|raw| unescape_xml_entities(raw.trim()))
            .filter(|t| !t.is_empty())
    } else {
        None
    };

    (objects, next_token)
}

// ─── Tests ───────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    // ── URL construction: virtual-hosted vs path-style ──

    #[test]
    fn build_object_url_virtual_hosted_style_aws() {
        let creds = test_creds("", "us-east-1", "mybucket");
        assert_eq!(
            build_object_url(&creds, "path/to/file.json"),
            "https://mybucket.s3.us-east-1.amazonaws.com/path/to/file.json"
        );
    }

    #[test]
    fn build_object_url_virtual_hosted_explicit_aws_endpoint() {
        let creds = test_creds(
            "s3.ap-northeast-1.amazonaws.com",
            "ap-northeast-1",
            "mybucket",
        );
        assert_eq!(
            build_object_url(&creds, "key.txt"),
            "https://mybucket.s3.ap-northeast-1.amazonaws.com/key.txt"
        );
    }

    #[test]
    fn build_object_url_path_style_custom_endpoint() {
        let creds = test_creds("minio.example.com:9000", "us-east-1", "mybucket");
        assert_eq!(
            build_object_url(&creds, "path/to/file.json"),
            "https://minio.example.com:9000/mybucket/path/to/file.json"
        );
    }

    #[test]
    fn build_object_url_strips_leading_slash_from_key() {
        let creds = test_creds("", "us-east-1", "b");
        assert_eq!(
            build_object_url(&creds, "/leading/slash.txt"),
            "https://b.s3.us-east-1.amazonaws.com/leading/slash.txt"
        );
    }

    #[test]
    fn build_bucket_url_aws() {
        let creds = test_creds("", "us-west-2", "testbucket");
        assert_eq!(
            build_bucket_url(&creds),
            "https://testbucket.s3.us-west-2.amazonaws.com/"
        );
    }

    #[test]
    fn build_bucket_url_custom_endpoint() {
        let creds = test_creds("storage.example.com", "us-east-1", "data");
        assert_eq!(
            build_bucket_url(&creds),
            "https://storage.example.com/data/"
        );
    }

    #[test]
    fn build_object_url_endpoint_with_trailing_slash() {
        let creds = test_creds("minio.local:9000/", "us-east-1", "b");
        assert_eq!(
            build_object_url(&creds, "k"),
            "https://minio.local:9000/b/k"
        );
    }

    #[test]
    fn build_object_url_endpoint_with_scheme_prefix() {
        let creds = test_creds("https://minio.local:9000", "us-east-1", "b");
        assert_eq!(
            build_object_url(&creds, "k"),
            "https://minio.local:9000/b/k"
        );
    }

    // ── HTTP scheme preservation (MinIO support) ──

    #[test]
    fn build_object_url_preserves_http_scheme() {
        let creds = test_creds("http://minio:9000", "us-east-1", "mybucket");
        let url = build_object_url(&creds, "path/to/file.json");
        assert!(
            url.starts_with("http://"),
            "expected http:// scheme, got: {url}"
        );
        assert_eq!(url, "http://minio:9000/mybucket/path/to/file.json");
    }

    #[test]
    fn build_object_url_preserves_https_scheme() {
        let creds = test_creds("https://storage.example.com", "us-east-1", "mybucket");
        let url = build_object_url(&creds, "path/to/file.json");
        assert!(
            url.starts_with("https://"),
            "expected https:// scheme, got: {url}"
        );
        assert_eq!(
            url,
            "https://storage.example.com/mybucket/path/to/file.json"
        );
    }

    #[test]
    fn build_object_url_bare_endpoint_defaults_to_https() {
        let creds = test_creds("minio:9000", "us-east-1", "mybucket");
        let url = build_object_url(&creds, "path/to/file.json");
        assert!(
            url.starts_with("https://"),
            "bare endpoint should default to https://, got: {url}"
        );
        assert_eq!(url, "https://minio:9000/mybucket/path/to/file.json");
    }

    #[test]
    fn build_bucket_url_preserves_http_scheme() {
        let creds = test_creds("http://minio:9000", "us-east-1", "data");
        let url = build_bucket_url(&creds);
        assert!(
            url.starts_with("http://"),
            "expected http:// scheme, got: {url}"
        );
        assert_eq!(url, "http://minio:9000/data/");
    }

    // ── Endpoint detection ──

    #[test]
    fn is_aws_endpoint_detection() {
        assert!(is_aws_endpoint(""), "empty string = AWS");
        assert!(is_aws_endpoint("s3.us-east-1.amazonaws.com"));
        assert!(is_aws_endpoint("s3.amazonaws.com"));
        assert!(!is_aws_endpoint("evil-amazonaws.com"));
        assert!(!is_aws_endpoint("amazonaws.com.example.com"));
        assert!(!is_aws_endpoint("minio.example.com/amazonaws.com"));
        assert!(!is_aws_endpoint("minio.example.com"));
        assert!(!is_aws_endpoint("storage.googleapis.com"));
        assert!(!is_aws_endpoint("r2.cloudflarestorage.com"));
    }

    // ── OSS / COS / OBS: virtual-hosted on custom endpoints (#3996) ──

    #[test]
    fn aliyun_oss_uses_virtual_hosted_style() {
        let creds = test_creds("https://oss-cn-chengdu.aliyuncs.com/", "cn-chengdu", "ccs");
        assert_eq!(
            build_object_url(&creds, "cc-switch-sync/db.sql"),
            "https://ccs.oss-cn-chengdu.aliyuncs.com/cc-switch-sync/db.sql"
        );
        assert_eq!(
            build_bucket_url(&creds),
            "https://ccs.oss-cn-chengdu.aliyuncs.com/"
        );

        // OSS also documents an `s3.` prefixed S3-compatible endpoint.
        let creds = test_creds("s3.oss-cn-hangzhou.aliyuncs.com", "cn-hangzhou", "ccs");
        assert_eq!(
            build_bucket_url(&creds),
            "https://ccs.s3.oss-cn-hangzhou.aliyuncs.com/"
        );
    }

    #[test]
    fn tencent_cos_and_huawei_obs_use_virtual_hosted_style() {
        let cos = test_creds(
            "https://cos.ap-beijing.myqcloud.com",
            "ap-beijing",
            "ccs-1250000000",
        );
        assert_eq!(
            build_object_url(&cos, "k.json"),
            "https://ccs-1250000000.cos.ap-beijing.myqcloud.com/k.json"
        );

        let obs = test_creds("obs.cn-north-4.myhuaweicloud.com", "cn-north-4", "ccs");
        assert_eq!(
            build_bucket_url(&obs),
            "https://ccs.obs.cn-north-4.myhuaweicloud.com/"
        );
    }

    #[test]
    fn virtual_hosted_endpoint_that_already_names_the_bucket_is_not_prefixed_twice() {
        // The COS console shows the bucket domain; users often paste it as the endpoint.
        let creds = test_creds(
            "https://CCS-1250000000.cos.ap-guangzhou.myqcloud.com",
            "ap-guangzhou",
            "ccs-1250000000",
        );
        assert_eq!(
            build_object_url(&creds, "k.json"),
            "https://CCS-1250000000.cos.ap-guangzhou.myqcloud.com/k.json"
        );
    }

    #[test]
    fn other_custom_endpoints_keep_path_style() {
        for endpoint in [
            "https://abc123.r2.cloudflarestorage.com",
            "http://minio.local:9000",
            "storage.example.com",
            // A look-alike that merely contains the vendor domain is not the vendor.
            "aliyuncs.com.example.com",
        ] {
            let creds = test_creds(endpoint, "auto", "ccs");
            let (scheme, host) = split_scheme_host(endpoint);
            assert_eq!(
                build_bucket_url(&creds),
                format!("{scheme}://{host}/ccs/"),
                "{endpoint} must stay path-style"
            );
        }
    }

    #[test]
    fn virtual_hosted_detection_ignores_port_and_case() {
        assert!(requires_virtual_hosted("OSS-CN-BEIJING.ALIYUNCS.COM"));
        assert!(requires_virtual_hosted("cos.ap-beijing.myqcloud.com:443"));
        assert!(!requires_virtual_hosted("minio.local:9000"));
    }

    // ── URI encoding ──

    #[test]
    fn uri_encode_preserves_unreserved_chars() {
        assert_eq!(
            uri_encode("hello-world_test.txt~v2", true),
            "hello-world_test.txt~v2"
        );
    }

    #[test]
    fn uri_encode_encodes_spaces_and_special_chars() {
        assert_eq!(uri_encode("hello world", true), "hello%20world");
        assert_eq!(uri_encode("a+b=c&d", true), "a%2Bb%3Dc%26d");
    }

    #[test]
    fn uri_encode_slash_handling() {
        assert_eq!(uri_encode("path/to/file", false), "path/to/file");
        assert_eq!(uri_encode("path/to/file", true), "path%2Fto%2Ffile");
    }

    #[test]
    fn build_object_url_and_canonical_uri_encode_special_chars_and_utf8() {
        let creds = test_creds("", "us-east-1", "mybucket");
        let key = "work+personal/v2/db-v6/mac (home)@2026:1#a?b=c/备份 100%/manifest.json";
        let built = build_object_url(&creds, key);
        assert_eq!(
            built,
            "https://mybucket.s3.us-east-1.amazonaws.com/work%2Bpersonal/v2/db-v6/mac%20%28home%29%402026%3A1%23a%3Fb%3Dc/%E5%A4%87%E4%BB%BD%20100%25/manifest.json"
        );

        let parsed = Url::parse(&built).expect("encoded S3 object URL must parse cleanly");
        assert!(
            parsed.query().is_none(),
            "? in object key must not become URL query"
        );
        assert!(
            parsed.fragment().is_none(),
            "# in object key must not become URL fragment"
        );
        assert_eq!(
            canonicalize_uri_path(parsed.path()),
            "/work%2Bpersonal/v2/db-v6/mac%20%28home%29%402026%3A1%23a%3Fb%3Dc/%E5%A4%87%E4%BB%BD%20100%25/manifest.json"
        );

        // Even if a caller passes a Url whose path contains unencoded RFC 3986 sub-delims,
        // canonicalize_uri_path encodes them identically so SigV4 CanonicalURI matches.
        let unencoded = Url::parse(
            "https://mybucket.s3.us-east-1.amazonaws.com/work+personal/mac (home)@2026:1/manifest.json",
        )
        .unwrap();
        assert_eq!(
            canonicalize_uri_path(unencoded.path()),
            "/work%2Bpersonal/mac%20%28home%29%402026%3A1/manifest.json"
        );

        // Verify signing succeeds and produces the exact same signature whether signed from
        // the encoded URL or an equivalent unencoded-subdelim URL.
        let sig_creds = S3Credentials {
            access_key_id: "AKID".to_string(),
            secret_access_key: "SECRET".to_string(),
            region: "us-east-1".to_string(),
            bucket: "mybucket".to_string(),
            endpoint: String::new(),
        };
        let now = chrono::Utc.with_ymd_and_hms(2026, 6, 1, 0, 0, 0).unwrap();
        let body_hash = sha256_hex(b"");
        let encoded_subdelim = Url::parse(&build_object_url(
            &sig_creds,
            "work+personal/mac (home)@2026:1/manifest.json",
        ))
        .unwrap();
        let mut h1 = reqwest::header::HeaderMap::new();
        let mut h2 = reqwest::header::HeaderMap::new();
        sign_request(
            "GET",
            &encoded_subdelim,
            &mut h1,
            &body_hash,
            &sig_creds,
            now,
        )
        .unwrap();
        sign_request("GET", &unencoded, &mut h2, &body_hash, &sig_creds, now).unwrap();
        assert_eq!(h1.get("authorization"), h2.get("authorization"));
    }

    #[test]
    fn parse_list_objects_v2_xml_extracts_keys_timestamps_and_continuation() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <IsTruncated>true</IsTruncated>
  <NextContinuationToken>tok&amp;123</NextContinuationToken>
  <Contents>
    <Key>root/v2/db-v6/a&amp;b/snapshots/s1/db.sql</Key>
    <LastModified>2026-01-15T12:30:45.000Z</LastModified>
  </Contents>
  <Contents>
    <Key>root/v2/db-v6/a&amp;b/snapshots/s2/skills.zip</Key>
    <LastModified>2026-01-16T00:00:00.000Z</LastModified>
  </Contents>
</ListBucketResult>"#;
        let (objects, token) = parse_list_objects_v2_xml(xml);
        assert_eq!(token.as_deref(), Some("tok&123"));
        assert_eq!(
            objects,
            vec![
                S3ListedObject {
                    key: "root/v2/db-v6/a&b/snapshots/s1/db.sql".to_string(),
                    last_modified: Some(1_768_480_245),
                },
                S3ListedObject {
                    key: "root/v2/db-v6/a&b/snapshots/s2/skills.zip".to_string(),
                    last_modified: Some(1_768_521_600),
                },
            ]
        );
    }

    // ── AWS Signature V4 signing ──

    #[test]
    fn sig_v4_signing_against_aws_test_vector() {
        // Based on the AWS documentation example: GET /?lifecycle
        // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
        let creds = S3Credentials {
            access_key_id: "AKIAIOSFODNN7EXAMPLE".to_string(),
            secret_access_key: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY".to_string(),
            region: "us-east-1".to_string(),
            bucket: "examplebucket".to_string(),
            endpoint: String::new(),
        };

        let now = chrono::Utc.with_ymd_and_hms(2013, 5, 24, 0, 0, 0).unwrap();
        let url = Url::parse("https://examplebucket.s3.amazonaws.com/?lifecycle").unwrap();
        let body_hash = sha256_hex(b"");

        let mut headers = reqwest::header::HeaderMap::new();
        sign_request("GET", &url, &mut headers, &body_hash, &creds, now).unwrap();

        let auth = headers.get("authorization").unwrap().to_str().unwrap();

        // Verify credential scope
        assert!(
            auth.starts_with(
                "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request"
            ),
            "unexpected credential scope in: {auth}"
        );
        // Verify signed headers
        assert!(
            auth.contains("SignedHeaders=host;x-amz-content-sha256;x-amz-date"),
            "unexpected signed headers in: {auth}"
        );
        // Verify exact signature from AWS documentation
        assert!(
            auth.contains(
                "Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543"
            ),
            "signature mismatch in: {auth}"
        );
        assert!(
            headers.get(reqwest::header::HOST).is_none(),
            "host must be removed after SigV4 signing to avoid HTTP/2 duplicate :authority + host"
        );
    }

    #[test]
    fn sig_v4_includes_content_type_when_present() {
        let creds = S3Credentials {
            access_key_id: "TESTKEY".to_string(),
            secret_access_key: "TESTSECRET".to_string(),
            region: "us-east-1".to_string(),
            bucket: "b".to_string(),
            endpoint: String::new(),
        };

        let now = chrono::Utc.with_ymd_and_hms(2024, 1, 1, 0, 0, 0).unwrap();
        let url = Url::parse("https://b.s3.us-east-1.amazonaws.com/key.json").unwrap();
        let body_hash = sha256_hex(b"{}");

        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert("content-type", "application/json".parse().unwrap());
        sign_request("PUT", &url, &mut headers, &body_hash, &creds, now).unwrap();

        let auth = headers.get("authorization").unwrap().to_str().unwrap();
        // content-type must appear in the signed headers
        assert!(
            auth.contains("content-type"),
            "content-type should be in signed headers: {auth}"
        );
    }

    #[test]
    fn sign_request_rejects_invalid_header_credentials_without_panic() {
        let creds = S3Credentials {
            access_key_id: "BAD\nKEY".to_string(),
            secret_access_key: "TESTSECRET".to_string(),
            region: "us-east-1".to_string(),
            bucket: "b".to_string(),
            endpoint: String::new(),
        };
        let now = chrono::Utc.with_ymd_and_hms(2024, 1, 1, 0, 0, 0).unwrap();
        let url = Url::parse("https://b.s3.us-east-1.amazonaws.com/key.json").unwrap();
        let mut headers = reqwest::header::HeaderMap::new();
        let err = sign_request("GET", &url, &mut headers, &sha256_hex(b""), &creds, now)
            .expect_err("newline in credential must return Err rather than panic");
        assert!(err.to_string().contains("Invalid") || err.to_string().contains("无效"));
    }

    #[test]
    fn sig_v4_signing_key_derivation() {
        // Verify the signing key derivation chain independently.
        // Using the same AWS example credentials and date.
        let secret = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
        let datestamp = "20130524";
        let region = "us-east-1";

        let k_date = hmac_sha256(format!("AWS4{}", secret).as_bytes(), datestamp.as_bytes());
        let k_region = hmac_sha256(&k_date, region.as_bytes());
        let k_service = hmac_sha256(&k_region, b"s3");
        let k_signing = hmac_sha256(&k_service, b"aws4_request");

        // The signing key should be a 32-byte value (256 bits).
        assert_eq!(k_signing.len(), 32);

        // Verify it is deterministic — computing again yields the same result.
        let k_date2 = hmac_sha256(format!("AWS4{}", secret).as_bytes(), datestamp.as_bytes());
        let k_region2 = hmac_sha256(&k_date2, region.as_bytes());
        let k_service2 = hmac_sha256(&k_region2, b"s3");
        let k_signing2 = hmac_sha256(&k_service2, b"aws4_request");
        assert_eq!(k_signing, k_signing2);
    }

    #[test]
    fn sig_v4_canonical_query_encodes_before_sorting_and_preserves_literal_plus() {
        // 1. Literal `+` in raw query must be RFC 3986 encoded as `%2B` (NOT form-decoded to `%20`),
        //    matching an already-encoded `%2B` query verbatim.
        let raw_plus =
            Url::parse("https://b.s3.us-east-1.amazonaws.com/?prefix=work+personal/a").unwrap();
        let pct_plus =
            Url::parse("https://b.s3.us-east-1.amazonaws.com/?prefix=work%2Bpersonal%2Fa").unwrap();
        assert_eq!(
            canonicalize_query_string(raw_plus.query()),
            "prefix=work%2Bpersonal%2Fa"
        );
        assert_eq!(
            canonicalize_query_string(pct_plus.query()),
            "prefix=work%2Bpersonal%2Fa"
        );

        let creds = S3Credentials {
            access_key_id: "AKID".to_string(),
            secret_access_key: "SECRET".to_string(),
            region: "us-east-1".to_string(),
            bucket: "b".to_string(),
            endpoint: String::new(),
        };
        let now = chrono::Utc.with_ymd_and_hms(2026, 6, 1, 0, 0, 0).unwrap();
        let body_hash = sha256_hex(b"");
        let mut h_raw = reqwest::header::HeaderMap::new();
        let mut h_pct = reqwest::header::HeaderMap::new();
        sign_request("GET", &raw_plus, &mut h_raw, &body_hash, &creds, now).unwrap();
        sign_request("GET", &pct_plus, &mut h_pct, &body_hash, &creds, now).unwrap();
        assert_eq!(
            h_raw.get("authorization"),
            h_pct.get("authorization"),
            "literal `+` and `%2B` in query must yield identical SigV4 signature"
        );

        // 2. SigV4 Step 3 sorts AFTER RFC 3986 encoding:
        //    '.' (0x2E) > '%' (0x25 from "%2F"), so `a%2F=2` MUST sort before `a.=1`
        //    (sorting before encoding would invert the order because '.' 0x2E < '/' 0x2F).
        let url_order = Url::parse("https://b.s3.us-east-1.amazonaws.com/?a.=1&a/=2").unwrap();
        assert_eq!(
            canonicalize_query_string(url_order.query()),
            "a%2F=2&a.=1",
            "encoded keys must be sorted AFTER RFC 3986 percent-encoding"
        );

        // Same rule applies to duplicate parameter names sorted by encoded value.
        let dup_order = Url::parse("https://b.s3.us-east-1.amazonaws.com/?k=a.&k=a/").unwrap();
        assert_eq!(canonicalize_query_string(dup_order.query()), "k=a%2F&k=a.");

        // Independently verify sign_request's Authorization matches the encoded-before-sort vector.
        let mut h_order = reqwest::header::HeaderMap::new();
        sign_request("GET", &url_order, &mut h_order, &body_hash, &creds, now).unwrap();
        let expected_canonical_req = format!(
            "GET\n/\na%2F=2&a.=1\nhost:b.s3.us-east-1.amazonaws.com\nx-amz-content-sha256:{body_hash}\nx-amz-date:20260601T000000Z\n\nhost;x-amz-content-sha256;x-amz-date\n{body_hash}"
        );
        let expected_sts = format!(
            "AWS4-HMAC-SHA256\n20260601T000000Z\n20260601/us-east-1/s3/aws4_request\n{}",
            sha256_hex(expected_canonical_req.as_bytes())
        );
        let k_date = hmac_sha256(b"AWS4SECRET", b"20260601");
        let k_region = hmac_sha256(&k_date, b"us-east-1");
        let k_service = hmac_sha256(&k_region, b"s3");
        let k_signing = hmac_sha256(&k_service, b"aws4_request");
        let expected_sig: String = hmac_sha256(&k_signing, expected_sts.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let actual_auth = h_order.get("authorization").unwrap().to_str().unwrap();
        assert!(
            actual_auth.ends_with(&format!("Signature={expected_sig}")),
            "expected SigV4 signature {expected_sig}, got {actual_auth}"
        );
    }

    // ── Redact URL ──

    #[test]
    fn redact_url_strips_query_params() {
        let r = redact_url(
            "https://mybucket.s3.us-east-1.amazonaws.com/file.txt?X-Amz-Credential=AKID&X-Amz-Signature=abc",
        );
        assert!(!r.contains("AKID"));
        assert!(!r.contains("abc"));
        assert!(r.contains("mybucket.s3.us-east-1.amazonaws.com"));
        assert!(r.contains("/file.txt"));
    }

    #[test]
    fn redact_url_preserves_path() {
        let r = redact_url("https://minio.local:9000/bucket/path/to/file.json");
        assert_eq!(r, "https://minio.local:9000/bucket/path/to/file.json");
    }

    // ── Content-length check ──

    #[test]
    fn ensure_content_length_within_limit_rejects_oversized() {
        use reqwest::header::{HeaderMap, HeaderValue, CONTENT_LENGTH};
        let mut h = HeaderMap::new();
        h.insert(CONTENT_LENGTH, HeaderValue::from_static("2048"));
        assert!(ensure_content_length_within_limit(&h, 1024, "https://example.com").is_err());
    }

    #[test]
    fn ensure_content_length_within_limit_accepts_within_bounds() {
        use reqwest::header::{HeaderMap, HeaderValue, CONTENT_LENGTH};
        let mut h = HeaderMap::new();
        h.insert(CONTENT_LENGTH, HeaderValue::from_static("512"));
        assert!(ensure_content_length_within_limit(&h, 1024, "https://example.com").is_ok());

        let empty = HeaderMap::new();
        assert!(ensure_content_length_within_limit(&empty, 1024, "https://example.com").is_ok());
    }

    // ── Helper ──

    fn test_creds(endpoint: &str, region: &str, bucket: &str) -> S3Credentials {
        S3Credentials {
            access_key_id: String::new(),
            secret_access_key: String::new(),
            region: region.to_string(),
            bucket: bucket.to_string(),
            endpoint: endpoint.to_string(),
        }
    }
}

// ─── Live integration tests (run with --ignored) ─────────────

#[cfg(test)]
mod integration_tests {
    use super::*;

    fn test_creds() -> S3Credentials {
        S3Credentials {
            access_key_id: std::env::var("S3_TEST_AK").expect("S3_TEST_AK env required"),
            secret_access_key: std::env::var("S3_TEST_SK").expect("S3_TEST_SK env required"),
            region: std::env::var("S3_TEST_REGION").unwrap_or_else(|_| "us-east-1".to_string()),
            bucket: std::env::var("S3_TEST_BUCKET").expect("S3_TEST_BUCKET env required"),
            endpoint: std::env::var("S3_TEST_ENDPOINT").unwrap_or_default(),
        }
    }

    #[tokio::test]
    #[ignore]
    async fn live_s3_connection() {
        crate::proxy::http_client::init(None).ok();
        let creds = test_creds();
        let result = test_connection(&creds).await;
        assert!(result.is_ok(), "Connection failed: {:?}", result.err());
        println!("PASS: test_connection OK");
    }

    #[tokio::test]
    #[ignore]
    async fn live_s3_put_get_head_roundtrip() {
        crate::proxy::http_client::init(None).ok();
        let creds = test_creds();
        let key = "cc-switch-sync/v2/default/_integration_test.json";
        let data = br#"{"test":true,"ts":12345}"#;

        // PUT
        let r = put_object(&creds, key, data.to_vec(), "application/json").await;
        assert!(r.is_ok(), "PUT failed: {:?}", r.err());
        println!("PASS: put_object {} bytes", data.len());

        // GET
        let r = get_object(&creds, key, 1 << 20).await;
        assert!(r.is_ok(), "GET failed: {:?}", r.err());
        let (body, etag) = r.unwrap().expect("should exist");
        assert_eq!(body, data);
        println!("PASS: get_object {} bytes, etag={:?}", body.len(), etag);

        // HEAD
        let r = head_object(&creds, key).await;
        assert!(r.is_ok(), "HEAD failed: {:?}", r.err());
        assert!(r.unwrap().is_some());
        println!("PASS: head_object OK");

        // 404
        let r = get_object(&creds, "cc-switch-sync/_no_such_key", 1024).await;
        assert!(r.is_ok());
        assert!(r.unwrap().is_none());
        println!("PASS: get_object(404) returned None");

        println!("ALL LIVE S3 TESTS PASSED");
    }
}
