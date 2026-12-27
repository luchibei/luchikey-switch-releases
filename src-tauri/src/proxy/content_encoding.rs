//! HTTP content-encoding 工具。
//!
//! reqwest 的自动解压已禁用（为了透传 accept-encoding），需要手动解压。
//! 请求侧（如 Codex Desktop 在登录态发压缩请求体）与响应侧（上游压缩响应体）
//! 共用同一套解压逻辑。

use axum::http::header::HeaderMap;
use bytes::Bytes;
use futures::stream::{Stream, StreamExt};
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use tokio::sync::Semaphore;

/// Payloads at or above 64 KiB offload decompression off Tokio async worker threads.
pub(crate) const ASYNC_DECOMPRESS_THRESHOLD_BYTES: usize = 64 * 1024;
const MAX_CONCURRENT_ASYNC_DECOMPRESSIONS: usize = 8;
static DECOMPRESS_SEMAPHORE: Semaphore = Semaphore::const_new(MAX_CONCURRENT_ASYNC_DECOMPRESSIONS);

/// 把 content-encoding 值拆成有序 coding 列表（去掉 identity 与空值）。
///
/// HTTP 允许堆叠编码（如 `gzip, zstd`），各 coding 以逗号分隔；亦允许重复
/// content-encoding 头，语义等同逗号拼接（见 [`get_content_encoding`]）。
fn split_codings(content_encoding: &str) -> Vec<&str> {
    content_encoding
        .split(',')
        .map(str::trim)
        .filter(|c| !c.is_empty() && *c != "identity")
        .collect()
}

/// 单个 coding 是否可被解压。
fn is_single_supported(coding: &str) -> bool {
    matches!(
        coding,
        "gzip" | "x-gzip" | "deflate" | "br" | "zstd" | "zst"
    )
}

/// 解压失败原因。把「输出超预算」与「数据损坏」区分开：前者是安全拒绝信号，
/// 响应侧调用方应据此拒绝响应（502），而不是当成普通解压失败静默回退。
#[derive(Debug)]
pub(crate) enum DecompressError {
    /// 底层解码失败（数据损坏 / 格式不符）。
    Io(std::io::Error),
    /// 解压输出超过 `limit` 字节即中止；此时真实输出大小未知，只会大于 limit。
    TooLarge { limit: usize },
}

impl std::fmt::Display for DecompressError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(e) => write!(f, "{e}"),
            Self::TooLarge { limit } => write!(f, "解压输出超过上限 {limit} 字节"),
        }
    }
}

impl std::error::Error for DecompressError {}

impl From<std::io::Error> for DecompressError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}

impl From<DecompressError> for std::io::Error {
    fn from(e: DecompressError) -> Self {
        match e {
            DecompressError::Io(e) => e,
            DecompressError::TooLarge { limit } => {
                std::io::Error::other(format!("decompressed body exceeds {limit} bytes"))
            }
        }
    }
}

/// 从解码器读取解压输出，最多 `max_bytes`；一旦输出超过预算立即中止读取并返回
/// [`DecompressError::TooLarge`] —— 压缩炸弹在预算耗尽处被截停，而不是先在内存里
/// 完整展开再比较大小。
fn read_with_output_limit<R: Read>(
    reader: R,
    max_bytes: usize,
) -> Result<Vec<u8>, DecompressError> {
    // saturating_add：无界调用（max_bytes = usize::MAX）时预算保持 usize::MAX
    let budget = max_bytes.saturating_add(1) as u64;
    let mut limited = reader.take(budget);
    let mut out = Vec::new();
    limited.read_to_end(&mut out)?;
    if out.len() > max_bytes {
        return Err(DecompressError::TooLarge { limit: max_bytes });
    }
    Ok(out)
}

/// 解压单个 content-coding，输出上限 `max_output_bytes`。未知编码返回 `Ok(None)`。
fn decompress_single(
    coding: &str,
    body: &[u8],
    max_output_bytes: usize,
) -> Result<Option<Vec<u8>>, DecompressError> {
    match coding {
        "gzip" | "x-gzip" => {
            let decoder = flate2::read::GzDecoder::new(body);
            Ok(Some(read_with_output_limit(decoder, max_output_bytes)?))
        }
        "deflate" => {
            // RFC 9110: deflate 指 zlib 包裹格式；但部分上游 / 客户端发 raw deflate 流。
            // 先按规范尝试 zlib，失败再回退 raw —— 否则合规来源必然解压失败，
            // 原始压缩字节会被 fail-open 透传给 JSON 解析（#2234 形态 C 之一）。
            let zlib = flate2::read::ZlibDecoder::new(body);
            match read_with_output_limit(zlib, max_output_bytes) {
                Ok(decompressed) => Ok(Some(decompressed)),
                Err(zlib_err) => {
                    // TooLarge 也要回退：raw 流被误判为 zlib 时可能在预算处截停，
                    // 回退后若真是炸弹，raw 解码同样会触发 TooLarge。
                    log::debug!("deflate 按 zlib 解压失败（{zlib_err}），回退 raw deflate");
                    let raw = flate2::read::DeflateDecoder::new(body);
                    Ok(Some(read_with_output_limit(raw, max_output_bytes)?))
                }
            }
        }
        "br" => {
            let decoder = brotli::Decompressor::new(std::io::Cursor::new(body), 4096);
            Ok(Some(read_with_output_limit(decoder, max_output_bytes)?))
        }
        "zstd" | "zst" => {
            // Codex 登录态对请求体启用 zstd（Compression::Zstd）；上游也可能 zstd 压缩响应。
            let decoder = zstd::stream::read::Decoder::new(std::io::Cursor::new(body))?;
            Ok(Some(read_with_output_limit(decoder, max_output_bytes)?))
        }
        _ => Ok(None),
    }
}

