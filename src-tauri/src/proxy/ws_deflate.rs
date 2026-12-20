//! permessage-deflate (RFC 7692) between the local proxy and the LuchiKey gateway.
//!
//! Codex uploads its context as JSON text over the tunnel. Deflate saves 35-40% on real
//! sessions (tool output shrinks far more, encrypted reasoning hardly at all). tungstenite
//! has no support for the extension, but it writes a ready-made frame as is, so uploads are
//! compressed before they reach it ([`compress_message`]). It refuses compressed frames it
//! reads, so [`InflateStream`] sits below it and turns the gateway's compressed messages
//! back into plain ones.

use flate2::{
    write::DeflateEncoder, Compression, Decompress, FlushDecompress, Status as InflateStatus,
};
use http::{header, HeaderMap};
use std::io::{self, Write};
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio_tungstenite::tungstenite::{
    protocol::frame::{
        coding::{Data, OpCode},
        Frame, FrameHeader,
    },
    Message,
};

/// `Sec-WebSocket-Extensions` offer. Each message is compressed on its own, which is what the
/// gateway uses and keeps no history on either side.
pub(super) const DEFLATE_OFFER: &str =
    "permessage-deflate; client_no_context_takeover; server_no_context_takeover";

/// Same threshold as the gateway: below it the saving is less than one network packet.
const MIN_DEFLATE_BYTES: usize = 2048;
/// Compressing more than this takes long enough to be moved off the async threads.
const BLOCKING_DEFLATE_BYTES: usize = 1024 * 1024;
/// Every sync-flushed deflate block ends with these bytes; RFC 7692 leaves them out.
const DEFLATE_TAIL: [u8; 4] = [0x00, 0x00, 0xff, 0xff];
const MAX_HTTP_HEAD_BYTES: usize = 64 * 1024;
const READ_CHUNK_BYTES: usize = 16 * 1024;
/// Larger buffers are given back once read, so one big answer does not pin memory.
const KEEP_READY_BYTES: usize = 256 * 1024;

/// Whether the server agreed to [`DEFLATE_OFFER`].
pub(super) fn deflate_accepted(response_headers: &HeaderMap) -> bool {
    response_headers
        .get_all(header::SEC_WEBSOCKET_EXTENSIONS)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .filter_map(|extension| extension.split(';').next())
        .any(|name| name.trim().eq_ignore_ascii_case("permessage-deflate"))
}

/// Compress a text message for a connection that agreed to deflate. Messages that are small
/// or do not shrink are returned unchanged, which the extension allows per message.
pub(super) async fn compress_message(message: Message) -> Message {
    let text = match message {
        Message::Text(text) if text.len() >= MIN_DEFLATE_BYTES => text,
        other => return other,
    };
    let plain_len = text.len();
    let (compressed, text) = if plain_len < BLOCKING_DEFLATE_BYTES {
        (deflate(text.as_bytes()), text)
    } else {
        let shared = Arc::new(text);
        let for_task = Arc::clone(&shared);
        let compressed = tokio::task::spawn_blocking(move || deflate(for_task.as_bytes()))
            .await
            .unwrap_or_else(|err| {
                log::warn!("[Codex WS] Upload compression failed, sending uncompressed: {err}");
                None
            });
        let text = Arc::try_unwrap(shared).unwrap_or_else(|shared| (*shared).clone());
        (compressed, text)
    };
    let Some(payload) = compressed else {
        return Message::Text(text);
    };
    log::debug!(
        "[Codex WS] Compressed upload {plain_len} -> {} bytes",
        payload.len()
    );
    Message::Frame(Frame::from_payload(
        FrameHeader {
            rsv1: true,
            opcode: OpCode::Data(Data::Text),
            ..FrameHeader::default()
        },
        payload,
    ))
}

/// Raw deflate of one message without its tail; `None` when that is not smaller.
fn deflate(data: &[u8]) -> Option<Vec<u8>> {
    let capacity = (data.len() / 4).clamp(1024, 1024 * 1024);
    let mut encoder = DeflateEncoder::new(Vec::with_capacity(capacity), Compression::fast());
    encoder.write_all(data).ok()?;
    encoder.flush().ok()?;
    let mut out = std::mem::take(encoder.get_mut());
    if !out.ends_with(&DEFLATE_TAIL) {
        return None;
    }
    out.truncate(out.len() - DEFLATE_TAIL.len());
    (out.len() < data.len()).then_some(out)
}

