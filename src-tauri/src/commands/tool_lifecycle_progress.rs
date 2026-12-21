//! 安装 / 升级 / 卸载过程的进度上报。
//!
//! 所有写入按全局锁串行（见 `ToolLifecycleCoordinator`），一个慢的升级会让其余的
//! 排队等待；安装脚本又是静默执行的。没有这些事件时界面上只有转圈，用户分不清
//! 「在下载一个 100 MB 的包」「排在别人后面」和「真卡住了」。

use crate::sync_utils::MutexExt;
use regex::Regex;
use serde::Serialize;
use std::io::Read;
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

pub(super) const TOOL_LIFECYCLE_PROGRESS_EVENT: &str = "tool-lifecycle-progress";

/// 一行输出最多保留的字符数；界面上只显示一行，再长也看不全。
const MAX_LINE_CHARS: usize = 200;
/// 两次推送输出之间的最短间隔：带 `\r` 的进度条一秒能刷几十行。
const OUTPUT_THROTTLE: Duration = Duration::from_millis(150);
/// 单次工具安装/升级/卸载命令的最长总执行时间，防止永久卡死全局 `TOOL_LIFECYCLE.execution` 锁。
pub(super) const DEFAULT_LIFECYCLE_TOTAL_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// 子进程连续无任何 stdout/stderr 输出的空闲超时上限。
pub(super) const DEFAULT_LIFECYCLE_IDLE_TIMEOUT: Duration = Duration::from_secs(3 * 60);
/// 子进程退出后等待 stdout/stderr 管道读线程收尾的最长宽限期，
/// 防止后台派生守护进程继承管道 FD 导致 `join()` 永久阻塞。
const DEFAULT_PIPE_DRAIN_GRACE: Duration = Duration::from_secs(2);
/// 轮询子进程退出与取消标志的步长。
const POLL_INTERVAL: Duration = Duration::from_millis(50);
/// 单个输出流（stdout/stderr）内存留存字节上限（2 MiB），防止失控输出 OOM。
const MAX_CAPTURED_STREAM_BYTES: usize = 2 * 1024 * 1024;
/// 单行未换行缓冲字节上限（16 KiB），防止无换行二进制流撑爆内存。
const MAX_PENDING_LINE_BYTES: usize = 16 * 1024;
/// 强杀进程树后等待 OS 回收的最长宽限期，防止 D-state 子进程永久阻塞 `wait()`。
const TERMINATE_REAP_GRACE: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum ToolLifecycleStage {
    /// 前面还有别的工具在安装或升级
    Queued,
    /// 轮到这次操作，命令已开始执行
    Running,
    /// 命令的最新一行输出
    Output,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ToolLifecycleProgressPayload {
    pub tools: Vec<String>,
    pub stage: ToolLifecycleStage,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<String>,
}

type Sink = Arc<dyn Fn(ToolLifecycleProgressPayload) + Send + Sync>;

/// 给一次操作涉及的工具发进度事件。克隆开销很小，可以分别交给排队回调和执行闭包。
#[derive(Clone)]
pub(super) struct ToolLifecycleProgress {
    tools: Vec<String>,
    sink: Sink,
    cancel: Option<Arc<AtomicBool>>,
}

impl ToolLifecycleProgress {
    pub fn from_app<R: tauri::Runtime>(app: tauri::AppHandle<R>, tools: &[&str]) -> Self {
        use tauri::Emitter;
        Self::with_sink(
            tools,
            Arc::new(move |payload| {
                match payload.stage {
                    ToolLifecycleStage::Queued => {
                        log::info!(
                            "[tool-lifecycle] {:?} 排队等待前一个写入结束",
                            payload.tools
                        )
                    }
                    ToolLifecycleStage::Running => {
                        log::info!("[tool-lifecycle] {:?} 开始执行", payload.tools)
                    }
                    ToolLifecycleStage::Output => {}
                }
                if let Err(e) = app.emit(TOOL_LIFECYCLE_PROGRESS_EVENT, payload) {
                    log::debug!("推送工具安装进度失败: {e}");
                }
            }),
        )
    }

    pub fn with_sink(tools: &[&str], sink: Sink) -> Self {
        Self {
            tools: tools.iter().map(|tool| tool.to_string()).collect(),
            sink,
            cancel: None,
        }
    }

    pub fn with_cancel_token(&self, cancel: Arc<AtomicBool>) -> Self {
        Self {
            tools: self.tools.clone(),
            sink: self.sink.clone(),
            cancel: Some(cancel),
        }
    }

    pub fn cancel_token(&self) -> Option<Arc<AtomicBool>> {
        self.cancel.clone()
    }

    /// 测试用：不上报任何事件。
    #[cfg(test)]
    pub fn noop() -> Self {
        Self::with_sink(&[], Arc::new(|_| {}))
    }

    fn send(&self, stage: ToolLifecycleStage, line: Option<String>) {
        (self.sink)(ToolLifecycleProgressPayload {
            tools: self.tools.clone(),
            stage,
            line,
        });
    }

    pub fn queued(&self) {
        self.send(ToolLifecycleStage::Queued, None);
    }

    pub fn running(&self) {
        self.send(ToolLifecycleStage::Running, None);
    }

    pub fn output(&self, line: String) {
        self.send(ToolLifecycleStage::Output, Some(line));
    }
}

/// 控制 `run_with_progress_with_options` 的超时、取消与管道收尾宽限期。
#[derive(Clone)]
pub(super) struct RunWithProgressOptions {
    pub total_timeout: Duration,
    pub idle_timeout: Duration,
    pub pipe_drain_grace: Duration,
    pub cancel: Option<Arc<AtomicBool>>,
}

impl Default for RunWithProgressOptions {
    fn default() -> Self {
        Self {
            total_timeout: DEFAULT_LIFECYCLE_TOTAL_TIMEOUT,
            idle_timeout: DEFAULT_LIFECYCLE_IDLE_TIMEOUT,
            pipe_drain_grace: DEFAULT_PIPE_DRAIN_GRACE,
            cancel: None,
        }
    }
}

/// 和 `Command::output()` 一样执行到结束并收齐 stdout / stderr，
/// 同时把清洗后的每一行（按 `\n` 或 `\r` 断行）节流后交给 `progress`。
///
/// 内置总超时（10 分钟）、无输出空闲超时（3 分钟）、取消令牌检查、Unix `setsid`
/// 进程组隔离及进程树强杀、以及退出后 2 秒有界管道排空，确保挂起的下载或继承 FD
/// 的后台守护进程绝不会永久死锁全局 `TOOL_LIFECYCLE.execution` 互斥锁。
pub(super) fn run_with_progress(
    command: Command,
    progress: &ToolLifecycleProgress,
) -> std::io::Result<Output> {
    run_with_progress_with_options(command, progress, RunWithProgressOptions::default())
}

pub(super) fn run_with_progress_with_options(
    mut command: Command,
    progress: &ToolLifecycleProgress,
    options: RunWithProgressOptions,
) -> std::io::Result<Output> {
    let cancel_token = options.cancel.or_else(|| progress.cancel_token());
    if cancel_token
        .as_ref()
        .is_some_and(|flag| flag.load(Ordering::Acquire))
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::Interrupted,
            "工具操作已取消 (Tool lifecycle operation cancelled)",
        ));
    }

    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(not(target_os = "windows"))]
    super::tool_process::isolate_child_process_group(&mut command);

    let mut child = command.spawn()?;
    let started_at = Instant::now();
    let last_output_ms = Arc::new(AtomicU64::new(0));
    let throttle = Arc::new(LineThrottle::new(OUTPUT_THROTTLE));
    let detached = Arc::new(AtomicBool::new(false));

    let readers = [
        child
            .stdout
            .take()
            .map(|pipe| Box::new(pipe) as Box<dyn Read + Send>),
        child
            .stderr
            .take()
            .map(|pipe| Box::new(pipe) as Box<dyn Read + Send>),
    ]
    .map(|pipe| {
        pipe.map(|pipe| {
            let progress = progress.clone();
            let throttle = throttle.clone();
            let last_output_ms = last_output_ms.clone();
            let detached = detached.clone();
            let captured = Arc::new(Mutex::new(Vec::<u8>::new()));
            let captured_writer = captured.clone();
            let handle = std::thread::spawn(move || {
                read_lines(
                    pipe,
                    &progress,
                    &throttle,
                    started_at,
                    &last_output_ms,
                    &captured_writer,
                    &detached,
                );
            });
            (handle, captured)
        })
    });

    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if cancel_token
                    .as_ref()
                    .is_some_and(|flag| flag.load(Ordering::Acquire))
                {
                    detached.store(true, Ordering::Release);
                    terminate_and_reap_child(&mut child);
                    drop(readers);
                    throttle.flush_and_close(progress);
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::Interrupted,
                        "工具操作已取消 (Tool lifecycle operation cancelled)",
                    ));
                }

                let elapsed = started_at.elapsed();
                if elapsed >= options.total_timeout {
                    detached.store(true, Ordering::Release);
                    terminate_and_reap_child(&mut child);
                    drop(readers);
                    throttle.flush_and_close(progress);
                    let secs = options.total_timeout.as_secs();
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::TimedOut,
                        format!(
                            "工具操作超时（超过 {secs} 秒未完成） (Tool lifecycle command timed out after {secs}s)"
                        ),
                    ));
                }

                let last_ms = last_output_ms.load(Ordering::Acquire);
                let idle =
                    Duration::from_millis((elapsed.as_millis() as u64).saturating_sub(last_ms));
                if idle >= options.idle_timeout {
                    detached.store(true, Ordering::Release);
                    terminate_and_reap_child(&mut child);
                    drop(readers);
                    throttle.flush_and_close(progress);
                    let secs = options.idle_timeout.as_secs();
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::TimedOut,
                        format!(
                            "工具操作长时间无输出已超时（连续 {secs} 秒无输出） (Tool lifecycle command stalled with no output for {secs}s)"
                        ),
                    ));
                }

                let remaining_total = options.total_timeout.saturating_sub(elapsed);
                let remaining_idle = options.idle_timeout.saturating_sub(idle);
                let sleep_for = POLL_INTERVAL.min(remaining_total).min(remaining_idle);
                std::thread::sleep(sleep_for.max(Duration::from_millis(5)));
            }
            Err(err) => {
                detached.store(true, Ordering::Release);
                throttle.close();
                terminate_and_reap_child(&mut child);
                drop(readers);
                return Err(err);
            }
        }
    };

    // 子进程已退出：在有限宽限期内等待 stdout/stderr 读线程到达 EOF。
    // 若派生出的后台守护进程继承了管道写端导致永不 EOF，超时后立即分离读线程，
    // 释放全局生命周期锁并保留子进程已写出的字节。
    let drain_deadline = Instant::now() + options.pipe_drain_grace;
    while readers.iter().any(|reader| {
        reader
            .as_ref()
            .is_some_and(|(handle, _)| !handle.is_finished())
    }) {
        let Some(remaining) = drain_deadline.checked_duration_since(Instant::now()) else {
            log::warn!(
                "[tool-lifecycle] stdout/stderr pipe remained open after child exit; detaching reader threads after {}ms",
                options.pipe_drain_grace.as_millis()
            );
            break;
        };
        std::thread::sleep(POLL_INTERVAL.min(remaining));
    }

    // 标记为已分离并关闭节流器：确保任何仍在运行（被后台孙进程拉住管道）的读线程
    // 在 run_with_progress 返回后绝不再向 UI 发送过期进度事件或继续改写 captured。
    detached.store(true, Ordering::Release);
    throttle.flush_and_close(progress);

    let [stdout, stderr] = readers.map(|reader| match reader {
        Some((handle, captured)) => {
            if handle.is_finished() {
                let _ = handle.join();
            } else {
                drop(handle);
            }
            captured.lock_recover().clone()
        }
        None => Vec::new(),
    });
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