/// 根据 content-encoding 解压 body 字节，支持堆叠编码（如 `gzip, zstd`），
/// 且每个 coding 的解压输出（含堆叠编码的中间产物）都受 `max_output_bytes`
/// 限制，超限即中止并返回 [`DecompressError::TooLarge`]，用于防御响应侧压缩炸弹。
///
/// RFC 9110 §8.4：codings 按**应用顺序**列出，故解压须**反向**（最后应用的先解）。
/// 返回 `Ok(None)` 表示存在不受支持的编码、原样透传——此时调用方必须保留
/// content-encoding 头，否则下游（诊断 / 客户端）会把压缩字节误当明文。
///
/// 对于 `>= 64 KiB` 的大压缩体，若当前运行在多线程 Tokio 运行时中，通过
/// `tokio::task::block_in_place` 主动让出异步 worker，避免大体积 `zstd`/`gzip`
/// 解压阻塞其他并发请求；异步调用方应优先使用 [`decompress_body_with_limit_async`]。
pub(crate) fn decompress_body_with_limit(
    content_encoding: &str,
    body: &[u8],
    max_output_bytes: usize,
) -> Result<Option<Vec<u8>>, DecompressError> {
    if !validate_supported_codings(content_encoding) {
        return Ok(None);
    }
    if body.len() >= ASYNC_DECOMPRESS_THRESHOLD_BYTES
        && tokio::runtime::Handle::try_current().is_ok_and(|h| {
            matches!(
                h.runtime_flavor(),
                tokio::runtime::RuntimeFlavor::MultiThread
            )
        })
    {
        return tokio::task::block_in_place(|| {
            decompress_body_with_limit_sync(content_encoding, body, max_output_bytes)
        });
    }
    decompress_body_with_limit_sync(content_encoding, body, max_output_bytes)
}

/// 异步解压版本：当压缩输入 `>= 64 KiB` 时卸载到 `tokio::task::spawn_blocking`
/// （并受信号量限流），避免大体积 `zstd`/`gzip` 解压阻塞 Tokio 异步 worker。
pub(crate) async fn decompress_body_with_limit_async(
    content_encoding: &str,
    body: Bytes,
    max_output_bytes: usize,
) -> Result<Option<Vec<u8>>, DecompressError> {
    if !validate_supported_codings(content_encoding) {
        return Ok(None);
    }
    if body.len() < ASYNC_DECOMPRESS_THRESHOLD_BYTES {
        return decompress_body_with_limit_sync(content_encoding, &body, max_output_bytes);
    }
    let _permit = DECOMPRESS_SEMAPHORE.acquire().await.map_err(|e| {
        DecompressError::Io(std::io::Error::other(format!(
            "decompression semaphore closed: {e}"
        )))
    })?;
    let encoding = content_encoding.to_owned();
    tokio::task::spawn_blocking(move || {
        decompress_body_with_limit_sync(&encoding, &body, max_output_bytes)
    })
    .await
    .map_err(|e| {
        DecompressError::Io(std::io::Error::other(format!(
            "decompression blocking task failed: {e}"
        )))
    })?
}

fn validate_supported_codings(content_encoding: &str) -> bool {
    let codings = split_codings(content_encoding);
    if codings.is_empty() {
        return false;
    }
    // 任一 coding 不支持就整体放弃解压、保头透传，避免半解码的脏数据。
    if !codings.iter().all(|c| is_single_supported(c)) {
        log::warn!("不支持的 content-encoding: {content_encoding}，跳过解压");
        return false;
    }
    true
}

fn decompress_body_with_limit_sync(
    content_encoding: &str,
    body: &[u8],
    max_output_bytes: usize,
) -> Result<Option<Vec<u8>>, DecompressError> {
    let codings = split_codings(content_encoding);
    if codings.is_empty() || !codings.iter().all(|c| is_single_supported(c)) {
        return Ok(None);
    }

    // 反向解码：列表末尾是最后应用的编码，须最先解。
    let mut data: Option<Vec<u8>> = None;
    for coding in codings.iter().rev() {
        let input = data.as_deref().unwrap_or(body);
        match decompress_single(coding, input, max_output_bytes)? {
            Some(decompressed) => data = Some(decompressed),
            // 上面 is_single_supported 已校验，理论不会发生；防御性兜底。
            None => return Ok(None),
        }
    }
    Ok(data)
}