/// Transport below tungstenite that hands it every message uncompressed.
pub(super) struct InflateStream<S> {
    inner: S,
    /// `None` when deflate was not offered: bytes pass through untouched.
    inflater: Option<FrameInflater>,
    chunk: Vec<u8>,
    ready: Vec<u8>,
    ready_pos: usize,
}

impl<S> InflateStream<S> {
    pub(super) fn new(inner: S, deflate_offered: bool, max_message_bytes: usize) -> Self {
        Self {
            inner,
            inflater: deflate_offered.then(|| FrameInflater::new(max_message_bytes)),
            chunk: vec![0; if deflate_offered { READ_CHUNK_BYTES } else { 0 }],
            ready: Vec::new(),
            ready_pos: 0,
        }
    }
}

impl<S: AsyncRead + Unpin> AsyncRead for InflateStream<S> {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        if this.ready_pos == this.ready.len()
            && this
                .inflater
                .as_ref()
                .is_some_and(FrameInflater::is_passthrough)
        {
            this.inflater = None;
            this.chunk = Vec::new();
            this.ready = Vec::new();
            this.ready_pos = 0;
        }
        let Some(inflater) = this.inflater.as_mut() else {
            return Pin::new(&mut this.inner).poll_read(cx, buf);
        };
        // A chunk may complete no frame, and returning nothing would mean end of stream.
        while this.ready_pos == this.ready.len() {
            if this.ready.capacity() > KEEP_READY_BYTES {
                this.ready = Vec::new();
            }
            this.ready.clear();
            this.ready_pos = 0;
            let mut chunk = ReadBuf::new(&mut this.chunk);
            match Pin::new(&mut this.inner).poll_read(cx, &mut chunk) {
                Poll::Ready(Ok(())) if chunk.filled().is_empty() => return Poll::Ready(Ok(())),
                Poll::Ready(Ok(())) => inflater.push(chunk.filled(), &mut this.ready)?,
                other => return other,
            }
            if this.ready_pos == this.ready.len() && inflater.is_passthrough() {
                this.inflater = None;
                this.chunk = Vec::new();
                this.ready = Vec::new();
                this.ready_pos = 0;
                return Pin::new(&mut this.inner).poll_read(cx, buf);
            }
        }
        let ready = &this.ready[this.ready_pos..];
        let len = ready.len().min(buf.remaining());
        buf.put_slice(&ready[..len]);
        this.ready_pos += len;
        if this.ready_pos == this.ready.len()
            && this
                .inflater
                .as_ref()
                .is_some_and(FrameInflater::is_passthrough)
        {
            this.inflater = None;
            this.chunk = Vec::new();
            this.ready = Vec::new();
            this.ready_pos = 0;
        }
        Poll::Ready(Ok(()))
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for InflateStream<S> {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.get_mut().inner).poll_write(cx, buf)
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_flush(cx)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_shutdown(cx)
    }
}

enum Phase {
    /// The handshake response; frames start right after it.
    HttpHead,
    /// Not a WebSocket connection (handshake refused): copy everything.
    Copy,
    FrameHeader,
    /// Payload of a frame that is passed on as it arrives.
    Plain {
        remaining: u64,
    },
    /// Payload of a frame that belongs to `FrameInflater::message`.
    Compressed {
        remaining: u64,
        is_final: bool,
    },
}

struct CompressedMessage {
    opcode: u8,
    data: Vec<u8>,
}

/// Incremental rewrite of the server's byte stream: compressed messages become one plain
/// frame each, everything else is copied unchanged.
struct FrameInflater {
    phase: Phase,
    /// Incomplete handshake response or frame header.
    header: Vec<u8>,
    message: Option<CompressedMessage>,
    /// Kept across messages, so a server that carries its history over is understood too.
    inflate: Decompress,
    max_message_bytes: usize,
}

impl FrameInflater {
    fn new(max_message_bytes: usize) -> Self {
        Self {
            phase: Phase::HttpHead,
            header: Vec::new(),
            message: None,
            inflate: Decompress::new(false),
            max_message_bytes,
        }
    }

    fn is_passthrough(&self) -> bool {
        matches!(self.phase, Phase::Copy)
    }