fn terminate_and_reap_child(child: &mut Child) {
    if super::tool_process::terminate_child_tree(child) {
        reap_terminated_child(child);
    } else {
        // 子进程可能在 `try_wait() == Ok(None)` 与 `terminate_child_tree` 之间自然退出，
        // 导致 `terminate_child_tree` 返回 `false`（Unix ESRCH/EPERM 或 Windows ERROR_ACCESS_DENIED）；
        // 无论如何都要非阻塞 `try_wait()` 回收，避免遗留僵尸进程。
        let _ = child.try_wait();
    }
}

fn reap_terminated_child(child: &mut Child) {
    let deadline = Instant::now() + TERMINATE_REAP_GRACE;
    loop {
        match child.try_wait() {
            Ok(Some(_)) | Err(_) => return,
            Ok(None) => {
                let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                    return;
                };
                std::thread::sleep(Duration::from_millis(20).min(remaining));
            }
        }
    }
}

/// 读完整个管道并把有界尾部字节写入 `captured`（失败时拼错误详情要用），边读边按行上报。
fn read_lines(
    mut pipe: Box<dyn Read + Send>,
    progress: &ToolLifecycleProgress,
    throttle: &LineThrottle,
    started_at: Instant,
    last_output_ms: &AtomicU64,
    captured: &Mutex<Vec<u8>>,
    detached: &AtomicBool,
) {
    let mut pending = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        if detached.load(Ordering::Acquire) {
            return;
        }
        let read = match pipe.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(read) => read,
        };
        if detached.load(Ordering::Acquire) {
            return;
        }
        last_output_ms.store(started_at.elapsed().as_millis() as u64, Ordering::Release);
        {
            let mut all = captured.lock_recover();
            if detached.load(Ordering::Acquire) {
                return;
            }
            all.extend_from_slice(&chunk[..read]);
            if all.len() > MAX_CAPTURED_STREAM_BYTES {
                let overflow = all.len() - MAX_CAPTURED_STREAM_BYTES;
                all.drain(..overflow);
            }
        }
        for &byte in &chunk[..read] {
            if detached.load(Ordering::Acquire) {
                return;
            }
            if byte == b'\n' || byte == b'\r' {
                offer_line(&pending, progress, throttle);
                pending.clear();
            } else if pending.len() < MAX_PENDING_LINE_BYTES {
                pending.push(byte);
            }
        }
    }
    if !detached.load(Ordering::Acquire) {
        offer_line(&pending, progress, throttle);
    }
}