/// 无输出上限的 [`decompress_body_with_limit`] 版本，供请求侧等已有自身
/// 体积约束的调用方使用。
#[cfg(test)]
pub(crate) fn decompress_body(
    content_encoding: &str,
    body: &[u8],
) -> Result<Option<Vec<u8>>, std::io::Error> {
    decompress_body_with_limit(content_encoding, body, usize::MAX).map_err(Into::into)
}

/// 该 content-encoding（含堆叠，如 `gzip, zstd`）是否全部可被解压。
///
/// 请求侧用它做闸门：无法解压的压缩体不能透传给 JSON 解析，需直接拒绝。
pub(crate) fn is_supported_content_encoding(content_encoding: &str) -> bool {
    let codings = split_codings(content_encoding);
    !codings.is_empty() && codings.iter().all(|c| is_single_supported(c))
}

/// 从 header 提取 content-encoding（合并重复头，忽略 identity 与空值）。
///
/// HTTP 允许重复 content-encoding 头，语义等同逗号拼接，故用 `get_all` 合并；
/// 返回值可能含多个逗号分隔的 coding，交由 [`decompress_body`] 反向解码。
pub(crate) fn get_content_encoding(headers: &HeaderMap) -> Option<String> {
    let combined = headers
        .get_all("content-encoding")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(", ")
        .to_lowercase();
    if split_codings(&combined).is_empty() {
        return None;
    }
    Some(combined)
}

struct BoundedDecodeWriter {
    buf: Vec<u8>,
    total: usize,
    limit: usize,
}

impl BoundedDecodeWriter {
    fn new(limit: usize) -> Self {
        Self {
            buf: Vec::new(),
            total: 0,
            limit,
        }
    }

    fn take_chunk(&mut self) -> Bytes {
        Bytes::from(std::mem::take(&mut self.buf))
    }
}

impl Write for BoundedDecodeWriter {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        let next = self.total.saturating_add(data.len());
        if next > self.limit {
            return Err(DecompressError::TooLarge { limit: self.limit }.into());
        }
        self.buf.extend_from_slice(data);
        self.total = next;
        Ok(data.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Incrementally decompresses a gzip HTTP byte stream (`Z_SYNC_FLUSH`-friendly),
/// yielding decoded plaintext chunks immediately without waiting for EOF while
/// enforcing `max_output_bytes` and verifying the gzip trailer on clean EOF.
pub(crate) fn decode_gzip_stream(
    stream: impl Stream<Item = Result<Bytes, std::io::Error>> + Send + 'static,
    max_output_bytes: usize,
) -> impl Stream<Item = Result<Bytes, std::io::Error>> + Send {
    async_stream::stream! {
        let mut decoder = flate2::write::GzDecoder::new(BoundedDecodeWriter::new(max_output_bytes));
        tokio::pin!(stream);
        while let Some(item) = stream.next().await {
            match item {
                Ok(chunk) => {
                    if chunk.is_empty() {
                        continue;
                    }
                    if let Err(e) = decoder.write_all(&chunk) {
                        yield Err(e);
                        return;
                    }
                    if let Err(e) = decoder.flush() {
                        yield Err(e);
                        return;
                    }
                    let decoded = decoder.get_mut().take_chunk();
                    if !decoded.is_empty() {
                        yield Ok(decoded);
                    }
                }
                Err(e) => {
                    yield Err(e);
                    return;
                }
            }
        }
        match decoder.finish() {
            Ok(mut writer) => {
                let tail = writer.take_chunk();
                if !tail.is_empty() {
                    yield Ok(tail);
                }
            }
            Err(e) => {
                yield Err(e);
            }
        }
    }
}

/// Outcome of streaming bounded-prefix decompression for diagnostic error bodies.
pub(crate) enum PrefixDecompressResult {
    /// Decoded plaintext prefix (up to `max_output_bytes`).
    Decoded(Vec<u8>),
    /// Unsupported content-encoding; contains raw truncated bytes (up to `max_output_bytes`).
    Unsupported(Vec<u8>),
    /// Compressed data failed to decode before reaching the output cap.
    DecodeFailed,
}

struct PrefixCaptureState {
    buf: Vec<u8>,
    limit: usize,
    reached_limit: bool,
}

#[derive(Clone)]
struct PrefixCaptureWriter(Arc<Mutex<PrefixCaptureState>>);

impl PrefixCaptureWriter {
    fn new(limit: usize) -> Self {
        Self(Arc::new(Mutex::new(PrefixCaptureState {
            buf: Vec::with_capacity(limit.min(8 * 1024)),
            limit,
            reached_limit: false,
        })))
    }

    fn reached_limit(&self) -> bool {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .reached_limit
    }

    fn is_empty(&self) -> bool {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .buf
            .is_empty()
    }

    fn reset(&self) {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        state.buf.clear();
        state.reached_limit = false;
    }

    fn take_buf(&self) -> Vec<u8> {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        std::mem::take(&mut state.buf)
    }
}

impl Write for PrefixCaptureWriter {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if state.reached_limit {
            return Err(std::io::Error::new(
                std::io::ErrorKind::WriteZero,
                "decompressed prefix limit reached",
            ));
        }
        let remaining = state.limit.saturating_sub(state.buf.len());
        let take = data.len().min(remaining);
        if take > 0 {
            state.buf.extend_from_slice(&data[..take]);
        }
        if state.buf.len() >= state.limit {
            state.reached_limit = true;
            if take < data.len() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::WriteZero,
                    "decompressed prefix limit reached",
                ));
            }
        }
        Ok(take)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