    fn push(&mut self, mut input: &[u8], out: &mut Vec<u8>) -> io::Result<()> {
        while !input.is_empty() {
            match &mut self.phase {
                Phase::Copy => {
                    out.extend_from_slice(input);
                    return Ok(());
                }
                Phase::HttpHead => {
                    let seen = self.header.len();
                    self.header.extend_from_slice(input);
                    let search_from = seen.saturating_sub(3);
                    let end = self.header[search_from..]
                        .windows(4)
                        .position(|window| window == b"\r\n\r\n")
                        .map(|position| search_from + position + 4);
                    let taken = end.unwrap_or(self.header.len()) - seen;
                    out.extend_from_slice(&input[..taken]);
                    input = &input[taken..];
                    if let Some(end_idx) = end {
                        self.phase = if http_101_accepts_deflate(&self.header[..end_idx]) {
                            Phase::FrameHeader
                        } else {
                            Phase::Copy
                        };
                        self.header = Vec::new();
                    } else if self.header.len() > MAX_HTTP_HEAD_BYTES {
                        self.phase = Phase::Copy;
                        self.header = Vec::new();
                    }
                }
                Phase::FrameHeader => {
                    self.header.push(input[0]);
                    input = &input[1..];
                    if self.header.len() == frame_header_len(&self.header) {
                        self.start_frame(out)?;
                    }
                }
                Phase::Plain { remaining } => {
                    let payload = take(&mut input, remaining);
                    out.extend_from_slice(payload);
                    if *remaining == 0 {
                        self.phase = Phase::FrameHeader;
                    }
                }
                Phase::Compressed {
                    remaining,
                    is_final,
                } => {
                    let payload = take(&mut input, remaining);
                    let finished = (*remaining == 0).then_some(*is_final);
                    if let Some(message) = self.message.as_mut() {
                        message.data.extend_from_slice(payload);
                    }
                    if let Some(is_final) = finished {
                        self.end_compressed_frame(is_final, out)?;
                    }
                }
            }
        }
        Ok(())
    }

    /// `self.header` holds one complete frame header: decide what happens to its payload.
    fn start_frame(&mut self, out: &mut Vec<u8>) -> io::Result<()> {
        let is_final = self.header[0] & 0x80 != 0;
        let compressed = self.header[0] & 0x40 != 0;
        let opcode = self.header[0] & 0x0f;
        let masked = self.header[1] & 0x80 != 0;
        let remaining = match self.header[1] & 0x7f {
            126 => u64::from(u16::from_be_bytes([self.header[2], self.header[3]])),
            127 => u64::from_be_bytes(self.header[2..10].try_into().expect("8 length bytes")),
            len => u64::from(len),
        };

        let starts_compressed = compressed && matches!(opcode, 1 | 2) && self.message.is_none();
        let continues_compressed = !compressed && opcode == 0 && self.message.is_some();
        if masked || (compressed && !starts_compressed) {
            return Err(invalid("unexpected compressed or masked frame"));
        }
        if !starts_compressed && !continues_compressed {
            out.append(&mut self.header);
            self.phase = if remaining == 0 {
                Phase::FrameHeader
            } else {
                Phase::Plain { remaining }
            };
            return Ok(());
        }

        self.header.clear();
        let message = self.message.get_or_insert_with(|| CompressedMessage {
            opcode,
            data: Vec::new(),
        });
        if remaining > (self.max_message_bytes - message.data.len()) as u64 {
            return Err(invalid("compressed message is too large"));
        }
        self.phase = Phase::Compressed {
            remaining,
            is_final,
        };
        if remaining == 0 {
            self.end_compressed_frame(is_final, out)?;
        }
        Ok(())
    }

    fn end_compressed_frame(&mut self, is_final: bool, out: &mut Vec<u8>) -> io::Result<()> {
        self.phase = Phase::FrameHeader;
        if !is_final {
            return Ok(());
        }
        let Some(message) = self.message.take() else {
            return Ok(());
        };
        let plain = self.inflate_message(message.data)?;
        out.push(0x80 | message.opcode);
        match plain.len() {
            len @ 0..=125 => out.push(len as u8),
            len @ 126..=0xffff => {
                out.push(126);
                out.extend_from_slice(&(len as u16).to_be_bytes());
            }
            len => {
                out.push(127);
                out.extend_from_slice(&(len as u64).to_be_bytes());
            }
        }
        out.extend_from_slice(&plain);
        Ok(())
    }