fn offer_line(bytes: &[u8], progress: &ToolLifecycleProgress, throttle: &LineThrottle) {
    if bytes.is_empty() {
        return;
    }
    if let Some(line) = clean_progress_line(&super::decode_command_output(bytes)) {
        throttle.offer(line, progress);
    }
}

/// 去掉终端控制序列和不可见字符，过长截断；没有字母或数字的行（空行、纯框线）返回 `None`。
///
/// 转圈动画不一定用 `\r`：有的安装器（如 OpenCode）用「光标回行首 / 清行」序列在同一行
/// 重画，所有帧落在同一「行」里。这类序列之后的内容才是屏幕上最终看到的，取最后一段。
pub(super) fn clean_progress_line(raw: &str) -> Option<String> {
    static REDRAW: LazyLock<Regex> = LazyLock::new(|| {
        // 光标上移 / 左移 / 换行 / 定位，以及清屏、清行
        Regex::new(r"\x1b\[[0-?]*[ -/]*[ADEFGHJKf]").expect("valid regex")
    });
    REDRAW
        .split(raw)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .find_map(clean_segment)
}

fn clean_segment(raw: &str) -> Option<String> {
    static ESCAPES: LazyLock<Regex> = LazyLock::new(|| {
        // CSI（颜色、光标移动）与 OSC（窗口标题、超链接）序列
        Regex::new(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]")
            .expect("valid regex")
    });
    let stripped = ESCAPES.replace_all(raw, "");
    let visible: String = stripped
        .chars()
        .map(|c| if c == '\t' { ' ' } else { c })
        .filter(|c| !c.is_control())
        .collect();
    let line = visible.trim();
    if line == "#< CLIXML" || line.starts_with("<Objs ") || !line.chars().any(char::is_alphanumeric)
    {
        return None;
    }
    if line.chars().count() <= MAX_LINE_CHARS {
        return Some(line.to_string());
    }
    let mut truncated: String = line.chars().take(MAX_LINE_CHARS).collect();
    truncated.push('…');
    Some(truncated)
}

