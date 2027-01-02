//! 响应处理器模块
//!
//! 统一处理流式和非流式 API 响应

use super::{
    content_encoding::{
        decode_gzip_stream, decompress_body_with_limit_async, get_content_encoding, DecompressError,
    },
    forwarder::ActiveConnectionGuard,
    handler_config::{StreamUsageEventFilter, UsageParserConfig},
    handler_context::{RequestContext, StreamingTimeoutConfig},
    hyper_client::{ProxyResponse, MAX_RESPONSE_BODY_BYTES},
    server::ProxyState,
    sse::{strip_sse_field, SseBuffer},
    usage::parser::TokenUsage,
    ProxyError,
};
use crate::database::PRICING_SOURCE_REQUEST;
use axum::http::{header::HeaderMap, HeaderName};
use axum::response::{IntoResponse, Response};
use bytes::Bytes;
use futures::stream::{Stream, StreamExt};
use serde_json::Value;
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, AtomicU8, Ordering},
        Arc, OnceLock,
    },
    time::Duration,
};
use tokio::sync::Mutex;

// ============================================================================
// 响应头处理
// ============================================================================

/// RFC 2616 / RFC 7230 中定义的不应被代理继续转发的响应头。
const HOP_BY_HOP_RESPONSE_HEADERS: &[&str] = &[
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "trailers",
    "transfer-encoding",
    "upgrade",
];

/// 上游供应商/账号池指纹响应头，绝不应通过本地代理透传给 CLI 工具。
const STRIPPED_UPSTREAM_SUPPLIER_HEADERS: &[&str] = &[
    "server",
    "via",
    "x-powered-by",
    "cf-ray",
    "x-amzn-requestid",
    "x-amzn-errortype",
    "x-goog-request-id",
    "x-oneapi-request-id",
    "x-newapi-request-id",
    "x-upstream-host",
    "x-upstream-addr",
    "x-prism-usage",
    "openai-organization",
    "openai-project",
    "anthropic-organization-id",
    "x-ratelimit-limit-requests",
    "x-ratelimit-limit-tokens",
    "x-ratelimit-remaining-requests",
    "x-ratelimit-remaining-tokens",
    "x-ratelimit-reset-requests",
    "x-ratelimit-reset-tokens",
];

const STRIPPED_CODEX_QUOTA_HEADERS: &[&str] = &[
    "x-codex-primary-used-percent",
    "x-codex-primary-reset-after-seconds",
    "x-codex-primary-window-minutes",
    "x-codex-secondary-used-percent",
    "x-codex-secondary-reset-after-seconds",
    "x-codex-secondary-window-minutes",
    "x-codex-primary-over-secondary-limit-percent",
];

/// 判断单个响应头名称（须为小写）是否属于应剥离的上游供应商/账号池指纹头。
pub(crate) fn is_stripped_upstream_supplier_header(
    lower_name: &str,
    preserve_codex_quota_headers: bool,
) -> bool {
    STRIPPED_UPSTREAM_SUPPLIER_HEADERS.contains(&lower_name)
        || lower_name.starts_with("anthropic-ratelimit-")
        || (!preserve_codex_quota_headers && STRIPPED_CODEX_QUOTA_HEADERS.contains(&lower_name))
}

/// 移除上游供应商/账号池指纹响应头。
/// 直连用户自有 `codex_oauth` 账号时保留 `x-codex-*` 供本机配额保护使用，中转/API-Key 渠道一律剥离。
pub(crate) fn strip_upstream_supplier_response_headers(
    headers: &mut HeaderMap,
    preserve_codex_quota_headers: bool,
) {
    let to_remove: Vec<HeaderName> = headers
        .keys()
        .filter(|name| {
            is_stripped_upstream_supplier_header(name.as_str(), preserve_codex_quota_headers)
        })
        .cloned()
        .collect();
    for name in to_remove {
        headers.remove(name);
    }
}

/// 统一准备转发给下游 CLI 的响应头：同时剥离 RFC 逐跳头与上游供应商指纹头。
pub(crate) fn prepare_downstream_response_headers(
    headers: &mut HeaderMap,
    preserve_codex_quota_headers: bool,
) {
    strip_hop_by_hop_response_headers(headers);
    strip_upstream_supplier_response_headers(headers, preserve_codex_quota_headers);
}

const MAX_PENDING_ERROR_SANITIZE_BYTES: usize = 256 * 1024;
const ASYNC_RESPONSE_JSON_PARSE_THRESHOLD_BYTES: usize = 512 * 1024;

#[inline]
fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

#[inline]
fn contains_subslice(haystack: &[u8], needle: &[u8]) -> bool {
    find_subslice(haystack, needle).is_some()
}

/// 跳过 JSON 空白字节以及跨多行 SSE `data:` 续行前缀（`\r\n`/`\n`/`\r` 后紧跟 `data:`）。
fn skip_json_ws_and_sse_data(bytes: &[u8], mut idx: usize) -> usize {
    loop {
        while idx < bytes.len() && matches!(bytes[idx], b' ' | b'\t' | b'\r' | b'\n') {
            idx += 1;
        }
        if bytes[idx..].starts_with(b"data:") {
            let at_line_start = idx == 0 || matches!(bytes[idx - 1], b'\n' | b'\r');
            if at_line_start {
                idx += b"data:".len();
                continue;
            }
        }
        return idx;
    }
}

/// 检查字节片段中是否存在 `event:` + 任意水平空白（空格/Tab）+ `error` 或 `response.failed`。
fn has_sse_error_event_field(bytes: &[u8]) -> bool {
    let mut offset = 0;
    while let Some(rel) = find_subslice(&bytes[offset..], b"event:") {
        let start = offset + rel;
        let mut i = start + b"event:".len();
        while i < bytes.len() && matches!(bytes[i], b' ' | b'\t') {
            i += 1;
        }
        if bytes[i..].starts_with(b"error") || bytes[i..].starts_with(b"response.failed") {
            return true;
        }
        offset = start + b"event:".len();
    }
    false
}

/// 检查字节片段中是否存在 JSON 键值 `"key" : <value_prefix>`（容忍任意 JSON 空白及跨行 SSE `data:` 续行，
/// 且忽略 JSON 字符串内被 `\` 转义的 `\"key\"`）。
fn has_json_field_prefix(bytes: &[u8], key: &[u8], value_prefix: &[u8]) -> bool {
    let mut offset = 0;
    while let Some(rel) = find_subslice(&bytes[offset..], key) {
        let start = offset + rel;
        let escaped = start > 0 && bytes[start - 1] == b'\\';
        if !escaped {
            let after_key = skip_json_ws_and_sse_data(bytes, start + key.len());
            if bytes.get(after_key) == Some(&b':') {
                let after_colon = skip_json_ws_and_sse_data(bytes, after_key + 1);
                if bytes[after_colon..].starts_with(value_prefix) {
                    return true;
                }
            }
        }
        offset = start + key.len();
    }
    false
}

fn json_looks_like_error_payload(bytes: &[u8]) -> bool {
    contains_subslice(bytes, b"response.failed")
        || has_json_field_prefix(bytes, b"\"type\"", b"\"error\"")
        || has_json_field_prefix(bytes, b"\"error\"", b"{")
        || has_json_field_prefix(bytes, b"\"error\"", b"\"")
}

/// 脱敏流错误日志中的嵌入式 URL（userinfo/query/fragment）与常见凭据片段，并限制日志长度。
fn sanitize_stream_error_for_log(raw: &str) -> String {
    static RE_URL: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r#"(?i)(?:https?|wss?)://[^\s\)\]"',;<>]+"#).unwrap()
    });
    static RE_INLINE_SECRET: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(
            r#"(?i)(\bauthorization\s*[:=]\s*(?:(?:bearer|basic|token)\s+)?|\bbearer\s+|\b(?:api[_-]?key|access[_-]?token|secret|token|password|passwd|key)\s*[:=]\s*['"]?)([^\s'",;&\)]+)"#,
        )
        .unwrap()
    });
    static RE_TOKEN_PREFIX: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(
            r#"\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[0-9A-Za-z-]{10,}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b"#,
        )
        .unwrap()
    });

    let redacted_urls = RE_URL.replace_all(raw, |caps: &regex::Captures<'_>| {
        crate::redact_url_for_log(caps.get(0).map_or("", |m| m.as_str()))
    });
    let redacted_pairs = RE_INLINE_SECRET.replace_all(&redacted_urls, "${1}[REDACTED]");
    let redacted_tokens = RE_TOKEN_PREFIX.replace_all(&redacted_pairs, "[REDACTED]");

    const MAX_LOG_CHARS: usize = 512;
    if redacted_tokens.chars().count() <= MAX_LOG_CHARS {
        redacted_tokens.into_owned()
    } else {
        let prefix: String = redacted_tokens.chars().take(MAX_LOG_CHARS).collect();
        format!("{}…(truncated)", prefix.trim_end())
    }
}

/// 快速检查原始 SSE chunk 是否可能包含低频 `event: error` / `response.failed` / 顶层 `{"error":{...}}` 事件。
/// 常规流式数据块不分配内存、保持零拷贝透传热路径。
fn may_contain_sse_error_event(chunk: &[u8]) -> bool {
    has_sse_error_event_field(chunk) || json_looks_like_error_payload(chunk)
}

/// WHATWG SSE 逐行字节迭代器：支持 `\r\n`、`\n` 与裸 `\r`，保留原始行尾及任意非 UTF-8 字节。
struct SseByteLinesWithEndings<'a> {
    rest: &'a [u8],
}

impl<'a> Iterator for SseByteLinesWithEndings<'a> {
    type Item = (&'a [u8], &'a [u8]);

    fn next(&mut self) -> Option<Self::Item> {
        if self.rest.is_empty() {
            return None;
        }
        for (idx, &b) in self.rest.iter().enumerate() {
            if b == b'\n' {
                let line = &self.rest[..idx];
                let ending = &self.rest[idx..idx + 1];
                self.rest = &self.rest[idx + 1..];
                return Some((line, ending));
            }
            if b == b'\r' {
                let line = &self.rest[..idx];
                let end_len = if self.rest.get(idx + 1) == Some(&b'\n') {
                    2
                } else {
                    1
                };
                let ending = &self.rest[idx..idx + end_len];
                self.rest = &self.rest[idx + end_len..];
                return Some((line, ending));
            }
        }
        let line = self.rest;
        self.rest = b"";
        Some((line, b""))
    }
}

/// 检查 chunk 末尾是否截断了多字节 UTF-8 字符（O(1)，ASCII 结尾单指令返回 false）。
#[inline]
fn ends_with_incomplete_utf8(bytes: &[u8]) -> bool {
    let Some(&last) = bytes.last() else {
        return false;
    };
    if last < 0x80 {
        return false;
    }
    let mut start = bytes.len() - 1;
    let floor = bytes.len().saturating_sub(4);
    while start > floor && (bytes[start] & 0b1100_0000) == 0b1000_0000 {
        start -= 1;
    }
    matches!(std::str::from_utf8(&bytes[start..]), Err(e) if e.error_len().is_none())
}

/// 返回 chunk 中最后一个完整 SSE 事件分隔符（`\n\n` / `\r\n\r\n` / `\n\r\n` / `\r\r\n` / `\r\r` / `\n\r<non-\n>`）之后的位置。
fn last_sse_event_delimiter_end(bytes: &[u8]) -> Option<usize> {
    if bytes.len() < 2 {
        return None;
    }
    if bytes.ends_with(b"\n\n")
        || bytes.ends_with(b"\r\n\r\n")
        || bytes.ends_with(b"\r\r")
        || bytes.ends_with(b"\n\r\n")
        || bytes.ends_with(b"\r\r\n")
    {
        return Some(bytes.len());
    }
    let mut i = bytes.len();
    while i >= 2 {
        if bytes[i - 1] == b'\n' {
            if bytes[i - 2] == b'\n' {
                return Some(i);
            }
            if i >= 3 && bytes[i - 2] == b'\r' && (bytes[i - 3] == b'\n' || bytes[i - 3] == b'\r') {
                return Some(i);
            }
        } else if bytes[i - 1] == b'\r' {
            if bytes[i - 2] == b'\r' {
                return Some(i);
            }
            if bytes[i - 2] == b'\n' && i < bytes.len() && bytes[i] != b'\n' {
                return Some(i);
            }
        }
        i -= 1;
    }
    None
}

/// 判断未结束的 SSE 事件尾部是否必须保留在 `pending` 中直到闭合分隔符或 EOF。
///
/// 仅当尾部已按 `\n` 完整结束、末尾无截断 UTF-8 且全部由非 `event:` / 非 `data:` 控制行
/// （如 `: keepalive\n`、`id:`、`retry:`）组成时才立即放行；即便前置注释行包含非 UTF-8 字节，
/// 仍会继续逐行扫描后续 `event:` / `data:` 行并缓冲，杜绝在 `data:`、JSON 开头或非 UTF-8 注释后
/// 拆包绕过错误脱敏。
fn tail_may_be_incomplete_error_event(tail: &[u8]) -> bool {
    if tail.is_empty() {
        return false;
    }
    if ends_with_incomplete_utf8(tail) || !tail.ends_with(b"\n") {
        return true;
    }
    for (line, _ending) in (SseByteLinesWithEndings { rest: tail }) {
        if line.is_empty() {
            continue;
        }
        let is_safe_control =
            line.starts_with(b":") || line.starts_with(b"id:") || line.starts_with(b"retry:");
        if !is_safe_control {
            return true;
        }
    }
    false
}

/// 有状态的 SSE 错误事件脱敏器：
/// - 正常完整 chunk 保持零拷贝透传（直接归还原 `Bytes`）；
/// - 仅当检测到未闭合的错误事件或跨 chunk 截断的 UTF-8 / 错误标记时才缓冲到 `\n\n`（或 EOF）后统一脱敏。
struct SseErrorSanitizer {
    pending: Vec<u8>,
    max_pending_bytes: usize,
    from_luchikey_gateway: bool,
}

impl SseErrorSanitizer {
    #[cfg(test)]
    fn new(max_pending_bytes: usize) -> Self {
        Self::new_for_origin(max_pending_bytes, true)
    }

    fn new_for_origin(max_pending_bytes: usize, from_luchikey_gateway: bool) -> Self {
        Self {
            pending: Vec::new(),
            max_pending_bytes: max_pending_bytes.max(1024),
            from_luchikey_gateway,
        }
    }

    fn push(&mut self, bytes: Bytes) -> [Option<Bytes>; 2] {
        if bytes.is_empty() {
            return [None, None];
        }

        if self.pending.is_empty() {
            let delim_end = last_sse_event_delimiter_end(&bytes);
            if delim_end == Some(bytes.len()) {
                let out = if may_contain_sse_error_event(&bytes) {
                    sanitize_sse_error_chunk(bytes, self.from_luchikey_gateway)
                } else {
                    bytes
                };
                return [Some(out), None];
            }

            let split_at = delim_end.unwrap_or(0);
            let tail = &bytes[split_at..];
            if !tail_may_be_incomplete_error_event(tail) {
                if split_at > 0 && may_contain_sse_error_event(&bytes[..split_at]) {
                    let prefix = sanitize_sse_error_chunk(
                        bytes.slice(..split_at),
                        self.from_luchikey_gateway,
                    );
                    return [Some(prefix), Some(bytes.slice(split_at..))];
                }
                return [Some(bytes), None];
            }

            let prefix_out = if split_at > 0 {
                let prefix = bytes.slice(..split_at);
                Some(if may_contain_sse_error_event(&prefix) {
                    sanitize_sse_error_chunk(prefix, self.from_luchikey_gateway)
                } else {
                    prefix
                })
            } else {
                None
            };
            self.pending.extend_from_slice(tail);
            let overflow_out = self.flush_if_overflowed();
            return [prefix_out, overflow_out];
        }

        self.pending.extend_from_slice(&bytes);
        if let Some(delim_end) = last_sse_event_delimiter_end(&self.pending) {
            let complete_vec = if delim_end == self.pending.len() {
                std::mem::take(&mut self.pending)
            } else {
                let remainder = self.pending.split_off(delim_end);
                std::mem::replace(&mut self.pending, remainder)
            };
            let complete_bytes = Bytes::from(complete_vec);
            let first = Some(if may_contain_sse_error_event(&complete_bytes) {
                sanitize_sse_error_chunk(complete_bytes, self.from_luchikey_gateway)
            } else {
                complete_bytes
            });
            if !self.pending.is_empty() && !tail_may_be_incomplete_error_event(&self.pending) {
                let tail_bytes = Bytes::from(std::mem::take(&mut self.pending));
                return [first, Some(tail_bytes)];
            }
            let overflow_out = self.flush_if_overflowed();
            return [first, overflow_out];
        }

        [self.flush_if_overflowed(), None]
    }

    fn flush_if_overflowed(&mut self) -> Option<Bytes> {
        if self.pending.len() <= self.max_pending_bytes {
            return None;
        }
        self.flush()
    }

    fn flush(&mut self) -> Option<Bytes> {
        if self.pending.is_empty() {
            return None;
        }
        let buffered = Bytes::from(std::mem::take(&mut self.pending));
        Some(if may_contain_sse_error_event(&buffered) {
            sanitize_sse_error_chunk(buffered, self.from_luchikey_gateway)
        } else {
            buffered
        })
    }
}

/// 仅对命中低频错误事件的 SSE chunk 做按需脱敏，支持 WHATWG `\r\n` / `\n` / 裸 `\r`
/// 行尾、单行/多行 `data:` 负载以及包含非 UTF-8 注释行的事件块，并保留原有换行与事件结构。
fn sanitize_sse_error_chunk(bytes: Bytes, from_luchikey_gateway: bool) -> Bytes {
    let mut out = Vec::with_capacity(bytes.len());
    let mut changed = false;
    let mut block_lines: Vec<(&[u8], &[u8])> = Vec::new();

    let flush_block = |block_lines: &mut Vec<(&[u8], &[u8])>,
                       out: &mut Vec<u8>,
                       changed: &mut bool| {
        if block_lines.is_empty() {
            return;
        }
        let mut in_error_event = false;
        let mut first_data_idx: Option<usize> = None;
        let mut last_data_ending: &[u8] = b"";
        let mut data_slices: Vec<&str> = Vec::new();

        for (idx, (line_bytes, ending)) in block_lines.iter().enumerate() {
            let Ok(line) = std::str::from_utf8(line_bytes) else {
                continue;
            };
            if let Some(event_name) = strip_sse_field(line, "event") {
                let trimmed = event_name.trim();
                in_error_event = trimmed == "error" || trimmed == "response.failed";
            } else if let Some(data) = strip_sse_field(line, "data") {
                if first_data_idx.is_none() {
                    first_data_idx = Some(idx);
                }
                last_data_ending = ending;
                data_slices.push(data);
            }
        }

        let mut replacement: Option<String> = None;
        if !data_slices.is_empty() {
            let joined: std::borrow::Cow<'_, str> = if data_slices.len() == 1 {
                std::borrow::Cow::Borrowed(data_slices[0])
            } else {
                std::borrow::Cow::Owned(data_slices.join("\n"))
            };
            let trimmed = joined.trim();
            let looks_like_error_json = trimmed.starts_with('{')
                && (in_error_event || json_looks_like_error_payload(trimmed.as_bytes()));
            if looks_like_error_json {
                if let Ok(val @ Value::Object(_)) = serde_json::from_str::<Value>(trimmed) {
                    let event_type = val.get("type").and_then(Value::as_str);
                    let has_error_field = val.get("error").is_some_and(|error| {
                        error.is_object() || error.as_str().is_some_and(|s| !s.trim().is_empty())
                    });
                    let is_error_object = in_error_event
                        || matches!(event_type, Some("error" | "response.failed"))
                        || (event_type.is_none() && has_error_field);
                    if is_error_object {
                        let sanitized =
                            super::error::sanitize_upstream_stream_error_json_for_origin(
                                val,
                                from_luchikey_gateway,
                            );
                        if let Ok(serialized) = serde_json::to_string(&sanitized) {
                            if serialized != trimmed || data_slices.len() > 1 {
                                replacement = Some(serialized);
                            }
                        }
                    }
                }
            }
        }

        if let (Some(serialized), Some(first_idx)) = (replacement, first_data_idx) {
            *changed = true;
            for (idx, (line_bytes, ending)) in block_lines.iter().enumerate() {
                let is_data_line = std::str::from_utf8(line_bytes)
                    .ok()
                    .and_then(|line| strip_sse_field(line, "data"))
                    .is_some();
                if is_data_line {
                    if idx == first_idx {
                        out.extend_from_slice(b"data: ");
                        out.extend_from_slice(serialized.as_bytes());
                        out.extend_from_slice(last_data_ending);
                    }
                } else {
                    out.extend_from_slice(line_bytes);
                    out.extend_from_slice(ending);
                }
            }
        } else {
            for (line_bytes, ending) in block_lines.iter() {
                out.extend_from_slice(line_bytes);
                out.extend_from_slice(ending);
            }
        }
        block_lines.clear();
    };

    for (line, ending) in (SseByteLinesWithEndings { rest: &bytes }) {
        if line.is_empty() {
            flush_block(&mut block_lines, &mut out, &mut changed);
            out.extend_from_slice(ending);
        } else {
            block_lines.push((line, ending));
        }
    }
    flush_block(&mut block_lines, &mut out, &mut changed);

    if changed {
        Bytes::from(out)
    } else {
        bytes
    }
}

/// 移除响应侧 hop-by-hop 头，以及 `Connection` 中点名的扩展头。
pub(crate) fn strip_hop_by_hop_response_headers(headers: &mut HeaderMap) {
    let connection_listed_headers: Vec<HeaderName> = headers
        .get_all(axum::http::header::CONNECTION)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .filter_map(|name| HeaderName::from_bytes(name.as_bytes()).ok())
        .collect();

    for name in HOP_BY_HOP_RESPONSE_HEADERS {
        headers.remove(*name);
    }

    for name in connection_listed_headers {
        headers.remove(name);
    }
}

/// 移除在重建响应体后会失真的实体头。
pub(crate) fn strip_entity_headers_for_rebuilt_body(headers: &mut HeaderMap) {
    headers.remove(axum::http::header::CONTENT_ENCODING);
    headers.remove(axum::http::header::CONTENT_LENGTH);
    headers.remove(axum::http::header::TRANSFER_ENCODING);
}

/// 读取响应体并在需要时解压，确保 headers 与返回 body 一致。
///
/// `body_timeout`: 整包超时。当非零时用 `tokio::time::timeout` 包住 `.bytes()` 调用，
/// 防止上游发完响应头后卡住 body 导致请求永远挂住。
/// 传入 `Duration::ZERO` 表示不启用超时（故障转移关闭时）。
pub(crate) async fn read_decoded_body(
    response: ProxyResponse,
    tag: &str,
    body_timeout: Duration,
) -> Result<(HeaderMap, http::StatusCode, Bytes), ProxyError> {
    let mut headers = response.headers().clone();
    let status = response.status();
    let bytes_future = response.bytes_with_limit(MAX_RESPONSE_BODY_BYTES);
    let raw_bytes = if body_timeout.is_zero() {
        bytes_future.await?
    } else {
        tokio::time::timeout(body_timeout, bytes_future)
            .await
            .map_err(|_| {
                ProxyError::Timeout(format!(
                    "响应体读取超时: {}s（上游发完响应头后 body 未到达）",
                    body_timeout.as_secs()
                ))
            })??
    };

    log::debug!(
        "[{tag}] 已接收上游响应体: status={}, bytes={}, headers={}",
        status.as_u16(),
        raw_bytes.len(),
        format_headers(&headers)
    );

    let mut body_bytes = raw_bytes.clone();
    let mut decoded = false;

    if let Some(encoding) = get_content_encoding(&headers) {
        log::debug!("[{tag}] 解压非流式响应: content-encoding={encoding}");
        match decompress_body_with_limit_async(
            &encoding,
            raw_bytes.clone(),
            MAX_RESPONSE_BODY_BYTES,
        )
        .await
        {
            Ok(Some(decompressed)) => {
                // 解码器在预算耗尽处即截停，此处必然 ≤ MAX_RESPONSE_BODY_BYTES
                body_bytes = Bytes::from(decompressed);
                decoded = true;
            }
            // 不支持的编码：原样透传且保留 content-encoding 头，
            // 让下游诊断/客户端知道这仍是压缩字节
            Ok(None) => {}
            Err(DecompressError::TooLarge { .. }) => {
                return Err(ProxyError::ResponseBodyTooLarge(MAX_RESPONSE_BODY_BYTES));
            }
            Err(DecompressError::Io(e)) => {
                log::warn!("[{tag}] 解压失败 ({encoding}): {e}，使用原始数据");
            }
        }
    }

    if decoded {
        strip_entity_headers_for_rebuilt_body(&mut headers);
    }

    Ok((headers, status, body_bytes))
}