    fn inflate_message(&mut self, mut data: Vec<u8>) -> io::Result<Vec<u8>> {
        data.extend_from_slice(&DEFLATE_TAIL);
        let mut input = data.as_slice();
        let max_cap = self.max_message_bytes.saturating_add(1);
        let initial_cap = data
            .len()
            .saturating_mul(4)
            .clamp(1024, 1024 * 1024)
            .min(max_cap);
        let mut plain = Vec::with_capacity(initial_cap);
        loop {
            let (total_in, len) = (self.inflate.total_in(), plain.len());
            let status = self
                .inflate
                .decompress_vec(input, &mut plain, FlushDecompress::Sync)
                .map_err(|err| invalid(&format!("invalid compressed message: {err}")))?;
            let consumed = (self.inflate.total_in() - total_in) as usize;
            input = &input[consumed..];
            if status == InflateStatus::StreamEnd {
                // The server closed its deflate stream; whatever follows starts a new one.
                self.inflate.reset(false);
            }
            if plain.len() > self.max_message_bytes {
                return Err(invalid("compressed message is too large"));
            }
            if plain.len() == plain.capacity() {
                let remaining_cap = max_cap.saturating_sub(plain.len());
                let grow = plain.len().max(1024).min(remaining_cap);
                if grow > 0 {
                    plain.reserve_exact(grow);
                }
            } else if input.is_empty() {
                return Ok(plain);
            } else if consumed == 0 && plain.len() == len {
                return Err(invalid("truncated compressed message"));
            }
        }
    }
}

/// Split off the part of `input` that still belongs to the current frame.
fn take<'a>(input: &mut &'a [u8], remaining: &mut u64) -> &'a [u8] {
    let len = input
        .len()
        .min(usize::try_from(*remaining).unwrap_or(usize::MAX));
    let (payload, rest) = input.split_at(len);
    *input = rest;
    *remaining -= len as u64;
    payload
}

/// Header length implied by the bytes read so far (at least 2).
fn frame_header_len(header: &[u8]) -> usize {
    let Some(second) = header.get(1) else {
        return 2;
    };
    let length_bytes = match second & 0x7f {
        126 => 2,
        127 => 8,
        _ => 0,
    };
    2 + length_bytes + if second & 0x80 != 0 { 4 } else { 0 }
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.to_string())
}

