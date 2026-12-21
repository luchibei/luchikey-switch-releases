//! LuchiKey 版：复制秘密（两步验证的密钥、恢复码）。
//!
//! 普通复制（`copy_text_to_clipboard`）会进系统的剪贴板历史、同步到云剪贴板、被剪贴板监视程序看到。
//! 秘密这样复制以后在别的地方一直留着。这里尽量给系统打上「不进历史 / 不上云 / 不给监视程序」标记：
//! - Windows：`exclude_from_history` + `exclude_from_cloud` + `exclude_from_monitoring`；
//! - macOS：`exclude_from_history`（`org.nspasteboard.ConcealedType`）；
//! - Linux X11：`exclude_from_history`（`x-kde-passwordManagerHint`），并保留 X11 所有者直到清理；
//!   纯 Wayland（无 `wayland-data-control` 特性）直接返回错误让前端回落到 WebView 剪贴板。
//!
//! 过一会儿剪贴板里还是它就清掉，应用主动退出或重启前也会清掉还没到点的秘密。内容与哈希不写日志。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};

/// 复制秘密后返回给前端的结构化保护状态，避免界面承诺实际不存在的剪贴板保护能力。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SecretClipboardCopyResult {
    /// 与前端 `SecretCopyProtection` 对齐：`"protected"` 或 `"fallback"`
    pub protection: &'static str,
    /// 是否由原生剪贴板写入并启用了平台敏感标记（如跳过历史）
    pub protected: bool,
    /// 是否已设置不进入系统剪贴板历史
    pub history_excluded: bool,
    /// 是否已设置不进入云剪贴板同步
    pub cloud_excluded: bool,
    /// 是否已设置对剪贴板监视程序隐藏
    pub monitoring_excluded: bool,
    /// 是否已安排定时自动清除（且仅在内容未被用户覆盖时清除）
    pub auto_clear_scheduled: bool,
    /// 定时自动清除延迟（秒，已经过 [1, 600] 区间裁剪）
    pub clear_after_secs: u64,
}

fn platform_protection_status(clear_after_secs: u64) -> SecretClipboardCopyResult {
    #[cfg(windows)]
    {
        SecretClipboardCopyResult {
            protection: "protected",
            protected: true,
            history_excluded: true,
            cloud_excluded: true,
            monitoring_excluded: true,
            auto_clear_scheduled: true,
            clear_after_secs,
        }
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        SecretClipboardCopyResult {
            protection: "protected",
            protected: true,
            history_excluded: true,
            cloud_excluded: false,
            monitoring_excluded: false,
            auto_clear_scheduled: true,
            clear_after_secs,
        }
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        SecretClipboardCopyResult {
            protection: "fallback",
            protected: false,
            history_excluded: false,
            cloud_excluded: false,
            monitoring_excluded: false,
            auto_clear_scheduled: true,
            clear_after_secs,
        }
    }
}

/// 秘密最多多长（密钥 32 个字符，8 个恢复码加说明也就几百字节）
const MAX_SECRET_BYTES: usize = 4096;
/// 不给时多久清掉；最长等多久
const DEFAULT_CLEAR_AFTER_SECS: u64 = 60;
const MAX_CLEAR_AFTER_SECS: u64 = 600;
/// 退出 / 重启前清待清理剪贴板的最长等待时间，避免卡住进程退出
const EXIT_CLEAR_TIMEOUT: Duration = Duration::from_millis(500);

#[derive(Clone, Copy)]
struct PendingSecret {
    generation: u64,
    digest: [u8; 32],
}

static PENDING_SECRET: Mutex<Option<PendingSecret>> = Mutex::new(None);
static CLIPBOARD_OP_LOCK: Mutex<()> = Mutex::new(());
static NEXT_GENERATION: AtomicU64 = AtomicU64::new(1);

#[cfg(target_os = "linux")]
static LINUX_CLIPBOARD_HOLDER: Mutex<Option<arboard::Clipboard>> = Mutex::new(None);

fn secret_digest(text: &str) -> [u8; 32] {
    Sha256::digest(text.as_bytes()).into()
}

