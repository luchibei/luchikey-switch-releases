//! Deep link utility functions
//!
//! Common helpers for URL validation, Base64 decoding, etc.

use crate::error::AppError;
use base64::prelude::*;
use url::Url;

/// Validate that a string is a valid HTTP(S) URL
pub fn validate_url(url_str: &str, field_name: &str) -> Result<(), AppError> {
    if url_str.chars().any(char::is_control) {
        return Err(AppError::InvalidInput(format!(
            "Invalid URL for '{field_name}': control characters are not allowed"
        )));
    }
    let url = Url::parse(url_str)
        .map_err(|e| AppError::InvalidInput(format!("Invalid URL for '{field_name}': {e}")))?;

    let scheme = url.scheme();
    if scheme != "http" && scheme != "https" {
        return Err(AppError::InvalidInput(format!(
            "Invalid URL scheme for '{field_name}': must be http or https, got '{scheme}'"
        )));
    }

    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::InvalidInput(format!(
            "Invalid URL for '{field_name}': embedded credentials are not allowed"
        )));
    }

    Ok(())
}

/// Validate a comma-separated list of endpoint URLs.
/// Rejects control characters anywhere in the raw string before trimming so leading/trailing
/// `\r`/`\n`/`\t` cannot sneak past `str::trim()`.
pub fn validate_endpoints(raw: &str) -> Result<(), AppError> {
    if raw.chars().any(char::is_control) {
        return Err(AppError::InvalidInput(
            "Invalid URL for 'endpoint': control characters are not allowed".to_string(),
        ));
    }
    for (i, url) in raw.split(',').enumerate() {
        let trimmed = url.trim();
        if !trimmed.is_empty() {
            validate_url(trimmed, &format!("endpoint[{i}]"))?;
        }
    }
    Ok(())
}

/// Validate provider `endpoint` (comma-separated) and `homepage` URLs if present and non-empty.
pub fn validate_provider_urls(
    endpoint: Option<&str>,
    homepage: Option<&str>,
) -> Result<(), AppError> {
    if let Some(hp) = homepage {
        if !hp.is_empty() {
            validate_url(hp, "homepage")?;
        }
    }
    if let Some(ep) = endpoint {
        validate_endpoints(ep)?;
    }
    Ok(())
}

/// Decode a Base64 parameter from deep link URL
///
/// This function handles common issues with Base64 in URLs:
/// - `+` being decoded as space
/// - Missing padding `=`
/// - Both standard and URL-safe Base64 variants
const MAX_BASE64_PARAM_BYTES: usize = 256 * 1024;

pub fn decode_base64_param(field: &str, raw: &str) -> Result<Vec<u8>, AppError> {
    if raw.len() > MAX_BASE64_PARAM_BYTES {
        return Err(AppError::InvalidInput(format!(
            "{field} 参数过大（超过 {MAX_BASE64_PARAM_BYTES} 字节上限）"
        )));
    }
    let mut candidates: Vec<String> = Vec::new();
    // Keep spaces (to restore `+`), but remove newlines
    let trimmed = raw.trim_matches(|c| c == '\r' || c == '\n');

    // First try restoring spaces to "+"
    if trimmed.contains(' ') {
        let replaced = trimmed.replace(' ', "+");
        if !replaced.is_empty() && !candidates.contains(&replaced) {
            candidates.push(replaced);
        }
    }

    // Original value
    if !trimmed.is_empty() && !candidates.contains(&trimmed.to_string()) {
        candidates.push(trimmed.to_string());
    }

    // Add padding variants
    let existing = candidates.clone();
    for candidate in existing {
        let mut padded = candidate.clone();
        let remainder = padded.len() % 4;
        if remainder != 0 {
            padded.extend(std::iter::repeat_n('=', 4 - remainder));
        }
        if !candidates.contains(&padded) {
            candidates.push(padded);
        }
    }

    let mut last_error: Option<String> = None;
    for candidate in candidates {
        for engine in [
            &BASE64_STANDARD,
            &BASE64_STANDARD_NO_PAD,
            &BASE64_URL_SAFE,
            &BASE64_URL_SAFE_NO_PAD,
        ] {
            match engine.decode(&candidate) {
                Ok(bytes) => return Ok(bytes),
                Err(err) => last_error = Some(err.to_string()),
            }
        }
    }

    Err(AppError::InvalidInput(format!(
        "{field} 参数 Base64 解码失败：{}。请确认链接参数已用 Base64 编码并经过 URL 转义（尤其是将 '+' 编码为 %2B，或使用 URL-safe Base64）。",
        last_error.unwrap_or_else(|| "未知错误".to_string())
    )))
}

/// Infer homepage URL from API endpoint
///
/// Examples:
/// - https://api.anthropic.com/v1 → https://anthropic.com
/// - https://api.openai.com/v1 → https://openai.com
/// - https://api-test.company.com/v1 → https://company.com
pub fn infer_homepage_from_endpoint(endpoint: &str) -> Option<String> {
    let url = Url::parse(endpoint).ok()?;
    let host = url.host_str()?;

    // Remove common API prefixes
    let clean_host = host
        .strip_prefix("api.")
        .or_else(|| host.strip_prefix("api-"))
        .unwrap_or(host);

    Some(format!("https://{clean_host}"))
}