/// 间隔内来的行先记下最新一行，下一次放行或命令结束时再推。
struct LineThrottle {
    interval: Duration,
    state: Mutex<ThrottleState>,
}

struct ThrottleState {
    last_sent: Option<Instant>,
    held: Option<String>,
    closed: bool,
}

impl LineThrottle {
    fn new(interval: Duration) -> Self {
        Self {
            interval,
            state: Mutex::new(ThrottleState {
                last_sent: None,
                held: None,
                closed: false,
            }),
        }
    }

    fn offer(&self, line: String, progress: &ToolLifecycleProgress) {
        let mut state = self.state.lock_recover();
        if state.closed {
            return;
        }
        let due = state
            .last_sent
            .is_none_or(|sent| sent.elapsed() >= self.interval);
        if due {
            state.last_sent = Some(Instant::now());
            state.held = None;
            progress.output(line);
        } else {
            state.held = Some(line);
        }
    }

    #[cfg(test)]
    fn flush(&self, progress: &ToolLifecycleProgress) {
        let mut state = self.state.lock_recover();
        if state.closed {
            return;
        }
        if let Some(line) = state.held.take() {
            progress.output(line);
        }
    }

    fn flush_and_close(&self, progress: &ToolLifecycleProgress) {
        let mut state = self.state.lock_recover();
        if state.closed {
            return;
        }
        state.closed = true;
        if let Some(line) = state.held.take() {
            progress.output(line);
        }
    }