fn clear_delay(requested: Option<u64>) -> Duration {
    let secs = requested
        .unwrap_or(DEFAULT_CLEAR_AFTER_SECS)
        .clamp(1, MAX_CLEAR_AFTER_SECS);
    Duration::from_secs(secs)
}

fn set_pending_secret(digest: [u8; 32]) -> u64 {
    let generation = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
    let mut guard = PENDING_SECRET
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *guard = Some(PendingSecret { generation, digest });
    generation
}

fn take_pending_if_generation(generation: u64) -> Option<[u8; 32]> {
    let mut guard = PENDING_SECRET
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    match *guard {
        Some(pending) if pending.generation == generation => {
            *guard = None;
            Some(pending.digest)
        }
        _ => None,
    }
}

fn take_any_pending() -> Option<[u8; 32]> {
    let mut guard = PENDING_SECRET
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.take().map(|pending| pending.digest)
}

#[cfg(windows)]
fn retry_clipboard_op<T>(
    mut op: impl FnMut() -> Result<T, arboard::Error>,
) -> Result<T, arboard::Error> {
    const RETRY_DELAYS_MS: &[u64] = &[20, 40, 60, 80];
    let mut attempt = 0;
    loop {
        match op() {
            Ok(v) => return Ok(v),
            Err(err) if attempt < RETRY_DELAYS_MS.len() => {
                std::thread::sleep(Duration::from_millis(RETRY_DELAYS_MS[attempt]));
                attempt += 1;
                let _ = err;
            }
            Err(err) => return Err(err),
        }
    }
}

fn write_secret(text: &str) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty()) {
        return Err("Wayland 暂不支持通过 X11 标记秘密剪贴板".to_string());
    }

    #[cfg(windows)]
    {
        use arboard::SetExtWindows;
        retry_clipboard_op(|| {
            let mut clipboard = arboard::Clipboard::new()?;
            clipboard
                .set()
                .exclude_from_history()
                .exclude_from_cloud()
                .exclude_from_monitoring()
                .text(text)
        })
        .map_err(|e| format!("写入系统剪贴板失败: {e}"))
    }
    #[cfg(not(windows))]
    {
        let mut clipboard =
            arboard::Clipboard::new().map_err(|e| format!("访问系统剪贴板失败: {e}"))?;
        #[cfg(target_os = "macos")]
        {
            use arboard::SetExtApple;
            clipboard
                .set()
                .exclude_from_history()
                .text(text)
                .map_err(|e| format!("写入系统剪贴板失败: {e}"))
        }
        #[cfg(target_os = "linux")]
        {
            use arboard::SetExtLinux;
            clipboard
                .set()
                .exclude_from_history()
                .text(text)
                .map_err(|e| format!("写入系统剪贴板失败: {e}"))?;
            // X11 下剪贴板管理器跳过历史条目时，需要保留 Clipboard 所有者，否则 drop 会直接清空剪贴板
            let mut holder = LINUX_CLIPBOARD_HOLDER
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *holder = Some(clipboard);
            Ok(())
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            clipboard
                .set_text(text)
                .map_err(|e| format!("写入系统剪贴板失败: {e}"))
        }
    }
}

/// 仅当当前剪贴板文本摘要与 `expected_digest` 完全一致时才执行清除；
/// 一旦用户已复制了其他内容或剪贴板变为非文本，则绝不覆盖或清空。
#[cfg(any(test, not(windows)))]
fn clear_if_digest_matches_with<ReadFn, ClearFn>(
    expected_digest: [u8; 32],
    mut read_current: ReadFn,
    mut clear_clipboard: ClearFn,
) -> bool
where
    ReadFn: FnMut() -> Option<String>,
    ClearFn: FnMut(),
{
    if read_current().is_some_and(|current| secret_digest(&current) == expected_digest) {
        clear_clipboard();
        true
    } else {
        false
    }
}

