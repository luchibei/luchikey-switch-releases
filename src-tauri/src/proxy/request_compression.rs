//! Large-payload gzip request compression for LuchiKey upstream endpoints.

use flate2::{write::GzEncoder, Compression};
use std::io::Write;
use std::sync::Arc;
use tokio::sync::Semaphore;

use crate::proxy::ProxyError;

const MIN_COMPRESS_BYTES: usize = 16 * 1024;
const ASYNC_COMPRESS_THRESHOLD_BYTES: usize = 1024 * 1024;
const MAX_COMPRESS_INPUT_BYTES: usize = 32 * 1024 * 1024;
const MAX_CONCURRENT_ASYNC_COMPRESSIONS: usize = 8;
static COMPRESS_SEMAPHORE: Semaphore = Semaphore::const_new(MAX_CONCURRENT_ASYNC_COMPRESSIONS);
const DISABLE_GZIP_ENV: &str = "LUCHIKEY_DISABLE_REQUEST_GZIP";
const ALLOWED_HOSTS: [&str; 6] = [
    "sub2api.luchi.cc",
    "api.luchi.cc",
    "sub2api.luchikey.com",
    "api.luchikey.com",
    "sub2api.luchikey.cn",
    "api.luchikey.cn",
];
const GENERATION_PATHS: [&str; 10] = [
    "/v1/responses",
    "/v1/responses/compact",
    "/v1/chat/completions",
    "/v1/messages",
    "/responses",
    "/responses/compact",
    "/chat/completions",
    "/messages",
    "/openai/v1/responses",
    "/openai/v1/chat/completions",
];

fn is_generation_path(uri: &http::Uri) -> bool {
    let path = uri.path().trim_end_matches('/').to_ascii_lowercase();
    let stripped = path.strip_prefix("/antigravity").unwrap_or(&path);
    GENERATION_PATHS.contains(&stripped)
        || stripped.ends_with(":generatecontent")
        || stripped.ends_with(":streamgeneratecontent")
}

fn is_gzip_disabled_by_env(val: Option<&str>) -> bool {
    match val.map(str::trim) {
        Some("1") => true,
        Some(v) if v.eq_ignore_ascii_case("true") => true,
        _ => false,
    }
}