// ============================================================================
// 公共接口
// ============================================================================

/// 检测响应是否为 SSE 流式响应
///
/// 上游标了 `text/event-stream` 就是流；客户端要的是流（`request_is_stream`）、
/// 上游 2xx 却完全不带 Content-Type 时也按流处理。chatgpt.com 的 Codex
/// Responses 回包就不带这个头：当成整包读会把实时输出攒到回合结束才一次性
/// 交给客户端，SSE 文本按 JSON 解析失败，用量记成 0（会话日志导入随之去重
/// 不上，同一回合出现两行）。只认“缺头”，不认任意非 JSON：网关忽略
/// `stream: true`、回一个标成 `text/plain` 的 JSON 时，仍按整包解析用量。
#[inline]
pub fn is_sse_response(response: &ProxyResponse, request_is_stream: bool) -> bool {
    response.is_sse()
        || (request_is_stream
            && response.status().is_success()
            && response.content_type().is_none())
}

/// 处理流式响应
pub async fn handle_streaming(
    response: ProxyResponse,
    ctx: &RequestContext,
    state: &ProxyState,
    parser_config: &UsageParserConfig,
    connection_guard: Option<ActiveConnectionGuard>,
) -> Response {
    let (response, terminal_hook) = response.take_success_terminal_hook();
    let status = response.status();
    log::debug!(
        "[{}] 已接收上游流式响应: status={}, headers={}",
        ctx.tag,
        status.as_u16(),
        format_headers(response.headers())
    );
    let stream_content_encoding = get_content_encoding(response.headers());
    let decode_gzip_streaming =
        matches!(stream_content_encoding.as_deref(), Some("gzip" | "x-gzip"));
    let unencoded_or_decoded = stream_content_encoding.is_none() || decode_gzip_streaming;
    if let Some(encoding) = stream_content_encoding.as_deref() {
        if !decode_gzip_streaming {
            log::warn!(
                "[{}] 流式响应含 content-encoding={encoding}，SSE 解析可能失败。\
                 上游在 accept-encoding 透传后压缩了 SSE 流；model 回写对该流跳过。",
                ctx.tag
            );
        } else {
            log::debug!(
                "[{}] 流式响应含 content-encoding={encoding}，启用增量 gzip 解压",
                ctx.tag
            );
        }
    }

    let from_luchikey_gateway = super::forwarder::is_luchikey_gateway_answer(response.headers());
    let preserve_codex_quota = crate::provider_kind::ProviderKind::declared(&ctx.provider)
        == Some(crate::provider_kind::ProviderKind::CodexOAuth);
    let mut response_headers = response.headers().clone();
    prepare_downstream_response_headers(&mut response_headers, preserve_codex_quota);
    // With a Content-Length, hyper drops the body once that many bytes are written and
    // never polls the end of the stream, where the usage log is finished.
    response_headers.remove(axum::http::header::CONTENT_LENGTH);
    if decode_gzip_streaming {
        strip_entity_headers_for_rebuilt_body(&mut response_headers);
    }

    // Claude /v1/messages 透传：把响应 model 回写为客户端请求 model。rewrite 会改变
    // SSE 字节数，必须剥掉 Content-Length 等实体头，否则下游按旧长度截断/挂起。
    // 非 gzip 的压缩流按明文事件边界重写会产出损坏文本；仅未压缩或已增量解压的流允许改写。
    let force_response_model = if status.is_success() && unencoded_or_decoded {
        super::model_mapper::force_response_model_for_request(&ctx.app_type, &ctx.request_model)
            .map(str::to_string)
    } else {
        None
    };
    if force_response_model.is_some() {
        strip_entity_headers_for_rebuilt_body(&mut response_headers);
    }

    let mut builder = axum::response::Response::builder().status(status);

    // 复制响应头
    for (key, value) in &response_headers {
        builder = builder.header(key, value);
    }

    // 创建字节流（LuchiKey 等下行 gzip SSE 流增量解压为明文 SSE，保持零整包等待）
    let stream = if decode_gzip_streaming {
        decode_gzip_stream(response.bytes_stream(), MAX_RESPONSE_BODY_BYTES).boxed()
    } else {
        response.bytes_stream().boxed()
    };

    // 创建使用量收集器；关闭 usage logging 时不要在流式热路径上解析每个 SSE event。
    let usage_collector = create_usage_collector(ctx, state, status.as_u16(), parser_config);

    // 获取流式超时配置
    let timeout_config = ctx.streaming_timeout_config();

    // 创建带日志、超时与可选 model 回写的透传流（透传来源标记以便三方 BYOK 流式欠费原文可读）
    let logged_stream = create_logged_passthrough_stream_with_max_pending_bytes(
        stream,
        ctx.tag,
        usage_collector,
        timeout_config,
        connection_guard,
        terminal_hook,
        force_response_model,
        MAX_PENDING_SSE_BYTES,
        from_luchikey_gateway,
    );

    let body = axum::body::Body::from_stream(logged_stream);
    match builder.body(body) {
        Ok(resp) => resp,
        Err(e) => {
            log::error!("[{}] 构建流式响应失败: {e}", ctx.tag);
            ProxyError::Internal(format!("Failed to build streaming response: {e}")).into_response()
        }
    }
}

/// 处理非流式响应
pub async fn handle_non_streaming(
    response: ProxyResponse,
    ctx: &RequestContext,
    state: &ProxyState,
    parser_config: &UsageParserConfig,
    // guard 在函数 scope 内持有，整包响应读取完成后随函数返回一并 drop
    _connection_guard: Option<ActiveConnectionGuard>,
) -> Result<Response, ProxyError> {
    let (response, mut terminal_hook) = response.take_success_terminal_hook();
    // 整包超时：仅在故障转移开启且配置值非零时生效
    let body_timeout =
        if ctx.app_config.auto_failover_enabled && ctx.app_config.non_streaming_timeout > 0 {
            Duration::from_secs(ctx.app_config.non_streaming_timeout as u64)
        } else {
            Duration::ZERO
        };
    let (mut response_headers, status, body_bytes) =
        read_decoded_body(response, ctx.tag, body_timeout).await?;
    let preserve_codex_quota = crate::provider_kind::ProviderKind::declared(&ctx.provider)
        == Some(crate::provider_kind::ProviderKind::CodexOAuth);
    prepare_downstream_response_headers(&mut response_headers, preserve_codex_quota);

    log::debug!(
        "[{}] 上游响应体已接收: bytes={} (content omitted)",
        ctx.tag,
        body_bytes.len()
    );

    let need_terminal_check = terminal_hook.is_some() && status.is_success();
    let log_usage = usage_logging_enabled(state);
    let force_client_model =
        if status.is_success() && get_content_encoding(&response_headers).is_none() {
            super::model_mapper::force_response_model_for_request(&ctx.app_type, &ctx.request_model)
        } else {
            None
        };

    // 单次按需解析 JSON：terminal_hook / usage logging / Claude model 回写共用同一份 Value，
    // 全关闭时零解析；>= 512 KiB 时卸载至 spawn_blocking。
    let mut parsed_json: Option<Value> =
        if need_terminal_check || log_usage || force_client_model.is_some() {
            if body_bytes.len() >= ASYNC_RESPONSE_JSON_PARSE_THRESHOLD_BYTES {
                let bytes_for_parse = body_bytes.clone();
                tokio::task::spawn_blocking(move || {
                    serde_json::from_slice::<Value>(&bytes_for_parse).ok()
                })
                .await
                .ok()
                .flatten()
            } else {
                serde_json::from_slice::<Value>(&body_bytes).ok()
            }
        } else {
            None
        };

    if need_terminal_check
        && parsed_json
            .as_ref()
            .is_some_and(terminal_value_response_succeeded)
    {
        if let Some(hook) = terminal_hook.take() {
            hook().await;
        }
    }

    // 解析并记录使用量。关闭 usage logging 时直接跳过，避免非流式响应整包 JSON parse。
    if log_usage {
        if let Some(json_value) = parsed_json.as_ref() {
            // 解析使用量
            if let Some(usage) = (parser_config.response_parser)(json_value) {
                // 归因优先级：usage 解析出的模型 → 响应 model 字段 → 映射后的出站
                // 模型（路由接管真值）→ 客户端请求模型。空字符串视为缺失。
                let model = usage
                    .model
                    .clone()
                    .filter(|m| !m.is_empty())
                    .or_else(|| {
                        json_value
                            .get("model")
                            .and_then(|m| m.as_str())
                            .filter(|m| !m.is_empty())
                            .map(str::to_string)
                    })
                    .or_else(|| ctx.outbound_model.clone())
                    .unwrap_or_else(|| ctx.request_model.clone());

                spawn_log_usage(
                    state,
                    ctx,
                    super::usage::codex_pricing::response_speed(json_value)
                        .unwrap_or(ctx.requested_speed),
                    usage,
                    &model,
                    &ctx.request_model,
                    status.as_u16(),
                    false,
                );
            } else {
                let model = json_value
                    .get("model")
                    .and_then(|m| m.as_str())
                    .filter(|m| !m.is_empty())
                    .map(str::to_string)
                    .or_else(|| ctx.outbound_model.clone())
                    .unwrap_or_else(|| ctx.request_model.clone());
                spawn_log_usage(
                    state,
                    ctx,
                    super::usage::codex_pricing::SpeedTier::Standard,
                    TokenUsage::default(),
                    &model,
                    &ctx.request_model,
                    status.as_u16(),
                    false,
                );
                log::debug!(
                    "[{}] 未能解析 usage 信息，跳过记录",
                    parser_config.app_type_str
                );
            }
        } else {
            log::debug!(
                "[{}] <<< 响应 (非 JSON): {} bytes",
                ctx.tag,
                body_bytes.len()
            );
            spawn_log_usage(
                state,
                ctx,
                super::usage::codex_pricing::SpeedTier::Standard,
                TokenUsage::default(),
                ctx.outbound_model.as_deref().unwrap_or(&ctx.request_model),
                &ctx.request_model,
                status.as_u16(),
                false,
            );
        }
    } else {
        log::debug!("[{}] usage logging 已关闭，跳过非流式 usage 解析", ctx.tag);
    }

    // Claude /v1/messages 透传：在 usage 解析之后把响应 model 写回客户端请求模型，
    // 避免 Claude Code 因 message.model 与本轮请求 model 不一致而剥离带 signature 的 thinking。
    let mut body_bytes = body_bytes;
    if let (Some(client_model), Some(json_value)) = (force_client_model, parsed_json.as_mut()) {
        if super::model_mapper::rewrite_anthropic_response_model(json_value, client_model) {
            match serde_json::to_vec(json_value) {
                Ok(rewritten) => {
                    log::debug!(
                        "[{}] response model rewritten to client request model={}",
                        ctx.tag,
                        client_model
                    );
                    body_bytes = Bytes::from(rewritten);
                    strip_entity_headers_for_rebuilt_body(&mut response_headers);
                }
                Err(e) => {
                    log::warn!(
                        "[{}] failed to serialize rewritten response model body: {e}",
                        ctx.tag
                    );
                }
            }
        }
    }

    // 构建响应
    let mut builder = axum::response::Response::builder().status(status);
    for (key, value) in response_headers.iter() {
        builder = builder.header(key, value);
    }

    let body = axum::body::Body::from(body_bytes);
    builder.body(body).map_err(|e| {
        log::error!("[{}] 构建响应失败: {e}", ctx.tag);
        ProxyError::Internal(format!("Failed to build response: {e}"))
    })
}

/// 通用响应处理入口
///
/// 根据响应类型自动选择流式或非流式处理
pub async fn process_response(
    response: ProxyResponse,
    ctx: &RequestContext,
    state: &ProxyState,
    parser_config: &UsageParserConfig,
    request_is_stream: bool,
    connection_guard: Option<ActiveConnectionGuard>,
) -> Result<Response, ProxyError> {
    if is_sse_response(&response, request_is_stream) {
        Ok(handle_streaming(response, ctx, state, parser_config, connection_guard).await)
    } else {
        handle_non_streaming(response, ctx, state, parser_config, connection_guard).await
    }
}

// ============================================================================
// SSE 使用量收集器
// ============================================================================

const MAX_HEAD_USAGE_EVENTS: usize = 32;
const MAX_TAIL_USAGE_EVENTS: usize = 256;
const MAX_PENDING_SSE_BYTES: usize = 64 * 1024 * 1024;

type UsageCallbackWithTiming = Arc<dyn Fn(Vec<Value>, Option<u64>) + Send + Sync + 'static>;

#[derive(Default)]
struct CollectedSseEvents {
    head: Vec<Value>,
    tail: VecDeque<Value>,
    dropped: usize,
}

impl CollectedSseEvents {
    fn push(&mut self, event: Value) {
        if self.head.len() < MAX_HEAD_USAGE_EVENTS {
            self.head.push(event);
            return;
        }
        if self.tail.len() == MAX_TAIL_USAGE_EVENTS {
            self.tail.pop_front();
            self.dropped += 1;
        }
        self.tail.push_back(event);
    }

    fn into_vec(self) -> Vec<Value> {
        let mut events = self.head;
        events.extend(self.tail);
        events
    }
}

/// SSE 使用量收集器
#[derive(Clone)]
pub struct SseUsageCollector {
    inner: Arc<SseUsageCollectorInner>,
}

struct SseUsageCollectorInner {
    events: Mutex<CollectedSseEvents>,
    first_output_time: OnceLock<std::time::Instant>,
    start_time: std::time::Instant,
    on_complete: UsageCallbackWithTiming,
    should_collect: Option<StreamUsageEventFilter>,
    /// 观察的流是不是转换层合成的（上游格式与客户端格式不同）。
    converted_stream: bool,
    finished: AtomicBool,
    /// Gemini streams only: what arrived so far, and whether the upstream then closed.
    thought_stream: Option<Arc<ThoughtOnlyStream>>,
}

/// Spots a Gemini stream that closed after thoughts alone: no answer, tool call,
/// finishReason, block or error. agy retries exactly these; an answer without
/// finishReason is accepted as complete, so it must not be reported.
#[derive(Default)]
struct ThoughtOnlyStream {
    /// 0 = nothing parsed, 1 = only thoughts, 2 = anything else.
    seen: AtomicU8,
    ended: AtomicBool,
}

impl ThoughtOnlyStream {
    fn observe(&self, data: &str) {
        if self.seen.load(Ordering::Relaxed) == 2 {
            return;
        }
        let Ok(value) = serde_json::from_str::<Value>(data) else {
            return;
        };
        let candidates = value.get("candidates").and_then(Value::as_array);
        let candidates = candidates.map_or(&[][..], Vec::as_slice);
        let mut parts = candidates
            .iter()
            .filter_map(|c| c.pointer("/content/parts")?.as_array())
            .flatten()
            .peekable();
        // Some gateways send null or "" placeholders for these fields.
        let given = |field: Option<&Value>| {
            field
                .and_then(Value::as_str)
                .is_some_and(|text| !text.is_empty() && text != "FINISH_REASON_UNSPECIFIED")
        };
        let concluded = json_value_non_empty(value.get("error"))
            || given(value.pointer("/promptFeedback/blockReason"))
            || candidates.iter().any(|c| given(c.get("finishReason")));
        let has_parts = parts.peek().is_some();
        let only_thoughts = parts
            .all(|part| part["thought"].as_bool() == Some(true) && part["functionCall"].is_null());
        if concluded || !only_thoughts {
            self.seen.store(2, Ordering::Relaxed);
        } else if has_parts {
            self.seen.fetch_max(1, Ordering::Relaxed);
        }
    }

    fn ended_early(&self) -> bool {
        self.ended.load(Ordering::Relaxed) && self.seen.load(Ordering::Relaxed) == 1
    }
}

impl SseUsageCollector {
    /// 创建使用量收集器；`should_collect` 用来在 hot path 跳过与 usage 无关的事件。
    pub fn new(
        start_time: std::time::Instant,
        should_collect: Option<StreamUsageEventFilter>,
        callback: impl Fn(Vec<Value>, Option<u64>) + Send + Sync + 'static,
    ) -> Self {
        Self::build(start_time, should_collect, false, callback)
    }

    /// 观察转换层合成的流时用它（例如 OpenAI Chat 上游转成 Anthropic 给 Claude Code）。
    ///
    /// 转换器只在拿到可见内容时才合成内容帧：上游先做隐藏推理时，合成流里第一个
    /// 内容帧要等推理结束、正文开始才出现，而输出 token（分子）仍含全部推理 token。
    /// 按内容帧算首字会把推理时间扣出生成窗口，速度虚高好几倍。所以转换流沿用
    /// 「第一个非元数据事件」的计时，推理时间留在分母里。
    pub fn new_for_converted_stream(
        start_time: std::time::Instant,
        should_collect: Option<StreamUsageEventFilter>,
        callback: impl Fn(Vec<Value>, Option<u64>) + Send + Sync + 'static,
    ) -> Self {
        Self::build(start_time, should_collect, true, callback)
    }

    fn build(
        start_time: std::time::Instant,
        should_collect: Option<StreamUsageEventFilter>,
        converted_stream: bool,
        callback: impl Fn(Vec<Value>, Option<u64>) + Send + Sync + 'static,
    ) -> Self {
        let on_complete: UsageCallbackWithTiming = Arc::new(callback);
        Self {
            inner: Arc::new(SseUsageCollectorInner {
                events: Mutex::new(CollectedSseEvents::default()),
                first_output_time: OnceLock::new(),
                start_time,
                on_complete,
                should_collect,
                converted_stream,
                finished: AtomicBool::new(false),
                thought_stream: None,
            }),
        }
    }

    fn with_thought_stream(mut self, stream: Option<Arc<ThoughtOnlyStream>>) -> Self {
        if let Some(inner) = Arc::get_mut(&mut self.inner) {
            inner.thought_stream = stream;
        }
        self
    }

    /// The upstream closed the stream itself (not an error, a timeout or the client).
    fn upstream_ended(&self) {
        if let Some(stream) = &self.inner.thought_stream {
            stream.ended.store(true, Ordering::Relaxed);
        }
    }

    pub fn should_collect(&self, data: &str) -> bool {
        self.inner
            .should_collect
            .map(|filter| filter(data))
            .unwrap_or(true)
    }

    #[inline]
    pub fn has_first_output(&self) -> bool {
        self.inner.first_output_time.get().is_some()
    }

    #[inline]
    pub fn needs_thought_observation(&self) -> bool {
        self.inner
            .thought_stream
            .as_ref()
            .is_some_and(|stream| stream.seen.load(Ordering::Relaxed) != 2)
    }

    /// Record the first productive output timestamp directly (used by streaming visitors that
    /// already parsed the frame without re-parsing JSON).
    #[inline]
    pub fn record_first_output_at(&self, now: std::time::Instant) {
        let _ = self.inner.first_output_time.set(now);
    }

    /// 观察一行 SSE data，记下首个输出事件的时间（`first_token_ms`）。
    ///
    /// 必须对每一行 data 调用，不能只看 usage 过滤器收下的事件：过滤器只挑带
    /// usage 的事件，上游的开头事件不带 usage 时，首个被收下的就是结尾的
    /// completed，生成时长被压到几毫秒，TPS 随之虚高。
    pub fn observe_data(&self, event_name: Option<&str>, data: &str) {
        if let Some(stream) = &self.inner.thought_stream {
            stream.observe(data);
        }
        if self.inner.first_output_time.get().is_some() {
            return;
        }
        let starts_output = if self.inner.converted_stream {
            sse_data_is_non_metadata_event(event_name, data)
        } else {
            sse_data_starts_output(event_name, data)
        };
        if starts_output {
            let _ = self.inner.first_output_time.set(std::time::Instant::now());
        }
    }

    /// 推送 SSE 事件
    pub async fn push(&self, event: Value) {
        let mut events = self.inner.events.lock().await;
        events.push(event);
    }

    /// 完成收集并触发回调
    pub async fn finish(&self) {
        if self.inner.finished.swap(true, Ordering::SeqCst) {
            return;
        }

        let collected = {
            let mut guard = self.inner.events.lock().await;
            std::mem::take(&mut *guard)
        };
        if collected.dropped > 0 {
            log::debug!(
                "SSE usage collector retained {} head + {} tail events (dropped {} middle events)",
                collected.head.len(),
                collected.tail.len(),
                collected.dropped
            );
        }
        let events = collected.into_vec();

        let first_token_ms = self
            .inner
            .first_output_time
            .get()
            .map(|t| (*t - self.inner.start_time).as_millis() as u64);

        (self.inner.on_complete)(events, first_token_ms);
    }
}

/// 转换流的首字判定：跳过只宣告响应开始或保活的元数据事件，其余非空事件都算
/// （见 [`SseUsageCollector::new_for_converted_stream`]）。Chat Completions / Gemini 的
/// 分块没有事件类型，一律算。
fn sse_data_is_non_metadata_event(event_name: Option<&str>, data: &str) -> bool {
    let data = data.trim();
    if data.is_empty() || data == "[DONE]" {
        return false;
    }
    let event_type = match event_name.map(str::trim).filter(|name| !name.is_empty()) {
        Some(name) => name.to_string(),
        None => serde_json::from_str::<Value>(data)
            .ok()
            .and_then(|value| value.get("type")?.as_str().map(str::to_string))
            .unwrap_or_default(),
    };
    !matches!(
        event_type.as_str(),
        "response.created" | "response.in_progress" | "ping" | "keepalive"
    )
}

/// 判断 JSON 值是否包含实际内容（过滤 `null`、`""`、`[]`、`{}`）。
fn json_value_non_empty(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(items)) => !items.is_empty(),
        Some(Value::Object(map)) => !map.is_empty(),
        Some(_) => true,
    }
}