#[cfg(test)]
fn run_scheduled_clear_with<ReadFn, ClearFn>(
    generation: u64,
    read_current: ReadFn,
    clear_clipboard: ClearFn,
) -> bool
where
    ReadFn: FnMut() -> Option<String>,
    ClearFn: FnMut(),
{
    let Some(pending_digest) = take_pending_if_generation(generation) else {
        return false;
    };
    clear_if_digest_matches_with(pending_digest, read_current, clear_clipboard)
}

/// 剪贴板里还是摘要匹配的那段秘密时清掉（用户已经复制了别的就不动）
fn clear_if_digest_matches(expected_digest: [u8; 32]) {
    #[cfg(target_os = "linux")]
    {
        let mut holder = LINUX_CLIPBOARD_HOLDER
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(mut clipboard) = holder.take() {
            let current = clipboard.get_text().ok();
            clear_if_digest_matches_with(
                expected_digest,
                || current.clone(),
                || {
                    let _ = clipboard.clear();
                },
            );
            return;
        }
    }
    #[cfg(windows)]
    {
        let _ = retry_clipboard_op(|| {
            let mut clipboard = arboard::Clipboard::new()?;
            match clipboard.get_text() {
                Ok(current) => {
                    if secret_digest(&current) == expected_digest {
                        clipboard.clear()?;
                    }
                }
                Err(arboard::Error::ContentNotAvailable) => return Ok(()),
                Err(e) => return Err(e),
            }
            Ok(())
        });
    }
    #[cfg(not(windows))]
    {
        let Ok(mut clipboard) = arboard::Clipboard::new() else {
            return;
        };
        let current = clipboard.get_text().ok();
        clear_if_digest_matches_with(
            expected_digest,
            || current.clone(),
            || {
                let _ = clipboard.clear();
            },
        );
    }
}

/// 应用退出或重启前调用：如果 60 秒清理还没到点、剪贴板里仍是刚复制的秘密，则立刻清掉。
pub fn clear_pending_secret() {
    let (tx, rx) = std::sync::mpsc::channel();
    if std::thread::Builder::new()
        .name("clear-pending-secret".to_string())
        .spawn(move || {
            let _op_guard = CLIPBOARD_OP_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(digest) = take_any_pending() {
                clear_if_digest_matches(digest);
            }
            let _ = tx.send(());
        })
        .is_ok()
    {
        let _ = rx.recv_timeout(EXIT_CLEAR_TIMEOUT);
    }
}