    fn close(&self) {
        let mut state = self.state.lock_recover();
        state.closed = true;
        state.held = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recording(
        tools: &[&str],
    ) -> (
        ToolLifecycleProgress,
        Arc<Mutex<Vec<ToolLifecycleProgressPayload>>>,
    ) {
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink_events = events.clone();
        let progress = ToolLifecycleProgress::with_sink(
            tools,
            Arc::new(move |payload| sink_events.lock().unwrap().push(payload)),
        );
        (progress, events)
    }

    #[test]
    fn from_app_emits_events_listeners_receive() {
        use tauri::Listener;
        let app = tauri::test::mock_app();
        let received = Arc::new(Mutex::new(Vec::new()));
        let sink = received.clone();
        app.listen_any(TOOL_LIFECYCLE_PROGRESS_EVENT, move |event| {
            sink.lock().unwrap().push(event.payload().to_string());
        });
        let progress = ToolLifecycleProgress::from_app(app.handle().clone(), &["gemini"]);
        progress.queued();
        progress.running();
        progress.output("added 1 package".into());
        let received = received.lock().unwrap();
        assert_eq!(
            *received,
            [
                r#"{"tools":["gemini"],"stage":"queued"}"#,
                r#"{"tools":["gemini"],"stage":"running"}"#,
                r#"{"tools":["gemini"],"stage":"output","line":"added 1 package"}"#,
            ]
        );
    }

    #[test]
    fn clean_progress_line_strips_escapes_and_truncates() {
        assert_eq!(
            clean_progress_line("\x1b[1;32m==>\x1b[0m [4/5] Installing\t pkg  "),
            Some("==> [4/5] Installing  pkg".to_string())
        );
        assert_eq!(
            clean_progress_line("\x1b]0;title\x07\x1b[2K   "),
            None,
            "只有控制序列的行不算输出"
        );
        // 用光标序列原地重画的转圈动画只留最后一帧；末尾的清行不吞掉前面的内容
        assert_eq!(
            clean_progress_line(
                "\x1b[?25l◒  Upgrading\x1b[999D\x1b[J◐  Upgrading\x1b[1G\x1b[2K◓  Upgrading\x1b[2K"
            ),
            Some("◓  Upgrading".to_string())
        );
        assert_eq!(clean_progress_line("│"), None, "纯框线不算输出");
        assert_eq!(clean_progress_line("#< CLIXML"), None);
        assert_eq!(
            clean_progress_line(
                r#"<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><Obj S="progress" /></Objs>"#
            ),
            None
        );
        assert_eq!(clean_progress_line("└  Done"), Some("└  Done".to_string()));
        let long = "下".repeat(MAX_LINE_CHARS + 10);
        let cleaned = clean_progress_line(&long).unwrap();
        assert_eq!(cleaned.chars().count(), MAX_LINE_CHARS + 1);
        assert!(cleaned.ends_with('…'));
    }

    #[test]
    fn throttle_holds_fast_lines_and_flushes_the_last_one() {
        let (progress, events) = recording(&["codex"]);
        let throttle = LineThrottle::new(Duration::from_secs(60));
        throttle.offer("first".into(), &progress);
        throttle.offer("second".into(), &progress);
        throttle.offer("third".into(), &progress);
        throttle.flush(&progress);
        throttle.flush(&progress);
        let lines: Vec<_> = events
            .lock()
            .unwrap()
            .iter()
            .map(|event| event.line.clone().unwrap())
            .collect();
        assert_eq!(lines, ["first", "third"]);
    }

    #[cfg(unix)]
    #[test]
    fn run_with_progress_collects_output_and_reports_lines() {
        let (progress, events) = recording(&["claude"]);
        let mut command = Command::new("sh");
        command
            .arg("-c")
            .arg("printf 'downloading 10%%\\rdownloading 90%%\\n'; printf 'oops\\n' >&2; exit 3");
        let output = run_with_progress(command, &progress).unwrap();
        assert_eq!(output.status.code(), Some(3));
        assert_eq!(output.stdout, b"downloading 10%\rdownloading 90%\n");
        assert_eq!(output.stderr, b"oops\n");
        let events = events.lock().unwrap();
        assert!(events
            .iter()
            .all(|event| event.stage == ToolLifecycleStage::Output && event.tools == ["claude"]));
        // 节流下中间行可能被跳过，但第一行与最后一行一定送达
        assert!(!events.is_empty());
        let last = events.last().unwrap().line.as_deref().unwrap();
        assert!(last == "oops" || last == "downloading 90%", "{last}");
    }

    fn sleeping_command() -> Command {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            let mut cmd = Command::new("powershell");
            cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Start-Sleep -Seconds 30",
            ])
            .creation_flags(super::super::CREATE_NO_WINDOW);
            cmd
        }
        #[cfg(not(target_os = "windows"))]
        {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", "sleep 30"]);
            cmd
        }
    }

    #[test]
    fn run_with_progress_terminates_hung_process_on_timeout() {
        let progress = ToolLifecycleProgress::noop();
        let started = Instant::now();
        let err = run_with_progress_with_options(
            sleeping_command(),
            &progress,
            RunWithProgressOptions {
                total_timeout: Duration::from_millis(250),
                idle_timeout: Duration::from_secs(10),
                pipe_drain_grace: Duration::from_millis(100),
                cancel: None,
            },
        )
        .expect_err("hung child must time out instead of deadlocking");
        assert_eq!(err.kind(), std::io::ErrorKind::TimedOut);
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "timeout kill took too long: {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn run_with_progress_terminates_process_on_cancellation() {
        let cancel = Arc::new(AtomicBool::new(false));
        let progress = ToolLifecycleProgress::noop().with_cancel_token(cancel.clone());
        let trigger = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            cancel.store(true, Ordering::Release);
        });
        let started = Instant::now();
        let err = run_with_progress_with_options(
            sleeping_command(),
            &progress,
            RunWithProgressOptions {
                total_timeout: Duration::from_secs(30),
                idle_timeout: Duration::from_secs(30),
                pipe_drain_grace: Duration::from_millis(100),
                cancel: None,
            },
        )
        .expect_err("cancelled child must abort cleanly");
        trigger.join().unwrap();
        assert_eq!(err.kind(), std::io::ErrorKind::Interrupted);
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "cancellation took too long: {:?}",
            started.elapsed()
        );
    }

    #[cfg(unix)]
    #[test]
    fn run_with_progress_detaches_pipe_readers_when_grandchild_inherits_stdout() {
        let progress = ToolLifecycleProgress::noop();
        let mut command = Command::new("sh");
        command
            .arg("-c")
            .arg("printf 'installed ok\\n'; (sleep 20) & exit 0");
        let started = Instant::now();
        let output = run_with_progress_with_options(
            command,
            &progress,
            RunWithProgressOptions {
                total_timeout: Duration::from_secs(10),
                idle_timeout: Duration::from_secs(10),
                pipe_drain_grace: Duration::from_millis(200),
                cancel: None,
            },
        )
        .expect("child exit 0 must not deadlock on inherited-FD grandchild");
        assert!(output.status.success());
        assert!(
            String::from_utf8_lossy(&output.stdout).contains("installed ok"),
            "captured stdout before detach should be preserved: {:?}",
            String::from_utf8_lossy(&output.stdout)
        );
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "pipe drain must be bounded by grace window: {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn detached_reader_stops_emitting_progress_and_mutating_captured() {
        use std::sync::mpsc;

        struct ChannelReader {
            rx: mpsc::Receiver<Vec<u8>>,
            buf: Vec<u8>,
            pos: usize,
        }

        impl Read for ChannelReader {
            fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
                while self.pos >= self.buf.len() {
                    match self.rx.recv() {
                        Ok(next) => {
                            self.buf = next;
                            self.pos = 0;
                        }
                        Err(_) => return Ok(0),
                    }
                }
                let n = (self.buf.len() - self.pos).min(out.len());
                out[..n].copy_from_slice(&self.buf[self.pos..self.pos + n]);
                self.pos += n;
                Ok(n)
            }
        }

        let (tx, rx) = mpsc::channel();
        let reader = Box::new(ChannelReader {
            rx,
            buf: Vec::new(),
            pos: 0,
        });
        let (progress, events) = recording(&["codex"]);
        let throttle = Arc::new(LineThrottle::new(Duration::ZERO));
        let last_output_ms = Arc::new(AtomicU64::new(0));
        let captured = Arc::new(Mutex::new(Vec::<u8>::new()));
        let detached = Arc::new(AtomicBool::new(false));

        let p_bg = progress.clone();
        let t_bg = throttle.clone();
        let l_bg = last_output_ms.clone();
        let c_bg = captured.clone();
        let d_bg = detached.clone();
        let handle = std::thread::spawn(move || {
            read_lines(reader, &p_bg, &t_bg, Instant::now(), &l_bg, &c_bg, &d_bg);
        });

        tx.send(b"before detach\n".to_vec()).unwrap();
        let wait_deadline = Instant::now() + Duration::from_secs(2);
        while events.lock().unwrap().is_empty() && Instant::now() < wait_deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(events.lock().unwrap().len(), 1);
        assert_eq!(
            events.lock().unwrap()[0].line.as_deref(),
            Some("before detach")
        );

        // Detach and close throttle, then send late output from a lingering grandchild.
        detached.store(true, Ordering::Release);
        throttle.flush_and_close(&progress);
        let snapshot_before = captured.lock().unwrap().clone();

        tx.send(b"stale post-return line\n".to_vec()).unwrap();
        drop(tx);
        handle.join().unwrap();

        assert_eq!(
            events.lock().unwrap().len(),
            1,
            "detached reader must NOT emit post-return progress events"
        );
        assert_eq!(
            *captured.lock().unwrap(),
            snapshot_before,
            "detached reader must NOT mutate captured bytes after detach"
        );
    }

    #[test]
    fn terminate_and_reap_child_reaps_already_exited_process() {
        #[cfg(target_os = "windows")]
        let mut cmd = {
            use std::os::windows::process::CommandExt;
            let mut c = Command::new("cmd");
            c.args(["/C", "exit", "0"])
                .creation_flags(super::super::CREATE_NO_WINDOW);
            c
        };
        #[cfg(not(target_os = "windows"))]
        let mut cmd = {
            let mut c = Command::new("sh");
            c.args(["-c", "exit 0"]);
            c
        };

        let mut child = cmd
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn quick-exit child");
        // Wait briefly so the child exits before terminate_and_reap_child runs,
        // exercising the race where terminate_child_tree can return false.
        std::thread::sleep(Duration::from_millis(150));
        terminate_and_reap_child(&mut child);
        // After terminate_and_reap_child, child must already be reaped (no zombie left).
        assert!(
            child.try_wait().expect("try_wait after reap").is_some(),
            "child must be reaped even when already exited before terminate_child_tree"
        );
    }
}