/// Returns `true` only when the HTTP response head is `101` AND negotiates `permessage-deflate`.
fn http_101_accepts_deflate(head: &[u8]) -> bool {
    if !head.starts_with(b"HTTP/1.1 101") {
        return false;
    }
    let Ok(text) = std::str::from_utf8(head) else {
        return false;
    };
    text.lines().skip(1).any(|line| {
        let Some((name, value)) = line.split_once(':') else {
            return false;
        };
        name.trim()
            .eq_ignore_ascii_case(header::SEC_WEBSOCKET_EXTENSIONS.as_str())
            && value
                .split(',')
                .filter_map(|extension| extension.split(';').next())
                .any(|ext| ext.trim().eq_ignore_ascii_case("permessage-deflate"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAX: usize = 1 << 20;
    const SWITCHING: &[u8] = b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nSec-WebSocket-Extensions: permessage-deflate\r\n\r\n";

    fn frame(first_byte: u8, payload: &[u8]) -> Vec<u8> {
        let mut out = vec![first_byte];
        match payload.len() {
            len @ 0..=125 => out.push(len as u8),
            len @ 126..=0xffff => {
                out.push(126);
                out.extend_from_slice(&(len as u16).to_be_bytes());
            }
            len => {
                out.push(127);
                out.extend_from_slice(&(len as u64).to_be_bytes());
            }
        }
        out.extend_from_slice(payload);
        out
    }

    /// Feed `wire` in pieces of `chunk` bytes and return what tungstenite would read.
    fn rewrite(wire: &[u8], chunk: usize) -> io::Result<Vec<u8>> {
        let mut inflater = FrameInflater::new(MAX);
        let mut out = Vec::new();
        for piece in wire.chunks(chunk) {
            inflater.push(piece, &mut out)?;
        }
        Ok(out)
    }

    fn after_handshake(frames: &[&[u8]]) -> Vec<u8> {
        [SWITCHING, &frames.concat()].concat()
    }

    /// Byte sequences from RFC 7692 section 7.2.3, i.e. not produced by our own encoder.
    #[test]
    fn inflates_the_rfc_7692_examples() {
        let hello = frame(0x81, b"Hello");
        let examples: [(&str, Vec<u8>); 5] = [
            ("one frame", frame(0xc1, b"\xf2\x48\xcd\xc9\xc9\x07\x00")),
            (
                "two fragments",
                [
                    frame(0x41, b"\xf2\x48\xcd"),
                    frame(0x80, b"\xc9\xc9\x07\x00"),
                ]
                .concat(),
            ),
            (
                "stored block",
                frame(0xc1, b"\x00\x05\x00\xfa\xff\x48\x65\x6c\x6c\x6f\x00"),
            ),
            (
                "final block",
                frame(0xc1, b"\xf3\x48\xcd\xc9\xc9\x07\x00\x00"),
            ),
            (
                "two blocks",
                frame(
                    0xc1,
                    b"\xf2\x48\x05\x00\x00\x00\xff\xff\xca\xc9\xc9\x07\x00",
                ),
            ),
        ];
        for (name, wire) in &examples {
            let out = rewrite(&after_handshake(&[wire]), 1).expect(name);
            assert_eq!(out, after_handshake(&[&hello]), "{name}");
        }

        // The second message refers back to the first one (server context takeover).
        let first = frame(0xc1, b"\xf2\x48\xcd\xc9\xc9\x07\x00");
        let second = frame(0xc1, b"\xf2\x00\x11\x00\x00");
        let out = rewrite(&after_handshake(&[&first, &second]), 3).unwrap();
        assert_eq!(out, after_handshake(&[&hello, &hello]));
    }

    /// Property: however the network splits the bytes, tungstenite sees the same messages,
    /// plain ones untouched and control frames never delayed behind a compressed message.
    #[test]
    fn rewriting_does_not_depend_on_how_the_bytes_arrive() {
        let big = "{\"delta\":\"你好 hello\"}".repeat(5_000);
        let packed = deflate(big.as_bytes()).unwrap();
        let (head, rest) = packed.split_at(packed.len() / 3);
        let small = "x".repeat(126);
        let wire = after_handshake(&[
            &frame(0x81, b"plain"),
            &frame(0xc1, &packed),
            &frame(0x01, b"frag"),
            &frame(0x80, b"mented"),
            &frame(0x41, head),
            &frame(0x8a, b"lk-ka"),
            &frame(0x00, b""),
            &frame(0x80, rest),
            &frame(0xc2, &deflate(small.as_bytes()).unwrap()),
            &frame(0x81, b""),
            &frame(0x88, b"\x03\xe8bye"),
        ]);
        let expected = after_handshake(&[
            &frame(0x81, b"plain"),
            &frame(0x81, big.as_bytes()),
            &frame(0x01, b"frag"),
            &frame(0x80, b"mented"),
            &frame(0x8a, b"lk-ka"),
            &frame(0x81, big.as_bytes()),
            &frame(0x82, small.as_bytes()),
            &frame(0x81, b""),
            &frame(0x88, b"\x03\xe8bye"),
        ]);
        for chunk in [1, 2, 3, 5, 7, 64, 1021, READ_CHUNK_BYTES, wire.len()] {
            assert!(rewrite(&wire, chunk).unwrap() == expected, "chunk {chunk}");
        }
    }

    #[test]
    fn refused_handshake_body_is_copied_verbatim() {
        // 0xc1 would be a compressed frame on an upgraded connection.
        let wire = b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 4\r\n\r\n\xc1\x02\x00\x00";
        for chunk in [1, 5, wire.len()] {
            assert_eq!(rewrite(wire, chunk).unwrap(), wire);
        }
    }

    #[test]
    fn broken_or_oversized_messages_are_errors_not_garbage() {
        let bomb = deflate(&vec![b'a'; MAX + 1]).unwrap();
        assert!(bomb.len() < MAX / 100);
        let cases: [(&str, Vec<u8>); 5] = [
            ("inflates past the limit", frame(0xc1, &bomb)),
            ("not deflate", frame(0xc1, &[0xff; 32])),
            ("compressed control frame", frame(0xc9, b"")),
            (
                "compressed flag on a continuation",
                [frame(0x41, b"\xf2\x48"), frame(0xc0, b"\xcd")].concat(),
            ),
            ("announced length past the limit", {
                let mut header = vec![0xc1, 127];
                header.extend_from_slice(&u64::MAX.to_be_bytes());
                header
            }),
        ];
        for (name, wire) in cases {
            let err = rewrite(&after_handshake(&[&wire]), 4096).expect_err(name);
            assert_eq!(err.kind(), io::ErrorKind::InvalidData, "{name}");
        }
        // Exactly at the limit is fine.
        let fits = frame(0xc1, &deflate(&vec![b'a'; MAX]).unwrap());
        assert!(rewrite(&after_handshake(&[&fits]), 4096).is_ok());
    }

    #[test]
    fn inflate_caps_buffer_growth_at_max_message_bytes_plus_one() {
        // A message exactly at a power-of-two limit must not double capacity to 2x max_message_bytes.
        let limit = 2 * 1024 * 1024;
        let payload = vec![b'z'; limit];
        let packed = deflate(&payload).unwrap();
        let mut inflater = FrameInflater::new(limit);
        let plain = inflater.inflate_message(packed).unwrap();
        assert_eq!(plain.len(), limit);
        assert!(
            plain.capacity() <= limit + 1,
            "inflated capacity {} exceeded max_message_bytes + 1 ({})",
            plain.capacity(),
            limit + 1
        );

        // One byte over the limit is still rejected cleanly.
        let over = deflate(&vec![b'z'; limit + 1]).unwrap();
        let mut inflater2 = FrameInflater::new(limit);
        let err = inflater2.inflate_message(over).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
    }

    #[tokio::test]
    async fn uploads_are_compressed_only_when_that_helps() {
        let big = "{\"role\":\"user\",\"text\":\"测试\"}".repeat(60_000);
        assert!(big.len() > BLOCKING_DEFLATE_BYTES);
        for text in [big[..BLOCKING_DEFLATE_BYTES / 2].to_string(), big.clone()] {
            let Message::Frame(sent) = compress_message(Message::Text(text.clone())).await else {
                panic!("large text must be compressed");
            };
            assert!(sent.header().rsv1 && sent.header().is_final);
            assert!(sent.payload().len() * 4 < text.len());
            let mut inflater = FrameInflater::new(text.len());
            let plain = inflater.inflate_message(sent.payload().to_vec()).unwrap();
            assert!(plain == text.as_bytes());
        }

        let mut state = 0x9e37_79b9_7f4a_7c15_u64;
        let noise: Vec<u8> = (0..4096)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                state as u8
            })
            .collect();
        assert!(deflate(&noise).is_none(), "must not grow the message");

        for unchanged in [
            Message::Text("x".repeat(MIN_DEFLATE_BYTES - 1)),
            Message::Binary(vec![0; 8192]),
            Message::Ping(b"lk-ka".to_vec()),
            Message::Close(None),
        ] {
            assert_eq!(compress_message(unchanged.clone()).await, unchanged);
        }
    }

    #[test]
    fn acceptance_is_read_from_the_response_headers() {
        let accepted = |value: &str| {
            let mut headers = HeaderMap::new();
            headers.insert(header::SEC_WEBSOCKET_EXTENSIONS, value.parse().unwrap());
            deflate_accepted(&headers)
        };
        assert!(accepted(DEFLATE_OFFER));
        assert!(accepted("x-foo, Permessage-Deflate"));
        assert!(!accepted("x-permessage-deflate"));
        assert!(!deflate_accepted(&HeaderMap::new()));
    }

    #[tokio::test]
    async fn switching_without_deflate_drops_inflater_to_zero_copy_passthrough() {
        use tokio::io::AsyncReadExt;

        let plain_101 = b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n";
        let payload = frame(0x81, b"hello plain passthrough");
        let wire = [plain_101.as_slice(), payload.as_slice()].concat();

        let mut stream = InflateStream::new(io::Cursor::new(wire.clone()), true, MAX);
        assert!(stream.inflater.is_some());

        let mut head_buf = vec![0u8; plain_101.len()];
        stream.read_exact(&mut head_buf).await.unwrap();
        assert_eq!(head_buf, plain_101);

        let mut rest = Vec::new();
        stream.read_to_end(&mut rest).await.unwrap();
        assert_eq!(rest, payload);
        assert!(
            stream.inflater.is_none(),
            "inflater must be dropped when 101 omits permessage-deflate"
        );
        assert!(stream.chunk.is_empty());
        assert!(stream.ready.is_empty());
    }
}