/// 复制一段秘密；`clear_after_secs` 秒后（默认 60，最多 600）剪贴板里还是它就清掉。
/// 返回结构化保护状态，便于前端准确展示实际生效的剪贴板保护能力。
#[tauri::command]
pub async fn copy_secret_to_clipboard(
    text: String,
    clear_after_secs: Option<u64>,
) -> Result<SecretClipboardCopyResult, String> {
    if text.is_empty() || text.len() > MAX_SECRET_BYTES {
        return Err("要复制的内容不合规".to_string());
    }
    let delay = clear_delay(clear_after_secs);
    let digest = secret_digest(&text);
    let secret = text;
    let generation = tokio::task::spawn_blocking(move || {
        let _op_guard = CLIPBOARD_OP_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        write_secret(&secret)?;
        Ok::<u64, String>(set_pending_secret(digest))
    })
    .await
    .map_err(|e| format!("剪贴板任务执行失败: {e}"))??;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(delay).await;
        let _ = tokio::task::spawn_blocking(move || {
            let _op_guard = CLIPBOARD_OP_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(pending_digest) = take_pending_if_generation(generation) {
                clear_if_digest_matches(pending_digest);
            }
        })
        .await;
    });
    Ok(platform_protection_status(delay.as_secs()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clear_delay_has_a_default_and_bounds() {
        assert_eq!(clear_delay(None), Duration::from_secs(60));
        assert_eq!(clear_delay(Some(0)), Duration::from_secs(1));
        assert_eq!(clear_delay(Some(30)), Duration::from_secs(30));
        assert_eq!(clear_delay(Some(86_400)), Duration::from_secs(600));
    }

    #[test]
    fn pending_secret_tracks_latest_generation_and_clears_once() {
        let _ = take_any_pending();
        let d1 = secret_digest("secret-1");
        let d2 = secret_digest("secret-2");
        let g1 = set_pending_secret(d1);
        let g2 = set_pending_secret(d2);
        // 旧定时器不能清掉较新的秘密
        assert_eq!(take_pending_if_generation(g1), None);
        assert_eq!(take_pending_if_generation(g2), Some(d2));
        assert_eq!(take_pending_if_generation(g2), None);

        let _ = set_pending_secret(d1);
        assert_eq!(take_any_pending(), Some(d1));
        assert_eq!(take_any_pending(), None);
    }

    #[test]
    #[serial_test::serial]
    fn scheduled_clear_removes_clipboard_when_secret_unchanged() {
        let _ = take_any_pending();
        let clipboard = std::cell::RefCell::new(Some("totp-secret-1234".to_string()));
        let gen = set_pending_secret(secret_digest("totp-secret-1234"));

        let cleared = run_scheduled_clear_with(
            gen,
            || clipboard.borrow().clone(),
            || {
                *clipboard.borrow_mut() = None;
            },
        );
        assert!(cleared, "unchanged secret must be cleared when timer fires");
        assert_eq!(clipboard.into_inner(), None);
    }

    #[test]
    #[serial_test::serial]
    fn scheduled_clear_preserves_clipboard_when_user_overwrote_content() {
        let _ = take_any_pending();
        let gen = set_pending_secret(secret_digest("totp-secret-1234"));

        // 定时器触发前，用户复制了新的普通文本
        let clipboard = std::cell::RefCell::new(Some("user-new-copied-note".to_string()));
        let mut clear_called = false;
        let cleared = run_scheduled_clear_with(
            gen,
            || clipboard.borrow().clone(),
            || {
                clear_called = true;
                *clipboard.borrow_mut() = None;
            },
        );
        assert!(
            !cleared && !clear_called,
            "timer must never clear clipboard after user overwrote it"
        );
        assert_eq!(
            clipboard.into_inner().as_deref(),
            Some("user-new-copied-note")
        );
    }

    #[test]
    #[serial_test::serial]
    fn scheduled_clear_skips_empty_or_non_text_clipboard() {
        let _ = take_any_pending();
        let gen = set_pending_secret(secret_digest("recovery-code-abcd"));
        let mut clear_called = false;
        let cleared = run_scheduled_clear_with(
            gen,
            || None,
            || {
                clear_called = true;
            },
        );
        assert!(!cleared && !clear_called);
    }

    #[test]
    #[serial_test::serial]
    fn older_timer_generation_never_clears_newer_secret() {
        let _ = take_any_pending();
        let g1 = set_pending_secret(secret_digest("secret-v1"));

        let clipboard = std::cell::RefCell::new(Some("secret-v2".to_string()));
        let g2 = set_pending_secret(secret_digest("secret-v2"));

        // 旧定时器晚到：即使触发也绝不能清除较新的秘密
        let cleared_old = run_scheduled_clear_with(
            g1,
            || clipboard.borrow().clone(),
            || {
                *clipboard.borrow_mut() = None;
            },
        );
        assert!(!cleared_old);
        assert_eq!(clipboard.borrow().as_deref(), Some("secret-v2"));

        // 新定时器到期且内容未变：正常清除
        let cleared_new = run_scheduled_clear_with(
            g2,
            || clipboard.borrow().clone(),
            || {
                *clipboard.borrow_mut() = None;
            },
        );
        assert!(cleared_new);
        assert_eq!(clipboard.into_inner(), None);
    }

    #[test]
    fn protection_status_serializes_structured_camel_case_fields() {
        let status = platform_protection_status(60);
        let json = serde_json::to_value(&status).unwrap();
        assert_eq!(json["protection"], "protected");
        assert_eq!(json["autoClearScheduled"], true);
        assert_eq!(json["clearAfterSecs"], 60);
        assert!(json["protected"].is_boolean());
        assert!(json["historyExcluded"].is_boolean());
        assert!(json["cloudExcluded"].is_boolean());
        assert!(json["monitoringExcluded"].is_boolean());
    }
}