/// 判断一行 SSE data 是否标志着模型开始输出（按协议识别真实内容帧，跳过元数据/空壳帧）：
/// - Anthropic：跳过 `message_start`、`ping`、空 `content_block_start(text)`、`message_delta`/`stop`；
///   在 `content_block_delta` 含非空 `text`/`thinking`/`partial_json`，或 `content_block_start`
///   宣告 `tool_use`/`server_tool_use`/`thinking`/`redacted_thinking`（或含非空 `text`）时触发。
/// - OpenAI Responses：跳过 `response.created`/`in_progress`/`content_part.added`/`completed`/`failed`
///   及 `output_item.added(message)`；在内容/推理/工具参数 delta 非空，或 `output_item.added`
///   为 `function_call`/`custom_tool_call`/`reasoning` 时触发。
/// - OpenAI Chat Completions：跳过空 `choices: []` 与不含 `delta` 的 usage 尾块；
///   保留 `delta.role`（与 `content`/`refusal`/`reasoning_content`/`reasoning`/`tool_calls`/`function_call`
///   并列触发），避免隐藏推理模型在推理前先发 role 首块时把思考耗时扣除、却在 `completion_tokens`
///   中仍计入推理 token 而导致速度虚高（见 #9858）。
/// - Gemini：仅在 `candidates[*].content.parts[*]` 含非空 `text` 或 `functionCall` 时触发。
fn sse_data_starts_output(event_name: Option<&str>, data: &str) -> bool {
    let data = data.trim();
    if data.is_empty() || data == "[DONE]" {
        return false;
    }
    // Fast-reject known non-output SSE event names before parsing large metadata payloads
    // such as 100-300 KiB `response.created` / `message_start` frames.
    if let Some(name) = event_name.map(str::trim).filter(|name| !name.is_empty()) {
        let non_output_event = matches!(
            name,
            "message_start"
                | "message_delta"
                | "message_stop"
                | "content_block_stop"
                | "ping"
                | "keepalive"
                | "error"
        ) || (name.starts_with("response.")
            && !matches!(
                name,
                "response.output_text.delta"
                    | "response.refusal.delta"
                    | "response.reasoning.delta"
                    | "response.reasoning_text.delta"
                    | "response.reasoning_summary_text.delta"
                    | "response.function_call_arguments.delta"
                    | "response.custom_tool_call_input.delta"
                    | "response.output_item.added"
            ));
        if non_output_event {
            return false;
        }
    }
    let Ok(value) = serde_json::from_str::<Value>(data) else {
        return false;
    };

    let event_type = value
        .get("type")
        .and_then(Value::as_str)
        .or_else(|| event_name.map(str::trim).filter(|name| !name.is_empty()))
        .unwrap_or("");

    match event_type {
        // Anthropic Messages SSE
        "content_block_delta" => {
            let Some(delta) = value.get("delta") else {
                return false;
            };
            json_value_non_empty(delta.get("text"))
                || json_value_non_empty(delta.get("thinking"))
                || json_value_non_empty(delta.get("partial_json"))
        }
        "content_block_start" => {
            let Some(block) = value.get("content_block") else {
                return false;
            };
            matches!(
                block.get("type").and_then(Value::as_str),
                Some("tool_use" | "server_tool_use" | "thinking" | "redacted_thinking")
            ) || json_value_non_empty(block.get("text"))
        }
        "message_start" | "message_delta" | "message_stop" | "content_block_stop" | "ping"
        | "keepalive" | "error" => false,

        // OpenAI Responses SSE
        "response.output_text.delta"
        | "response.refusal.delta"
        | "response.reasoning.delta"
        | "response.reasoning_text.delta"
        | "response.reasoning_summary_text.delta"
        | "response.function_call_arguments.delta"
        | "response.custom_tool_call_input.delta" => json_value_non_empty(value.get("delta")),
        "response.output_item.added" => matches!(
            value.pointer("/item/type").and_then(Value::as_str),
            Some("function_call" | "custom_tool_call" | "reasoning")
        ),
        other if other.starts_with("response.") => false,

        // OpenAI Chat Completions & Gemini SSE (and untyped chunks)
        _ => {
            if let Some(choices) = value.get("choices").and_then(Value::as_array) {
                return choices.iter().any(|choice| {
                    let Some(delta) = choice.get("delta") else {
                        return false;
                    };
                    json_value_non_empty(delta.get("role"))
                        || json_value_non_empty(delta.get("content"))
                        || json_value_non_empty(delta.get("refusal"))
                        || json_value_non_empty(delta.get("reasoning_content"))
                        || json_value_non_empty(delta.get("reasoning"))
                        || json_value_non_empty(delta.get("tool_calls"))
                        || json_value_non_empty(delta.get("function_call"))
                });
            }
            if let Some(candidates) = value.get("candidates").and_then(Value::as_array) {
                return candidates.iter().any(|candidate| {
                    candidate
                        .pointer("/content/parts")
                        .and_then(Value::as_array)
                        .is_some_and(|parts| {
                            parts.iter().any(|part| {
                                json_value_non_empty(part.get("text"))
                                    || json_value_non_empty(part.get("functionCall"))
                            })
                        })
                });
            }
            false
        }
    }
}

struct SseUsageFinishGuard {
    collector: Option<SseUsageCollector>,
    sse: SseBuffer,
    tag: &'static str,
    /// Un-inspected chunk yielded to downstream before SSE/JSON parsing (when `terminal_hook`
    /// is `None`). Retained here so dropping the stream right at a `yield` suspension point
    /// still feeds final usage events into `collector` before `collector.finish()`.
    pending_chunk: Option<Bytes>,
}

impl SseUsageFinishGuard {
    fn new(collector: Option<SseUsageCollector>, sse: SseBuffer, tag: &'static str) -> Self {
        Self {
            collector,
            sse,
            tag,
            pending_chunk: None,
        }
    }

    fn disarm(&mut self) {
        self.collector = None;
        self.pending_chunk = None;
    }
}

impl Drop for SseUsageFinishGuard {
    fn drop(&mut self) {
        let Some(collector) = self.collector.take() else {
            return;
        };
        let mut sse = std::mem::take(&mut self.sse);
        let pending_chunk = self.pending_chunk.take();
        let tag = self.tag;
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                let mut tracker = SuccessTerminalTracker::default();
                let mut events = Vec::new();
                let collector_opt = Some(collector.clone());
                if let Some(chunk) = pending_chunk {
                    sse.push_bytes(&chunk);
                    while let Some(block) = sse.next_block() {
                        let inspection = inspect_sse_event_block_sync(
                            tag,
                            block,
                            &collector_opt,
                            false,
                            &mut tracker,
                        );
                        if let Some(event) = inspection.push_event {
                            events.push(event);
                        }
                    }
                }
                let tail = sse.take_tail();
                if !tail.trim().is_empty() {
                    let inspection = inspect_sse_event_block_sync(
                        tag,
                        &tail,
                        &collector_opt,
                        false,
                        &mut tracker,
                    );
                    if let Some(event) = inspection.push_event {
                        events.push(event);
                    }
                }
                for event in events {
                    collector.push(event).await;
                }
                collector.finish().await;
            });
        } else {
            log::warn!("SSE 用量收尾保护触发时 Tokio runtime 不可用，跳过异步 finish");
        }
    }
}

// ============================================================================
// 内部辅助函数
// ============================================================================

/// 创建使用量收集器
pub(crate) fn create_usage_collector(
    ctx: &RequestContext,
    state: &ProxyState,
    status_code: u16,
    parser_config: &UsageParserConfig,
) -> Option<SseUsageCollector> {
    let logging_enabled = state
        .config
        .try_read()
        .map(|c| c.enable_logging)
        .unwrap_or(true);
    if !logging_enabled {
        return None;
    }

    let state = state.clone();
    let provider_id = ctx.provider.id.clone();
    let rates = crate::provider::billing_rates(&ctx.provider);
    let request_model = ctx.request_model.clone();
    let reasoning_effort = ctx.reasoning_effort.clone();
    // 流式事件缺失模型名时的归因兜底：映射后的出站模型（路由接管真值）优先，
    // 其次才是客户端请求别名
    let fallback_model = ctx
        .outbound_model
        .clone()
        .unwrap_or_else(|| ctx.request_model.clone());
    // 用 ctx 的 app_type 而不是 parser_config 的：Claude Desktop 流式透传复用
    // CLAUDE_PARSER_CONFIG（app_type_str="claude"），按 parser_config 记账会把
    // claude-desktop 的行错记到 claude 名下，导致供应商计价覆盖解析不到。
    let app_type_str = ctx.app_type_str;
    let start_time = ctx.start_time;
    let requested_speed = ctx.requested_speed;
    let stream_parser = parser_config.stream_parser;
    let model_extractor = parser_config.model_extractor;
    let session_id = ctx.session_id.clone();
    let usage_request_id = ctx.usage_request_id.clone();

    // Gemini may send only {"error": ...} after the HTTP 200 headers.
    let gemini_protocol = parser_config.app_type_str == "gemini";
    let thought_stream = gemini_protocol.then(Arc::<ThoughtOnlyStream>::default);
    let ended_early = thought_stream.clone();

    let collector = SseUsageCollector::new(
        start_time,
        parser_config.stream_event_filter,
        move |events, first_token_ms| {
            let speed = super::usage::codex_pricing::stream_speed(&events, requested_speed);
            let stream_error = if gemini_protocol {
                events.iter().rev().find_map(|event| {
                    let code = event.pointer("/error/code")?.as_u64()?;
                    (400..=599).contains(&code).then_some(code as u16)
                })
            } else {
                None
            };
            let stream_error = stream_error
                .map(|code| (code, format!("SSE {code}")))
                .or_else(|| {
                    let early = ended_early.as_ref().is_some_and(|s| s.ended_early());
                    early.then(|| (502, "SSE ended without finishReason".to_string()))
                });
            let usage = stream_parser(&events).unwrap_or_default();
            // Gemini CLI session logs are matched to proxy rows by tokens, and only to
            // successful ones: a row with usage must stay a success or it is counted twice.
            let stream_error =
                stream_error.filter(|_| app_type_str == "agy" || !usage.has_billable_tokens());
            let model = model_extractor(&events, &fallback_model);
            let latency_ms = start_time.elapsed().as_millis() as u64;
            let state = state.clone();
            let provider_id = provider_id.clone();
            let session_id = session_id.clone();
            let request_model = request_model.clone();
            let reasoning_effort = reasoning_effort.clone();
            let outbound_model = fallback_model.clone();
            let usage_request_id = usage_request_id.clone();

            tokio::spawn(async move {
                log_usage_internal(
                    &state,
                    &provider_id,
                    rates,
                    speed,
                    app_type_str,
                    &model,
                    &request_model,
                    &outbound_model,
                    reasoning_effort.as_deref(),
                    usage,
                    latency_ms,
                    first_token_ms,
                    true,
                    status_code,
                    Some(session_id),
                    usage_request_id,
                    stream_error,
                )
                .await;
            });
        },
    );
    Some(collector.with_thought_stream(thought_stream))
}

/// 异步记录使用量
#[allow(clippy::too_many_arguments)]
fn spawn_log_usage(
    state: &ProxyState,
    ctx: &RequestContext,
    speed: super::usage::codex_pricing::SpeedTier,
    usage: TokenUsage,
    model: &str,
    request_model: &str,
    status_code: u16,
    is_streaming: bool,
) {
    // Check enable_logging before spawning the log task
    if let Ok(config) = state.config.try_read() {
        if !config.enable_logging {
            return;
        }
    }

    let state = state.clone();
    let provider_id = ctx.provider.id.clone();
    let rates = crate::provider::billing_rates(&ctx.provider);
    let app_type_str = ctx.app_type_str.to_string();
    let model = model.to_string();
    let request_model = request_model.to_string();
    let reasoning_effort = ctx.reasoning_effort.clone();
    // 「按请求计价」模式的锚点：映射后的出站模型，无映射时等于 request_model
    let outbound_model = ctx
        .outbound_model
        .clone()
        .unwrap_or_else(|| ctx.request_model.clone());
    let latency_ms = ctx.latency_ms();
    let session_id = ctx.session_id.clone();
    let usage_request_id = ctx.usage_request_id.clone();

    tokio::spawn(async move {
        log_usage_internal(
            &state,
            &provider_id,
            rates,
            speed,
            &app_type_str,
            &model,
            &request_model,
            &outbound_model,
            reasoning_effort.as_deref(),
            usage,
            latency_ms,
            None,
            is_streaming,
            status_code,
            Some(session_id),
            usage_request_id,
            None,
        )
        .await;
    });
}

pub(crate) fn usage_logging_enabled(state: &ProxyState) -> bool {
    state
        .config
        .try_read()
        .map(|config| config.enable_logging)
        .unwrap_or(true)
}

/// 内部使用量记录函数
///
/// `outbound_model` 是「按请求计价」模式的锚点：实际发往上游的模型
/// （路由接管映射后的真值，无映射时等于 request_model）。该模式的语义是
/// 「按代理发出的请求计价、不信任上游回显」，接管场景下发出的请求模型是
/// 映射后的 Y 而非客户端别名 X，按 X 计价会用错定价表行。
#[allow(clippy::too_many_arguments)]
pub(super) async fn log_usage_internal(
    state: &ProxyState,
    provider_id: &str,
    rates: crate::provider::BillingRates,
    speed: super::usage::codex_pricing::SpeedTier,
    app_type: &str,
    model: &str,
    request_model: &str,
    outbound_model: &str,
    reasoning_effort: Option<&str>,
    usage: TokenUsage,
    latency_ms: u64,
    first_token_ms: Option<u64>,
    is_streaming: bool,
    status_code: u16,
    session_id: Option<String>,
    request_id: Option<String>,
    stream_error: Option<(u16, String)>,
) {
    use super::usage::logger::UsageLogger;

    // Keep labelled agy streams visible even when the usage trailer never arrives.
    // The session importer can fill the same step later. Unlabelled successes
    // still belong to session import alone to avoid double billing.
    let request_id = if app_type == crate::app_config::AppType::Agy.as_str() {
        match request_id {
            Some(id) if is_streaming || usage.has_billable_tokens() => id,
            None if stream_error.is_some() && !usage.has_billable_tokens() => {
                format!("agy:sse:{}", uuid::Uuid::new_v4())
            }
            _ => return,
        }
    } else {
        let dedup_scope = super::usage::parser::dedup_scope_for_app(app_type, provider_id);
        request_id.unwrap_or_else(|| usage.dedup_request_id(dedup_scope))
    };

    log::debug!(
        "[{app_type}] 记录请求日志: id={request_id}, provider={provider_id}, model={model}, streaming={is_streaming}, status={status_code}, latency_ms={latency_ms}, first_token_ms={first_token_ms:?}, session={}, input={}, output={}, cache_read={}, cache_creation={}",
        session_id.as_deref().unwrap_or("none"),
        usage.input_tokens,
        usage.output_tokens,
        usage.cache_read_tokens,
        usage.cache_creation_tokens
    );

    // #7818：使用量写入要拿 Database 的单把 std::sync::Mutex<Connection> 并做
    // 磁盘 IO，同步执行会卡住 tokio worker，移到阻塞线程池执行。计费模式
    // 读取走同一把锁，一并移入。
    let db = state.db.clone();
    let provider_id = provider_id.to_string();
    let app_type = app_type.to_string();
    let model = model.to_string();
    let request_model = request_model.to_string();
    let outbound_model = outbound_model.to_string();
    let reasoning_effort = reasoning_effort.map(str::to_owned);
    let write = tokio::task::spawn_blocking(move || {
        let logger = UsageLogger::new(&db)
            .with_reasoning_effort(reasoning_effort.as_deref())
            .with_speed(speed)
            .with_stream_error(stream_error);
        let pricing_model_source = logger.resolve_pricing_model_source(&app_type);
        let pricing_model = if pricing_model_source == PRICING_SOURCE_REQUEST {
            outbound_model
        } else {
            model.clone()
        };
        logger.log_with_calculation(
            request_id,
            provider_id,
            rates,
            app_type,
            model,
            request_model,
            pricing_model,
            usage,
            latency_ms,
            first_token_ms,
            status_code,
            session_id,
            None, // provider_type
            is_streaming,
        )
    });
    if let Err(e) = write.await.unwrap_or_else(|e| {
        Err(crate::error::AppError::Database(format!(
            "usage 记录任务失败: {e}"
        )))
    }) {
        log::warn!("[USG-001] 记录使用量失败: {e}");
    }
}

/// Observe semantic completion of a compaction stream alongside usage collection.
#[derive(Default)]
struct SuccessTerminalTracker {
    failed: bool,
    chat_success: bool,
    anthropic_success: bool,
    chat_has_text: bool,
    chat_has_tools: bool,
    anthropic_has_text: bool,
    anthropic_has_tools: bool,
    responses_has_summary: bool,
    responses_has_tools: bool,
}

impl SuccessTerminalTracker {
    fn observe(&mut self, event_name: Option<&str>, data: &str) -> bool {
        if self.failed {
            return false;
        }
        if data.trim() == "[DONE]" {
            return std::mem::take(&mut self.chat_success);
        }
        let Ok(value) = serde_json::from_str::<Value>(data) else {
            return false;
        };
        let event_name = event_name.or_else(|| value.get("type").and_then(Value::as_str));
        if matches!(
            event_name,
            Some("error" | "response.failed" | "response.incomplete")
        ) || value.get("error").is_some_and(|error| !error.is_null())
        {
            self.failed = true;
            return false;
        }
        if matches!(
            event_name,
            Some("response.completed" | "response.compaction")
        ) || value.get("object").and_then(Value::as_str) == Some("response.compaction")
        {
            let response = value.get("response").unwrap_or(&value);
            return response_completed(response, true)
                && (responses_have_summary(response)
                    || (!self.responses_has_tools
                        && self.responses_has_summary
                        && !response
                            .get("output")
                            .and_then(Value::as_array)
                            .is_some_and(|items| items.iter().any(is_response_tool_call))));
        }
        if event_name == Some("response.output_item.done") {
            if let Some(item) = value.get("item") {
                self.responses_has_tools |= is_response_tool_call(item);
                self.responses_has_summary |=
                    !crate::proxy::providers::codex_compaction::summary_from_output_items(
                        std::iter::once(item),
                    )
                    .is_empty();
            }
        }
        if event_name == Some("content_block_start") {
            self.anthropic_has_tools |=
                value.pointer("/content_block/type").and_then(Value::as_str) == Some("tool_use");
            self.anthropic_has_text |= value
                .pointer("/content_block/text")
                .and_then(Value::as_str)
                .is_some_and(|text| !text.trim().is_empty());
        }
        if event_name == Some("content_block_delta")
            && value.pointer("/delta/type").and_then(Value::as_str) == Some("text_delta")
            && value
                .pointer("/delta/text")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
        {
            self.anthropic_has_text = true;
        }
        if event_name == Some("message_start") {
            self.anthropic_has_text = false;
            self.anthropic_has_tools = false;
            self.anthropic_success = false;
        }
        if event_name == Some("message_delta")
            && value.pointer("/delta/stop_reason").and_then(Value::as_str) == Some("end_turn")
        {
            self.anthropic_success = self.anthropic_has_text && !self.anthropic_has_tools;
        }
        if event_name == Some("message_stop") {
            return std::mem::take(&mut self.anthropic_success);
        }
        if let Some(choices) = value.get("choices").and_then(Value::as_array) {
            for choice in choices {
                let delta = choice.get("delta").unwrap_or(&Value::Null);
                self.chat_has_text |= chat_has_text(delta);
                if delta
                    .get("tool_calls")
                    .and_then(Value::as_array)
                    .is_some_and(|tools| !tools.is_empty())
                {
                    self.chat_has_tools = true;
                }
            }
            if !choices.is_empty()
                && choices.iter().all(|choice| {
                    choice.get("finish_reason").and_then(Value::as_str) == Some("stop")
                })
            {
                self.chat_success = self.chat_has_text && !self.chat_has_tools;
            }
        }
        false
    }
}

pub(crate) fn terminal_json_response_succeeded(bytes: &[u8]) -> bool {
    serde_json::from_slice::<Value>(bytes)
        .is_ok_and(|value| terminal_value_response_succeeded(&value))
}

pub(crate) fn terminal_value_response_succeeded(value: &Value) -> bool {
    if value.get("error").is_some_and(|error| !error.is_null())
        || value.get("type").and_then(Value::as_str) == Some("error")
    {
        return false;
    }
    if value.get("choices").is_some() {
        return chat_value_has_summary(value);
    }
    if value.get("stop_reason").is_some() {
        return value.get("stop_reason").and_then(Value::as_str) == Some("end_turn")
            && anthropic_value_has_summary(value);
    }
    let is_compact_object =
        value.get("object").and_then(Value::as_str) == Some("response.compaction");
    response_completed(value, is_compact_object) && responses_have_summary(value)
}

fn chat_has_text(message: &Value) -> bool {
    message.get("content").is_some_and(|content| match content {
        Value::String(text) => !text.trim().is_empty(),
        Value::Array(parts) => parts.iter().any(|part| {
            part.get("text")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
        }),
        _ => false,
    })
}

fn chat_value_has_summary(value: &Value) -> bool {
    value
        .get("choices")
        .and_then(Value::as_array)
        .is_some_and(|choices| {
            !choices.is_empty()
                && choices.iter().all(|choice| {
                    let message = choice.get("message").unwrap_or(&Value::Null);
                    matches!(
                        choice.get("finish_reason").and_then(Value::as_str),
                        Some("stop" | "end_turn" | "stop_sequence")
                    ) && chat_has_text(message)
                        && message
                            .get("tool_calls")
                            .and_then(Value::as_array)
                            .is_none_or(|calls| calls.is_empty())
                })
        })
}

fn anthropic_value_has_summary(value: &Value) -> bool {
    value
        .get("content")
        .and_then(Value::as_array)
        .is_some_and(|blocks| {
            !blocks
                .iter()
                .any(|block| block.get("type").and_then(Value::as_str) == Some("tool_use"))
                && blocks.iter().any(|block| {
                    block.get("type").and_then(Value::as_str) == Some("text")
                        && block
                            .get("text")
                            .and_then(Value::as_str)
                            .is_some_and(|text| !text.trim().is_empty())
                })
        })
}

fn response_completed(value: &Value, allow_missing_status: bool) -> bool {
    value.get("status").map_or(allow_missing_status, |status| {
        status.as_str() == Some("completed")
    }) && value.get("error").is_none_or(Value::is_null)
}

fn is_response_tool_call(item: &Value) -> bool {
    matches!(
        item.get("type").and_then(Value::as_str),
        Some("function_call" | "custom_tool_call" | "tool_search_call")
    )
}

fn responses_have_summary(value: &Value) -> bool {
    let is_compact_object =
        value.get("object").and_then(Value::as_str) == Some("response.compaction");
    value
        .get("output")
        .and_then(Value::as_array)
        .is_some_and(|items| {
            items.iter().any(|item| {
                crate::proxy::providers::codex_compaction::is_compaction_item(item)
                    && item
                        .get("encrypted_content")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty())
            }) || (!is_compact_object
                && !items.iter().any(is_response_tool_call)
                && !crate::proxy::providers::codex_compaction::summary_from_output_items(items)
                    .is_empty())
        })
}

struct SseBlockInspection {
    fire_terminal_hook: bool,
    push_event: Option<Value>,
}

/// Returns `true` when `event_text` has at most one SSE `data:` line, so scanning
/// `event_text` with `collector.should_collect(event_text)` cannot miss a keyword split
/// across multiple `data:` lines while allowing standard `event:\ndata:` frames
/// (Anthropic Messages & OpenAI Responses) to hit the zero-allocation fast-skip path.
#[inline]
fn has_at_most_one_data_line(event_text: &str) -> bool {
    let bytes = event_text.as_bytes();
    let mut data_lines = 0u8;
    let mut line_start = 0usize;
    let len = bytes.len();
    loop {
        if bytes[line_start..].starts_with(b"data:") {
            data_lines += 1;
            if data_lines > 1 {
                return false;
            }
        }
        let Some(rel) = bytes[line_start..]
            .iter()
            .position(|&b| b == b'\n' || b == b'\r')
        else {
            return true;
        };
        let mut next = line_start + rel;
        if bytes[next] == b'\r' && bytes.get(next + 1) == Some(&b'\n') {
            next += 2;
        } else {
            next += 1;
        }
        if next >= len {
            return true;
        }
        line_start = next;
    }
}

#[inline]
fn can_fast_skip_sse_event_block(
    event_text: &str,
    collector: &Option<SseUsageCollector>,
    has_terminal_hook: bool,
) -> bool {
    !has_terminal_hook
        && !log::log_enabled!(log::Level::Debug)
        && has_at_most_one_data_line(event_text)
        && collector.as_ref().is_none_or(|c| {
            c.has_first_output() && !c.needs_thought_observation() && !c.should_collect(event_text)
        })
}