fn is_allowed_host(uri: &http::Uri) -> bool {
    let Some(host) = uri.host() else {
        return false;
    };
    let normalized = host.trim().trim_end_matches('.').to_ascii_lowercase();
    ALLOWED_HOSTS.iter().any(|allowed| normalized == *allowed)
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

fn should_attempt_compression(
    uri: &http::Uri,
    method: &http::Method,
    headers: &http::HeaderMap,
    body_len: usize,
    disabled: bool,
) -> bool {
    !(disabled
        || *method != http::Method::POST
        || !(MIN_COMPRESS_BYTES..=MAX_COMPRESS_INPUT_BYTES).contains(&body_len)
        || headers.contains_key(http::header::CONTENT_ENCODING)
        || headers.contains_key(http::header::TRANSFER_ENCODING)
        || !is_allowed_host(uri)
        || !is_generation_path(uri)
        || !is_json_content_type(headers))
}

fn gzip_compress_bytes(body: &[u8]) -> Option<Vec<u8>> {
    let mut encoder = GzEncoder::new(Vec::with_capacity(body.len() / 2), Compression::fast());
    encoder.write_all(body).ok()?;
    let compressed = encoder.finish().ok()?;
    (compressed.len() < body.len()).then_some(compressed)
}

fn apply_compressed_body(
    uri: &http::Uri,
    headers: &mut http::HeaderMap,
    body: &mut Vec<u8>,
    orig_len: usize,
    compressed: Vec<u8>,
) -> bool {
    let Ok(len_header) = http::HeaderValue::from_str(&compressed.len().to_string()) else {
        return false;
    };
    let comp_len = compressed.len();
    headers.insert(
        http::header::CONTENT_ENCODING,
        http::HeaderValue::from_static("gzip"),
    );
    headers.insert(http::header::CONTENT_LENGTH, len_header);
    *body = compressed;
    log::debug!(
        "[RequestCompression] gzipped {} -> {} bytes ({:.1}%) for {}",
        orig_len,
        comp_len,
        (comp_len as f64 * 100.0) / (orig_len as f64),
        uri.path()
    );
    true
}

/// Conditionally gzip-compresses large JSON POST request bodies targeting
/// `sub2api.luchikey.com`, `api.luchikey.com`, `sub2api.luchikey.cn`, or
/// `api.luchikey.cn` generation endpoints.
///
/// Payloads `>= 1 MiB` (and `<= 32 MiB`) are compressed on Tokio's blocking
/// pool under a concurrency semaphore to avoid stalling async worker threads;
/// smaller payloads compress inline.
pub(crate) async fn maybe_compress_request_body_async(
    uri: &http::Uri,
    method: &http::Method,
    headers: &mut http::HeaderMap,
    body: &mut Vec<u8>,
) -> Result<bool, ProxyError> {
    let disabled = std::env::var(DISABLE_GZIP_ENV).ok();
    maybe_compress_request_body_async_with_disabled(
        uri,
        method,
        headers,
        body,
        is_gzip_disabled_by_env(disabled.as_deref()),
    )
    .await
}

fn restore_body_from_arc(body: &mut Vec<u8>, orig_arc: Arc<Vec<u8>>) {
    *body = match Arc::try_unwrap(orig_arc) {
        Ok(orig) => orig,
        Err(shared) => (*shared).clone(),
    };
}

async fn maybe_compress_request_body_async_with_disabled(
    uri: &http::Uri,
    method: &http::Method,
    headers: &mut http::HeaderMap,
    body: &mut Vec<u8>,
    disabled: bool,
) -> Result<bool, ProxyError> {
    maybe_compress_request_body_async_with_runner(uri, method, headers, body, disabled, |raw| {
        tokio::task::spawn_blocking(move || {
            let compressed = gzip_compress_bytes(&raw);
            drop(raw);
            compressed
        })
    })
    .await
}

async fn maybe_compress_request_body_async_with_runner<F>(
    uri: &http::Uri,
    method: &http::Method,
    headers: &mut http::HeaderMap,
    body: &mut Vec<u8>,
    disabled: bool,
    spawn_compress: F,
) -> Result<bool, ProxyError>
where
    F: FnOnce(Arc<Vec<u8>>) -> tokio::task::JoinHandle<Option<Vec<u8>>>,
{
    if !should_attempt_compression(uri, method, headers, body.len(), disabled) {
        return Ok(false);
    }

    if body.len() < ASYNC_COMPRESS_THRESHOLD_BYTES {
        let Some(compressed) = gzip_compress_bytes(body) else {
            return Ok(false);
        };
        let orig_len = body.len();
        return Ok(apply_compressed_body(
            uri, headers, body, orig_len, compressed,
        ));
    }

    let _permit = COMPRESS_SEMAPHORE.acquire().await.map_err(|e| {
        ProxyError::ForwardFailed(format!("Request compression semaphore closed: {e}"))
    })?;

    let orig_len = body.len();
    let orig_arc = Arc::new(std::mem::take(body));
    let raw_for_task = Arc::clone(&orig_arc);
    match spawn_compress(raw_for_task).await {
        Ok(Some(compressed)) => {
            if apply_compressed_body(uri, headers, body, orig_len, compressed) {
                drop(orig_arc);
                Ok(true)
            } else {
                restore_body_from_arc(body, orig_arc);
                Ok(false)
            }
        }
        Ok(None) => {
            restore_body_from_arc(body, orig_arc);
            Ok(false)
        }
        Err(e) => {
            restore_body_from_arc(body, orig_arc);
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
    if !should_attempt_compression(uri, method, headers, body.len(), disabled) {
        return false;
    }
    let Some(compressed) = gzip_compress_bytes(body) else {
        return false;
    };
    let orig_len = body.len();
    apply_compressed_body(uri, headers, body, orig_len, compressed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::read::GzDecoder;
    use std::io::Read;

    fn large_json_payload(len_hint: usize) -> Vec<u8> {
        let chunk = r#"{"role":"user","content":"repetitive context window text for compression benchmark "},"#;
        let mut s = String::from(r#"{"model":"gpt-5.4","input":["#);
        while s.len() + chunk.len() < len_hint {
            s.push_str(chunk);
        }
        s.push_str(r#"{"role":"user","content":"done"}]}"#);
        s.into_bytes()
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
    fn compresses_large_luchikey_generation_post_and_roundtrips() {
        let uri: http::Uri = "https://SUB2API.LuchiKey.com/v1/responses".parse().unwrap();
        let orig = large_json_payload(24 * 1024);
        let mut headers = json_headers(orig.len());
        let mut body = orig.clone();

        assert!(maybe_compress_request_body_with_disabled(
            &uri,
            &http::Method::POST,
            &mut headers,
            &mut body,
            false
        ));
        assert_eq!(headers.get(http::header::CONTENT_ENCODING).unwrap(), "gzip");
        assert_eq!(
            headers
                .get(http::header::CONTENT_LENGTH)
                .unwrap()
                .to_str()
                .unwrap(),
            body.len().to_string()
        );
        assert!(body.len() < orig.len());

        let mut decoded = Vec::new();
        GzDecoder::new(&body[..]).read_to_end(&mut decoded).unwrap();
        assert_eq!(decoded, orig);
    }

    #[test]
    fn skips_small_body_non_allowlisted_host_existing_encoding_and_disabled_flag() {
        let orig = large_json_payload(24 * 1024);

        // < 16 KiB skipped
        let small = vec![b'a'; 16 * 1024 - 1];
        let mut h_small = json_headers(small.len());
        let mut b_small = small.clone();
        let uri_ok: http::Uri = "https://api.luchikey.com/v1/chat/completions"
            .parse()
            .unwrap();
        assert!(!maybe_compress_request_body_with_disabled(
            &uri_ok,
            &http::Method::POST,
            &mut h_small,
            &mut b_small,
            false
        ));
        assert!(h_small.get(http::header::CONTENT_ENCODING).is_none());

        // Non-allowlisted host skipped
        let uri_other: http::Uri = "https://api.openai.com/v1/responses".parse().unwrap();
        let mut h_other = json_headers(orig.len());
        let mut b_other = orig.clone();
        assert!(!maybe_compress_request_body_with_disabled(
            &uri_other,
            &http::Method::POST,
            &mut h_other,
            &mut b_other,
            false
        ));
        assert_eq!(b_other, orig);

        // Already Content-Encoding present skipped
        let mut h_enc = json_headers(orig.len());
        h_enc.insert(
            http::header::CONTENT_ENCODING,
            http::HeaderValue::from_static("zstd"),
        );
        let mut b_enc = orig.clone();
        assert!(!maybe_compress_request_body_with_disabled(
            &uri_ok,
            &http::Method::POST,
            &mut h_enc,
            &mut b_enc,
            false
        ));
        assert_eq!(headers_ce(&h_enc), Some("zstd"));

        // Non-generation path skipped
        let uri_models: http::Uri = "https://sub2api.luchikey.com/v1/models".parse().unwrap();
        let mut h_models = json_headers(orig.len());
        let mut b_models = orig.clone();
        assert!(!maybe_compress_request_body_with_disabled(
            &uri_models,
            &http::Method::POST,
            &mut h_models,
            &mut b_models,
            false
        ));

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
    fn compresses_antigravity_prefixed_luchikey_generation_post() {
        let orig = large_json_payload(24 * 1024);
        for path in [
            "https://sub2api.luchikey.com/antigravity/v1/messages",
            "https://sub2api.luchikey.com/antigravity/v1/chat/completions",
            "https://sub2api.luchikey.com/antigravity/v1/responses/compact",
            "https://sub2api.luchikey.com/v1/responses/compact",
            "https://api.luchikey.com/responses/compact",
            "https://sub2api.luchikey.com/openai/v1/responses",
            "https://sub2api.luchikey.com/openai/v1/chat/completions",
            "https://sub2api.luchikey.com/v1beta/models/gemini-2.5-pro:generateContent",
            "https://sub2api.luchikey.com/gemini/v1beta/models/gemini-2.5-flash:streamGenerateContent",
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
            assert_eq!(headers_ce(&headers), Some("gzip"));
            assert!(body.len() < orig.len());
        }

        // Non-generation Gemini endpoint (:countTokens) must remain uncompressed.
        let uri_ct: http::Uri =
            "https://sub2api.luchikey.com/v1beta/models/gemini-2.5-pro:countTokens"
                .parse()
                .unwrap();
        let mut h_ct = json_headers(orig.len());
        let mut b_ct = orig.clone();
        assert!(!maybe_compress_request_body_with_disabled(
            &uri_ct,
            &http::Method::POST,
            &mut h_ct,
            &mut b_ct,
            false
        ));
    }

    #[tokio::test]
    async fn compresses_large_1mib_body_via_spawn_blocking_and_cn_host() {
        let uri: http::Uri = "https://sub2api.luchikey.cn/v1/responses".parse().unwrap();
        let orig = large_json_payload(ASYNC_COMPRESS_THRESHOLD_BYTES + 64 * 1024);
        assert!(orig.len() >= ASYNC_COMPRESS_THRESHOLD_BYTES);
        let mut headers = json_headers(orig.len());
        let mut body = orig.clone();

        assert!(maybe_compress_request_body_async_with_disabled(
            &uri,
            &http::Method::POST,
            &mut headers,
            &mut body,
            false
        )
        .await
        .unwrap());
        assert_eq!(headers_ce(&headers), Some("gzip"));
        assert!(body.len() < orig.len());

        let mut decoded = Vec::new();
        GzDecoder::new(&body[..]).read_to_end(&mut decoded).unwrap();
        assert_eq!(decoded, orig);
    }

    #[tokio::test]
    async fn spawn_blocking_failure_preserves_body_and_returns_error() {
        let uri: http::Uri = "https://sub2api.luchikey.cn/v1/responses".parse().unwrap();
        let orig = large_json_payload(ASYNC_COMPRESS_THRESHOLD_BYTES + 1024);
        let mut headers = json_headers(orig.len());
        let mut body = orig.clone();

        let result = maybe_compress_request_body_async_with_runner(
            &uri,
            &http::Method::POST,
            &mut headers,
            &mut body,
            false,
            |_raw| tokio::task::spawn_blocking(|| -> Option<Vec<u8>> { panic!("boom") }),
        )
        .await;

        assert!(matches!(result, Err(ProxyError::ForwardFailed(_))));
        assert_eq!(body, orig);
        assert_eq!(headers_ce(&headers), None);
    }

    #[test]
    fn skips_payloads_above_32mib_cap() {
        let uri: http::Uri = "https://sub2api.luchikey.com/v1/responses".parse().unwrap();
        let headers = json_headers(MAX_COMPRESS_INPUT_BYTES + 1);
        assert!(!should_attempt_compression(
            &uri,
            &http::Method::POST,
            &headers,
            MAX_COMPRESS_INPUT_BYTES + 1,
            false
        ));
        assert!(should_attempt_compression(
            &uri,
            &http::Method::POST,
            &headers,
            MAX_COMPRESS_INPUT_BYTES,
            false
        ));
    }

    fn headers_ce(h: &http::HeaderMap) -> Option<&str> {
        h.get(http::header::CONTENT_ENCODING)
            .and_then(|v| v.to_str().ok())
    }
}