trait StreamingPrefixDecoder: Write + Send {
    fn finish_decode(self: Box<Self>) -> std::io::Result<()>;
}

impl StreamingPrefixDecoder for PrefixCaptureWriter {
    fn finish_decode(self: Box<Self>) -> std::io::Result<()> {
        Ok(())
    }
}

impl StreamingPrefixDecoder for flate2::write::GzDecoder<Box<dyn StreamingPrefixDecoder>> {
    fn finish_decode(self: Box<Self>) -> std::io::Result<()> {
        let inner = (*self).finish()?;
        inner.finish_decode()
    }
}

impl StreamingPrefixDecoder for flate2::write::ZlibDecoder<Box<dyn StreamingPrefixDecoder>> {
    fn finish_decode(self: Box<Self>) -> std::io::Result<()> {
        let inner = (*self).finish()?;
        inner.finish_decode()
    }
}

impl StreamingPrefixDecoder for flate2::write::DeflateDecoder<Box<dyn StreamingPrefixDecoder>> {
    fn finish_decode(self: Box<Self>) -> std::io::Result<()> {
        let inner = (*self).finish()?;
        inner.finish_decode()
    }
}

impl StreamingPrefixDecoder for brotli::DecompressorWriter<Box<dyn StreamingPrefixDecoder>> {
    fn finish_decode(mut self: Box<Self>) -> std::io::Result<()> {
        self.close()?;
        let inner = (*self)
            .into_inner()
            .map_err(|_| std::io::Error::other("brotli stream finalize failed"))?;
        inner.finish_decode()
    }
}

impl StreamingPrefixDecoder
    for zstd::stream::write::Decoder<'static, Box<dyn StreamingPrefixDecoder>>
{
    fn finish_decode(mut self: Box<Self>) -> std::io::Result<()> {
        self.flush()?;
        let inner = (*self).into_inner();
        inner.finish_decode()
    }
}

fn build_streaming_prefix_decoder(
    codings: &[&str],
    sink: PrefixCaptureWriter,
    raw_deflate: bool,
) -> std::io::Result<Box<dyn StreamingPrefixDecoder>> {
    // Codings are listed in application order (RFC 9110 §8.4), so wrapping in forward
    // order puts the first-applied coding innermost (closest to `sink`) and the
    // last-applied coding outermost (first to decode incoming wire chunks).
    let mut pipeline: Box<dyn StreamingPrefixDecoder> = Box::new(sink);
    for &coding in codings {
        pipeline = match coding {
            "gzip" | "x-gzip" => Box::new(flate2::write::GzDecoder::new(pipeline)),
            "deflate" if raw_deflate => Box::new(flate2::write::DeflateDecoder::new(pipeline)),
            "deflate" => Box::new(flate2::write::ZlibDecoder::new(pipeline)),
            "br" => Box::new(brotli::DecompressorWriter::new(pipeline, 4096)),
            "zstd" | "zst" => Box::new(zstd::stream::write::Decoder::new(pipeline)?),
            other => {
                return Err(std::io::Error::other(format!(
                    "unsupported content-encoding: {other}"
                )));
            }
        };
    }
    Ok(pipeline)
}