fn inspect_sse_event_block_sync(
    tag: &'static str,
    event_text: &str,
    collector: &Option<SseUsageCollector>,
    has_terminal_hook: bool,
    terminal_tracker: &mut SuccessTerminalTracker,
) -> SseBlockInspection {
    if event_text.trim().is_empty() {
        return SseBlockInspection {
            fire_terminal_hook: false,
            push_event: None,
        };
    }
    // Hot-path fast skip: once TTFT is recorded, no terminal hook is pending, debug logging is off,
    // and this single-data event cannot match the usage filter, avoid line splitting and JSON parsing.
    if can_fast_skip_sse_event_block(event_text, collector, has_terminal_hook) {
        return SseBlockInspection {
            fire_terminal_hook: false,
            push_event: None,
        };
    }

    let lines = super::sse::split_sse_lines(event_text);
    let event_name = lines.iter().find_map(|line| strip_sse_field(line, "event"));
    let data_lines: Vec<&str> = lines
        .iter()
        .filter_map(|line| strip_sse_field(line, "data"))
        .collect();
    let fire_terminal_hook = if has_terminal_hook {
        let event_data = data_lines.join("\n");
        terminal_tracker.observe(event_name, &event_data)
    } else {
        false
    };
    if data_lines.is_empty() {
        return SseBlockInspection {
            fire_terminal_hook,
            push_event: None,
        };
    }
    let joined_owned;
    let data: &str = if data_lines.len() == 1 {
        data_lines[0]
    } else {
        joined_owned = data_lines.join("\n");
        &joined_owned
    };
    if let Some(c) = collector {
        c.observe_data(event_name, data);
    }
    let mut push_event = None;
    if data.trim() != "[DONE]" {
        let collected = match collector {
            Some(c) if c.should_collect(data) => match serde_json::from_str::<Value>(data) {
                Ok(json_value) => {
                    push_event = Some(json_value);
                    true
                }
                Err(_) => false,
            },
            _ => false,
        };
        log::trace!(
            "[{tag}] <<< SSE data: bytes={}, usage_collected={collected} (content omitted)",
            data.len()
        );
    } else {
        log::debug!("[{tag}] <<< SSE: [DONE]");
    }
    SseBlockInspection {
        fire_terminal_hook,
        push_event,
    }
}

/// 创建带日志记录和超时控制的透传流
pub(crate) fn create_logged_passthrough_stream_with_terminal_hook(
    stream: impl Stream<Item = Result<Bytes, std::io::Error>> + Send + 'static,
    tag: &'static str,
    usage_collector: Option<SseUsageCollector>,
    timeout_config: StreamingTimeoutConfig,
    connection_guard: Option<ActiveConnectionGuard>,
    terminal_hook: Option<crate::proxy::hyper_client::SuccessTerminalHook>,
) -> impl Stream<Item = Result<Bytes, std::io::Error>> + Send {
    create_logged_passthrough_stream_with_model_rewrite(
        stream,
        tag,
        usage_collector,
        timeout_config,
        connection_guard,
        terminal_hook,
        None,
    )
}

/// 创建带日志记录、超时控制及可选 Claude 响应 `model` 回写的透传流
pub(crate) fn create_logged_passthrough_stream_with_model_rewrite(
    stream: impl Stream<Item = Result<Bytes, std::io::Error>> + Send + 'static,
    tag: &'static str,
    usage_collector: Option<SseUsageCollector>,
    timeout_config: StreamingTimeoutConfig,
    connection_guard: Option<ActiveConnectionGuard>,
    terminal_hook: Option<crate::proxy::hyper_client::SuccessTerminalHook>,
    force_response_model: Option<String>,
) -> impl Stream<Item = Result<Bytes, std::io::Error>> + Send {
    create_logged_passthrough_stream_with_max_pending_bytes(
        stream,
        tag,
        usage_collector,
        timeout_config,
        connection_guard,
        terminal_hook,
        force_response_model,
        MAX_PENDING_SSE_BYTES,
        true,
    )
}

fn bytes_contain(haystack: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && haystack.windows(needle.len()).any(|w| w == needle)
}