/// Incrementally decompresses up to `max_output_bytes` of plaintext from a response byte stream.
///
/// Unlike truncating compressed wire bytes before decoding (which corrupts >64 KiB gzip/br/zstd
/// streams with `UnexpectedEof` or trips whole-body size limits), this feeds chunks through a
/// streaming decoder pipeline and stops reading as soon as `max_output_bytes` of decompressed
/// output has been captured (or `max_compressed_input_bytes` of raw input is reached).
pub(crate) async fn read_stream_decoded_prefix<S>(
    content_encoding: &str,
    stream: S,
    max_output_bytes: usize,
    max_compressed_input_bytes: usize,
) -> Result<PrefixDecompressResult, std::io::Error>
where
    S: Stream<Item = Result<Bytes, std::io::Error>> + Send,
{
    tokio::pin!(stream);
    let codings = split_codings(content_encoding);
    if codings.is_empty() || !codings.iter().all(|c| is_single_supported(c)) {
        if !codings.is_empty() {
            log::warn!("不支持的 content-encoding: {content_encoding}，跳过解压");
        }
        let mut raw = Vec::new();
        while raw.len() < max_output_bytes {
            let Some(item) = stream.next().await else {
                break;
            };
            let chunk = item?;
            let take = chunk.len().min(max_output_bytes - raw.len());
            raw.extend_from_slice(&chunk[..take]);
        }
        return Ok(PrefixDecompressResult::Unsupported(raw));
    }

    let sink = PrefixCaptureWriter::new(max_output_bytes);
    let has_deflate = codings.contains(&"deflate");
    let mut raw_deflate = false;
    let Ok(mut decoder) = build_streaming_prefix_decoder(&codings, sink.clone(), false) else {
        return Ok(PrefixDecompressResult::DecodeFailed);
    };

    // Keep initial wire bytes only while zlib-deflate has not yet emitted output,
    // so non-compliant raw deflate streams can fall back cleanly.
    const MAX_DEFLATE_REPLAY_BYTES: usize = 256 * 1024;
    let mut deflate_replay: Option<Vec<u8>> = has_deflate.then(Vec::new);
    let mut total_compressed_read = 0usize;
    let mut compressed_cap_hit = false;

    while let Some(item) = stream.next().await {
        let chunk = item?;
        if chunk.is_empty() {
            continue;
        }
        let remaining_in = max_compressed_input_bytes.saturating_sub(total_compressed_read);
        if remaining_in == 0 {
            compressed_cap_hit = true;
            break;
        }
        let slice = if chunk.len() > remaining_in {
            compressed_cap_hit = true;
            &chunk[..remaining_in]
        } else {
            chunk.as_ref()
        };
        total_compressed_read += slice.len();

        if let Some(ref mut replay) = deflate_replay {
            if replay.len() + slice.len() <= MAX_DEFLATE_REPLAY_BYTES {
                replay.extend_from_slice(slice);
            } else {
                deflate_replay = None;
            }
        }

        match decoder.write_all(slice) {
            Ok(()) => {
                if sink.reached_limit() {
                    return Ok(PrefixDecompressResult::Decoded(sink.take_buf()));
                }
                if !sink.is_empty() {
                    deflate_replay = None;
                }
            }
            Err(_) if sink.reached_limit() => {
                return Ok(PrefixDecompressResult::Decoded(sink.take_buf()));
            }
            Err(_) if !raw_deflate && deflate_replay.is_some() => {
                let replay = deflate_replay.take().unwrap_or_default();
                raw_deflate = true;
                sink.reset();
                let Ok(mut raw_decoder) =
                    build_streaming_prefix_decoder(&codings, sink.clone(), true)
                else {
                    return Ok(PrefixDecompressResult::DecodeFailed);
                };
                match raw_decoder.write_all(&replay) {
                    Ok(()) => {
                        if sink.reached_limit() {
                            return Ok(PrefixDecompressResult::Decoded(sink.take_buf()));
                        }
                        decoder = raw_decoder;
                    }
                    Err(_) if sink.reached_limit() => {
                        return Ok(PrefixDecompressResult::Decoded(sink.take_buf()));
                    }
                    Err(_) => return Ok(PrefixDecompressResult::DecodeFailed),
                }
            }
            Err(_) => return Ok(PrefixDecompressResult::DecodeFailed),
        }

        if compressed_cap_hit {
            break;
        }
    }

    if total_compressed_read == 0 {
        return Ok(PrefixDecompressResult::Decoded(Vec::new()));
    }

    match decoder.finish_decode() {
        Ok(()) => Ok(PrefixDecompressResult::Decoded(sink.take_buf())),
        Err(_) if sink.reached_limit() => Ok(PrefixDecompressResult::Decoded(sink.take_buf())),
        Err(_) if !raw_deflate && deflate_replay.is_some() => {
            let replay = deflate_replay.take().unwrap_or_default();
            sink.reset();
            let Ok(mut raw_decoder) = build_streaming_prefix_decoder(&codings, sink.clone(), true)
            else {
                return Ok(PrefixDecompressResult::DecodeFailed);
            };
            let write_ok = raw_decoder.write_all(&replay).is_ok();
            if sink.reached_limit() {
                return Ok(PrefixDecompressResult::Decoded(sink.take_buf()));
            }
            if !write_ok {
                return Ok(PrefixDecompressResult::DecodeFailed);
            }
            match raw_decoder.finish_decode() {
                Ok(()) => Ok(PrefixDecompressResult::Decoded(sink.take_buf())),
                Err(_) if sink.reached_limit() => {
                    Ok(PrefixDecompressResult::Decoded(sink.take_buf()))
                }
                Err(_) => Ok(PrefixDecompressResult::DecodeFailed),
            }
        }
        Err(_) if compressed_cap_hit && !sink.is_empty() => {
            Ok(PrefixDecompressResult::Decoded(sink.take_buf()))
        }
        Err(_) => Ok(PrefixDecompressResult::DecodeFailed),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn decompress_body_deflate_handles_zlib_wrapped_per_rfc9110() {
        // RFC 9110 规范的 deflate = zlib 包裹格式（合规来源发的就是这个）
        let payload = br#"{"ok":true}"#;
        let mut encoder =
            flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        std::io::Write::write_all(&mut encoder, payload).unwrap();
        let compressed = encoder.finish().unwrap();

        let decompressed = decompress_body("deflate", &compressed).unwrap().unwrap();
        assert_eq!(decompressed, payload);
    }

    #[test]
    fn decompress_body_deflate_falls_back_to_raw_stream() {
        // 部分来源违规发 raw deflate 流，保持兼容
        let payload = br#"{"ok":true}"#;
        let mut encoder =
            flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        std::io::Write::write_all(&mut encoder, payload).unwrap();
        let compressed = encoder.finish().unwrap();

        let decompressed = decompress_body("deflate", &compressed).unwrap().unwrap();
        assert_eq!(decompressed, payload);
    }

    #[test]
    fn decompress_body_zstd_roundtrip() {
        // Codex 登录态发的就是 zstd 压缩请求体
        let payload = br#"{"hello":"world","n":42}"#;
        let compressed = zstd::stream::encode_all(std::io::Cursor::new(&payload[..]), 0).unwrap();
        let decompressed = decompress_body("zstd", &compressed).unwrap().unwrap();
        assert_eq!(decompressed, payload);
    }

    #[test]
    fn decompress_body_stacked_gzip_then_zstd_decodes_in_reverse() {
        // Content-Encoding: gzip, zstd 表示先 gzip 后 zstd，解压须反向（先 zstd 后 gzip）
        let payload = br#"{"stacked":true}"#;
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        std::io::Write::write_all(&mut gz, payload).unwrap();
        let gzipped = gz.finish().unwrap();
        let stacked = zstd::stream::encode_all(std::io::Cursor::new(&gzipped[..]), 0).unwrap();

        let decompressed = decompress_body("gzip, zstd", &stacked).unwrap().unwrap();
        assert_eq!(decompressed, payload);
    }

    #[test]
    fn decompress_body_stacked_with_unsupported_returns_none() {
        // 堆叠里只要有一个不支持，就整体保头透传
        let result = decompress_body("snappy, zstd", b"\x00\x01\x02\x03").unwrap();
        assert!(result.is_none());
    }

    #[test]
    fn decompress_body_unknown_encoding_returns_none_to_keep_headers() {
        // 未知编码必须返回 None（而非伪装成"已解码"），否则 content-encoding
        // 头被剥掉，下游诊断会把压缩字节误报成明文
        let result = decompress_body("snappy", b"\x00\x01\x02\x03").unwrap();
        assert!(result.is_none());
    }

    /// 生成确定性伪随机字节（LCG），避免测试引入 rand 依赖。
    fn pseudo_random_bytes(len: usize) -> Vec<u8> {
        let mut state: u64 = 0x243F_6A88_85A3_08D3;
        (0..len)
            .map(|_| {
                state = state
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                (state >> 33) as u8
            })
            .collect()
    }

    fn gzip_compress(payload: &[u8]) -> Vec<u8> {
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        std::io::Write::write_all(&mut encoder, payload).unwrap();
        encoder.finish().unwrap()
    }

    #[test]
    fn decompress_body_with_limit_passes_payload_under_limit() {
        let payload = br#"{"ok":true}"#;
        let compressed = gzip_compress(payload);

        let out = decompress_body_with_limit("gzip", &compressed, 1024)
            .unwrap()
            .unwrap();
        assert_eq!(out, payload);
    }

    #[test]
    fn decompress_body_with_limit_allows_exactly_limit_bytes() {
        let payload = vec![7u8; 64 * 1024];
        let compressed = gzip_compress(&payload);

        let out = decompress_body_with_limit("gzip", &compressed, 64 * 1024)
            .unwrap()
            .unwrap();
        assert_eq!(out.len(), 64 * 1024);
        assert_eq!(out, payload);
    }

    #[test]
    fn decompress_body_with_limit_aborts_gzip_bomb_mid_stream() {
        // 4 MiB 伪随机数据（压缩率约 1:1）gzip 后截断到 2 MiB：流在产出约 2 MiB
        // 解压数据后 abrupt 结束。有界读取应在 1 MiB 预算耗尽处报 TooLarge；
        // 无界读取会一路读到残缺的流尾报 UnexpectedEof（Io）——两者可区分，
        // 因此该测试能识别"先完整展开再比较"的退化。
        let payload = pseudo_random_bytes(4 * 1024 * 1024);
        let compressed = gzip_compress(&payload);
        assert!(compressed.len() > 2 * 1024 * 1024);
        let truncated = &compressed[..2 * 1024 * 1024];

        let result = decompress_body_with_limit("gzip", truncated, 1024 * 1024);
        assert!(
            matches!(result, Err(DecompressError::TooLarge { .. })),
            "应在预算耗尽处截停（TooLarge），而不是读到流尾才报错: {:?}",
            result.as_ref().map(|o| o.as_ref().map(Vec::len))
        );
    }

    #[test]
    fn decompress_body_with_limit_rejects_zstd_bomb() {
        // 高压缩比 payload：8 MiB 全零 → zstd 压缩后仅数 KiB，完整展开必然超限
        let payload = vec![0u8; 8 * 1024 * 1024];
        let compressed = zstd::stream::encode_all(std::io::Cursor::new(&payload[..]), 0).unwrap();
        assert!(compressed.len() < 1024 * 1024);

        let result = decompress_body_with_limit("zstd", &compressed, 1024 * 1024);
        assert!(
            matches!(result, Err(DecompressError::TooLarge { .. })),
            "zstd 压缩炸弹应在预算耗尽处截停: {:?}",
            result.as_ref().map(|o| o.as_ref().map(Vec::len))
        );
    }

    #[test]
    fn decompress_body_with_limit_rejects_brotli_bomb() {
        let payload = vec![0u8; 8 * 1024 * 1024];
        let mut compressed = Vec::new();
        {
            let mut writer = brotli::CompressorWriter::new(&mut compressed, 4096, 5, 22);
            std::io::Write::write_all(&mut writer, &payload).unwrap();
        }
        assert!(compressed.len() < 1024 * 1024);

        let result = decompress_body_with_limit("br", &compressed, 1024 * 1024);
        assert!(
            matches!(result, Err(DecompressError::TooLarge { .. })),
            "brotli 压缩炸弹应在预算耗尽处截停: {:?}",
            result.as_ref().map(|o| o.as_ref().map(Vec::len))
        );
    }

    #[test]
    fn decompress_body_with_limit_bounds_intermediate_stage_of_stacked_encodings() {
        // 堆叠编码 gzip, zstd：zstd 先解出 gzip 流（小），gzip 再展开成 8 MiB。
        // 中间产物同样受预算约束，不能只在最后一级设防。
        let payload = vec![0u8; 8 * 1024 * 1024];
        let gzipped = gzip_compress(&payload);
        let stacked = zstd::stream::encode_all(std::io::Cursor::new(&gzipped[..]), 0).unwrap();

        let result = decompress_body_with_limit("gzip, zstd", &stacked, 1024 * 1024);
        assert!(
            matches!(result, Err(DecompressError::TooLarge { .. })),
            "堆叠编码的中间解压产物也应受预算约束: {:?}",
            result.as_ref().map(|o| o.as_ref().map(Vec::len))
        );
    }

    #[test]
    fn is_supported_content_encoding_matches_decompressable() {
        for enc in [
            "gzip",
            "x-gzip",
            "deflate",
            "br",
            "zstd",
            "zst",
            "gzip, zstd",
        ] {
            assert!(is_supported_content_encoding(enc), "{enc} 应受支持");
        }
        for enc in ["identity", "snappy", "compress", "", "gzip, snappy"] {
            assert!(!is_supported_content_encoding(enc), "{enc} 不应受支持");
        }
    }

    #[test]
    fn get_content_encoding_combines_repeated_headers() {
        // 重复的 content-encoding 头等同逗号拼接，须用 get_all 合并
        let mut headers = HeaderMap::new();
        headers.append("content-encoding", HeaderValue::from_static("gzip"));
        headers.append("content-encoding", HeaderValue::from_static("zstd"));
        assert_eq!(
            get_content_encoding(&headers).as_deref(),
            Some("gzip, zstd")
        );
    }

    #[test]
    fn get_content_encoding_ignores_identity_only() {
        let mut headers = HeaderMap::new();
        headers.append("content-encoding", HeaderValue::from_static("identity"));
        assert_eq!(get_content_encoding(&headers), None);
    }

    #[tokio::test]
    async fn decode_gzip_stream_yields_incrementally_on_sync_flush_and_rejects_truncated() {
        use std::io::Write;
        let (tx, rx) = tokio::sync::mpsc::channel::<Result<Bytes, std::io::Error>>(8);
        let input =
            futures::stream::unfold(
                rx,
                |mut r| async move { r.recv().await.map(|item| (item, r)) },
            );
        let mut decoded_stream = Box::pin(decode_gzip_stream(input, 1024 * 1024));

        // Compress event 1 with Z_SYNC_FLUSH (Write::flush) without closing gzip stream
        let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        let ev1 = b"event: response.created\ndata: {\"type\":\"response.created\"}\n\n";
        enc.write_all(ev1).unwrap();
        enc.flush().unwrap();
        let chunk1 = std::mem::take(enc.get_mut());
        tx.send(Ok(Bytes::from(chunk1))).await.unwrap();

        // Client MUST receive ev1 immediately BEFORE ev2 or EOF is sent
        let out1 = tokio::time::timeout(std::time::Duration::from_secs(1), decoded_stream.next())
            .await
            .expect("ev1 should not block on EOF")
            .unwrap()
            .unwrap();
        assert_eq!(out1.as_ref(), ev1);

        let ev2 = b"event: response.completed\ndata: {\"type\":\"response.completed\"}\n\n";
        enc.write_all(ev2).unwrap();
        let final_chunk = enc.finish().unwrap();
        let split_at = final_chunk.len().saturating_sub(2);
        tx.send(Ok(Bytes::from(final_chunk[..split_at].to_vec())))
            .await
            .unwrap();
        drop(tx);

        // Drain remainder -> truncated trailer MUST yield Err
        let mut saw_err = false;
        while let Some(item) = decoded_stream.next().await {
            if item.is_err() {
                saw_err = true;
                break;
            }
        }
        assert!(saw_err, "truncated gzip trailer must surface error on EOF");
    }

    #[tokio::test]
    async fn decode_gzip_stream_enforces_max_output_limit() {
        use std::io::Write;
        let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        enc.write_all(&vec![b'a'; 8192]).unwrap();
        let gz = enc.finish().unwrap();
        let input = futures::stream::once(async move { Ok::<_, std::io::Error>(Bytes::from(gz)) });
        let mut decoded = Box::pin(decode_gzip_stream(input, 1024));
        let mut got_err = false;
        while let Some(item) = decoded.next().await {
            if item.is_err() {
                got_err = true;
                break;
            }
        }
        assert!(
            got_err,
            "stream decompression must abort above max_output_bytes"
        );
    }

    #[tokio::test]
    async fn decompress_body_with_limit_async_handles_below_and_above_64kib_threshold() {
        assert_eq!(ASYNC_DECOMPRESS_THRESHOLD_BYTES, 64 * 1024);

        // Below 64 KiB (inline path): zstd + gzip roundtrip & unsupported passthrough.
        let small = br#"{"small":true}"#;
        let small_zstd = zstd::stream::encode_all(std::io::Cursor::new(&small[..]), 0).unwrap();
        assert!(small_zstd.len() < ASYNC_DECOMPRESS_THRESHOLD_BYTES);
        let out_small = decompress_body_with_limit_async("zstd", Bytes::from(small_zstd), 1024)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(out_small, small);
        assert!(
            decompress_body_with_limit_async("snappy", Bytes::from_static(b"raw"), 1024)
                .await
                .unwrap()
                .is_none()
        );

        // Above 64 KiB compressed (spawn_blocking offload path): incompressible PRNG
        // bytes keep compressed payload >= 64 KiB for both gzip and zstd.
        let large = pseudo_random_bytes(ASYNC_DECOMPRESS_THRESHOLD_BYTES + 64 * 1024);
        let large_gz = gzip_compress(&large);
        assert!(large_gz.len() >= ASYNC_DECOMPRESS_THRESHOLD_BYTES);
        let out_gz = decompress_body_with_limit_async(
            "gzip",
            Bytes::from(large_gz.clone()),
            large.len() + 1024,
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(out_gz, large);

        let large_zstd = zstd::stream::encode_all(std::io::Cursor::new(&large[..]), 0).unwrap();
        assert!(large_zstd.len() >= ASYNC_DECOMPRESS_THRESHOLD_BYTES);
        let out_zstd =
            decompress_body_with_limit_async("zstd", Bytes::from(large_zstd), large.len() + 1024)
                .await
                .unwrap()
                .unwrap();
        assert_eq!(out_zstd, large);

        // Limit enforcement still returns TooLarge on the spawn_blocking path.
        let limit = ASYNC_DECOMPRESS_THRESHOLD_BYTES;
        let too_large =
            decompress_body_with_limit_async("gzip", Bytes::from(large_gz), limit).await;
        assert!(matches!(
            too_large,
            Err(DecompressError::TooLarge { limit: actual }) if actual == limit
        ));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn sync_decompress_above_64kib_is_safe_on_current_thread_runtime() {
        let large = pseudo_random_bytes(ASYNC_DECOMPRESS_THRESHOLD_BYTES + 16 * 1024);
        let compressed = gzip_compress(&large);
        assert!(compressed.len() >= ASYNC_DECOMPRESS_THRESHOLD_BYTES);
        let out = decompress_body_with_limit("gzip", &compressed, large.len() + 1024)
            .unwrap()
            .unwrap();
        assert_eq!(out, large);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn large_decompress_offloads_off_tokio_workers_on_multithread_runtime() {
        let large = pseudo_random_bytes(ASYNC_DECOMPRESS_THRESHOLD_BYTES + 64 * 1024);
        let compressed_zstd =
            zstd::stream::encode_all(std::io::Cursor::new(&large[..]), 0).unwrap();
        assert!(compressed_zstd.len() >= ASYNC_DECOMPRESS_THRESHOLD_BYTES);

        let (async_res, sync_res) = tokio::join!(
            decompress_body_with_limit_async(
                "zstd",
                Bytes::from(compressed_zstd.clone()),
                large.len() + 1024,
            ),
            async { decompress_body_with_limit("zstd", &compressed_zstd, large.len() + 1024) }
        );
        assert_eq!(async_res.unwrap().unwrap(), large);
        assert_eq!(sync_res.unwrap().unwrap(), large);
    }
}