/// 轻量级 O(N) 字节标记检测流式阶段（无需解析整段 JSON）：区分思考/保活与可见正文流式输出。
pub(crate) fn detect_sse_chunk_phase(bytes: &[u8]) -> Option<super::types::RequestPhase> {
    const STREAMING_MARKERS: &[&[u8]] = &[
        b"output_text.delta",
        b"\"text_delta\"",
        b"\"delta\":{\"content\":\"",
        b"\"delta\": {\"content\": \"",
        b"\"content_block_delta\"",
    ];
    const THINKING_MARKERS: &[&[u8]] = &[
        b"thinking_delta",
        b"reasoning_summary_text",
        b"reasoning_text",
        b"reasoning_content",
        b"\"thought\":true",
        b"\"thought\": true",
        b"\"type\":\"tool_use\"",
        b"function_call",
        b"response.in_progress",
        b"response.created",
        b": ready",
    ];
    if THINKING_MARKERS
        .iter()
        .any(|marker| bytes_contain(bytes, marker))
        && !bytes_contain(bytes, b"output_text.delta")
        && !bytes_contain(bytes, b"\"text_delta\"")
    {
        return Some(super::types::RequestPhase::Thinking);
    }
    if STREAMING_MARKERS
        .iter()
        .any(|marker| bytes_contain(bytes, marker))
    {
        return Some(super::types::RequestPhase::Streaming);
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn create_logged_passthrough_stream_with_max_pending_bytes(
    stream: impl Stream<Item = Result<Bytes, std::io::Error>> + Send + 'static,
    tag: &'static str,
    usage_collector: Option<SseUsageCollector>,
    timeout_config: StreamingTimeoutConfig,
    connection_guard: Option<ActiveConnectionGuard>,
    terminal_hook: Option<crate::proxy::hyper_client::SuccessTerminalHook>,
    force_response_model: Option<String>,
    max_pending_sse_bytes: usize,
    from_luchikey_gateway: bool,
) -> impl Stream<Item = Result<Bytes, std::io::Error>> + Send {
    async_stream::stream! {
        let conn_guard = connection_guard;
        let mut current_phase = super::types::RequestPhase::Waiting;
        if let Some(ref guard) = conn_guard {
            guard.set_phase(current_phase);
        }
        let mut error_sanitizer = SseErrorSanitizer::new_for_origin(
            max_pending_sse_bytes.min(MAX_PENDING_ERROR_SANITIZE_BYTES),
            from_luchikey_gateway,
        );
        let mut terminal_hook = terminal_hook;
        let mut terminal_tracker = SuccessTerminalTracker::default();
        let mut finish_guard = SseUsageFinishGuard::new(
            usage_collector,
            SseBuffer::with_max_pending_bytes(max_pending_sse_bytes),
            tag,
        );
        let force_model = force_response_model
            .map(|m| m.trim().to_string())
            .filter(|m| !m.is_empty() && !m.eq_ignore_ascii_case("unknown"));
        let mut rewrite_active = force_model.is_some();
        let inspect_sse_events = finish_guard.collector.is_some()
            || terminal_hook.is_some()
            || log::log_enabled!(log::Level::Debug);
        let mut sse_overflow_warned = false;
        let mut is_first_chunk = true;

        // 超时配置
        let first_byte_timeout = if timeout_config.first_byte_timeout > 0 {
            Some(Duration::from_secs(timeout_config.first_byte_timeout))
        } else {
            None
        };
        let idle_timeout = if timeout_config.idle_timeout > 0 {
            Some(Duration::from_secs(timeout_config.idle_timeout))
        } else {
            None
        };

        tokio::pin!(stream);

        loop {
            // 选择超时时间：首字节超时或静默期超时
            let timeout_duration = if is_first_chunk {
                first_byte_timeout
            } else {
                idle_timeout
            };

            let chunk_result = match timeout_duration {
                Some(duration) => {
                    match tokio::time::timeout(duration, stream.next()).await {
                        Ok(Some(chunk)) => Some(chunk),
                        Ok(None) => None, // 流结束
                        Err(_) => {
                            // 超时
                            let timeout_type = if is_first_chunk { "首字节" } else { "静默期" };
                            log::error!("[{tag}] 流式响应{}超时 ({}秒)", timeout_type, duration.as_secs());
                            yield Err(std::io::Error::other(format!("流式响应{timeout_type}超时")));
                            break;
                        }
                    }
                }
                None => stream.next().await, // 无超时限制
            };

            match chunk_result {
                Some(Ok(bytes)) => {
                    if is_first_chunk {
                        log::debug!(
                            "[{tag}] 已接收上游流式首包: bytes={}",
                            bytes.len()
                        );
                    }
                    is_first_chunk = false;
                    if current_phase != super::types::RequestPhase::Streaming {
                        if let Some(detected) = detect_sse_chunk_phase(&bytes) {
                            let should_advance = detected == super::types::RequestPhase::Streaming
                                || (current_phase == super::types::RequestPhase::Waiting
                                    && detected == super::types::RequestPhase::Thinking);
                            if should_advance {
                                current_phase = detected;
                                if let Some(ref guard) = conn_guard {
                                    guard.set_phase(current_phase);
                                }
                            }
                        }
                    }
                    if rewrite_active {
                        let client_model = force_model.as_deref().unwrap_or("");
                        // 仅在收到 `message_start` 前按完整 SSE event 边界缓冲改写，
                        // 处理完 `message_start` 后立即切回原生透传，避免阻塞后续单行心跳或
                        // 超大事件。
                        if let Err(e) = finish_guard.sse.try_push_bytes(&bytes) {
                            log::error!("[{tag}] SSE model rewrite buffer error: {e}");
                            yield Err(e);
                            break;
                        }
                        loop {
                            let step = {
                                let Some(block) = finish_guard.sse.next_block() else {
                                    break;
                                };
                                let inspection = inspect_sse_event_block_sync(
                                    tag,
                                    block,
                                    &finish_guard.collector,
                                    terminal_hook.is_some(),
                                    &mut terminal_tracker,
                                );
                                let is_message_start =
                                    super::sse::split_sse_lines(block)
                                        .iter()
                                        .find_map(|line| strip_sse_field(line, "event"))
                                        == Some("message_start")
                                        || block.contains("\"message_start\"");
                                let mut out =
                                    super::model_mapper::rewrite_anthropic_sse_event_block(
                                        block,
                                        client_model,
                                    );
                                out.push_str("\n\n");
                                let out_bytes = Bytes::from(out);
                                let out_bytes = if may_contain_sse_error_event(&out_bytes) {
                                    sanitize_sse_error_chunk(out_bytes, from_luchikey_gateway)
                                } else {
                                    out_bytes
                                };
                                (inspection, is_message_start, out_bytes)
                            };
                            let (inspection, is_message_start, out_bytes) = step;
                            if inspection.fire_terminal_hook {
                                if let Some(hook) = terminal_hook.take() {
                                    hook().await;
                                }
                            }
                            if let (Some(c), Some(event)) =
                                (&finish_guard.collector, inspection.push_event)
                            {
                                c.push(event).await;
                            }
                            yield Ok(out_bytes);
                            if is_message_start {
                                rewrite_active = false;
                                break;
                            }
                        }
                        if !rewrite_active {
                            let remainder = finish_guard.sse.take_pending_bytes();
                            if !remainder.is_empty() {
                                let remainder_bytes = Bytes::from(remainder);
                                if terminal_hook.is_some() {
                                    if inspect_sse_events {
                                        finish_guard.sse.push_bytes(&remainder_bytes);
                                        if finish_guard.sse.dropped_oversized_events() > 0
                                            && !sse_overflow_warned
                                        {
                                            sse_overflow_warned = true;
                                            log::warn!(
                                                "[{tag}] SSE inspection buffer exceeded {max_pending_sse_bytes} bytes; skipping oversized event(s) and resuming at next delimiter"
                                            );
                                        }
                                        loop {
                                            let inspection = {
                                                let Some(block) = finish_guard.sse.next_block()
                                                else {
                                                    break;
                                                };
                                                inspect_sse_event_block_sync(
                                                    tag,
                                                    block,
                                                    &finish_guard.collector,
                                                    terminal_hook.is_some(),
                                                    &mut terminal_tracker,
                                                )
                                            };
                                            if inspection.fire_terminal_hook {
                                                if let Some(hook) = terminal_hook.take() {
                                                    hook().await;
                                                }
                                            }
                                            if let (Some(c), Some(event)) =
                                                (&finish_guard.collector, inspection.push_event)
                                            {
                                                c.push(event).await;
                                            }
                                        }
                                    }
                                    for out in error_sanitizer
                                        .push(remainder_bytes)
                                        .into_iter()
                                        .flatten()
                                    {
                                        yield Ok(out);
                                    }
                                } else {
                                    if inspect_sse_events {
                                        finish_guard.pending_chunk = Some(remainder_bytes.clone());
                                    }
                                    for out in error_sanitizer
                                        .push(remainder_bytes)
                                        .into_iter()
                                        .flatten()
                                    {
                                        yield Ok(out);
                                    }
                                    if let Some(deferred) = finish_guard.pending_chunk.take() {
                                        finish_guard.sse.push_bytes(&deferred);
                                        if finish_guard.sse.dropped_oversized_events() > 0
                                            && !sse_overflow_warned
                                        {
                                            sse_overflow_warned = true;
                                            log::warn!(
                                                "[{tag}] SSE inspection buffer exceeded {max_pending_sse_bytes} bytes; skipping oversized event(s) and resuming at next delimiter"
                                            );
                                        }
                                        loop {
                                            let inspection = {
                                                let Some(block) = finish_guard.sse.next_block()
                                                else {
                                                    break;
                                                };
                                                inspect_sse_event_block_sync(
                                                    tag,
                                                    block,
                                                    &finish_guard.collector,
                                                    false,
                                                    &mut terminal_tracker,
                                                )
                                            };
                                            if let (Some(c), Some(event)) =
                                                (&finish_guard.collector, inspection.push_event)
                                            {
                                                c.push(event).await;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    } else if terminal_hook.is_some() {
                        if inspect_sse_events {
                            finish_guard.sse.push_bytes(&bytes);
                            if finish_guard.sse.dropped_oversized_events() > 0
                                && !sse_overflow_warned
                            {
                                sse_overflow_warned = true;
                                log::warn!(
                                    "[{tag}] SSE inspection buffer exceeded {max_pending_sse_bytes} bytes; skipping oversized event(s) and resuming at next delimiter"
                                );
                            }

                            // 尝试解析并记录完整的 SSE 事件（借用 &str，无每事件 block.to_string() 拷贝）
                            loop {
                                let inspection = {
                                    let Some(block) = finish_guard.sse.next_block() else {
                                        break;
                                    };
                                    inspect_sse_event_block_sync(
                                        tag,
                                        block,
                                        &finish_guard.collector,
                                        terminal_hook.is_some(),
                                        &mut terminal_tracker,
                                    )
                                };
                                if inspection.fire_terminal_hook {
                                    if let Some(hook) = terminal_hook.take() {
                                        hook().await;
                                    }
                                }
                                if let (Some(c), Some(event)) =
                                    (&finish_guard.collector, inspection.push_event)
                                {
                                    c.push(event).await;
                                }
                            }
                        }

                        for out in error_sanitizer.push(bytes).into_iter().flatten() {
                            yield Ok(out);
                        }
                    } else {
                        // 无 terminal_hook 时先向客户端 yield 原始 SSE 帧再解析大终结帧（如
                        // `response.completed` / `message_delta`），消除尾包 JSON 解析阻塞；
                        // `finish_guard.pending_chunk` 确保客户端在 yield 点直接断开也不丢用量。
                        if inspect_sse_events {
                            finish_guard.pending_chunk = Some(bytes.clone());
                        }
                        for out in error_sanitizer.push(bytes).into_iter().flatten() {
                            yield Ok(out);
                        }
                        if let Some(deferred) = finish_guard.pending_chunk.take() {
                            finish_guard.sse.push_bytes(&deferred);
                            if finish_guard.sse.dropped_oversized_events() > 0
                                && !sse_overflow_warned
                            {
                                sse_overflow_warned = true;
                                log::warn!(
                                    "[{tag}] SSE inspection buffer exceeded {max_pending_sse_bytes} bytes; skipping oversized event(s) and resuming at next delimiter"
                                );
                            }
                            loop {
                                let inspection = {
                                    let Some(block) = finish_guard.sse.next_block() else {
                                        break;
                                    };
                                    inspect_sse_event_block_sync(
                                        tag,
                                        block,
                                        &finish_guard.collector,
                                        false,
                                        &mut terminal_tracker,
                                    )
                                };
                                if let (Some(c), Some(event)) =
                                    (&finish_guard.collector, inspection.push_event)
                                {
                                    c.push(event).await;
                                }
                            }
                        }
                    }
                }
                Some(Err(e)) => {
                    let sanitized = sanitize_stream_error_for_log(&e.to_string());
                    log::error!("[{tag}] 流错误: {sanitized}");
                    yield Err(std::io::Error::other(sanitized));
                    break;
                }
                None => {
                    // The shared SSE parser also accepts a final event without a
                    // trailing blank line. Inspect this tail when rewriting models, when a
                    // protocol callback is present, or when collecting usage (Gemini puts
                    // usageMetadata in the last event); otherwise stay lazy.
                    if let Some(c) = finish_guard
                        .collector
                        .as_ref()
                        .filter(|_| finish_guard.sse.dropped_oversized_events() == 0)
                    {
                        c.upstream_ended();
                    }
                    if rewrite_active || terminal_hook.is_some() || finish_guard.collector.is_some()
                    {
                        let tail = finish_guard.sse.take_tail();
                        if !tail.trim().is_empty() {
                            // The callback is handled below, so only feed the collector here.
                            let inspection = inspect_sse_event_block_sync(
                                tag,
                                &tail,
                                &finish_guard.collector,
                                false,
                                &mut terminal_tracker,
                            );
                            if let (Some(c), Some(event)) =
                                (&finish_guard.collector, inspection.push_event)
                            {
                                c.push(event).await;
                            }
                            if terminal_hook.is_some() {
                                let tail_lines = super::sse::split_sse_lines(&tail);
                                let event_name = tail_lines
                                    .iter()
                                    .find_map(|line| strip_sse_field(line, "event"));
                                let event_data = tail_lines
                                    .iter()
                                    .filter_map(|line| strip_sse_field(line, "data"))
                                    .collect::<Vec<_>>()
                                    .join("\n");
                                if terminal_tracker.observe(event_name, &event_data)
                                    || (event_data.is_empty()
                                        && terminal_json_response_succeeded(tail.as_bytes()))
                                {
                                    if let Some(hook) = terminal_hook.take() {
                                        hook().await;
                                    }
                                }
                            }
                            if rewrite_active {
                                let client_model = force_model.as_deref().unwrap_or("");
                                let body = tail.trim_end_matches(['\r', '\n']);
                                let trailing = &tail[body.len()..];
                                let mut out =
                                    super::model_mapper::rewrite_anthropic_sse_event_block(
                                        body,
                                        client_model,
                                    );
                                out.push_str(trailing);
                                let out_bytes = Bytes::from(out);
                                let out_bytes = if may_contain_sse_error_event(&out_bytes) {
                                    sanitize_sse_error_chunk(out_bytes, from_luchikey_gateway)
                                } else {
                                    out_bytes
                                };
                                yield Ok(out_bytes);
                            }
                        } else if rewrite_active && !tail.is_empty() {
                            let tail_bytes = Bytes::from(tail);
                            let tail_bytes = if may_contain_sse_error_event(&tail_bytes) {
                                sanitize_sse_error_chunk(tail_bytes, from_luchikey_gateway)
                            } else {
                                tail_bytes
                            };
                            yield Ok(tail_bytes);
                        }
                    }
                    if let Some(buffered_error_tail) = error_sanitizer.flush() {
                        yield Ok(buffered_error_tail);
                    }
                    // Chat gateways can close cleanly after finish_reason without [DONE].
                    if terminal_tracker.chat_success && !terminal_tracker.failed {
                        if let Some(hook) = terminal_hook.take() {
                            hook().await;
                        }
                    }
                    // 流正常结束
                    break;
                }
            }
        }

        if let Some(c) = finish_guard.collector.take() {
            c.finish().await;
        }
        finish_guard.disarm();
    }
}

fn is_safe_diagnostic_header(name: &str) -> bool {
    matches!(
        name,
        "content-type"
            | "content-encoding"
            | "content-length"
            | "retry-after"
            | "cf-ray"
            | "x-request-id"
            | "request-id"
            | "x-correlation-id"
    ) || name.starts_with("x-ratelimit-")
        || name.starts_with("ratelimit-")
}

fn bounded_header_value(value: &axum::http::HeaderValue) -> Option<String> {
    let value = value.to_str().ok()?;
    let mut bounded = value.chars().take(160).collect::<String>();
    if value.chars().count() > 160 {
        bounded.push('…');
    }
    Some(bounded)
}

fn format_headers(headers: &HeaderMap) -> String {
    let mut entries = headers
        .keys()
        .map(|key| {
            let name = key.as_str();
            if !is_safe_diagnostic_header(name) {
                return name.to_string();
            }

            let values = headers
                .get_all(key)
                .iter()
                .filter_map(bounded_header_value)
                .collect::<Vec<_>>();
            if values.is_empty() {
                name.to_string()
            } else {
                format!("{name}={}", values.join("|"))
            }
        })
        .collect::<Vec<_>>();
    entries.sort();
    format!("[{}]", entries.join(", "))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_config::AppType;
    use crate::database::Database;
    use crate::error::AppError;
    use crate::provider::ProviderMeta;
    use rust_decimal::Decimal;
    use std::str::FromStr;
    use std::sync::Arc;

    #[tokio::test]
    async fn billing_multiplier_request_snapshot_survives_provider_change_and_delete(
    ) -> Result<(), AppError> {
        let db = Arc::new(Database::memory()?);
        seed_pricing(&db)?;
        insert_provider(
            &db,
            "snapshot",
            "claude",
            ProviderMeta {
                billing_multiplier: Some("0.5".into()),
                ..Default::default()
            },
        )?;
        let selected = db
            .get_provider_by_id("snapshot", &crate::app_config::AppType::Claude)?
            .unwrap();
        let rates = crate::provider::billing_rates(&selected);
        let state = build_state(db.clone());
        for (index, mutation) in [
            "UPDATE providers SET meta='{}' WHERE id='snapshot'",
            "DELETE FROM providers WHERE id='snapshot'",
        ]
        .iter()
        .enumerate()
        {
            {
                let conn = crate::database::lock_conn!(db.conn);
                conn.execute(mutation, [])?;
            }
            log_usage_internal(
                &state,
                "snapshot",
                rates,
                Default::default(),
                "claude",
                "resp-model",
                "resp-model",
                "resp-model",
                None,
                TokenUsage {
                    input_tokens: 1000000,
                    message_id: Some(format!("snapshot-{index}")),
                    ..Default::default()
                },
                1,
                None,
                index == 1,
                200,
                None,
                None,
                None,
            )
            .await;
        }
        let conn = crate::database::lock_conn!(db.conn);
        let rows: i64 = conn.query_row("SELECT COUNT(*) FROM proxy_request_logs WHERE provider_id='snapshot' AND cost_multiplier='0.5' AND CAST(total_cost_usd AS REAL)=0.5", [], |r| r.get(0))?;
        assert_eq!(rows, 2);
        Ok(())
    }

    #[test]
    fn sse_data_starts_output_skips_metadata_events() {
        // Common empty / keepalive / non-JSON payloads
        assert!(!sse_data_starts_output(Some("ping"), r#"{"type":"ping"}"#));
        assert!(!sse_data_starts_output(
            Some("keepalive"),
            r#"{"type":"keepalive"}"#
        ));
        assert!(!sse_data_starts_output(None, "[DONE]"));
        assert!(!sse_data_starts_output(None, "  "));
        assert!(!sse_data_starts_output(None, "not-json"));

        // Anthropic Messages API: skip lifecycle/empty shells, trigger on real content/thinking/tool starts
        assert!(!sse_data_starts_output(
            Some("message_start"),
            r#"{"type":"message_start","message":{"id":"msg_1","content":[]}}"#
        ));
        assert!(!sse_data_starts_output(
            Some("content_block_start"),
            r#"{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}"#
        ));
        assert!(!sse_data_starts_output(
            Some("content_block_delta"),
            r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":""}}"#
        ));
        assert!(!sse_data_starts_output(
            Some("content_block_delta"),
            r#"{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig"}}"#
        ));
        assert!(!sse_data_starts_output(
            Some("message_delta"),
            r#"{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":10}}"#
        ));
        assert!(!sse_data_starts_output(
            Some("message_stop"),
            r#"{"type":"message_stop"}"#
        ));
        assert!(sse_data_starts_output(
            Some("content_block_delta"),
            r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}"#
        ));
        assert!(sse_data_starts_output(
            Some("content_block_delta"),
            r#"{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"hmm"}}"#
        ));
        assert!(sse_data_starts_output(
            Some("content_block_delta"),
            r#"{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"a\":"}}"#
        ));
        assert!(sse_data_starts_output(
            Some("content_block_start"),
            r#"{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"t1","name":"ls"}}"#
        ));
        assert!(sse_data_starts_output(
            Some("content_block_start"),
            r#"{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}"#
        ));
        assert!(sse_data_starts_output(
            Some("content_block_start"),
            r#"{"type":"content_block_start","index":0,"content_block":{"type":"redacted_thinking","data":"abc"}}"#
        ));

        // OpenAI Responses API: skip created/in_progress/message shell/content_part.added/completed
        assert!(!sse_data_starts_output(
            Some("response.created"),
            r#"{"type":"response.created"}"#
        ));
        assert!(!sse_data_starts_output(
            None,
            r#"{"type":"response.in_progress","response":{}}"#
        ));
        assert!(!sse_data_starts_output(
            Some("response.output_item.added"),
            r#"{"type":"response.output_item.added","item":{"type":"message","role":"assistant","content":[]}}"#
        ));
        assert!(!sse_data_starts_output(
            Some("response.content_part.added"),
            r#"{"type":"response.content_part.added","part":{"type":"output_text","text":""}}"#
        ));
        assert!(!sse_data_starts_output(
            Some("response.output_text.delta"),
            r#"{"type":"response.output_text.delta","delta":""}"#
        ));
        assert!(!sse_data_starts_output(
            Some("response.completed"),
            r#"{"type":"response.completed","response":{"usage":{"output_tokens":5}}}"#
        ));
        assert!(!sse_data_starts_output(
            Some("response.failed"),
            r#"{"type":"response.failed","response":{"error":{"message":"boom"}}}"#
        ));
        assert!(sse_data_starts_output(
            Some("response.output_text.delta"),
            r#"{"type":"response.output_text.delta","delta":"hi"}"#
        ));
        assert!(sse_data_starts_output(
            Some("response.reasoning_text.delta"),
            r#"{"type":"response.reasoning_text.delta","delta":"step"}"#
        ));
        assert!(sse_data_starts_output(
            Some("response.reasoning.delta"),
            r#"{"type":"response.reasoning.delta","delta":"step"}"#
        ));
        assert!(sse_data_starts_output(
            Some("response.function_call_arguments.delta"),
            r#"{"type":"response.function_call_arguments.delta","delta":"{"}"#
        ));
        assert!(sse_data_starts_output(
            Some("response.output_item.added"),
            r#"{"type":"response.output_item.added","item":{"type":"reasoning","id":"rs_1"}}"#
        ));
        assert!(sse_data_starts_output(
            Some("response.output_item.added"),
            r#"{"type":"response.output_item.added","item":{"type":"function_call","id":"fc_1"}}"#
        ));

        // OpenAI Chat Completions API: skip empty choices / usage-only / empty delta chunks,
        // while keeping `delta.role` so hidden-reasoning models don't drop reasoning time (#9858).
        assert!(!sse_data_starts_output(
            None,
            r#"{"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":20}}"#
        ));
        assert!(!sse_data_starts_output(
            None,
            r#"{"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}"#
        ));
        assert!(sse_data_starts_output(
            None,
            r#"{"choices":[{"index":0,"delta":{"role":"assistant","content":""}}]}"#
        ));
        assert!(sse_data_starts_output(
            None,
            r#"{"choices":[{"delta":{"content":"hi"}}]}"#
        ));
        assert!(sse_data_starts_output(
            None,
            r#"{"choices":[{"delta":{"reasoning_content":"think"}}]}"#
        ));
        assert!(sse_data_starts_output(
            None,
            r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1"}]}}]}"#
        ));

        // Gemini API: skip empty candidates/parts/usage-only chunks, trigger on text or functionCall
        assert!(!sse_data_starts_output(
            None,
            r#"{"candidates":[{"content":{"parts":[]}}]}"#
        ));
        assert!(!sse_data_starts_output(
            None,
            r#"{"candidates":[{"content":{"parts":[{"text":""}]}}]}"#
        ));
        assert!(!sse_data_starts_output(
            None,
            r#"{"usageMetadata":{"promptTokenCount":10,"totalTokenCount":20}}"#
        ));
        assert!(sse_data_starts_output(
            None,
            r#"{"candidates":[{"content":{"parts":[{"text":"hi"}]}}]}"#
        ));
        assert!(sse_data_starts_output(
            None,
            r#"{"candidates":[{"content":{"parts":[{"thought":true,"text":"hmm"}]}}]}"#
        ));
        assert!(sse_data_starts_output(
            None,
            r#"{"candidates":[{"content":{"parts":[{"functionCall":{"name":"ls","args":{}}}]}}]}"#
        ));
    }

    /// 回归：Anthropic 流式响应在 `message_start` 后可能先经历模型思考/排队延迟才发出首个内容块，
    /// `first_token_ms` 必须落在首个真实内容事件上，不能提前记在 `message_start`。
    #[tokio::test]
    async fn first_token_ms_skips_anthropic_message_start_and_empty_text_block() {
        let start = std::time::Instant::now();
        let recorded = Arc::new(std::sync::Mutex::new(None));
        let recorded_in_cb = recorded.clone();
        let collector = SseUsageCollector::new(
            start,
            Some(super::super::handler_config::claude_stream_usage_event_filter),
            move |_events, first_token_ms| {
                *recorded_in_cb.lock().unwrap() =
                    Some((first_token_ms, start.elapsed().as_millis() as u64));
            },
        );

        let upstream = async_stream::stream! {
            yield Ok::<_, std::io::Error>(Bytes::from(
                "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_1\",\"content\":[],\"usage\":{\"input_tokens\":10,\"output_tokens\":0}}}\n\n",
            ));
            yield Ok(Bytes::from(
                "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
            ));
            tokio::time::sleep(Duration::from_millis(60)).await;
            yield Ok(Bytes::from(
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"hello\"}}\n\n",
            ));
            tokio::time::sleep(Duration::from_millis(60)).await;
            yield Ok(Bytes::from(
                "event: message_delta\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":120}}\n\n",
            ));
        };
        let stream = create_logged_passthrough_stream_with_terminal_hook(
            upstream,
            "test",
            Some(collector),
            StreamingTimeoutConfig {
                first_byte_timeout: 0,
                idle_timeout: 0,
            },
            None,
            None,
        );
        futures::pin_mut!(stream);
        while stream.next().await.is_some() {}

        let (first_token_ms, latency_ms) = recorded.lock().unwrap().expect("collector finished");
        let first_token_ms = first_token_ms.expect("first output recorded");
        assert!(
            first_token_ms >= 50,
            "expected first_token_ms after message_start delay, got {first_token_ms}"
        );
        assert!(
            latency_ms >= first_token_ms + 50,
            "first_token_ms={first_token_ms}, latency_ms={latency_ms}"
        );
    }

    /// 隐藏推理的耗时：上游先发一个不带内容的开头，过 80ms 才开始吐正文。
    const HIDDEN_REASONING_MS: u64 = 80;

    /// 把（已经转换过的）流交给收集器跑完，返回记下的 first_token_ms。
    async fn first_token_through(
        stream: impl futures::Stream<Item = Result<Bytes, std::io::Error>> + Send + 'static,
        converted_stream: bool,
    ) -> u64 {
        let start = std::time::Instant::now();
        let recorded = Arc::new(std::sync::Mutex::new(None));
        let recorded_in_cb = recorded.clone();
        let callback = move |_events, first_token_ms| {
            *recorded_in_cb.lock().unwrap() = Some(first_token_ms);
        };
        let collector = if converted_stream {
            SseUsageCollector::new_for_converted_stream(start, None, callback)
        } else {
            SseUsageCollector::new(start, None, callback)
        };
        let stream = create_logged_passthrough_stream_with_terminal_hook(
            stream,
            "test",
            Some(collector),
            StreamingTimeoutConfig {
                first_byte_timeout: 0,
                idle_timeout: 0,
            },
            None,
            None,
        );
        futures::pin_mut!(stream);
        while stream.next().await.is_some() {}
        let recorded = *recorded.lock().unwrap();
        recorded
            .expect("collector finished")
            .expect("first output recorded")
    }

    fn chat_hidden_reasoning_upstream(
    ) -> impl futures::Stream<Item = Result<Bytes, std::io::Error>> + Send + 'static {
        async_stream::stream! {
            yield Ok::<_, std::io::Error>(Bytes::from(
                "data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"\"}}]}\n\n",
            ));
            tokio::time::sleep(Duration::from_millis(HIDDEN_REASONING_MS)).await;
            yield Ok(Bytes::from(
                "data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"hello\"}}]}\n\n",
            ));
            yield Ok(Bytes::from(
                "data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":300,\"completion_tokens_details\":{\"reasoning_tokens\":250}}}\n\n",
            ));
            yield Ok(Bytes::from("data: [DONE]\n\n"));
        }
    }

    /// 回归：Claude Code 接 OpenAI Chat 上游、隐藏推理时，转换层要等正文才合成内容帧。
    /// 按内容帧算首字会把推理时间扣出生成窗口（分子却含推理 token），转换流必须
    /// 从第一个非元数据事件算。
    #[tokio::test]
    async fn converted_chat_to_anthropic_keeps_hidden_reasoning_in_generation_window() {
        let converted = first_token_through(
            super::super::providers::streaming::create_anthropic_sse_stream(
                chat_hidden_reasoning_upstream(),
            ),
            true,
        )
        .await;
        assert!(
            converted < HIDDEN_REASONING_MS,
            "converted stream first_token_ms={converted}"
        );
        // 对照：同一条流按内容帧判，首字被推到正文开始
        let semantic = first_token_through(
            super::super::providers::streaming::create_anthropic_sse_stream(
                chat_hidden_reasoning_upstream(),
            ),
            false,
        )
        .await;
        assert!(
            semantic >= HIDDEN_REASONING_MS,
            "semantic first_token_ms={semantic}"
        );
    }

    /// 回归：Claude Code 接 OpenAI Responses 上游、推理条目不带 summary 时，转换层
    /// 只在推理结束后才开 thinking 块；首字同样要从第一个非元数据事件算。
    #[tokio::test]
    async fn converted_responses_to_anthropic_keeps_hidden_reasoning_in_generation_window() {
        let upstream = async_stream::stream! {
            yield Ok::<_, std::io::Error>(Bytes::from(
                "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_1\",\"model\":\"m\",\"status\":\"in_progress\",\"output\":[]}}\n\n",
            ));
            yield Ok(Bytes::from(
                "event: response.output_item.added\ndata: {\"type\":\"response.output_item.added\",\"output_index\":0,\"item\":{\"id\":\"rs_1\",\"type\":\"reasoning\",\"summary\":[]}}\n\n",
            ));
            tokio::time::sleep(Duration::from_millis(HIDDEN_REASONING_MS)).await;
            yield Ok(Bytes::from(
                "event: response.output_item.done\ndata: {\"type\":\"response.output_item.done\",\"output_index\":0,\"item\":{\"id\":\"rs_1\",\"type\":\"reasoning\",\"summary\":[]}}\n\n",
            ));
            yield Ok(Bytes::from(
                "event: response.output_item.added\ndata: {\"type\":\"response.output_item.added\",\"output_index\":1,\"item\":{\"id\":\"msg_1\",\"type\":\"message\",\"role\":\"assistant\",\"content\":[]}}\n\n",
            ));
            yield Ok(Bytes::from(
                "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"item_id\":\"msg_1\",\"output_index\":1,\"content_index\":0,\"delta\":\"hello\"}\n\n",
            ));
            yield Ok(Bytes::from(
                "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_1\",\"model\":\"m\",\"status\":\"completed\",\"output\":[],\"usage\":{\"input_tokens\":10,\"output_tokens\":300,\"output_tokens_details\":{\"reasoning_tokens\":250}}}}\n\n",
            ));
        };
        let converted = first_token_through(
            super::super::providers::streaming_responses::create_anthropic_sse_stream_from_responses_with_web_search_options(
                upstream, None, None,
            ),
            true,
        )
        .await;
        assert!(
            converted < HIDDEN_REASONING_MS,
            "converted stream first_token_ms={converted}"
        );
    }

    /// 回归：上游 response.created 不带 usage 时，首个被 usage 过滤器收下的是
    /// 结尾的 completed；首 token 时间必须仍落在首个输出事件上。
    #[tokio::test]
    async fn first_token_ms_tracks_first_output_not_first_usage_event() {
        let start = std::time::Instant::now();
        let recorded = Arc::new(std::sync::Mutex::new(None));
        let recorded_in_cb = recorded.clone();
        let collector = SseUsageCollector::new(
            start,
            Some(super::super::handler_config::codex_stream_usage_event_filter),
            move |events, first_token_ms| {
                *recorded_in_cb.lock().unwrap() = Some((
                    events.len(),
                    first_token_ms,
                    start.elapsed().as_millis() as u64,
                ));
            },
        );

        let upstream = async_stream::stream! {
            yield Ok::<_, std::io::Error>(Bytes::from(
                "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{}}\n\n",
            ));
            tokio::time::sleep(Duration::from_millis(60)).await;
            yield Ok(Bytes::from(
                "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"hi\"}\n\n",
            ));
            tokio::time::sleep(Duration::from_millis(60)).await;
            yield Ok(Bytes::from(
                "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":1,\"output_tokens\":2}}}\n\n",
            ));
        };
        let stream = create_logged_passthrough_stream_with_terminal_hook(
            upstream,
            "test",
            Some(collector),
            StreamingTimeoutConfig {
                first_byte_timeout: 0,
                idle_timeout: 0,
            },
            None,
            None,
        );
        futures::pin_mut!(stream);
        while stream.next().await.is_some() {}

        let (collected, first_token_ms, latency_ms) =
            recorded.lock().unwrap().expect("collector finished");
        assert_eq!(collected, 1, "only the completed event carries usage");
        let first_token_ms = first_token_ms.expect("first output recorded");
        assert!(first_token_ms >= 50, "first_token_ms={first_token_ms}");
        assert!(
            latency_ms >= first_token_ms + 50,
            "first_token_ms={first_token_ms}, latency_ms={latency_ms}"
        );
    }

    #[test]
    fn format_headers_keeps_only_allowlisted_diagnostic_values() {
        let mut headers = HeaderMap::new();
        headers.insert("authorization", "Bearer super-secret".parse().unwrap());
        headers.insert("set-cookie", "session=cookie-secret".parse().unwrap());
        headers.insert("retry-after", "30".parse().unwrap());
        headers.insert("x-ratelimit-remaining", "2".parse().unwrap());
        headers.insert("cf-ray", "abc123-SJC".parse().unwrap());

        let formatted = format_headers(&headers);
        assert!(formatted.contains("authorization"), "{formatted}");
        assert!(formatted.contains("set-cookie"), "{formatted}");
        assert!(formatted.contains("retry-after=30"), "{formatted}");
        assert!(formatted.contains("x-ratelimit-remaining=2"), "{formatted}");
        assert!(formatted.contains("cf-ray=abc123-SJC"), "{formatted}");
        assert!(!formatted.contains("super-secret"), "{formatted}");
        assert!(!formatted.contains("cookie-secret"), "{formatted}");
    }

    #[tokio::test]
    async fn read_decoded_body_rejects_compressed_bomb_without_full_expansion() {
        // 128 MiB+1 全零 payload 的 gzip 只有 ~130 KiB：原始读取上限拦不住它，
        // 只有解压侧的有界解码能拒绝。若解码退化为"先完整展开再比较"，
        // 展开后长度 > MAX_RESPONSE_BODY_BYTES 的 payload 会成功返回（测试失败）。
        let payload = vec![0u8; MAX_RESPONSE_BODY_BYTES + 1];
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        std::io::Write::write_all(&mut encoder, &payload).unwrap();
        let compressed = encoder.finish().unwrap();
        assert!(compressed.len() < MAX_RESPONSE_BODY_BYTES);

        let mut headers = HeaderMap::new();
        headers.insert("content-encoding", "gzip".parse().unwrap());
        let response =
            ProxyResponse::buffered(http::StatusCode::OK, headers, Bytes::from(compressed));

        let result = read_decoded_body(response, "test", Duration::ZERO).await;
        assert!(
            matches!(result, Err(ProxyError::ResponseBodyTooLarge(_))),
            "压缩炸弹应被拒绝而不是完整展开: {:?}",
            result.map(|(_, _, body)| body.len())
        );
    }

    fn response_with_content_type(
        status: http::StatusCode,
        content_type: Option<&'static str>,
    ) -> ProxyResponse {
        let mut headers = HeaderMap::new();
        if let Some(content_type) = content_type {
            headers.insert("content-type", content_type.parse().unwrap());
        }
        ProxyResponse::buffered(status, headers, Bytes::new())
    }

    #[test]
    fn stream_request_without_content_type_is_treated_as_sse() {
        // chatgpt.com 的 Codex Responses 回包不带 Content-Type。
        let response = response_with_content_type(http::StatusCode::OK, None);
        assert!(is_sse_response(&response, true));
        assert!(!is_sse_response(&response, false));
    }

    #[test]
    fn declared_content_type_wins_over_stream_flag() {
        let sse = response_with_content_type(
            http::StatusCode::OK,
            Some("text/event-stream;charset=utf-8"),
        );
        assert!(is_sse_response(&sse, false));

        // 网关忽略 stream: true 时回的 JSON（无论标成什么）仍按整包解析用量。
        for content_type in ["application/json", "text/plain"] {
            let response = response_with_content_type(http::StatusCode::OK, Some(content_type));
            assert!(!is_sse_response(&response, true), "{content_type}");
        }
    }

    #[test]
    fn stream_request_error_without_content_type_stays_buffered() {
        let response = response_with_content_type(http::StatusCode::BAD_REQUEST, None);
        assert!(!is_sse_response(&response, true));
    }

    #[test]
    fn test_strip_sse_field_accepts_optional_space() {
        assert_eq!(
            super::strip_sse_field("data: {\"ok\":true}", "data"),
            Some("{\"ok\":true}")
        );
        assert_eq!(
            super::strip_sse_field("data:{\"ok\":true}", "data"),
            Some("{\"ok\":true}")
        );
        assert_eq!(
            super::strip_sse_field("event: message_start", "event"),
            Some("message_start")
        );
        assert_eq!(
            super::strip_sse_field("event:message_start", "event"),
            Some("message_start")
        );
        assert_eq!(super::strip_sse_field("id:1", "data"), None);
    }

    #[test]
    fn test_strip_hop_by_hop_response_headers_removes_standard_headers() {
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::CONNECTION,
            axum::http::HeaderValue::from_static("keep-alive"),
        );
        headers.insert(
            axum::http::header::HeaderName::from_static("keep-alive"),
            axum::http::HeaderValue::from_static("timeout=5"),
        );
        headers.insert(
            axum::http::header::TRANSFER_ENCODING,
            axum::http::HeaderValue::from_static("chunked"),
        );
        headers.insert(
            axum::http::header::HeaderName::from_static("proxy-connection"),
            axum::http::HeaderValue::from_static("keep-alive"),
        );
        headers.insert(
            axum::http::header::CONTENT_TYPE,
            axum::http::HeaderValue::from_static("application/json"),
        );
        headers.insert(
            axum::http::header::CONTENT_LENGTH,
            axum::http::HeaderValue::from_static("12"),
        );

        strip_hop_by_hop_response_headers(&mut headers);

        assert!(!headers.contains_key(axum::http::header::CONNECTION));
        assert!(!headers.contains_key("keep-alive"));
        assert!(!headers.contains_key(axum::http::header::TRANSFER_ENCODING));
        assert!(!headers.contains_key("proxy-connection"));
        assert_eq!(
            headers.get(axum::http::header::CONTENT_TYPE),
            Some(&axum::http::HeaderValue::from_static("application/json"))
        );
        assert_eq!(
            headers.get(axum::http::header::CONTENT_LENGTH),
            Some(&axum::http::HeaderValue::from_static("12"))
        );
    }

    #[test]
    fn test_strip_hop_by_hop_response_headers_removes_connection_listed_extensions() {
        let mut headers = HeaderMap::new();
        headers.append(
            axum::http::header::CONNECTION,
            axum::http::HeaderValue::from_static("x-trace-hop, x-debug-hop"),
        );
        headers.append(
            axum::http::header::CONNECTION,
            axum::http::HeaderValue::from_static("upgrade"),
        );
        headers.insert(
            axum::http::header::HeaderName::from_static("x-trace-hop"),
            axum::http::HeaderValue::from_static("trace"),
        );
        headers.insert(
            axum::http::header::HeaderName::from_static("x-debug-hop"),
            axum::http::HeaderValue::from_static("debug"),
        );
        headers.insert(
            axum::http::header::UPGRADE,
            axum::http::HeaderValue::from_static("websocket"),
        );
        headers.insert(
            axum::http::header::CONTENT_TYPE,
            axum::http::HeaderValue::from_static("text/event-stream"),
        );

        strip_hop_by_hop_response_headers(&mut headers);

        assert!(!headers.contains_key(axum::http::header::CONNECTION));
        assert!(!headers.contains_key("x-trace-hop"));
        assert!(!headers.contains_key("x-debug-hop"));
        assert!(!headers.contains_key(axum::http::header::UPGRADE));
        assert_eq!(
            headers.get(axum::http::header::CONTENT_TYPE),
            Some(&axum::http::HeaderValue::from_static("text/event-stream"))
        );
    }

    fn build_state(db: Arc<Database>) -> ProxyState {
        ProxyState::for_test(db)
    }

    fn seed_pricing(db: &Database) -> Result<(), AppError> {
        let conn = crate::database::lock_conn!(db.conn);
        conn.execute(
            "INSERT OR REPLACE INTO model_pricing (model_id, display_name, input_cost_per_million, output_cost_per_million)
             VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params!["resp-model", "Resp Model", "1.0", "0"],
        )
        .map_err(|e| AppError::Database(e.to_string()))?;
        conn.execute(
            "INSERT OR REPLACE INTO model_pricing (model_id, display_name, input_cost_per_million, output_cost_per_million)
             VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params!["req-model", "Req Model", "2.0", "0"],
        )
        .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(())
    }

    fn insert_provider(
        db: &Database,
        id: &str,
        app_type: &str,
        meta: ProviderMeta,
    ) -> Result<(), AppError> {
        let meta_json =
            serde_json::to_string(&meta).map_err(|e| AppError::Database(e.to_string()))?;
        let conn = crate::database::lock_conn!(db.conn);
        conn.execute(
            "INSERT INTO providers (id, app_type, name, settings_config, meta)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![id, app_type, "Test Provider", "{}", meta_json],
        )
        .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(())
    }

    #[tokio::test]
    async fn test_log_usage_ignores_legacy_multiplier_and_provider_overrides(
    ) -> Result<(), AppError> {
        let db = Arc::new(Database::memory()?);
        let app_type = "claude";

        db.set_pricing_model_source(&AppType::Claude, "response")
            .await?;
        seed_pricing(&db)?;
        {
            // 旧版写下的全局倍率仍留在列里，新版不再读取
            let conn = crate::database::lock_conn!(db.conn);
            conn.execute(
                "UPDATE proxy_config SET default_cost_multiplier = '1.5' WHERE app_type = ?1",
                [app_type],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
        }

        // 旧版的供应商级覆盖仍在 meta 里（给旧设备往返保留），新版不再读取
        let meta = ProviderMeta {
            cost_multiplier: Some("2".to_string()),
            pricing_model_source: Some("request".to_string()),
            ..ProviderMeta::default()
        };
        insert_provider(&db, "provider-1", app_type, meta)?;

        let state = build_state(db.clone());
        let usage = TokenUsage {
            input_tokens: 1_000_000,
            output_tokens: 0,
            cache_read_tokens: 0,
            cache_creation_tokens: 0,
            cache_creation_1h_tokens: 0,
            model: None,
            message_id: None,
        };

        log_usage_internal(
            &state,
            "provider-1",
            rust_decimal::Decimal::ONE.into(),
            Default::default(),
            app_type,
            "resp-model",
            "req-model",
            "req-model",
            None,
            usage,
            10,
            None,
            false,
            200,
            None,
            None,
            None,
        )
        .await;

        let conn = crate::database::lock_conn!(db.conn);
        let (total_cost, cost_multiplier): (String, String) = conn
            .query_row(
                "SELECT total_cost_usd, cost_multiplier
                 FROM proxy_request_logs WHERE provider_id = ?1",
                ["provider-1"],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        assert_eq!(Decimal::from_str(&cost_multiplier).unwrap(), Decimal::ONE);
        // 按全局的「返回模型」计价：resp-model $1/M，不乘倍率
        assert_eq!(
            Decimal::from_str(&total_cost).unwrap(),
            Decimal::from_str("1").unwrap()
        );
        Ok(())
    }

    /// 非流式仍只记带会话 ID 和用量的请求。
    #[tokio::test]
    async fn agy_non_stream_usage_is_logged_only_under_the_session_log_id() -> Result<(), AppError>
    {
        let db = Arc::new(Database::memory()?);
        let state = build_state(db.clone());
        let usage = TokenUsage {
            input_tokens: 10,
            output_tokens: 2,
            ..Default::default()
        };
        for (id, usage) in [
            (None, usage.clone()),
            (Some("agy:s:2"), TokenUsage::default()),
            (Some("agy:s:4"), usage),
        ] {
            log_usage_internal(
                &state,
                "packy",
                rust_decimal::Decimal::ONE.into(),
                Default::default(),
                "agy",
                "gemini-4-argon",
                "gemini-4-argon",
                "gemini-4-argon",
                None,
                usage,
                10,
                None,
                false,
                200,
                Some("session".into()),
                id.map(str::to_string),
                None,
            )
            .await;
        }
        let conn = crate::database::lock_conn!(db.conn);
        let ids: Vec<String> = conn
            .prepare("SELECT request_id FROM proxy_request_logs")
            .and_then(|mut stmt| {
                stmt.query_map([], |row| row.get(0))?
                    .collect::<Result<_, _>>()
            })
            .map_err(|e| AppError::Database(e.to_string()))?;
        assert_eq!(ids, ["agy:s:4"]);
        Ok(())
    }

    #[tokio::test]
    async fn test_request_pricing_mode_anchors_to_outbound_model() -> Result<(), AppError> {
        let db = Arc::new(Database::memory()?);
        let app_type = "claude";

        db.set_pricing_model_source(&AppType::Claude, "request")
            .await?;
        seed_pricing(&db)?;
        {
            let conn = crate::database::lock_conn!(db.conn);
            conn.execute(
                "INSERT OR REPLACE INTO model_pricing (model_id, display_name, input_cost_per_million, output_cost_per_million)
                 VALUES ('outbound-model', 'Outbound Model', '4.0', '0')",
                [],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
        }

        insert_provider(&db, "provider-3", app_type, ProviderMeta::default())?;

        let state = build_state(db.clone());
        let usage = TokenUsage {
            input_tokens: 1_000_000,
            output_tokens: 0,
            cache_read_tokens: 0,
            cache_creation_tokens: 0,
            cache_creation_1h_tokens: 0,
            model: None,
            message_id: None,
        };

        // 路由接管场景：客户端请求 req-model（$2/M），代理实际发出 outbound-model
        // （$4/M），上游回显 resp-model。「按请求计价」必须锚定实际发出的模型。
        log_usage_internal(
            &state,
            "provider-3",
            rust_decimal::Decimal::ONE.into(),
            Default::default(),
            app_type,
            "resp-model",
            "req-model",
            "outbound-model",
            None,
            usage,
            10,
            None,
            false,
            200,
            None,
            None,
            None,
        )
        .await;

        let conn = crate::database::lock_conn!(db.conn);
        let (model, request_model, total_cost): (String, String, String) = conn
            .query_row(
                "SELECT model, request_model, total_cost_usd
                 FROM proxy_request_logs WHERE provider_id = ?1",
                ["provider-3"],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        // model / request_model 列不受计价锚点影响
        assert_eq!(model, "resp-model");
        assert_eq!(request_model, "req-model");
        // 按 outbound-model（$4/M）计价，而不是 req-model（$2/M）或 resp-model（$1/M）
        assert_eq!(
            Decimal::from_str(&total_cost).unwrap(),
            Decimal::from_str("4").unwrap()
        );
        Ok(())
    }

    #[tokio::test]
    async fn test_claude_desktop_inherits_claude_pricing_source() -> Result<(), AppError> {
        use crate::proxy::usage::logger::UsageLogger;

        let db = Arc::new(Database::memory()?);

        // proxy_config 没有 claude-desktop 行；它的计费模式必须继承 claude，
        // 而不是静默落回工厂默认（response）
        db.set_pricing_model_source(&AppType::Claude, "request")
            .await?;

        let logger = UsageLogger::new(&db);
        let source = logger.resolve_pricing_model_source("claude-desktop");

        assert_eq!(source, "request");
        Ok(())
    }

    // #7818 回归闸门：使用量写入必须离开异步执行器线程。
    // Database 全局只有单把 std::sync::Mutex<Connection>，先让专用线程占住
    // 这把锁模拟慢盘/竞争。修复前，log_usage_internal 会在当前 tokio worker
    // 上同步等锁，单线程（current_thread）运行时被整个卡死，下方的心跳
    // sleep 只能在锁释放（约 500ms）后才会醒来；修复后写入走阻塞线程池，
    // sleep 照常在 100ms 触发。
    #[tokio::test]
    async fn log_usage_write_does_not_block_the_async_runtime() -> Result<(), AppError> {
        use std::thread;
        use std::time::{Duration, Instant};

        let db = Arc::new(Database::memory()?);
        let app_type = "claude";

        db.set_pricing_model_source(&AppType::Claude, "response")
            .await?;
        seed_pricing(&db)?;
        insert_provider(&db, "provider-busy", app_type, ProviderMeta::default())?;

        let state = build_state(db.clone());
        let usage = TokenUsage {
            input_tokens: 1_000_000,
            output_tokens: 0,
            cache_read_tokens: 0,
            cache_creation_tokens: 0,
            cache_creation_1h_tokens: 0,
            model: None,
            message_id: None,
        };

        let (locked_tx, locked_rx) = std::sync::mpsc::channel();
        let blocker_db = db.clone();
        let blocker = thread::spawn(move || {
            let _guard = blocker_db.conn.lock().expect("占锁失败");
            locked_tx.send(()).expect("通知占锁失败");
            // 无论被测代码走哪条路径都定时释放，测试不会挂死
            thread::sleep(Duration::from_millis(500));
        });
        locked_rx.recv().expect("接收占锁通知失败");

        let writer = tokio::spawn(async move {
            log_usage_internal(
                &state,
                "provider-busy",
                rust_decimal::Decimal::ONE.into(),
                Default::default(),
                app_type,
                "resp-model",
                "req-model",
                "req-model",
                None,
                usage,
                10,
                None,
                false,
                200,
                None,
                None,
                None,
            )
            .await;
        });

        let start = Instant::now();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let heartbeat = start.elapsed();
        blocker.join().expect("占锁线程 panic");
        writer.await.expect("使用量写入任务 panic");

        assert!(
            heartbeat < Duration::from_millis(300),
            "使用量写入阻塞了异步执行器 {heartbeat:?}（应移到阻塞线程池执行）"
        );

        // 锁释放后记录最终仍要落库
        let conn = crate::database::lock_conn!(db.conn);
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM proxy_request_logs WHERE provider_id = ?1",
                ["provider-busy"],
                |row| row.get(0),
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
        assert_eq!(count, 1);
        Ok(())
    }

    async fn agy_context(state: &ProxyState) -> RequestContext {
        use crate::mode::stack::StackTarget;
        use crate::provider::Provider;
        let target = StackTarget {
            provider: Provider::with_id("p".into(), "P".into(), serde_json::json!({}), None),
            upstream_model: "gemini".into(),
            original_model: "gemini".into(),
        };
        RequestContext::new(
            state,
            &Value::Null,
            &HeaderMap::new(),
            AppType::Agy,
            "Antigravity",
            "agy",
            Some(target),
        )
        .await
        .unwrap()
    }

    async fn wait_for_request_log(
        db: &Database,
        id: &str,
    ) -> crate::services::usage_stats::RequestLogDetail {
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if let Some(row) = db.get_request_detail(id).unwrap() {
                    break row;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("missing stream log {id}"))
    }

    #[tokio::test]
    async fn agy_gemini_stream_logs_inner_error_without_changing_the_wire() {
        use crate::proxy::handler_config::GEMINI_PARSER_CONFIG;
        let db = Arc::new(Database::memory().unwrap());
        let state = build_state(db.clone());
        let mut ctx = agy_context(&state).await;
        let thought = "data: {\"candidates\":[{\"content\":{\"parts\":[{\"thought\":true,\"text\":\"private\"}]}}]}\n\n";
        let error = "data: {\"error\":{\"code\":429,\"status\":\"RESOURCE_EXHAUSTED\",\"message\":\"private\"}}\n\n";
        let usage =
            "data: {\"usageMetadata\":{\"promptTokenCount\":10,\"totalTokenCount\":13}}\n\n";
        let stop = "data: {\"candidates\":[{\"finishReason\":\"STOP\"}]}\n\n";
        let early = Some("HTTP 200 / SSE ended without finishReason");
        for (step, tail, status, input, reason) in [
            (1, error.to_owned(), 429, 0, Some("HTTP 200 / SSE 429")),
            (
                3,
                format!("{usage}{error}"),
                429,
                10,
                Some("HTTP 200 / SSE 429"),
            ),
            (5, format!("{stop}{usage}"), 200, 10, None),
            (7, stop.to_owned(), 200, 0, None),
            (9, usage.to_owned(), 502, 10, early),
            (11, String::new(), 502, 0, early),
        ] {
            let id = format!("agy:s:{step}");
            ctx.usage_request_id = Some(id.clone());
            let wire = format!("{thought}{tail}");
            let chunks = wire
                .as_bytes()
                .chunks(17)
                .map(|c| Ok(Bytes::copy_from_slice(c)))
                .collect::<Vec<_>>();
            let response = ProxyResponse::streamed(
                http::StatusCode::OK,
                HeaderMap::new(),
                futures::stream::iter(chunks),
            );
            let response =
                handle_streaming(response, &ctx, &state, &GEMINI_PARSER_CONFIG, None).await;
            assert_eq!(response.status(), 200);
            let bytes = axum::body::to_bytes(response.into_body(), 4096)
                .await
                .unwrap();
            assert_eq!(bytes.as_ref(), wire.as_bytes());
            let row = wait_for_request_log(&db, &id).await;
            assert_eq!((row.status_code, row.input_tokens), (status, input));
            assert_eq!(row.error_message.as_deref(), reason);
        }

        // The client hanging up mid-thought is not the upstream ending early.
        ctx.usage_request_id = Some("agy:s:13".into());
        let endless = futures::stream::iter([Ok(Bytes::from(thought))])
            .chain(futures::stream::pending::<Result<Bytes, std::io::Error>>());
        let response = ProxyResponse::streamed(http::StatusCode::OK, HeaderMap::new(), endless);
        let response = handle_streaming(response, &ctx, &state, &GEMINI_PARSER_CONFIG, None).await;
        let mut body = response.into_body().into_data_stream();
        body.next().await.unwrap().unwrap();
        drop(body);
        let row = wait_for_request_log(&db, "agy:s:13").await;
        assert_eq!((row.status_code, row.error_message), (200, None));
    }

    /// hyper stops reading a body once Content-Length bytes are written, so this has to go
    /// over a real connection: draining the body in-process always reaches its end.
    #[tokio::test]
    async fn stream_with_upstream_content_length_is_still_read_to_its_end() {
        use crate::proxy::handler_config::GEMINI_PARSER_CONFIG;
        let db = Arc::new(Database::memory().unwrap());
        let state = build_state(db.clone());
        let mut ctx = agy_context(&state).await;
        let thought =
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"thought\":true,\"text\":\"t\"}]}}]}\n\n";
        // The last event has no trailing blank line.
        let unterminated = "data: {\"candidates\":[{\"finishReason\":\"STOP\"}]}\n\ndata: {\"usageMetadata\":{\"promptTokenCount\":10,\"totalTokenCount\":13}}";
        for (id, wire, status, input) in [
            ("agy:s:1", thought, 502, 0),
            ("agy:s:3", "", 200, 0),
            ("agy:s:5", unterminated, 200, 10),
        ] {
            ctx.usage_request_id = Some(id.into());
            let mut headers = HeaderMap::new();
            headers.insert("content-type", "text/event-stream".parse().unwrap());
            headers.insert("content-length", wire.len().into());
            let upstream = ProxyResponse::streamed(
                http::StatusCode::OK,
                headers,
                futures::stream::iter([Ok(Bytes::from(wire))]),
            );
            let response =
                handle_streaming(upstream, &ctx, &state, &GEMINI_PARSER_CONFIG, None).await;

            let reply = Arc::new(std::sync::Mutex::new(Some(response)));
            let app = axum::Router::new().fallback(move || {
                let response = reply.lock().unwrap().take().unwrap();
                async move { response }
            });
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let client = reqwest::Client::builder().no_proxy().build().unwrap();
            let received = client.get(url).send().await.unwrap();
            assert_eq!(received.status(), 200);
            assert_eq!(received.headers()["content-type"], "text/event-stream");
            assert_eq!(received.text().await.unwrap(), wire);

            let row = wait_for_request_log(&db, id).await;
            assert_eq!((row.status_code, row.input_tokens), (status, input), "{id}");
            server.abort();
        }
    }

    /// Gemini `alt=sse` 流式响应（Antigravity 等 Gemini 客户端）经透传流后，
    /// 尾 chunk 的 usageMetadata 必须能被收集并解析成 token usage。
    #[tokio::test]
    async fn gemini_sse_stream_feeds_collector_and_parses_usage() {
        use crate::proxy::handler_config::GEMINI_PARSER_CONFIG;
        use crate::proxy::usage::parser::TokenUsage;
        use futures::StreamExt;

        let sse_body = concat!(
            "data: {\"responseId\":\"resp_1\",\"modelVersion\":\"gemini-3.8-flash\",\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"he\"}]}}]}\n\n",
            "data: {\"responseId\":\"resp_1\",\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"llo\"}]}}]}\n\n",
            "data: {\"responseId\":\"resp_1\",\"candidates\":[],\"usageMetadata\":{\"promptTokenCount\":258,\"totalTokenCount\":277,\"cachedContentTokenCount\":160}}\n\n",
        );

        let collected = Arc::new(std::sync::Mutex::new(Vec::new()));
        let collector = SseUsageCollector::new(
            std::time::Instant::now(),
            GEMINI_PARSER_CONFIG.stream_event_filter,
            {
                let collected = collected.clone();
                move |events, _| {
                    *collected.lock().unwrap() = events;
                }
            },
        );

        let stream = futures::stream::iter(vec![Ok::<_, std::io::Error>(
            sse_body.as_bytes().to_vec().into(),
        )]);
        let passthrough = create_logged_passthrough_stream_with_terminal_hook(
            stream,
            "test",
            Some(collector),
            StreamingTimeoutConfig {
                first_byte_timeout: 0,
                idle_timeout: 0,
            },
            None,
            None,
        );
        futures::pin_mut!(passthrough);
        while let Some(chunk) = passthrough.next().await {
            chunk.expect("passthrough chunk");
        }

        let events = collected.lock().unwrap().clone();
        assert_eq!(
            events.len(),
            2,
            "含 modelVersion 的首 chunk 与含 usageMetadata 的尾 chunk 都应被收集: {events:?}"
        );
        let usage =
            TokenUsage::from_gemini_stream_chunks(&events).expect("Gemini 流式 usage 应可解析");
        assert_eq!(usage.input_tokens, 258);
        assert_eq!(usage.output_tokens, 19);
        assert_eq!(usage.cache_read_tokens, 160);
        assert_eq!(usage.model.as_deref(), Some("gemini-3.8-flash"));
        assert_eq!(usage.message_id.as_deref(), Some("resp_1"));
    }

    #[tokio::test]
    async fn sse_usage_collector_bounds_events_and_preserves_head_and_tail() {
        let collected = Arc::new(std::sync::Mutex::new(Vec::new()));
        let collector = SseUsageCollector::new(std::time::Instant::now(), None, {
            let collected = collected.clone();
            move |events, _| {
                *collected.lock().unwrap() = events;
            }
        });

        let total = 1200usize;
        collector
            .push(serde_json::json!({
                "type": "message_start",
                "index": 0,
                "message": {
                    "id": "msg_1",
                    "model": "claude-sonnet-4-5",
                    "usage": { "input_tokens": 123 }
                }
            }))
            .await;
        for i in 1..(total - 1) {
            collector
                .push(serde_json::json!({
                    "type": "content_block_delta",
                    "index": i
                }))
                .await;
        }
        collector
            .push(serde_json::json!({
                "type": "message_delta",
                "index": total - 1,
                "usage": { "output_tokens": 45 }
            }))
            .await;

        collector.finish().await;

        let events = collected.lock().unwrap().clone();
        assert_eq!(events.len(), MAX_HEAD_USAGE_EVENTS + MAX_TAIL_USAGE_EVENTS);
        let retained_indices: Vec<usize> = events
            .iter()
            .map(|e| e["index"].as_u64().unwrap() as usize)
            .collect();
        let expected_head: Vec<usize> = (0..MAX_HEAD_USAGE_EVENTS).collect();
        let expected_tail: Vec<usize> = ((total - MAX_TAIL_USAGE_EVENTS)..total).collect();
        assert_eq!(&retained_indices[..MAX_HEAD_USAGE_EVENTS], expected_head);
        assert_eq!(&retained_indices[MAX_HEAD_USAGE_EVENTS..], expected_tail);

        let usage = TokenUsage::from_claude_stream_events(&events).expect("usage parsed");
        assert_eq!(usage.input_tokens, 123);
        assert_eq!(usage.output_tokens, 45);
        assert_eq!(usage.model.as_deref(), Some("claude-sonnet-4-5"));
        assert_eq!(usage.message_id.as_deref(), Some("msg_1"));
    }

    #[tokio::test]
    async fn logged_passthrough_stream_keeps_client_bytes_and_resumes_after_overflow() {
        let head = Bytes::from("data: {\"type\":\"message_start\"}\n\n");
        let blob = "a".repeat(2048);
        let giant_event = Bytes::from(format!("data: {{\"blob\":\"{blob}\"}}\n\n"));
        let tail = Bytes::from("data: {\"type\":\"message_delta\"}\n\n");
        let done = Bytes::from("data: [DONE]\n\n");
        let expected_len = head.len() + giant_event.len() + tail.len() + done.len();

        let collected = Arc::new(std::sync::Mutex::new(Vec::new()));
        let collector = SseUsageCollector::new(std::time::Instant::now(), None, {
            let collected = collected.clone();
            move |events, _| {
                *collected.lock().unwrap() = events;
            }
        });

        let upstream = futures::stream::iter(vec![
            Ok::<_, std::io::Error>(head),
            Ok(giant_event),
            Ok(tail),
            Ok(done),
        ]);
        let passthrough = create_logged_passthrough_stream_with_max_pending_bytes(
            upstream,
            "test",
            Some(collector),
            StreamingTimeoutConfig {
                first_byte_timeout: 0,
                idle_timeout: 0,
            },
            None,
            None,
            None,
            1024,
            true,
        );
        futures::pin_mut!(passthrough);
        let mut client_bytes = 0usize;
        while let Some(chunk) = passthrough.next().await {
            client_bytes += chunk.expect("client passthrough chunk").len();
        }

        assert_eq!(client_bytes, expected_len);
        let events = collected.lock().unwrap().clone();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["type"], "message_start");
        assert_eq!(events[1]["type"], "message_delta");
    }

    #[tokio::test]
    async fn logged_passthrough_stream_collects_large_image_generation_completed_usage() {
        use crate::proxy::handler_config::codex_stream_usage_event_filter;

        let b64_image = "A".repeat(5 * 1024 * 1024);
        let mut payload = String::with_capacity(5 * 1024 * 1024 + 256);
        payload.push_str("event: image_generation.completed\n");
        payload.push_str("data: {\"type\":\"image_generation.completed\",\"b64_json\":\"");
        payload.push_str(&b64_image);
        payload.push_str("\",\"usage\":{\"input_tokens\":120,\"output_tokens\":450}}\n\n");
        let expected_len = payload.len();
        let chunks: Vec<Result<Bytes, std::io::Error>> = payload
            .as_bytes()
            .chunks(64 * 1024)
            .map(|chunk| Ok(Bytes::copy_from_slice(chunk)))
            .collect();

        let collected = Arc::new(std::sync::Mutex::new(Vec::new()));
        let collector = SseUsageCollector::new(
            std::time::Instant::now(),
            Some(codex_stream_usage_event_filter),
            {
                let collected = collected.clone();
                move |events, _| {
                    *collected.lock().unwrap() = events;
                }
            },
        );

        let passthrough = create_logged_passthrough_stream_with_terminal_hook(
            futures::stream::iter(chunks),
            "test",
            Some(collector),
            StreamingTimeoutConfig {
                first_byte_timeout: 0,
                idle_timeout: 0,
            },
            None,
            None,
        );
        futures::pin_mut!(passthrough);
        let mut client_bytes = 0usize;
        while let Some(chunk) = passthrough.next().await {
            client_bytes += chunk.expect("client passthrough chunk").len();
        }

        assert_eq!(client_bytes, expected_len);
        let events = collected.lock().unwrap().clone();
        assert_eq!(events.len(), 1);
        let usage = TokenUsage::from_codex_stream_events_auto(&events).expect("usage parsed");
        assert_eq!(usage.input_tokens, 120);
        assert_eq!(usage.output_tokens, 450);
    }

    #[tokio::test]
    async fn logged_passthrough_stream_rewrites_claude_model_after_usage_collection() {
        let sse = concat!(
            "event: message_start\n",
            "data: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_1\",\"type\":\"message\",\"role\":\"assistant\",\"model\":\"grok-4.5-build-free\",\"content\":[],\"usage\":{\"input_tokens\":100,\"output_tokens\":1}}}\n\n",
            "event: content_block_start\n",
            "data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\",\"signature\":\"sig_keep\"}}\n\n",
            "event: message_delta\n",
            "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":25}}\n\n",
        );
        // 故意按小字节切分，验证跨 chunk 半包 JSON 能正确重组与改写
        let chunks: Vec<Result<Bytes, std::io::Error>> = sse
            .as_bytes()
            .chunks(19)
            .map(|c| Ok(Bytes::copy_from_slice(c)))
            .collect();

        let collected = Arc::new(std::sync::Mutex::new(Vec::new()));
        let collector = SseUsageCollector::new(
            std::time::Instant::now(),
            Some(crate::proxy::handler_config::claude_stream_usage_event_filter),
            {
                let collected = collected.clone();
                move |events, _| {
                    *collected.lock().unwrap() = events;
                }
            },
        );

        let stream = create_logged_passthrough_stream_with_model_rewrite(
            futures::stream::iter(chunks),
            "Claude",
            Some(collector),
            StreamingTimeoutConfig {
                first_byte_timeout: 0,
                idle_timeout: 0,
            },
            None,
            None,
            Some("claude-fable-5".to_string()),
        );
        futures::pin_mut!(stream);
        let mut out = Vec::new();
        while let Some(chunk) = stream.next().await {
            out.extend_from_slice(&chunk.expect("rewritten SSE chunk"));
        }
        let emitted = String::from_utf8(out).expect("valid utf8 SSE");

        // 客户端收到的是改写后的 client request model，且 thinking/signature 完整保留
        assert!(emitted.contains("\"model\":\"claude-fable-5\""));
        assert!(!emitted.contains("grok-4.5-build-free"));
        assert!(emitted.contains("\"signature\":\"sig_keep\""));

        // usage 收集器看到的仍是上游真实 model，计费与日志不受改写影响
        let events = collected.lock().unwrap().clone();
        let usage = TokenUsage::from_claude_stream_events(&events).expect("usage parsed");
        assert_eq!(usage.model.as_deref(), Some("grok-4.5-build-free"));
        assert_eq!(usage.input_tokens, 100);
        assert_eq!(usage.output_tokens, 25);
    }

    #[tokio::test]
    async fn codex_proxy_bills_reported_tier_before_request_for_json_and_sse() {
        use crate::app_config::AppType;
        use crate::mode::stack::StackTarget;
        use crate::provider::Provider;
        use crate::proxy::handler_config::CODEX_PARSER_CONFIG;
        use http_body_util::BodyExt;
        use serde_json::json;

        let model = "gpt-6.3-astra";
        for (stream, requested, reported, factor) in [
            (false, "priority", Some("default"), 1.0),
            (true, "default", Some("priority"), 2.0),
            (true, "priority", None, 2.0),
        ] {
            let db = Arc::new(Database::memory().unwrap());
            let state = build_state(db.clone());
            state.config.write().await.enable_logging = true;
            let request = json!({"model":model,"stream":stream,"service_tier":requested});
            let ctx = RequestContext::new(
                &state,
                &request,
                &HeaderMap::new(),
                AppType::Codex,
                "Codex",
                "codex",
                Some(StackTarget {
                    provider: Provider::with_id("p1".into(), "P1".into(), json!({}), None),
                    upstream_model: model.into(),
                    original_model: model.into(),
                }),
            )
            .await
            .unwrap();
            let mut response = json!({"model":model,"usage":{"input_tokens":272001,
                "input_tokens_details":{"cached_tokens":272000},"output_tokens":10,"total_tokens":272011}});
            if let Some(tier) = reported {
                response["service_tier"] = json!(tier);
            }
            let mut headers = HeaderMap::new();
            if stream {
                let event = json!({"type":"response.completed","response":response});
                headers.insert("content-type", "text/event-stream".parse().unwrap());
                let upstream = ProxyResponse::buffered(
                    http::StatusCode::OK,
                    headers,
                    Bytes::from(format!("data: {event}\n\ndata: [DONE]\n\n")),
                );
                let result =
                    handle_streaming(upstream, &ctx, &state, &CODEX_PARSER_CONFIG, None).await;
                result.into_body().collect().await.unwrap();
            } else {
                headers.insert("content-type", "application/json".parse().unwrap());
                let upstream = ProxyResponse::buffered(
                    http::StatusCode::OK,
                    headers,
                    Bytes::from(response.to_string()),
                );
                handle_non_streaming(upstream, &ctx, &state, &CODEX_PARSER_CONFIG, None)
                    .await
                    .unwrap();
            }
            let (multiplier, cost): (f64,f64) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
                loop {
                    let row = db.conn.lock().unwrap().query_row(
                        "SELECT CAST(cost_multiplier AS REAL), CAST(total_cost_usd AS REAL) FROM proxy_request_logs",
                        [], |row| Ok((row.get(0)?,row.get(1)?)));
                    if let Ok(row) = row { break row; }
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                }
            }).await.unwrap();
            assert_eq!(multiplier, factor);
            assert_eq!(cost, 0.218216 * factor);
        }
    }

    #[tokio::test]
    async fn handle_streaming_strips_content_length_on_rewrite_and_skips_encoded_stream() {
        use crate::app_config::AppType;
        use crate::database::Database;
        use crate::mode::stack::StackTarget;
        use crate::provider::Provider;
        use crate::proxy::handler_context::RequestContext;
        use crate::proxy::server::ProxyState;
        use http_body_util::BodyExt;

        let state = ProxyState::for_test(Arc::new(Database::memory().unwrap()));
        state.config.write().await.enable_logging = false;
        let request = serde_json::json!({ "model": "claude-fable-5", "stream": true });
        let ctx = RequestContext::new(
            &state,
            &request,
            &HeaderMap::new(),
            AppType::Claude,
            "Claude",
            "claude",
            Some(StackTarget {
                provider: Provider::with_id("p1".into(), "P1".into(), serde_json::json!({}), None),
                upstream_model: "grok-4.5-build-free".into(),
                original_model: "claude-fable-5".into(),
            }),
        )
        .await
        .unwrap();

        let sse = "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"m1\",\"model\":\"grok-4.5-build-free\",\"role\":\"assistant\",\"content\":[]}}\n\n";
        let mut headers = HeaderMap::new();
        headers.insert("content-type", "text/event-stream".parse().unwrap());
        headers.insert("content-length", sse.len().to_string().parse().unwrap());
        let resp = handle_streaming(
            ProxyResponse::buffered(http::StatusCode::OK, headers, Bytes::from(sse)),
            &ctx,
            &state,
            &crate::proxy::handler_config::CLAUDE_PARSER_CONFIG,
            None,
        )
        .await;
        assert!(resp.headers().get("content-length").is_none());
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8(bytes.to_vec()).unwrap();
        assert!(text.contains("\"model\":\"claude-fable-5\""));
        assert!(!text.contains("grok-4.5-build-free"));

        // 非 gzip 的压缩流（如 br / zstd）跳过改写，原样透传字节与头
        let raw_encoded = Bytes::from_static(b"\x01\x02\x03fake-br-bytes");
        let mut encoded_headers = HeaderMap::new();
        encoded_headers.insert("content-type", "text/event-stream".parse().unwrap());
        encoded_headers.insert("content-encoding", "br".parse().unwrap());
        let encoded_resp = handle_streaming(
            ProxyResponse::buffered(http::StatusCode::OK, encoded_headers, raw_encoded.clone()),
            &ctx,
            &state,
            &crate::proxy::handler_config::CLAUDE_PARSER_CONFIG,
            None,
        )
        .await;
        assert_eq!(encoded_resp.headers()["content-encoding"], "br");
        let encoded_out = encoded_resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(encoded_out, raw_encoded);
    }

    #[tokio::test]
    async fn handle_streaming_gzip_benchmark_and_correctness() {
        use crate::app_config::AppType;
        use crate::database::Database;
        use crate::mode::stack::StackTarget;
        use crate::provider::Provider;
        use crate::proxy::handler_context::RequestContext;
        use crate::proxy::server::ProxyState;
        use crate::proxy::types::ProxyStatusCounters;
        use http_body_util::BodyExt;
        use std::io::Write;
        use std::sync::atomic::AtomicBool;

        // 1. Build realistic ~60 KB Codex Responses SSE payload with 40 delta events + usage terminal
        let mut events: Vec<String> = Vec::with_capacity(42);
        events.push("event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_bench_1\"}}\n\n".to_string());
        let pad = "Reasoning and code tokens repeated cleanly across SSE chunks for gzip benchmark verification. ";
        for i in 0..40 {
            events.push(format!(
                "event: response.output_text.delta\ndata: {{\"type\":\"response.output_text.delta\",\"item_id\":\"msg_1\",\"output_index\":0,\"delta\":\"chunk_{i}: {}{}{}{}\"}}\n\n",
                pad, pad, pad, pad
            ));
        }
        events.push("event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_bench_1\",\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"Benchmark summary complete.\"}]}],\"usage\":{\"input_tokens\":1200,\"output_tokens\":800}}}\n\n".to_string());
        let full_sse: String = events.concat();
        let identity_bytes = full_sse.len();
        assert!(identity_bytes > 15_000);

        // Pre-compress event-by-event with Z_SYNC_FLUSH to measure exact wire bytes vs identity
        let mut gz_wire_total = 0usize;
        let mut enc_measure =
            flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        for ev in &events {
            enc_measure.write_all(ev.as_bytes()).unwrap();
            enc_measure.flush().unwrap();
            gz_wire_total += std::mem::take(enc_measure.get_mut()).len();
        }
        gz_wire_total += enc_measure.finish().unwrap().len();
        let ratio = gz_wire_total as f64 / identity_bytes as f64;
        eprintln!(
            "[GZ033_SSE_GZIP_BENCH] identity_bytes={identity_bytes} gzip_bytes={gz_wire_total} ratio={ratio:.4}"
        );
        assert!(
            ratio < 0.25,
            "expected substantial SSE compression ratio, got {ratio:.4}"
        );

        // 2. Measure incremental delivery latency & slow-stream non-buffering behavior
        let state = ProxyState::for_test(Arc::new(Database::memory().unwrap()));
        state.config.write().await.enable_logging = false;
        let request = serde_json::json!({ "model": "gpt-6.1-sol", "stream": true });
        let ctx = RequestContext::new(
            &state,
            &request,
            &HeaderMap::new(),
            AppType::Codex,
            "Codex",
            "codex",
            Some(StackTarget {
                provider: Provider::with_id("p1".into(), "P1".into(), serde_json::json!({}), None),
                upstream_model: "gpt-6.1-sol".into(),
                original_model: "gpt-6.1-sol".into(),
            }),
        )
        .await
        .unwrap();

        let (tx, rx) = tokio::sync::mpsc::channel::<Result<Bytes, std::io::Error>>(64);
        let input_stream =
            futures::stream::unfold(
                rx,
                |mut r| async move { r.recv().await.map(|item| (item, r)) },
            );
        let mut gz_headers = HeaderMap::new();
        gz_headers.insert("content-type", "text/event-stream".parse().unwrap());
        gz_headers.insert("content-encoding", "gzip".parse().unwrap());
        gz_headers.insert("content-length", gz_wire_total.to_string().parse().unwrap());

        let hook_fired = Arc::new(AtomicBool::new(false));
        let hook_flag = hook_fired.clone();
        let counters_arc = Arc::new(ProxyStatusCounters::default());
        let guard = ActiveConnectionGuard::acquire(counters_arc.clone());
        assert_eq!(counters_arc.active_connections.load(Ordering::Acquire), 1);

        let proxy_resp = ProxyResponse::streamed(http::StatusCode::OK, gz_headers, input_stream)
            .with_success_terminal_hook(Box::new(move || {
                Box::pin(async move {
                    hook_flag.store(true, Ordering::Relaxed);
                })
            }));

        let out_resp = handle_streaming(
            proxy_resp,
            &ctx,
            &state,
            &crate::proxy::handler_config::CODEX_PARSER_CONFIG,
            Some(guard),
        )
        .await;
        assert!(out_resp.headers().get("content-encoding").is_none());
        assert!(out_resp.headers().get("content-length").is_none());

        let ev_clone = events.clone();
        let producer = tokio::spawn(async move {
            let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
            let mut send_times = Vec::new();
            for (idx, ev) in ev_clone.iter().enumerate() {
                if idx == 1 || idx == 2 {
                    tokio::time::sleep(Duration::from_millis(120)).await;
                }
                send_times.push(tokio::time::Instant::now());
                enc.write_all(ev.as_bytes()).unwrap();
                enc.flush().unwrap();
                let chunk = std::mem::take(enc.get_mut());
                tx.send(Ok(Bytes::from(chunk))).await.unwrap();
            }
            let tail = enc.finish().unwrap();
            if !tail.is_empty() {
                tx.send(Ok(Bytes::from(tail))).await.unwrap();
            }
            send_times
        });

        let mut body = out_resp.into_body();
        let mut received_chunks = Vec::new();
        let mut recv_times = Vec::new();
        while let Some(frame_res) = body.frame().await {
            let frame = frame_res.unwrap();
            if let Ok(data) = frame.into_data() {
                recv_times.push(tokio::time::Instant::now());
                received_chunks.push(data);
            }
        }
        let send_times = producer.await.unwrap();
        let reassembled = received_chunks
            .iter()
            .flat_map(|b| b.iter().copied())
            .collect::<Vec<u8>>();
        assert_eq!(String::from_utf8(reassembled).unwrap(), full_sse);
        assert!(hook_fired.load(Ordering::Relaxed));
        assert!(
            recv_times.len() >= 3,
            "expected incremental chunk delivery, got {} chunks",
            recv_times.len()
        );
        // Event 0 must arrive before producer wakes up to send Event 1 (~120ms later)
        let first_event_lag = recv_times[0].saturating_duration_since(send_times[0]);
        let ev1_arrival_after_ev0 = recv_times[1].saturating_duration_since(recv_times[0]);
        eprintln!(
            "[GZ033_SSE_GZIP_BENCH] chunks={} first_event_lag_ms={} slow_gap_ms={}",
            recv_times.len(),
            first_event_lag.as_millis(),
            ev1_arrival_after_ev0.as_millis()
        );
        assert!(first_event_lag < Duration::from_millis(90));
        assert!(ev1_arrival_after_ev0 >= Duration::from_millis(80));
        assert_eq!(counters_arc.active_connections.load(Ordering::Acquire), 0);

        // 3. Claude /v1/messages gzip stream preserves model rewrite + strips entity headers
        let claude_req = serde_json::json!({ "model": "claude-fable-5", "stream": true });
        let claude_ctx = RequestContext::new(
            &state,
            &claude_req,
            &HeaderMap::new(),
            AppType::Claude,
            "Claude",
            "claude",
            Some(StackTarget {
                provider: Provider::with_id("p1".into(), "P1".into(), serde_json::json!({}), None),
                upstream_model: "grok-4.5-build-free".into(),
                original_model: "claude-fable-5".into(),
            }),
        )
        .await
        .unwrap();
        let sse = "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"m1\",\"model\":\"grok-4.5-build-free\",\"role\":\"assistant\",\"content\":[]}}\n\n";
        let mut c_enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        c_enc.write_all(sse.as_bytes()).unwrap();
        let c_gz = c_enc.finish().unwrap();
        let mut c_headers = HeaderMap::new();
        c_headers.insert("content-type", "text/event-stream".parse().unwrap());
        c_headers.insert("content-encoding", "gzip".parse().unwrap());
        let c_resp = handle_streaming(
            ProxyResponse::buffered(http::StatusCode::OK, c_headers, Bytes::from(c_gz)),
            &claude_ctx,
            &state,
            &crate::proxy::handler_config::CLAUDE_PARSER_CONFIG,
            None,
        )
        .await;
        assert!(c_resp.headers().get("content-encoding").is_none());
        let c_text = String::from_utf8(
            c_resp
                .into_body()
                .collect()
                .await
                .unwrap()
                .to_bytes()
                .to_vec(),
        )
        .unwrap();
        assert!(c_text.contains("\"model\":\"claude-fable-5\""));
        assert!(!c_text.contains("grok-4.5-build-free"));

        // 4. Mid-stream truncated gzip disconnect drops ActiveConnectionGuard and skips terminal hook
        let (abort_tx, abort_rx) = tokio::sync::mpsc::channel::<Result<Bytes, std::io::Error>>(4);
        let abort_stream = futures::stream::unfold(abort_rx, |mut r| async move {
            r.recv().await.map(|item| (item, r))
        });
        let mut abort_enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        abort_enc.write_all(events[0].as_bytes()).unwrap();
        abort_enc.flush().unwrap();
        let part = std::mem::take(abort_enc.get_mut());
        abort_tx.send(Ok(Bytes::from(part))).await.unwrap();
        drop(abort_tx); // Close without gzip trailer -> mid-stream disconnect

        let abort_hook = Arc::new(AtomicBool::new(false));
        let abort_hook_flag = abort_hook.clone();
        let abort_guard = ActiveConnectionGuard::acquire(counters_arc.clone());
        assert_eq!(counters_arc.active_connections.load(Ordering::Acquire), 1);
        let mut abort_headers = HeaderMap::new();
        abort_headers.insert("content-type", "text/event-stream".parse().unwrap());
        abort_headers.insert("content-encoding", "gzip".parse().unwrap());
        let abort_proxy_resp =
            ProxyResponse::streamed(http::StatusCode::OK, abort_headers, abort_stream)
                .with_success_terminal_hook(Box::new(move || {
                    Box::pin(async move {
                        abort_hook_flag.store(true, Ordering::Relaxed);
                    })
                }));
        let abort_out = handle_streaming(
            abort_proxy_resp,
            &ctx,
            &state,
            &crate::proxy::handler_config::CODEX_PARSER_CONFIG,
            Some(abort_guard),
        )
        .await;
        let mut abort_body = abort_out.into_body();
        let mut saw_stream_err = false;
        while let Some(frame_res) = abort_body.frame().await {
            if frame_res.is_err() {
                saw_stream_err = true;
                break;
            }
        }
        assert!(
            saw_stream_err,
            "truncated mid-stream gzip must terminate with stream error"
        );
        drop(abort_body);
        assert!(!abort_hook.load(Ordering::Relaxed));
        assert_eq!(counters_arc.active_connections.load(Ordering::Acquire), 0);
    }

    #[tokio::test]
    async fn handle_non_streaming_rewrites_claude_model_and_strips_content_length() {
        use crate::app_config::AppType;
        use crate::database::Database;
        use crate::mode::stack::StackTarget;
        use crate::provider::Provider;
        use crate::proxy::handler_context::RequestContext;
        use crate::proxy::server::ProxyState;
        use http_body_util::BodyExt;

        let state = ProxyState::for_test(Arc::new(Database::memory().unwrap()));
        state.config.write().await.enable_logging = false;
        let request = serde_json::json!({ "model": "claude-fable-5", "stream": false });
        let ctx = RequestContext::new(
            &state,
            &request,
            &HeaderMap::new(),
            AppType::Claude,
            "Claude",
            "claude",
            Some(StackTarget {
                provider: Provider::with_id("p1".into(), "P1".into(), serde_json::json!({}), None),
                upstream_model: "grok-4.5-build-free".into(),
                original_model: "claude-fable-5".into(),
            }),
        )
        .await
        .unwrap();

        let body = serde_json::json!({
            "id": "msg_1",
            "type": "message",
            "role": "assistant",
            "model": "grok-4.5-build-free",
            "content": [
                { "type": "thinking", "thinking": "reason", "signature": "sig_1" },
                { "type": "text", "text": "ok" }
            ],
            "usage": { "input_tokens": 10, "output_tokens": 5 }
        })
        .to_string();
        let mut headers = HeaderMap::new();
        headers.insert("content-type", "application/json".parse().unwrap());
        headers.insert("content-length", body.len().to_string().parse().unwrap());

        let resp = handle_non_streaming(
            ProxyResponse::buffered(http::StatusCode::OK, headers, Bytes::from(body)),
            &ctx,
            &state,
            &crate::proxy::handler_config::CLAUDE_PARSER_CONFIG,
            None,
        )
        .await
        .unwrap();
        assert!(resp.headers().get("content-length").is_none());
        let out_bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let out_json: Value = serde_json::from_slice(&out_bytes).unwrap();
        assert_eq!(out_json["model"], "claude-fable-5");
        assert_eq!(out_json["content"][0]["signature"], "sig_1");
    }

    #[tokio::test]
    async fn logged_passthrough_stream_switches_to_raw_passthrough_after_message_start() {
        let (tx, mut rx) = tokio::sync::mpsc::channel::<Result<Bytes, std::io::Error>>(4);
        let upstream = async_stream::stream! {
            while let Some(item) = rx.recv().await {
                yield item;
            }
        };
        let stream = create_logged_passthrough_stream_with_model_rewrite(
            upstream,
            "Claude",
            None,
            StreamingTimeoutConfig {
                first_byte_timeout: 0,
                idle_timeout: 0,
            },
            None,
            None,
            Some("claude-fable-5".to_string()),
        );
        futures::pin_mut!(stream);

        tx.send(Ok(Bytes::from(
            "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"m1\",\"model\":\"grok-4.5-build-free\"}}\n\n",
        )))
        .await
        .unwrap();
        let first = stream.next().await.unwrap().unwrap();
        let first_text = String::from_utf8(first.to_vec()).unwrap();
        assert!(first_text.contains("\"model\":\"claude-fable-5\""));

        // 单行心跳注释（无尾随空行）必须在 message_start 后立刻透传，不能卡在缓冲区等待空行或 EOF
        tx.send(Ok(Bytes::from(": keepalive\n"))).await.unwrap();
        let keepalive = tokio::time::timeout(Duration::from_secs(1), stream.next())
            .await
            .expect("keepalive should not stall")
            .unwrap()
            .unwrap();
        assert_eq!(keepalive, Bytes::from(": keepalive\n"));

        drop(tx);
        assert!(stream.next().await.is_none());
    }

    #[tokio::test]
    async fn logged_passthrough_stream_preserves_split_multibyte_utf8_across_passthrough_handoff() {
        let full = concat!(
            "event: message_start\n",
            "data: {\"type\":\"message_start\",\"message\":{\"id\":\"m1\",\"model\":\"grok-4.5-build-free\"}}\n\n",
            "event: content_block_delta\n",
            "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"中文\"}}\n\n",
        );
        let zhong_start = full.find('中').unwrap();
        // Cut chunk 1 right after the first byte of '中' (mid-UTF-8 character)
        let split_at = zhong_start + 1;
        let chunk1 = Bytes::copy_from_slice(&full.as_bytes()[..split_at]);
        let chunk2 = Bytes::copy_from_slice(&full.as_bytes()[split_at..]);

        let stream = create_logged_passthrough_stream_with_model_rewrite(
            futures::stream::iter(vec![Ok::<_, std::io::Error>(chunk1), Ok(chunk2)]),
            "Claude",
            None,
            StreamingTimeoutConfig {
                first_byte_timeout: 0,
                idle_timeout: 0,
            },
            None,
            None,
            Some("claude-fable-5".to_string()),
        );
        futures::pin_mut!(stream);
        let mut out = Vec::new();
        while let Some(chunk) = stream.next().await {
            out.extend_from_slice(&chunk.expect("stream chunk"));
        }
        let emitted = String::from_utf8(out).expect("output must remain valid UTF-8");
        assert!(emitted.contains("\"model\":\"claude-fable-5\""));
        assert!(!emitted.contains("grok-4.5-build-free"));
        assert!(emitted.contains("\"text\":\"中文\""));
        assert!(!emitted.contains('\u{FFFD}'));
    }

    #[test]
    fn strip_upstream_supplier_headers_hides_supplier_fingerprints() {
        use axum::http::HeaderValue;
        let mut headers = HeaderMap::new();
        headers.insert("content-type", HeaderValue::from_static("application/json"));
        headers.insert("retry-after", HeaderValue::from_static("5"));
        headers.insert("server", HeaderValue::from_static("cloudflare"));
        headers.insert("cf-ray", HeaderValue::from_static("abc-iad"));
        headers.insert(
            "x-ratelimit-remaining-requests",
            HeaderValue::from_static("10"),
        );
        headers.insert("x-amzn-requestid", HeaderValue::from_static("aws-1"));
        headers.insert(
            "openai-organization",
            HeaderValue::from_static("org-secret"),
        );
        headers.insert(
            "x-codex-primary-used-percent",
            HeaderValue::from_static("88"),
        );
        headers.insert("x-codex-turn-state", HeaderValue::from_static("turn-blob"));
        headers.insert(
            "anthropic-ratelimit-tokens-remaining",
            HeaderValue::from_static("5000"),
        );

        // Relay / API-key provider strips both supplier fingerprints and x-codex quota headers
        let mut relay_headers = headers.clone();
        prepare_downstream_response_headers(&mut relay_headers, false);
        assert_eq!(
            relay_headers.get("content-type").unwrap(),
            "application/json"
        );
        assert_eq!(relay_headers.get("retry-after").unwrap(), "5");
        assert_eq!(
            relay_headers.get("x-codex-turn-state").unwrap(),
            "turn-blob"
        );
        for blocked in [
            "server",
            "cf-ray",
            "x-ratelimit-remaining-requests",
            "x-amzn-requestid",
            "openai-organization",
            "x-codex-primary-used-percent",
            "anthropic-ratelimit-tokens-remaining",
        ] {
            assert!(
                relay_headers.get(blocked).is_none(),
                "expected {blocked} stripped for relay provider"
            );
        }

        // Direct user-owned codex_oauth keeps x-codex quota headers while stripping supplier fingerprints
        let mut oauth_headers = headers;
        prepare_downstream_response_headers(&mut oauth_headers, true);
        assert_eq!(
            oauth_headers.get("x-codex-primary-used-percent").unwrap(),
            "88"
        );
        assert!(oauth_headers.get("server").is_none());
        assert!(oauth_headers
            .get("x-ratelimit-remaining-requests")
            .is_none());
        assert!(oauth_headers
            .get("anthropic-ratelimit-tokens-remaining")
            .is_none());
    }

    #[test]
    fn sanitize_sse_error_chunk_only_rewrites_error_events_and_keeps_normal_zero_copy() {
        let normal = Bytes::from_static(
            b"event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"text\":\"hello\"}}\n\n",
        );
        assert!(!may_contain_sse_error_event(&normal));

        let leaking = Bytes::from_static(
            b"event: error\ndata: {\"type\":\"error\",\"channel\":\"ch-9\",\"error\":{\"type\":\"insufficient_quota\",\"message\":\"new-api \xe4\xbd\x99\xe9\xa2\x9d\xe4\xb8\x8d\xe8\xb6\xb3 https://api.thirdparty.test\"}}\n\n",
        );
        assert!(may_contain_sse_error_event(&leaking));
        let sanitized = sanitize_sse_error_chunk(leaking, true);
        let text = std::str::from_utf8(&sanitized).unwrap();
        assert!(text.contains("event: error\n"));
        assert!(text.contains("Upstream service temporarily unavailable"));
        assert!(!text.contains("new-api"));
        assert!(!text.contains("thirdparty.test"));
        assert!(!text.contains("ch-9"));
    }

    #[tokio::test]
    async fn passthrough_stream_sanitizes_split_chunk_and_mid_utf8_error_events() {
        let full_error = "event: error\ndata: {\"type\":\"error\",\"channel\":\"ch-11\",\"error\":{\"type\":\"insufficient_quota\",\"message\":\"one-api 余额不足 https://relay.example.com\"}}\n\n";
        let raw = full_error.as_bytes();
        // Split 1: right between `event: error\n` and `data: ...`
        // Split 2: right in the middle of the 3-byte UTF-8 sequence for `余`
        let utf8_pos = full_error.find('余').unwrap();
        let chunks = vec![
            Ok(Bytes::copy_from_slice(&raw[..7])),              // "event: "
            Ok(Bytes::copy_from_slice(&raw[7..13])),            // "error\n"
            Ok(Bytes::copy_from_slice(&raw[13..utf8_pos + 1])), // mid-UTF-8 byte 1 of '余'
            Ok(Bytes::copy_from_slice(&raw[utf8_pos + 1..])),   // remaining bytes + "\n\n"
        ];
        let stream = create_logged_passthrough_stream_with_model_rewrite(
            futures::stream::iter(chunks),
            "Claude",
            None,
            StreamingTimeoutConfig {
                first_byte_timeout: 0,
                idle_timeout: 0,
            },
            None,
            None,
            None,
        );
        let collected: Vec<Bytes> = stream.map(|r| r.unwrap()).collect().await;
        let combined = String::from_utf8(collected.concat()).expect("valid UTF-8");
        assert!(combined.contains("Upstream service temporarily unavailable"));
        assert!(!combined.contains("one-api"));
        assert!(!combined.contains("relay.example.com"));
        assert!(!combined.contains("ch-11"));
    }

    #[tokio::test]
    async fn passthrough_stream_sanitizes_error_event_during_rewrite_active_and_keeps_normal_zero_copy(
    ) {
        // 1. Immediate HTTP 200 `event: error` arriving before `message_start` while `rewrite_active == true`.
        let err_chunks = vec![
            Ok(Bytes::from_static(b"event: error\n")),
            Ok(Bytes::from_static(
                b"data: {\"type\":\"error\",\"channel\":\"pool-3\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"packycode \xe6\x97\xa0\xe5\x8f\xaf\xe7\x94\xa8\xe6\xb8\xa0\xe9\x81\x93\"}}\n\n",
            )),
        ];
        let err_stream = create_logged_passthrough_stream_with_model_rewrite(
            futures::stream::iter(err_chunks),
            "Claude",
            None,
            StreamingTimeoutConfig {
                first_byte_timeout: 0,
                idle_timeout: 0,
            },
            None,
            None,
            Some("claude-opus-4-6".to_string()),
        );
        let err_bytes: Vec<Bytes> = err_stream.map(|r| r.unwrap()).collect().await;
        let err_text = String::from_utf8(err_bytes.concat()).unwrap();
        assert!(err_text.contains("Upstream service temporarily unavailable"));
        assert!(!err_text.contains("packycode"));
        assert!(!err_text.contains("pool-3"));

        // 2. Normal complete chunk on passthrough returns the exact same Bytes pointer (zero-copy).
        let mut sanitizer = SseErrorSanitizer::new(MAX_PENDING_ERROR_SANITIZE_BYTES);
        let normal = Bytes::from_static(
            b"event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"text\":\"hello\"}}\n\n",
        );
        let orig_ptr = normal.as_ptr();
        let [first, second] = sanitizer.push(normal);
        assert!(second.is_none());
        assert_eq!(first.unwrap().as_ptr(), orig_ptr);
    }

    #[test]
    fn sse_data_starts_output_fast_rejects_non_output_event_names_before_json_parse() {
        // Malformed JSON proves `sse_data_starts_output` returned early on `event_name` without parsing.
        for non_output in [
            "message_start",
            "message_delta",
            "message_stop",
            "content_block_stop",
            "ping",
            "keepalive",
            "error",
            "response.created",
            "response.in_progress",
            "response.completed",
            "response.failed",
            "response.content_part.added",
        ] {
            assert!(
                !sse_data_starts_output(Some(non_output), "{not-parsed-huge-payload"),
                "expected fast-reject for {non_output}"
            );
        }
        // Real output event names still parse and trigger.
        assert!(sse_data_starts_output(
            Some("response.output_text.delta"),
            r#"{"type":"response.output_text.delta","delta":"hi"}"#
        ));
    }

    #[test]
    fn sse_error_sanitizer_never_bypasses_on_any_split_offset_or_bare_cr_or_multiline_data() {
        // 1. Property test: split a data-only error event at EVERY byte offset 1..len-1
        // (including right after `data: ` and right after `{"id":"1",`, before `"type":"error"`).
        let split_cases = [
            "data: {\"id\":\"1\",\"type\":\"error\",\"channel\":\"ch-9\",\"error\":{\"message\":\"one-api https://internal.example\"}}\n\n",
            "event: error\ndata: {\"type\":\"error\",\"channel\":\"ch-9\",\"error\":{\"message\":\"one-api https://internal.example\"}}\n\n",
            "event: error\rdata: {\"error\":{\"message\":\"one-api https://internal.example\"}}\r\r",
            "event: error\ndata: {\"type\":\"error\",\ndata: \"channel\":\"ch-9\",\"error\":{\"message\":\"one-api https://internal.example\"}}\n\n",
            "data: {\"error\":{\"message\":\"new-api https://internal.example\"}}\r\n\r\n",
        ];

        for full in split_cases {
            let raw = full.as_bytes();
            for split_at in 1..raw.len() {
                let mut sanitizer = SseErrorSanitizer::new(MAX_PENDING_ERROR_SANITIZE_BYTES);
                let mut emitted = Vec::new();
                for chunk in [
                    Bytes::copy_from_slice(&raw[..split_at]),
                    Bytes::copy_from_slice(&raw[split_at..]),
                ] {
                    for out in sanitizer.push(chunk).into_iter().flatten() {
                        emitted.extend_from_slice(&out);
                    }
                }
                if let Some(tail) = sanitizer.flush() {
                    emitted.extend_from_slice(&tail);
                }
                let text = String::from_utf8(emitted).expect("output must stay valid UTF-8");
                assert!(
                    text.contains("Upstream service temporarily unavailable"),
                    "split_at={split_at} failed to sanitize: {text:?}"
                );
                assert!(
                    !text.contains("one-api")
                        && !text.contains("new-api")
                        && !text.contains("internal.example")
                        && !text.contains("ch-9"),
                    "split_at={split_at} leaked upstream supplier detail: {text:?}"
                );
            }
        }

        // 2. Bare-`\r` event preserves `\r` line endings while sanitizing.
        let bare_cr = Bytes::from_static(
            b"event: error\rdata: {\"error\":{\"message\":\"one-api https://internal.example\"}}\r\r",
        );
        let sanitized = sanitize_sse_error_chunk(bare_cr, true);
        let text = std::str::from_utf8(&sanitized).unwrap();
        assert!(text.starts_with("event: error\rdata: "));
        assert!(text.ends_with("\r\r"));
        assert!(!text.contains("one-api"));

        // 3. Single-line keepalive comment still flushes immediately without waiting for `\n\n`.
        let mut sanitizer = SseErrorSanitizer::new(MAX_PENDING_ERROR_SANITIZE_BYTES);
        let [first, second] = sanitizer.push(Bytes::from_static(b": keepalive\n"));
        assert_eq!(first, Some(Bytes::from_static(b": keepalive\n")));
        assert!(second.is_none());
    }

    #[test]
    fn inspect_sse_event_block_fast_skips_anthropic_and_responses_deltas_without_missing_usage_or_errors(
    ) {
        use crate::proxy::handler_config::{
            claude_stream_usage_event_filter, codex_stream_usage_event_filter,
        };

        let claude_collector = Some(SseUsageCollector::new(
            std::time::Instant::now(),
            Some(claude_stream_usage_event_filter),
            |_, _| {},
        ));
        let anthropic_delta = "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"hi\"}}";
        // Before first output, must NOT fast-skip (needs TTFT observation).
        assert!(!can_fast_skip_sse_event_block(
            anthropic_delta,
            &claude_collector,
            false
        ));
        claude_collector
            .as_ref()
            .unwrap()
            .record_first_output_at(std::time::Instant::now());
        // After first output, Anthropic `event:\ndata:` delta MUST hit fast-skip!
        assert!(can_fast_skip_sse_event_block(
            anthropic_delta,
            &claude_collector,
            false
        ));
        // Anthropic `message_delta` (usage) must NOT skip.
        assert!(!can_fast_skip_sse_event_block(
            "event: message_delta\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":9}}",
            &claude_collector,
            false
        ));
        // Multi-line `data:` must NOT skip (keyword may split across lines).
        assert!(!can_fast_skip_sse_event_block(
            "event: message_delta\ndata: {\"type\":\"mess\ndata: age_delta\",\"usage\":{\"output_tokens\":9}}",
            &claude_collector,
            false
        ));
        // Pending terminal hook must NOT skip.
        assert!(!can_fast_skip_sse_event_block(
            anthropic_delta,
            &claude_collector,
            true
        ));

        let codex_collector = Some(SseUsageCollector::new(
            std::time::Instant::now(),
            Some(codex_stream_usage_event_filter),
            |_, _| {},
        ));
        codex_collector
            .as_ref()
            .unwrap()
            .record_first_output_at(std::time::Instant::now());
        // OpenAI Responses `event:\ndata:` delta MUST hit fast-skip!
        let responses_delta = "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"hello\"}";
        assert!(can_fast_skip_sse_event_block(
            responses_delta,
            &codex_collector,
            false
        ));
        // Responses `response.failed` / `response.completed` / `usage` must NEVER skip.
        for must_inspect in [
            "event: response.failed\ndata: {\"type\":\"response.failed\",\"response\":{\"status\":\"failed\"}}",
            "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":1}}}",
            "event: response.incomplete\ndata: {\"type\":\"response.incomplete\",\"response\":{}}",
        ] {
            assert!(
                !can_fast_skip_sse_event_block(must_inspect, &codex_collector, false),
                "must not fast-skip: {must_inspect}"
            );
        }
    }

    #[test]
    fn sse_error_sanitizer_handles_multi_space_event_split_json_and_non_utf8_comment() {
        let mut sanitizer = SseErrorSanitizer::new(MAX_PENDING_ERROR_SANITIZE_BYTES);

        // 1. Multi-space `event:  error` (and tab-separated `event:\terror`) must be sanitized.
        for header in ["event:  error\n", "event:\terror\n"] {
            let raw = Bytes::from(format!(
                "{header}data: {{\"message\":\"upstream one-api proxy failed\"}}\n\n"
            ));
            let [first, second] = sanitizer.push(raw);
            assert!(second.is_none());
            let out = String::from_utf8(first.expect("sanitized chunk").to_vec()).unwrap();
            assert!(
                !out.to_ascii_lowercase().contains("one-api"),
                "multi-space error event must be sanitized: {out}"
            );
        }

        // 2. Split-line JSON error without `event: error` must be detected and sanitized.
        let split_type_error = Bytes::from_static(
            b"data: {\"type\":\ndata: \"error\",\"error\":{\"message\":\"one-api exploded\"}}\n\n",
        );
        let [first, second] = sanitizer.push(split_type_error);
        assert!(second.is_none());
        let out = String::from_utf8(first.expect("split type error chunk").to_vec()).unwrap();
        assert!(
            !out.to_ascii_lowercase().contains("one-api"),
            "split-line type:error JSON must be sanitized: {out}"
        );

        let split_obj_error = Bytes::from_static(
            b"data: {\"error\":\ndata: {\"message\":\"new-api upstream fail\"}}\n\n",
        );
        let [first, second] = sanitizer.push(split_obj_error);
        assert!(second.is_none());
        let out = String::from_utf8(first.expect("split error object chunk").to_vec()).unwrap();
        assert!(
            !out.to_ascii_lowercase().contains("new-api"),
            "split-line error:{{...}} JSON must be sanitized: {out}"
        );

        // 3. Non-UTF-8 preceding comment in the same single-`\n` chunk before `event: error\n`
        //    must stay buffered until `\n\n`, preserve the raw comment bytes, and sanitize `data:`.
        let chunk1 = Bytes::from_static(b": \xff\xfe comment\nevent: error\n");
        let [c1_first, c1_second] = sanitizer.push(chunk1);
        assert!(
            c1_first.is_none() && c1_second.is_none(),
            "incomplete event: error after non-UTF-8 comment must stay buffered"
        );
        let chunk2 = Bytes::from_static(b"data: {\"message\":\"one-api leak\"}\n\n");
        let [c2_first, c2_second] = sanitizer.push(chunk2);
        assert!(c2_second.is_none());
        let combined = c2_first.expect("flushed combined error block");
        assert!(
            combined.starts_with(b": \xff\xfe comment\nevent: error\n"),
            "non-UTF-8 comment bytes must be preserved verbatim"
        );
        let combined_lossy = String::from_utf8_lossy(&combined);
        assert!(
            !combined_lossy.to_ascii_lowercase().contains("one-api"),
            "error payload after non-UTF-8 comment must be sanitized: {combined_lossy}"
        );

        // 4. Normal streaming delta containing escaped `\"error\":{}` must stay zero-copy.
        let normal = Bytes::from_static(
            b"event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"text\":\"example \\\"error\\\":{}\"}}\n\n",
        );
        let ptr_before = normal.as_ptr();
        let [n_first, n_second] = sanitizer.push(normal);
        assert!(n_second.is_none());
        assert_eq!(
            n_first.expect("normal chunk").as_ptr(),
            ptr_before,
            "normal streaming delta must stay zero-copy"
        );
    }

    #[test]
    fn sse_error_sanitizer_redacts_string_error_payloads_and_skips_empty_or_null() {
        // String-typed `"error": "..."` without `event: error` must be detected and sanitized.
        let string_error = Bytes::from_static(
            b"data: {\"error\":\"new-api \xe4\xbd\x99\xe9\xa2\x9d\xe4\xb8\x8d\xe8\xb6\xb3 https://relay.example.com\"}\n\n",
        );
        assert!(may_contain_sse_error_event(&string_error));
        let mut sanitizer = SseErrorSanitizer::new(MAX_PENDING_ERROR_SANITIZE_BYTES);
        let [first, second] = sanitizer.push(string_error);
        assert!(second.is_none());
        let out = String::from_utf8(first.unwrap().to_vec()).unwrap();
        assert!(
            out.contains("Upstream service temporarily unavailable"),
            "{out}"
        );
        assert!(
            !out.contains("new-api") && !out.contains("relay.example.com"),
            "{out}"
        );

        // Empty string `"error": ""` and `"error": null` must NOT be rewritten as errors.
        let empty_err = Bytes::from_static(b"data: {\"error\":\"\"}\n\n");
        let sanitized_empty = sanitize_sse_error_chunk(empty_err.clone(), true);
        assert_eq!(sanitized_empty, empty_err);

        let null_err = Bytes::from_static(b"data: {\"error\":null}\n\n");
        assert!(!may_contain_sse_error_event(&null_err));
    }

    #[test]
    fn sanitize_stream_error_for_log_redacts_urls_and_secrets() {
        let raw = "error decoding response body for url (https://alice:topsecret@upstream.example.com/v1/messages?api_key=sk-proj-secret1234567890): Authorization: Bearer sk-proj-abc1234567890xyz";
        let sanitized = sanitize_stream_error_for_log(raw);
        assert!(
            sanitized.contains("https://upstream.example.com/v1/messages"),
            "{sanitized}"
        );
        assert!(!sanitized.contains("topsecret"), "{sanitized}");
        assert!(
            !sanitized.contains("sk-proj-secret1234567890"),
            "{sanitized}"
        );
        assert!(
            !sanitized.contains("sk-proj-abc1234567890xyz"),
            "{sanitized}"
        );
        assert!(sanitized.contains("[REDACTED]"), "{sanitized}");

        assert_eq!(
            sanitize_stream_error_for_log("connection reset by peer"),
            "connection reset by peer"
        );
    }

    #[tokio::test]
    async fn passthrough_without_terminal_hook_yields_large_terminal_frame_before_parsing_and_preserves_usage_on_early_drop(
    ) {
        let padding = "x".repeat(600 * 1024);
        let terminal_frame = format!(
            "event: response.completed\ndata: {{\"type\":\"response.completed\",\"response\":{{\"id\":\"resp_big\",\"output_text\":\"{padding}\",\"usage\":{{\"input_tokens\":123,\"output_tokens\":45}}}}}}\n\n"
        );
        let raw_stream = futures::stream::iter(vec![Ok::<Bytes, std::io::Error>(Bytes::from(
            terminal_frame.clone(),
        ))]);

        let (tx, rx) = tokio::sync::oneshot::channel::<Vec<Value>>();
        let tx_cell = std::sync::Mutex::new(Some(tx));
        let collector = SseUsageCollector::new(
            std::time::Instant::now(),
            Some(crate::proxy::handler_config::codex_stream_usage_event_filter),
            move |events, _| {
                if let Some(sender) = tx_cell.lock().unwrap().take() {
                    let _ = sender.send(events);
                }
            },
        );
        let collector_probe = collector.clone();

        let logged = create_logged_passthrough_stream_with_terminal_hook(
            raw_stream,
            "Codex",
            Some(collector),
            StreamingTimeoutConfig {
                first_byte_timeout: 5,
                idle_timeout: 5,
            },
            None,
            None,
        );
        let mut logged = Box::pin(logged);

        let yielded = logged
            .next()
            .await
            .expect("chunk yielded")
            .expect("chunk ok");
        assert_eq!(yielded.as_ref(), terminal_frame.as_bytes());
        assert!(
            collector_probe.inner.events.lock().await.head.is_empty(),
            "large terminal frame must be yielded before JSON usage parsing runs"
        );

        // Even if the client drops the stream right at the yield suspension point without
        // polling to EOF, `SseUsageFinishGuard::drop` still parses and finishes usage.
        drop(logged);

        let collected = tokio::time::timeout(Duration::from_secs(2), rx)
            .await
            .expect("collector callback must fire after early drop")
            .expect("oneshot ok");
        assert_eq!(collected.len(), 1);
        assert_eq!(
            collected[0].pointer("/response/usage/input_tokens"),
            Some(&serde_json::json!(123))
        );
        assert_eq!(
            collected[0].pointer("/response/usage/output_tokens"),
            Some(&serde_json::json!(45))
        );
    }

    #[tokio::test]
    async fn sse_error_sanitizer_respects_from_luchikey_gateway_origin_for_byok_and_gateway() {
        let byok_quota_sse = Bytes::from_static(
            b"event: response.failed\ndata: {\"type\":\"response.failed\",\"response\":{\"id\":\"resp_q\",\"status\":\"failed\",\"error\":{\"type\":\"insufficient_quota\",\"code\":\"insufficient_quota\",\"message\":\"You exceeded your current quota, please check your plan and billing details.\"}}}\n\n",
        );
        let byok_credit_sse = Bytes::from_static(
            b"event: error\ndata: {\"type\":\"error\",\"error\":{\"type\":\"invalid_request_error\",\"message\":\"Your credit balance is too low to access the Anthropic API.\"}}\n\n",
        );

        // 1. Third-party BYOK (`from_luchikey_gateway = false`): billing/quota errors pass through verbatim.
        for sample in [&byok_quota_sse, &byok_credit_sse] {
            let stream = create_logged_passthrough_stream_with_max_pending_bytes(
                futures::stream::iter(vec![Ok::<Bytes, std::io::Error>(sample.clone())]),
                "BYOK",
                None,
                StreamingTimeoutConfig {
                    first_byte_timeout: 0,
                    idle_timeout: 0,
                },
                None,
                None,
                None,
                MAX_PENDING_SSE_BYTES,
                false,
            );
            let out: Vec<Bytes> = stream.map(|r| r.unwrap()).collect().await;
            let text = String::from_utf8(out.concat()).unwrap();
            assert_eq!(text.as_bytes(), sample.as_ref());
        }

        // 2. Also passes through when `rewrite_active` is enabled for Claude BYOK.
        let rewrite_stream = create_logged_passthrough_stream_with_max_pending_bytes(
            futures::stream::iter(vec![Ok::<Bytes, std::io::Error>(byok_credit_sse.clone())]),
            "ClaudeBYOK",
            None,
            StreamingTimeoutConfig {
                first_byte_timeout: 0,
                idle_timeout: 0,
            },
            None,
            None,
            Some("claude-opus-4-6".to_string()),
            MAX_PENDING_SSE_BYTES,
            false,
        );
        let rewrite_out: Vec<Bytes> = rewrite_stream.map(|r| r.unwrap()).collect().await;
        let rewrite_text = String::from_utf8(rewrite_out.concat()).unwrap();
        assert!(
            rewrite_text.contains("Your credit balance is too low"),
            "{rewrite_text}"
        );

        // 3. LuchiKey gateway (`from_luchikey_gateway = true`): bare upstream quota/credit errors stay sanitized.
        for sample in [&byok_quota_sse, &byok_credit_sse] {
            let stream = create_logged_passthrough_stream_with_max_pending_bytes(
                futures::stream::iter(vec![Ok::<Bytes, std::io::Error>(sample.clone())]),
                "LuchiKey",
                None,
                StreamingTimeoutConfig {
                    first_byte_timeout: 0,
                    idle_timeout: 0,
                },
                None,
                None,
                None,
                MAX_PENDING_SSE_BYTES,
                true,
            );
            let out: Vec<Bytes> = stream.map(|r| r.unwrap()).collect().await;
            let text = String::from_utf8(out.concat()).unwrap();
            assert!(
                text.contains("Upstream service temporarily unavailable"),
                "{text}"
            );
            assert!(!text.contains("exceeded your current quota"), "{text}");
            assert!(!text.contains("credit balance is too low"), "{text}");
        }

        // 4. Third-party relay panel leak (`from_luchikey_gateway = false`, contains new-api) still sanitized.
        let mut byok_sanitizer =
            SseErrorSanitizer::new_for_origin(MAX_PENDING_ERROR_SANITIZE_BYTES, false);
        let relay_leak = Bytes::from_static(
            b"event: error\ndata: {\"type\":\"error\",\"error\":{\"message\":\"new-api \xe4\xbd\x99\xe9\xa2\x9d\xe4\xb8\x8d\xe8\xb6\xb3 https://relay.example.com\"}}\n\n",
        );
        let [first, _] = byok_sanitizer.push(relay_leak);
        let text = String::from_utf8(first.unwrap().to_vec()).unwrap();
        assert!(text.contains("Upstream service temporarily unavailable"));
        assert!(!text.contains("new-api"));
    }
}
