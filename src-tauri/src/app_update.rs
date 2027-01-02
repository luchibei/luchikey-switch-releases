//! 应用自动更新：开关打开后在后台下载新版本，装不装由用户确认。
//!
//! 下载好的安装包放在进程级缓存里，不放在前端：轻量模式会销毁主窗口，React 状态跟着没了，
//! 后台下好的包不能跟着丢。主窗口重建后用 [`status`] 取回「已下载、待安装」。
//!
//! 只缓存在内存里（十几 MB），不落盘：落盘的包下次启动要重新验签、还要处理残留，换来的只是
//! 退出后不用再下一次，不值。

use crate::sync_utils::MutexExt;
use base64::Engine as _;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};

/// 待安装的版本变了就发给前端：载荷是 `Option<ReadyUpdate>`，`null` 表示缓存作废了
/// （版本被撤回），提示要收起。
pub const UPDATE_READY_EVENT: &str = "app-update-ready";
/// 应用更新下载进度事件名。
pub const UPDATE_DOWNLOAD_PROGRESS_EVENT: &str = "update-download-progress";

/// 启动后第一次检查的延迟：避开启动时的接管、导入等重活。
const FIRST_CHECK_DELAY: Duration = Duration::from_secs(60);
/// 客户端常驻托盘，一挂就是几天；只在启动时查一次，这个开关就形同虚设。
const CHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
/// 后台自动更新失败退避基准间隔（15m -> 30m -> 1h -> 2h -> 6h 封顶）。
const BACKOFF_BASE_INTERVAL: Duration = Duration::from_secs(15 * 60);
/// 更新清单单 endpoint 检查超时。
const UPDATE_ENDPOINT_TIMEOUT: Duration = Duration::from_secs(12);
/// 单 endpoint 外层保护余量（覆盖 DNS/建连收尾）。
const UPDATE_ENDPOINT_TIMEOUT_SLACK: Duration = Duration::from_secs(2);
/// 更新清单检查兜底总超时（至少大于 `endpoints.len() * (12s + 2s) + 5s`）。
const UPDATE_CHECK_MIN_TOTAL_TIMEOUT: Duration = Duration::from_secs(33);
/// 阶梯并发竞速：首源未回后拉起全部备源的延迟（300–800ms 区间内取 500ms）。
const UPDATE_CHECK_STAGGER_DELAY: Duration = Duration::from_millis(500);
/// 5s 短超时撤回校验的阶梯并发延迟（确保 5s 预算内首源黑洞时备源迅速接管）。
const UPDATE_CHECK_SHORT_STAGGER_DELAY: Duration = Duration::from_millis(350);
/// 经代理检查首源无响应时，并发拉起 `no_proxy` 直连竞速的延迟。
const UPDATE_CHECK_PROXY_DIRECT_RACE_DELAY: Duration = Duration::from_secs(3);
/// 5s 短超时撤回校验的代理→直连并发竞速延迟。
const UPDATE_CHECK_SHORT_PROXY_DIRECT_RACE_DELAY: Duration = Duration::from_secs(2);
/// 阶梯并发竞速单轮检查总超时上限（覆盖 3s 代理→直连切换 + 14s 单源上限 + 缓冲）。
const UPDATE_CHECK_RACE_TOTAL_TIMEOUT: Duration = Duration::from_secs(22);
/// 内存 `PENDING` 已有同版本已验签安装包时，安装前撤回校验的短超时上限（超时或网络异常直接放行已验签包，避免干等 150s）。
pub const PENDING_REVOCATION_CHECK_TIMEOUT: Duration = Duration::from_secs(5);

fn per_endpoint_check_timeout() -> Duration {
    UPDATE_ENDPOINT_TIMEOUT + UPDATE_ENDPOINT_TIMEOUT_SLACK
}

fn compute_update_check_total_timeout(endpoint_count: usize) -> Duration {
    let per_endpoint = per_endpoint_check_timeout().as_secs();
    Duration::from_secs((endpoint_count.max(1) as u64) * per_endpoint + 5)
        .max(UPDATE_CHECK_MIN_TOTAL_TIMEOUT)
}

fn should_attempt_direct_fallback<F>(
    has_explicit_proxy: bool,
    urls: &[url::Url],
    mut resolve_effective: F,
) -> bool
where
    F: FnMut(&str) -> Option<String>,
{
    has_explicit_proxy
        || urls
            .iter()
            .any(|url| resolve_effective(url.as_str()).is_some())
}
/// 安装包下载总超时。
const UPDATE_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(600);
/// 安装包下载建连/首字节超时（避免黑洞域名干等 600s）。
const UPDATE_DOWNLOAD_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// 安装包下载流停滞看门狗（连续 25s 无新字节立即中止并切换镜像）。
const UPDATE_DOWNLOAD_STALL_TIMEOUT: Duration = Duration::from_secs(25);
/// 下载进度事件节流间隔。
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(100);

/// 应用更新下载进度（通过 `update-download-progress` 事件发给前端）。
#[derive(Clone, Serialize)]
pub struct UpdateDownloadProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mirror: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
}

struct PendingUpdate {
    update: Update,
    bytes: Vec<u8>,
}

static PENDING: Mutex<Option<PendingUpdate>> = Mutex::new(None);
static DOWNLOADING: AtomicBool = AtomicBool::new(false);
static DOWNLOAD_VERSION: Mutex<Option<String>> = Mutex::new(None);
static DOWNLOAD_EPOCH: AtomicU64 = AtomicU64::new(0);
static DOWNLOAD_NOTIFY: OnceLock<tokio::sync::Notify> = OnceLock::new();
/// 弹窗、关于页、托盘三个入口共用：同一时间只能有一次安装（安装会替换应用、做退出清理）。
static INSTALLING: AtomicBool = AtomicBool::new(false);
/// 仅在启动阶段成功注册 `tauri-plugin-updater` 后置为 true，避免未配置公钥时调用 updater 触发未托管错误。
static UPDATER_REGISTERED: AtomicBool = AtomicBool::new(false);
/// 记录最近一次 `check_for_update` 或下载实际命中的镜像 origin（如 `https://static.luchi.cc`），
/// 供无登录态或故障切换后的下载优先复用已验证连通的镜像域。
static LAST_CHECK_HIT_ORIGIN: Mutex<Option<String>> = Mutex::new(None);

fn download_notify() -> &'static tokio::sync::Notify {
    DOWNLOAD_NOTIFY.get_or_init(tokio::sync::Notify::new)
}

pub fn mark_updater_registered(registered: bool) {
    UPDATER_REGISTERED.store(registered, Ordering::SeqCst);
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReadyUpdate {
    pub version: String,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoUpdateStatus {
    /// 这台机器能不能自动安装（便携版、Linux 非 AppImage/RPM 不行）。
    pub supported: bool,
    /// 不支持应用内自更新时的细分原因码（如 macOS `mounted_dmg_volume`/`app_translocation`）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub self_install_block_reason: Option<String>,
    /// 自动下载开关（设备级）。前端查到新版本时据此立刻触发下载，不用等后台循环。
    pub enabled: bool,
    pub downloading: bool,
    /// 已下载、待安装的版本。开关关着时不报（关掉即视为不要了）。
    pub ready: Option<ReadyUpdate>,
    /// 有应用在用路由服务：重启会切断进行中的请求，安装提示里要写明。
    pub routing_in_use: bool,
    /// 当前代理活跃连接与在途 WS 对话数，前端据此决定是否弹二次确认或等待排空。
    #[serde(default)]
    pub active_connections: u64,
}

/// 便携版：可执行文件旁边有 `portable.ini`。便携版没有安装器，只能去下载页手动换。
pub fn is_portable() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("portable.ini").is_file()))
        .unwrap_or(false)
}

#[cfg(any(target_os = "macos", test))]
fn macos_app_bundle_root(binary_path: &std::path::Path) -> Option<std::path::PathBuf> {
    let macos_dir = binary_path.parent()?;
    let contents_dir = macos_dir.parent()?;
    if macos_dir.file_name()? != "MacOS" || contents_dir.file_name()? != "Contents" {
        return None;
    }
    let bundle = contents_dir.parent()?;
    bundle
        .extension()
        .is_some_and(|ext| ext == "app")
        .then(|| bundle.to_path_buf())
}

#[cfg(any(target_os = "macos", test))]
fn evaluate_macos_self_install_support<F>(
    binary_path: &std::path::Path,
    is_dir_writable: F,
) -> Result<(), &'static str>
where
    F: Fn(&std::path::Path) -> bool,
{
    let raw = binary_path.to_string_lossy();
    if raw.contains('\'') {
        return Err("path_contains_single_quote");
    }
    if raw.starts_with("/Volumes/") {
        return Err("mounted_dmg_volume");
    }
    if raw.contains("/AppTranslocation/") {
        return Err("app_translocation");
    }
    let Some(bundle) = macos_app_bundle_root(binary_path) else {
        return Err("not_in_app_bundle");
    };
    let Some(parent) = bundle.parent() else {
        return Err("missing_bundle_parent");
    };
    if !is_dir_writable(parent) {
        return Err("bundle_parent_not_writable");
    }
    if !is_dir_writable(&bundle) {
        return Err("bundle_not_writable");
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn dir_is_writable_by_current_user(dir: &std::path::Path) -> bool {
    tempfile::NamedTempFile::new_in(dir).is_ok()
}

#[cfg(target_os = "macos")]
fn macos_self_install_check_cached() -> Result<(), String> {
    static CHECK: OnceLock<Result<(), String>> = OnceLock::new();
    CHECK
        .get_or_init(|| {
            let binary = tauri::process::current_binary(&tauri::Env::default())
                .map_err(|e| format!("current_binary_unavailable: {e}"))?;
            evaluate_macos_self_install_support(&binary, dir_is_writable_by_current_user)
                .map_err(|code| code.to_string())
        })
        .clone()
}

/// 供诊断包导出读取当前平台无法自更新的原因（仅 macOS 有细分拦截码）。
pub fn self_install_block_reason() -> Option<String> {
    if !crate::edition::SELF_UPDATE_ENABLED {
        return Some("edition_disabled".to_string());
    }
    if is_portable() {
        return Some("portable_mode".to_string());
    }
    #[cfg(target_os = "linux")]
    {
        if !platform_supports_self_install() {
            return Some("linux_non_appimage".to_string());
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Err(reason) = macos_self_install_check_cached() {
            return Some(reason);
        }
    }
    None
}

/// Linux 上仅 AppImage 和 RPM 包支持应用内自更新；deb 或裸二进制由系统包管理器/手动更新。
#[cfg(any(target_os = "linux", test))]
fn linux_self_install_supported(has_appimage: bool, is_rpm: bool) -> bool {
    has_appimage || is_rpm
}

#[cfg(target_os = "linux")]
fn platform_supports_self_install() -> bool {
    linux_self_install_supported(
        std::env::var_os("APPIMAGE").is_some_and(|v| !v.is_empty()),
        crate::linux_rpm_update::is_rpm_bundle(),
    )
}

/// macOS 预检：拒绝从只读 DMG (`/Volumes/`)、Gatekeeper AppTranslocation、
/// 含单引号路径（规避 AppleScript panic）、不可解析 `current_binary` 或 `.app` 及其父目录
/// 不可写的位置自更新，提前引导走手动下载。
#[cfg(target_os = "macos")]
fn platform_supports_self_install() -> bool {
    match macos_self_install_check_cached() {
        Ok(()) => true,
        Err(reason) => {
            log::info!("macOS 当前运行环境不支持应用内自更新（{reason}），将引导手动下载");
            false
        }
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn platform_supports_self_install() -> bool {
    true
}

pub fn auto_install_supported() -> bool {
    crate::edition::SELF_UPDATE_ENABLED && !is_portable() && platform_supports_self_install()
}

fn enabled() -> bool {
    crate::edition::SELF_UPDATE_ENABLED && crate::settings::get_settings().auto_update_enabled
}

fn pending_guard() -> std::sync::MutexGuard<'static, Option<PendingUpdate>> {
    PENDING.lock_recover()
}

/// 已下载、待安装的版本；开关关着时视为没有。
pub fn ready() -> Option<ReadyUpdate> {
    if !enabled() {
        return None;
    }
    pending_guard().as_ref().map(|pending| ReadyUpdate {
        version: pending.update.version.clone(),
        notes: pending.update.body.clone(),
    })
}

#[cfg(test)]
pub fn status(routing_in_use: bool) -> AutoUpdateStatus {
    status_with_active_connections(routing_in_use, 0)
}

pub fn status_with_active_connections(
    routing_in_use: bool,
    active_connections: u64,
) -> AutoUpdateStatus {
    AutoUpdateStatus {
        supported: auto_install_supported(),
        self_install_block_reason: self_install_block_reason(),
        enabled: enabled(),
        downloading: DOWNLOADING.load(Ordering::SeqCst),
        ready: ready(),
        routing_in_use,
        active_connections,
    }
}

/// 异步采集自动更新状态快照，填充实时 `routing_in_use` 与 `active_request_count()`。
pub async fn snapshot(state: &crate::store::AppState) -> AutoUpdateStatus {
    let routing_in_use = crate::tray::routing_in_use(state);
    let active_connections = state.proxy_service.active_request_count().await;
    status_with_active_connections(routing_in_use, active_connections)
}

/// 内存中是否已有待安装包（不消费缓存），返回其版本号。
pub fn pending_version() -> Option<String> {
    pending_guard()
        .as_ref()
        .map(|pending| pending.update.version.clone())
}

/// 若内存中已有该版本的待安装包，直接取出（避免安装时额外复制十几 MB 缓冲区）。
pub fn take_pending_bytes_for(version: &str) -> Option<(Update, Vec<u8>)> {
    let mut guard = pending_guard();
    if guard
        .as_ref()
        .is_some_and(|pending| pending.update.version == version)
    {
        guard.take().map(|pending| (pending.update, pending.bytes))
    } else {
        None
    }
}

/// 离线时的退路：取出已下载好的那个更新包用于尝试安装。
pub fn take_any_pending() -> Option<(Update, Vec<u8>)> {
    pending_guard()
        .take()
        .map(|pending| (pending.update, pending.bytes))
}

/// 安装失败时放回缓存（仍受 `enabled()` 约束），避免同一离线包需要重下或双倍拷贝内存。
pub fn restore_pending(update: Update, bytes: Vec<u8>) {
    if !enabled() {
        return;
    }
    let mut guard = pending_guard();
    if guard.is_none() {
        *guard = Some(PendingUpdate { update, bytes });
    }
}

/// 缓存作废（服务器上已经没有这个版本了或自动更新已关闭）：递增代数以取消在途缓存写入，并收起入口。
pub fn discard_pending(app: &AppHandle) {
    DOWNLOAD_EPOCH.fetch_add(1, Ordering::SeqCst);
    download_notify().notify_waiters();
    if pending_guard().take().is_some() {
        log::info!("已下载的应用更新不再可用，已丢弃");
        let _ = app.emit(UPDATE_READY_EVENT, None::<ReadyUpdate>);
        let app_for_tray = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            crate::tray::refresh_tray_menu(&app_for_tray);
        });
    }
}

/// 当前是否有后台更新下载正在进行。
pub fn is_downloading() -> bool {
    DOWNLOADING.load(Ordering::SeqCst)
}

/// 若后台正在下载更新，等待其结束并返回最新就绪的 `PENDING` 版本号（避免手动点安装时重跑全套 `check_for_update`）。
pub async fn wait_for_any_inflight_download(max_wait: Duration) -> Option<String> {
    let deadline = tokio::time::Instant::now() + max_wait;
    loop {
        let notified = download_notify().notified();
        tokio::pin!(notified);
        notified.as_mut().enable();

        if !DOWNLOADING.load(Ordering::SeqCst) {
            break;
        }
        let now = tokio::time::Instant::now();
        if now >= deadline {
            break;
        }
        if tokio::time::timeout(deadline - now, notified.as_mut())
            .await
            .is_err()
        {
            break;
        }
    }
    pending_version()
}

/// 若后台正在下载同一个 `version`（或尚在检查清单阶段），等待其结束以便直接复用缓存字节、避免重复拉取安装包。
pub async fn wait_for_inflight_download(version: &str, max_wait: Duration) {
    wait_for_inflight_download_inner(version, max_wait, || {}).await;
}

async fn wait_for_inflight_download_inner<F>(
    version: &str,
    max_wait: Duration,
    mut after_state_check: F,
) where
    F: FnMut(),
{
    let deadline = tokio::time::Instant::now() + max_wait;
    loop {
        // 必须先 pin + enable() 将当前任务注册进 Notify waiter 队列，再读取 DOWNLOADING，
        // 否则 DownloadingFlag::drop 在检查后、await 前调用 notify_waiters() 会发生 lost wakeup，
        // 导致“立即安装”白等满 max_wait（最长 10 分钟）。
        let notified = download_notify().notified();
        tokio::pin!(notified);
        notified.as_mut().enable();

        let same_inflight = DOWNLOADING.load(Ordering::SeqCst)
            && match DOWNLOAD_VERSION.lock_recover().as_deref() {
                None => true,
                Some(v) => v == version,
            };
        if !same_inflight {
            break;
        }
        after_state_check();

        let now = tokio::time::Instant::now();
        if now >= deadline {
            break;
        }
        if tokio::time::timeout(deadline - now, notified.as_mut())
            .await
            .is_err()
        {
            break;
        }
    }
}

/// 安装期间持有；安装失败返回时随 drop 释放，成功时进程直接退出 / 重启。
pub struct InstallGuard;

impl Drop for InstallGuard {
    fn drop(&mut self) {
        INSTALLING.store(false, Ordering::SeqCst);
    }
}

pub fn is_installing() -> bool {
    INSTALLING.load(Ordering::SeqCst)
}

/// 拿到安装权；已经有一次安装在跑就返回 `None`。
pub fn begin_install() -> Option<InstallGuard> {
    // 不能写 `then_some(InstallGuard)`：守卫会先构造出来，拿不到安装权时随即 drop，
    // 反而把别人持有的锁清掉。
    if INSTALLING.swap(true, Ordering::SeqCst) {
        None
    } else {
        Some(InstallGuard)
    }
}

fn is_known_bundle_suffix(rest: &str) -> bool {
    const SUFFIXES: &[&str] = &[
        ".app.tar.gz",
        ".tar.gz",
        ".appimage",
        ".rpm",
        ".exe",
        ".msi",
        ".dmg",
        ".zip",
        ".sig",
    ];
    let lower = rest.to_ascii_lowercase();
    SUFFIXES.iter().any(|suffix| lower.starts_with(suffix))
}

/// 从签名 `file:` 字段名（如 `LuchiKey Switch_1.0.4_x64-setup.exe` 或 `LuchiKey-Switch_1.0.4_aarch64.app.tar.gz`）
/// 中提取 `_<semver>` 版本号；Tauri CLI 官方打包会在 `trusted comment` 里写入 `file:<name>` 而不带 `version:`。
fn extract_version_from_filename(file_name: &str) -> Option<&str> {
    let bytes = file_name.as_bytes();
    for (idx, &ch) in bytes.iter().enumerate() {
        if ch != b'_' {
            continue;
        }
        let mut start = idx + 1;
        if bytes.get(start).is_some_and(|b| *b == b'v' || *b == b'V') {
            start += 1;
        }
        let rest = &file_name[start..];
        let mut cursor = 0usize;
        let mut parts_ok = true;
        for seg in 0..3 {
            let digits_start = cursor;
            while cursor < rest.len() && rest.as_bytes()[cursor].is_ascii_digit() {
                cursor += 1;
            }
            if cursor == digits_start {
                parts_ok = false;
                break;
            }
            if seg < 2 {
                if rest.as_bytes().get(cursor) != Some(&b'.') {
                    parts_ok = false;
                    break;
                }
                cursor += 1;
            }
        }
        if !parts_ok {
            continue;
        }
        if rest.as_bytes().get(cursor) == Some(&b'-') {
            let pre_start = cursor + 1;
            cursor += 1;
            while cursor < rest.len() {
                let tail = &rest[cursor..];
                if tail.starts_with('_') || is_known_bundle_suffix(tail) {
                    break;
                }
                let b = rest.as_bytes()[cursor];
                if b.is_ascii_alphanumeric() || b == b'-' || b == b'.' {
                    cursor += 1;
                } else {
                    break;
                }
            }
            if cursor == pre_start {
                continue;
            }
        }
        let end_tail = &rest[cursor..];
        if end_tail.is_empty() || end_tail.starts_with('_') || is_known_bundle_suffix(end_tail) {
            return Some(&rest[..cursor]);
        }
    }
    None
}

fn split_trusted_comment_fields(comment: &str) -> Vec<&str> {
    let mut fields = Vec::new();
    for tab_part in comment.split('\t') {
        let part = tab_part.trim();
        if part.is_empty() {
            continue;
        }
        // 兼容用空格而非制表符分隔键值对的签名（同时保留 `file:LuchiKey Switch_...` 中的空格）
        let mut pos = 0usize;
        while pos < part.len() {
            let remaining = &part[pos..];
            let next_key = [" timestamp:", " version:", " file:"]
                .iter()
                .filter_map(|kw| remaining.find(kw).map(|i| i + 1))
                .min();
            match next_key {
                Some(offset) if offset > 0 => {
                    fields.push(remaining[..offset].trim());
                    pos += offset;
                }
                _ => {
                    fields.push(remaining.trim());
                    break;
                }
            }
        }
    }
    fields
}

/// 校验 minisign `trusted comment:` 中的版本绑定声明（兼容本地 `version:<v>` 与 CI `tauri build`
/// 生成的 `file:<Name>_<v>_...`）是否与 manifest 目标版本一致，防止在未窃取私钥的情况下降级重放旧包。
pub fn verify_update_signature_version(
    signature: &str,
    expected_version: &str,
) -> Result<(), String> {
    let expected = expected_version.trim();
    let expected = expected
        .strip_prefix('v')
        .or_else(|| expected.strip_prefix('V'))
        .unwrap_or(expected);
    if expected.is_empty() {
        return Err("更新清单版本号为空".to_string());
    }

    let trimmed = signature.trim();
    if trimmed.is_empty() {
        return Err("更新签名缺少内容".to_string());
    }
    let decoded;
    let sig_text = if trimmed.starts_with("untrusted comment:") {
        trimmed
    } else {
        let raw = base64::engine::general_purpose::STANDARD
            .decode(trimmed)
            .map_err(|e| format!("更新签名格式无效: {e}"))?;
        decoded = String::from_utf8(raw).map_err(|e| format!("更新签名编码无效: {e}"))?;
        decoded.as_str()
    };

    let lines: Vec<&str> = sig_text
        .lines()
        .map(str::trim_end)
        .filter(|line| !line.trim().is_empty())
        .collect();
    if lines.len() < 4
        || !lines[0].starts_with("untrusted comment:")
        || !lines[2].starts_with("trusted comment:")
    {
        return Err("更新签名缺少有效的受信任注释行".to_string());
    }

    let trusted_comment = lines[2]["trusted comment:".len()..].trim();
    let mut signed_version: Option<&str> = None;
    let mut file_version: Option<&str> = None;

    for field in split_trusted_comment_fields(trusted_comment) {
        if let Some(raw_ver) = field.strip_prefix("version:") {
            let ver = raw_ver.trim();
            let ver = ver
                .strip_prefix('v')
                .or_else(|| ver.strip_prefix('V'))
                .unwrap_or(ver);
            if ver.is_empty() {
                return Err("更新签名中的版本声明为空".to_string());
            }
            if let Some(prev) = signed_version {
                if prev != ver {
                    return Err("更新签名包含冲突的版本声明".to_string());
                }
            }
            signed_version = Some(ver);
        } else if let Some(raw_file) = field.strip_prefix("file:") {
            if let Some(fv) = extract_version_from_filename(raw_file.trim()) {
                if let Some(prev) = file_version {
                    if prev != fv {
                        return Err("更新签名文件名包含冲突的版本声明".to_string());
                    }
                }
                file_version = Some(fv);
            }
        }
    }

    if let (Some(v), Some(fv)) = (signed_version, file_version) {
        if v != fv {
            return Err(format!(
                "更新签名中 version 与 file 版本不一致: version={v}, file={fv}"
            ));
        }
    }

    let bound_version = match (signed_version, file_version) {
        (Some(v), _) => v,
        (None, Some(fv)) => fv,
        (None, None) => {
            return Err("更新签名缺少版本绑定声明 (version: 或含版本号的 file:)".to_string())
        }
    };

    if bound_version == expected {
        Ok(())
    } else {
        Err(format!(
            "更新签名版本与清单不一致: manifest={expected_version}, signed={bound_version}"
        ))
    }
}

fn effective_relay_origin(app: &AppHandle) -> Option<String> {
    app.try_state::<crate::commands::RelayAccountState>()
        .and_then(|state| state.effective_origin_opt())
}

fn download_page_url(app: &AppHandle) -> String {
    let origin = effective_relay_origin(app);
    crate::edition::map_url_for_host(crate::edition::DOWNLOAD_URL, origin.as_deref())
}

fn prioritize_updater_endpoints(
    mut urls: Vec<url::Url>,
    effective_origin: Option<&str>,
) -> Vec<url::Url> {
    // 无登录态时保持 tauri.conf.json 顺序（首位即为 static.luchikey.com），避免回切核心域。
    let Some(target_domain) =
        effective_origin.and_then(|o| crate::edition::resolve_luchikey_domain(Some(o)))
    else {
        return urls;
    };
    if target_domain == "luchikeyai.com" {
        return urls;
    }
    let suffix = format!(".{target_domain}");
    urls.sort_by_key(|u| {
        let matches = u
            .host_str()
            .map(str::to_ascii_lowercase)
            .is_some_and(|h| h == target_domain || h.ends_with(&suffix));
        if matches {
            0u8
        } else {
            1u8
        }
    });
    urls
}

fn record_last_check_hit_url(url: &url::Url) {
    if let Some(host) = url.host_str() {
        let origin = format!("{}://{host}", url.scheme());
        *LAST_CHECK_HIT_ORIGIN.lock_recover() = Some(origin);
    }
}

fn last_check_hit_origin() -> Option<String> {
    LAST_CHECK_HIT_ORIGIN.lock_recover().clone()
}

/// Clear cached updater mirror hit origin (e.g., after preferred origin switch or proxy change).
pub(crate) fn clear_last_check_hit_origin() {
    *LAST_CHECK_HIT_ORIGIN.lock_recover() = None;
}

/// 根据最近一次清单检查命中域、当前账号域与默认 `.cc` 策略计算下载首跳 URL。
fn resolve_initial_download_url(
    download_url: &url::Url,
    effective_origin: Option<&str>,
    hit_origin: Option<&str>,
) -> url::Url {
    let preferred = hit_origin
        .or(effective_origin)
        .unwrap_or(crate::edition::HOME_URL);
    let mapped = crate::edition::map_url_for_host(download_url.as_str(), Some(preferred));
    url::Url::parse(&mapped).unwrap_or_else(|_| download_url.clone())
}

/// 在 `prioritize_updater_endpoints` 基础上进一步将最近命中的镜像（`last_check_hit_origin`）置于首位。
fn order_updater_endpoints(
    urls: Vec<url::Url>,
    last_hit_origin: Option<&str>,
    effective_origin: Option<&str>,
) -> Vec<url::Url> {
    let mut ordered = prioritize_updater_endpoints(urls, effective_origin);
    if let Some(hit_host) = last_hit_origin
        .and_then(|raw| url::Url::parse(raw.trim()).ok())
        .and_then(|parsed| parsed.host_str().map(str::to_string))
    {
        if let Some(pos) = ordered.iter().position(|u| {
            u.host_str()
                .is_some_and(|h| h.eq_ignore_ascii_case(&hit_host))
        }) {
            if pos > 0 {
                let hit = ordered.remove(pos);
                ordered.insert(0, hit);
            }
        }
    }
    ordered
}

fn updater_endpoints_for_app(app: &AppHandle, effective_origin: Option<&str>) -> Vec<url::Url> {
    let urls: Vec<url::Url> = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("endpoints"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str())
                .filter_map(|raw| url::Url::parse(raw).ok())
                .collect()
        })
        .unwrap_or_default();
    let hit_origin = last_check_hit_origin();
    order_updater_endpoints(urls, hit_origin.as_deref(), effective_origin)
}

fn build_updater_for_endpoints_with_timeout(
    app: &AppHandle,
    endpoints: Vec<url::Url>,
    use_configured_proxy: bool,
    endpoint_timeout: Duration,
) -> Result<(Updater, Duration), String> {
    // LuchiKey 版不走上游的更新通道（那边的安装包是 CC Switch）。检查、下载、安装都经过
    // 这里，所以在这一处拦住就够了。
    let download_url = download_page_url(app);
    if !crate::edition::SELF_UPDATE_ENABLED {
        return Err(format!(
            "本版本不支持应用内更新，请到 {download_url} 获取新版本 (In-app updates are not available in this edition)"
        ));
    }
    if !UPDATER_REGISTERED.load(Ordering::SeqCst) {
        return Err(format!(
            "应用内更新插件未就绪，请前往 {download_url} 手动更新"
        ));
    }
    let total_timeout = compute_update_check_total_timeout(endpoints.len());

    let mut builder = app.updater_builder().timeout(endpoint_timeout);
    if !endpoints.is_empty() {
        builder = builder
            .endpoints(endpoints)
            .map_err(|e| format!("配置更新源失败: {e}"))?;
    }
    if use_configured_proxy {
        if let Some(proxy_raw) = crate::proxy::http_client::get_current_proxy_url() {
            match url::Url::parse(proxy_raw.trim()) {
                Ok(proxy_url) => {
                    builder = builder.proxy(proxy_url);
                }
                Err(e) => {
                    log::warn!("忽略无效的全局代理地址，更新器将尝试直连: {e}");
                }
            }
        }
    } else {
        // 直连回退必须显式关闭系统/环境变量代理，否则 reqwest(system-proxy) 仍会命中失效的 OS 代理。
        builder = builder.no_proxy();
    }
    // Windows 上仅 MSI 需要追加 `REBOOT=ReallySuppress`：passive 模式遇文件占用可能直接重启系统
    // （#8534）；而 NSIS 模板会把不以 `/` 开头的参数收进 `$R0` 并在每次更新后透传给重启后的命令行。
    #[cfg(target_os = "windows")]
    if matches!(
        tauri::utils::platform::bundle_type(),
        Some(tauri::utils::config::BundleType::Msi)
    ) {
        builder = builder.installer_arg("REBOOT=ReallySuppress");
    }
    let updater = builder
        .build()
        .map_err(|e| format!("初始化更新器失败: {e}"))?;
    Ok((updater, total_timeout))
}

/// 安装已经下载并通过 minisign 校验的更新包。
///
/// Linux RPM 版本需要绕开 `tauri-plugin-updater` 的签名校验回退链：rpm 6 会拒绝
/// 没有 OpenPGP 签名的官方 RPM，而插件会把 rpm 自身的失败当成提权失败继续重试。
pub fn install_update(update: &Update, bytes: &[u8]) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if crate::linux_rpm_update::is_rpm_bundle() {
        return crate::linux_rpm_update::install_rpm_update(bytes);
    }

    update.install(bytes).map_err(|e| e.to_string())
}

/// 阶梯并发竞速探测多镜像更新清单（Happy Eyeballs）：
/// - `t = 0`：仅发起首源（优先 `last_check_hit_origin` / 当前账号域）请求，首源健康时不产生多余镜像流量；
/// - `stagger_delay`（300–800ms）后仍无响应，或首源提前失败：立即并发拉起全部备源；
/// - 若存在代理且 `proxy_direct_race_delay`（3s / 撤回短校验 2s）内代理未返回（或全部代理源提前失败）：
///   并发拉起 `no_proxy` 直连竞速；
/// - 任一镜像首次返回有效结果（含 `Ok(None)` 无更新）即刻 `abort_all()` 取消其余在途请求并返回命中源。
async fn race_update_endpoint_checks<U, F, Fut>(
    endpoints: &[url::Url],
    has_any_proxy: bool,
    stagger_delay: Duration,
    proxy_direct_race_delay: Duration,
    per_endpoint_timeout: Duration,
    deadline: tokio::time::Instant,
    probe: F,
) -> Result<(url::Url, Option<U>), String>
where
    U: Send + 'static,
    F: Fn(url::Url, bool, Duration) -> Fut + Clone + Send + Sync + 'static,
    Fut: std::future::Future<Output = Result<Option<U>, String>> + Send + 'static,
{
    debug_assert!(!endpoints.is_empty());

    let mut join_set: tokio::task::JoinSet<(bool, url::Url, Result<Option<U>, String>)> =
        tokio::task::JoinSet::new();

    let spawn_probe =
        |join_set: &mut tokio::task::JoinSet<(bool, url::Url, Result<Option<U>, String>)>,
         endpoint: &url::Url,
         use_proxy: bool| {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                return false;
            }
            let task_timeout = per_endpoint_timeout.min(remaining);
            let probe_fn = probe.clone();
            let ep = endpoint.clone();
            join_set.spawn(async move {
                let result = match tokio::time::timeout(
                    task_timeout,
                    probe_fn(ep.clone(), use_proxy, task_timeout),
                )
                .await
                {
                    Ok(res) => res,
                    Err(_) => Err("检查更新超时，请检查网络或代理设置后重试".to_string()),
                };
                (use_proxy, ep, result)
            });
            true
        };

    let now = tokio::time::Instant::now();
    if !spawn_probe(&mut join_set, &endpoints[0], true) {
        return Err("检查更新超时，请检查网络或代理设置后重试".to_string());
    }

    let mut primary_backups_launched = endpoints.len() <= 1;
    let mut primary_inflight = 1usize;
    let mut direct_wave_launched = !has_any_proxy;
    let mut direct_backups_launched = !has_any_proxy || endpoints.len() <= 1;
    let mut last_err: Option<String> = None;

    let primary_backup_at = now + stagger_delay;
    let direct_race_at = now + proxy_direct_race_delay;
    let mut direct_backup_at: Option<tokio::time::Instant> = None;

    loop {
        if join_set.is_empty()
            && primary_backups_launched
            && direct_wave_launched
            && direct_backups_launched
        {
            break;
        }

        // 选取最近一个定时事件（0=拉起主波备源，1=拉起 no_proxy 直连首源，2=拉起直连备源，3=总截止时间）
        let mut next_event = (deadline, 3u8);
        if !primary_backups_launched && primary_backup_at < next_event.0 {
            next_event = (primary_backup_at, 0u8);
        }
        if !direct_wave_launched && direct_race_at < next_event.0 {
            next_event = (direct_race_at, 1u8);
        }
        if direct_wave_launched && !direct_backups_launched {
            if let Some(at) = direct_backup_at {
                if at < next_event.0 {
                    next_event = (at, 2u8);
                }
            }
        }
        let (next_at, event_kind) = next_event;

        tokio::select! {
            Some(joined) = join_set.join_next(), if !join_set.is_empty() => {
                match joined {
                    Ok((_, endpoint, Ok(update))) => {
                        join_set.abort_all();
                        return Ok((endpoint, update));
                    }
                    Ok((use_proxy, endpoint, Err(err))) => {
                        log::warn!(
                            "检查更新源 {} 失败（proxy={use_proxy}）: {err}",
                            crate::url_for_log(endpoint.as_str())
                        );
                        last_err = Some(err);
                        if use_proxy {
                            primary_inflight = primary_inflight.saturating_sub(1);
                            if !primary_backups_launched {
                                primary_backups_launched = true;
                                for backup in &endpoints[1..] {
                                    if spawn_probe(&mut join_set, backup, true) {
                                        primary_inflight += 1;
                                    }
                                }
                            }
                            if primary_backups_launched
                                && primary_inflight == 0
                                && !direct_wave_launched
                            {
                                log::warn!("通过代理检查全部更新源失败，立即切换 no_proxy 直连竞速");
                                direct_wave_launched = true;
                                let _ = spawn_probe(&mut join_set, &endpoints[0], false);
                                if endpoints.len() > 1 {
                                    direct_backup_at =
                                        Some(tokio::time::Instant::now() + stagger_delay);
                                } else {
                                    direct_backups_launched = true;
                                }
                            }
                        } else if !direct_backups_launched {
                            direct_backups_launched = true;
                            for backup in &endpoints[1..] {
                                let _ = spawn_probe(&mut join_set, backup, false);
                            }
                        }
                    }
                    Err(join_err) => {
                        last_err = Some(format!("检查更新任务异常: {join_err}"));
                    }
                }
            }
            _ = tokio::time::sleep_until(next_at) => {
                match event_kind {
                    0 => {
                        primary_backups_launched = true;
                        for backup in &endpoints[1..] {
                            if spawn_probe(&mut join_set, backup, true) {
                                primary_inflight += 1;
                            }
                        }
                    }
                    1 => {
                        log::warn!(
                            "通过代理检查更新首源超过 {}ms 未返回，并发拉起 no_proxy 直连竞速",
                            proxy_direct_race_delay.as_millis()
                        );
                        direct_wave_launched = true;
                        let _ = spawn_probe(&mut join_set, &endpoints[0], false);
                        if endpoints.len() > 1 {
                            direct_backup_at = Some(tokio::time::Instant::now() + stagger_delay);
                        } else {
                            direct_backups_launched = true;
                        }
                    }
                    2 => {
                        direct_backups_launched = true;
                        for backup in &endpoints[1..] {
                            let _ = spawn_probe(&mut join_set, backup, false);
                        }
                    }
                    _ => {
                        join_set.abort_all();
                        return Err("检查更新超时，请检查网络或代理设置后重试".to_string());
                    }
                }
            }
        }
    }

    join_set.abort_all();
    Err(last_err.unwrap_or_else(|| "检查更新失败".to_string()))
}

async fn check_endpoints_raced(
    app: &AppHandle,
    endpoints: &[url::Url],
    has_any_proxy: bool,
    endpoint_timeout: Duration,
    per_endpoint_timeout: Duration,
    stagger_delay: Duration,
    proxy_direct_race_delay: Duration,
    deadline: tokio::time::Instant,
) -> Result<Option<Update>, String> {
    if endpoints.is_empty() {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return Err("检查更新超时，请检查网络或代理设置后重试".to_string());
        }
        let (updater, total_timeout) = build_updater_for_endpoints_with_timeout(
            app,
            Vec::new(),
            true,
            endpoint_timeout.min(remaining),
        )?;
        let budget = total_timeout.min(remaining);
        return tokio::time::timeout(budget, updater.check())
            .await
            .map_err(|_| "检查更新超时，请检查网络或代理设置后重试".to_string())?
            .map_err(|err| format!("检查更新失败: {err}"));
    }

    let app_handle = app.clone();
    let (hit_endpoint, update) = race_update_endpoint_checks(
        endpoints,
        has_any_proxy,
        stagger_delay,
        proxy_direct_race_delay,
        per_endpoint_timeout,
        deadline,
        move |endpoint, use_proxy, task_budget| {
            let app = app_handle.clone();
            let req_timeout = endpoint_timeout.min(task_budget);
            async move {
                let (updater, _) = build_updater_for_endpoints_with_timeout(
                    &app,
                    vec![endpoint],
                    use_proxy,
                    req_timeout,
                )?;
                updater
                    .check()
                    .await
                    .map_err(|err| format!("检查更新失败: {err}"))
            }
        },
    )
    .await?;

    record_last_check_hit_url(&hit_endpoint);
    Ok(update)
}

/// 已有内存 `PENDING` 包时，安装前快速撤回校验的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PendingRevocationOutcome<U> {
    /// 远端在短超时内返回了有效清单（同版本或更新版本）。
    Checked(U),
    /// 远端明确返回无可用更新（版本已被撤回或已是最新）：必须作废 `PENDING`。
    RevokedOrUpToDate,
    /// 短超时或网络出错：直接放行内存中已验签的 `PENDING` 包。
    FallbackToPending { reason: String },
}

pub(crate) async fn run_pending_revocation_check<U, Fut>(
    check_fut: Fut,
    timeout: Duration,
) -> PendingRevocationOutcome<U>
where
    Fut: std::future::Future<Output = Result<Option<U>, String>>,
{
    match tokio::time::timeout(timeout, check_fut).await {
        Ok(Ok(Some(update))) => PendingRevocationOutcome::Checked(update),
        Ok(Ok(None)) => PendingRevocationOutcome::RevokedOrUpToDate,
        Ok(Err(err)) => PendingRevocationOutcome::FallbackToPending { reason: err },
        Err(_) => PendingRevocationOutcome::FallbackToPending {
            reason: format!("安装前清单撤回校验超时（{}s）", timeout.as_secs()),
        },
    }
}

async fn check_for_update_with_budget(
    app: &AppHandle,
    max_total_timeout: Duration,
) -> Result<Option<Update>, String> {
    let effective_origin = effective_relay_origin(app);
    let endpoints = updater_endpoints_for_app(app, effective_origin.as_deref());
    let endpoint_timeout = UPDATE_ENDPOINT_TIMEOUT.min(max_total_timeout);
    let per_endpoint_timeout = per_endpoint_check_timeout().min(max_total_timeout);
    let stagger_delay = UPDATE_CHECK_SHORT_STAGGER_DELAY.min(max_total_timeout / 4);
    let direct_race_delay = UPDATE_CHECK_SHORT_PROXY_DIRECT_RACE_DELAY.min(max_total_timeout / 2);
    let has_any_proxy = should_attempt_direct_fallback(
        crate::proxy::http_client::get_current_proxy_url().is_some(),
        &endpoints,
        crate::proxy::http_client::effective_proxy_url_for,
    );
    let deadline = tokio::time::Instant::now() + max_total_timeout;

    let update = check_endpoints_raced(
        app,
        &endpoints,
        has_any_proxy,
        endpoint_timeout,
        per_endpoint_timeout,
        stagger_delay,
        direct_race_delay,
        deadline,
    )
    .await
    .map_err(|err| {
        if err.contains("超时") {
            format!("安装前清单撤回校验超时（{}s）", max_total_timeout.as_secs())
        } else {
            err
        }
    })?;
    if let Some(ref u) = update {
        verify_update_signature_version(&u.signature, &u.version)?;
    }
    Ok(update)
}

/// 内存 `PENDING` 已有已验签安装包时的安装前清单撤回校验（短超时 5s）：
/// 远端明确返回无更新时作废缓存；超时或网络异常直接放行已验签包。
pub(crate) async fn check_for_update_for_pending(
    app: &AppHandle,
) -> PendingRevocationOutcome<Update> {
    run_pending_revocation_check(
        check_for_update_with_budget(app, PENDING_REVOCATION_CHECK_TIMEOUT),
        PENDING_REVOCATION_CHECK_TIMEOUT,
    )
    .await
}

/// 检查是否有可用更新：按 `last_check_hit_origin` 优先的阶梯并发竞速探测 5 个镜像源，
/// 首源 500ms 未回并发拉备源、代理首源 3s 未回并发拉 `no_proxy` 直连、首成立即 `abort_all()`，
/// 记录命中镜像域并验证签名中的版本绑定声明。
pub async fn check_for_update(app: &AppHandle) -> Result<Option<Update>, String> {
    let effective_origin = effective_relay_origin(app);
    let endpoints = updater_endpoints_for_app(app, effective_origin.as_deref());
    let total_timeout =
        UPDATE_CHECK_RACE_TOTAL_TIMEOUT.min(compute_update_check_total_timeout(endpoints.len()));
    let has_any_proxy = should_attempt_direct_fallback(
        crate::proxy::http_client::get_current_proxy_url().is_some(),
        &endpoints,
        crate::proxy::http_client::effective_proxy_url_for,
    );
    let deadline = tokio::time::Instant::now() + total_timeout;

    let update = check_endpoints_raced(
        app,
        &endpoints,
        has_any_proxy,
        UPDATE_ENDPOINT_TIMEOUT,
        per_endpoint_check_timeout(),
        UPDATE_CHECK_STAGGER_DELAY,
        UPDATE_CHECK_PROXY_DIRECT_RACE_DELAY,
        deadline,
    )
    .await?;
    if let Some(ref u) = update {
        verify_update_signature_version(&u.signature, &u.version)?;
    }
    Ok(update)
}

#[derive(Clone)]
struct DownloadProgressWatch {
    started_at: Instant,
    received_any: std::sync::Arc<AtomicBool>,
    last_progress_ms: std::sync::Arc<AtomicU64>,
}

impl DownloadProgressWatch {
    fn new() -> Self {
        Self {
            started_at: Instant::now(),
            received_any: std::sync::Arc::new(AtomicBool::new(false)),
            last_progress_ms: std::sync::Arc::new(AtomicU64::new(0)),
        }
    }

    fn record_bytes(&self, chunk_len: usize) {
        if chunk_len > 0 {
            self.received_any.store(true, Ordering::Release);
            self.last_progress_ms.store(
                self.started_at.elapsed().as_millis() as u64,
                Ordering::Release,
            );
        }
    }
}

async fn run_future_with_stall_watchdog<T, E, F>(
    fut: F,
    watch: DownloadProgressWatch,
    connect_timeout: Duration,
    stall_timeout: Duration,
    total_timeout: Duration,
) -> Result<T, String>
where
    F: std::future::Future<Output = Result<T, E>>,
    E: std::fmt::Display,
{
    let watchdog = async move {
        let connect_ms = connect_timeout.as_millis() as u64;
        let stall_ms = stall_timeout.as_millis() as u64;
        let total_ms = total_timeout.as_millis() as u64;
        let poll_cap = Duration::from_millis(250);
        loop {
            let elapsed_ms = watch.started_at.elapsed().as_millis() as u64;
            if elapsed_ms >= total_ms {
                return "下载更新超时，请检查网络或代理设置后重试".to_string();
            }
            if !watch.received_any.load(Ordering::Acquire) {
                if elapsed_ms >= connect_ms {
                    return "连接更新镜像超时，正在切换镜像或重试".to_string();
                }
                let remaining = connect_ms.saturating_sub(elapsed_ms).max(10);
                tokio::time::sleep(Duration::from_millis(remaining).min(poll_cap)).await;
            } else {
                let last_ms = watch.last_progress_ms.load(Ordering::Acquire);
                let idle_ms = elapsed_ms.saturating_sub(last_ms);
                if idle_ms >= stall_ms {
                    return "下载更新停滞（长时间无新数据），正在切换镜像或重试".to_string();
                }
                let remaining = stall_ms.saturating_sub(idle_ms).max(10);
                tokio::time::sleep(Duration::from_millis(remaining).min(poll_cap)).await;
            }
        }
    };

    tokio::select! {
        res = fut => res.map_err(|e| format!("下载更新失败: {e}")),
        reason = watchdog => Err(reason),
    }
}

async fn run_download_with_progress(
    app: &AppHandle,
    update: &Update,
    stage: &'static str,
) -> Result<Vec<u8>, String> {
    validate_update_download_url(&update.download_url)?;
    let progress_handle = app.clone();
    let mirror = update.download_url.host_str().map(str::to_string);
    let mirror_for_cb = mirror.clone();
    let stage_str = stage.to_string();
    let mut downloaded: u64 = 0;
    let mut last_emit: Option<Instant> = None;
    let watch = DownloadProgressWatch::new();
    let watch_for_cb = watch.clone();

    let _ = app.emit(
        UPDATE_DOWNLOAD_PROGRESS_EVENT,
        UpdateDownloadProgress {
            downloaded: 0,
            total: None,
            mirror,
            stage: Some(stage_str.clone()),
        },
    );

    let download_fut = update.download(
        move |chunk_len, content_len| {
            watch_for_cb.record_bytes(chunk_len);
            downloaded = downloaded.saturating_add(chunk_len as u64);
            let reached_end = content_len.is_some_and(|total| downloaded >= total);
            let should_emit =
                reached_end || last_emit.is_none_or(|ts| ts.elapsed() >= PROGRESS_EMIT_INTERVAL);
            if should_emit {
                last_emit = Some(Instant::now());
                let _ = progress_handle.emit(
                    UPDATE_DOWNLOAD_PROGRESS_EVENT,
                    UpdateDownloadProgress {
                        downloaded,
                        total: content_len,
                        mirror: mirror_for_cb.clone(),
                        stage: Some(stage_str.clone()),
                    },
                );
            }
        },
        || {},
    );

    run_future_with_stall_watchdog(
        download_fut,
        watch,
        UPDATE_DOWNLOAD_CONNECT_TIMEOUT,
        UPDATE_DOWNLOAD_STALL_TIMEOUT,
        UPDATE_DOWNLOAD_TIMEOUT,
    )
    .await
}

fn fallback_mirror_download_urls(url: &url::Url) -> Vec<url::Url> {
    let Some(host) = url.host_str().map(str::to_ascii_lowercase) else {
        return Vec::new();
    };
    let targets: &[&str] = if host == "luchikeyai.com" || host.ends_with(".luchikeyai.com") {
        &[
            crate::edition::HOME_CC_URL,
            crate::edition::HOME_ORG_URL,
            crate::edition::HOME_CN_URL,
            crate::edition::HOME_FALLBACK_URL,
        ]
    } else if host == "luchi.cc" || host.ends_with(".luchi.cc") {
        &[
            crate::edition::HOME_URL,
            crate::edition::HOME_ORG_URL,
            crate::edition::HOME_CN_URL,
            crate::edition::HOME_FALLBACK_URL,
        ]
    } else if host == "luchikey.org" || host.ends_with(".luchikey.org") {
        &[
            crate::edition::HOME_URL,
            crate::edition::HOME_CC_URL,
            crate::edition::HOME_CN_URL,
            crate::edition::HOME_FALLBACK_URL,
        ]
    } else if host == "luchikey.cn" || host.ends_with(".luchikey.cn") {
        &[
            crate::edition::HOME_URL,
            crate::edition::HOME_CC_URL,
            crate::edition::HOME_ORG_URL,
            crate::edition::HOME_FALLBACK_URL,
        ]
    } else if host == "luchikey.com" || host.ends_with(".luchikey.com") {
        &[
            crate::edition::HOME_URL,
            crate::edition::HOME_CC_URL,
            crate::edition::HOME_ORG_URL,
            crate::edition::HOME_CN_URL,
        ]
    } else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for target_relay in targets {
        let mapped = crate::edition::map_url_for_host(url.as_str(), Some(target_relay));
        if let Ok(u) = url::Url::parse(&mapped) {
            if u != *url && !out.contains(&u) {
                out.push(u);
            }
        }
    }
    out
}

/// 下载更新安装包（带 10s 建连 / 25s 无字节停滞看门狗 / 600s 总超时、`.cc`/`luchikeyai.com`/`.org`/`.cn`/`.com`
/// 五域镜像环形回退、代理失败直连兜底与节流进度事件），并在插件完成 Ed25519 验签后返回。
///
/// 手动“立即更新”入口调用时会先独占 [`DownloadGuard`]，保证下载期间 `status().downloading == true`
/// （防止 5 秒轮询清空前端进度条）并阻止后台 `download_latest` 并发重复下载。
pub async fn download_update_bytes(
    app: &AppHandle,
    update: Update,
) -> Result<(Update, Vec<u8>), String> {
    let _download_guard =
        acquire_manual_download_guard(&update.version, UPDATE_DOWNLOAD_TIMEOUT).await?;
    download_update_bytes_inner(app, update).await
}

/// 校验 `latest.json` 返回的安装包下载地址：仅允许无凭据的 `https://` 且命中官方域名白名单，
/// 防止未签名清单被篡改后在 Ed25519 验签前向明文 HTTP、第三方或内网地址发起请求。
fn validate_update_download_url(url: &url::Url) -> Result<(), String> {
    if !url.username().is_empty() || url.password().is_some() {
        return Err(format!(
            "拒绝下载更新：下载地址包含凭据 ({})",
            crate::url_for_log(url.as_str())
        ));
    }
    let Some(raw_host) = url.host_str() else {
        return Err("拒绝下载更新：下载地址缺少主机名".to_string());
    };
    let host = raw_host.to_ascii_lowercase();
    if url.scheme() != "https" {
        return Err(format!(
            "拒绝下载更新：仅允许 HTTPS 官方镜像下载 ({})",
            crate::url_for_log(url.as_str())
        ));
    }
    if crate::edition::classify_luchikey_role(&host).is_none() {
        return Err(format!(
            "拒绝下载更新：下载地址不在官方域名白名单内 ({})",
            crate::url_for_log(url.as_str())
        ));
    }
    Ok(())
}

fn resolve_validated_download_candidates(
    raw_download_url: &url::Url,
    effective_origin: Option<&str>,
    hit_origin: Option<&str>,
) -> Result<Vec<url::Url>, String> {
    validate_update_download_url(raw_download_url)?;
    let initial_url = resolve_initial_download_url(raw_download_url, effective_origin, hit_origin);
    validate_update_download_url(&initial_url)?;
    let mut candidate_urls = vec![initial_url.clone()];
    for fallback in fallback_mirror_download_urls(&initial_url) {
        if validate_update_download_url(&fallback).is_ok() {
            candidate_urls.push(fallback);
        }
    }
    Ok(candidate_urls)
}

async fn download_update_bytes_inner(
    app: &AppHandle,
    mut update: Update,
) -> Result<(Update, Vec<u8>), String> {
    verify_update_signature_version(&update.signature, &update.version)?;
    // 覆盖 builder 的 12s 检查超时，避免慢速下载 15~20 MB 安装包在中途超时。
    update.timeout = Some(UPDATE_DOWNLOAD_TIMEOUT);

    let effective_origin = effective_relay_origin(app);
    let hit_origin = last_check_hit_origin();
    let candidate_urls = resolve_validated_download_candidates(
        &update.download_url,
        effective_origin.as_deref(),
        hit_origin.as_deref(),
    )?;
    update.download_url = candidate_urls[0].clone();

    let had_proxy = !update.no_proxy
        && should_attempt_direct_fallback(
            update.proxy.is_some(),
            &candidate_urls,
            crate::proxy::http_client::effective_proxy_url_for,
        );
    let mut last_err = "下载更新失败".to_string();
    let mut downloaded: Option<Vec<u8>> = None;

    for (idx, url) in candidate_urls.iter().enumerate() {
        if idx > 0 {
            log::warn!(
                "下载更新 {} 失败（{last_err}），尝试切换镜像 {}",
                crate::url_for_log(update.download_url.as_str()),
                crate::url_for_log(url.as_str())
            );
        }
        update.download_url = url.clone();
        let stage = if idx == 0 {
            "downloading"
        } else {
            "switching_mirror"
        };
        match run_download_with_progress(app, &update, stage).await {
            Ok(bytes) => {
                record_last_check_hit_url(url);
                downloaded = Some(bytes);
                break;
            }
            Err(err) => {
                last_err = err;
            }
        }
    }

    // 全部镜像经配置/系统代理失败后，显式启用 `no_proxy` 绕过系统代理并回退直连再试一轮。
    if downloaded.is_none() && had_proxy {
        log::warn!("通过配置或系统代理下载全部镜像失败（{last_err}），启用 no_proxy 尝试直连回退");
        update.proxy = None;
        update.no_proxy = true;
        for url in &candidate_urls {
            update.download_url = url.clone();
            match run_download_with_progress(app, &update, "direct_fallback").await {
                Ok(bytes) => {
                    record_last_check_hit_url(url);
                    downloaded = Some(bytes);
                    break;
                }
                Err(err) => {
                    last_err = err;
                }
            }
        }
    }

    let bytes = match downloaded {
        Some(bytes) => bytes,
        None => return Err(last_err),
    };

    let total = bytes.len() as u64;
    let _ = app.emit(
        UPDATE_DOWNLOAD_PROGRESS_EVENT,
        UpdateDownloadProgress {
            downloaded: total,
            total: Some(total),
            mirror: update.download_url.host_str().map(str::to_string),
            stage: Some("completed".to_string()),
        },
    );
    Ok((update, bytes))
}

/// RAII 下载槽位守卫：持有期间 `DOWNLOADING == true` 且可选记录 `DOWNLOAD_VERSION`，
/// Drop 时原子清理并唤醒所有等待者，避免错误/取消/panic 泄漏下载态。
pub struct DownloadGuard {
    _private: (),
}

impl DownloadGuard {
    pub fn set_version(&self, version: &str) {
        *DOWNLOAD_VERSION.lock_recover() = Some(version.to_string());
        download_notify().notify_waiters();
    }
}

impl Drop for DownloadGuard {
    fn drop(&mut self) {
        *DOWNLOAD_VERSION.lock_recover() = None;
        DOWNLOADING.store(false, Ordering::SeqCst);
        download_notify().notify_waiters();
    }
}

/// 尝试非阻塞独占全局更新下载槽位；已有下载进行中时返回 `None`。
pub fn try_begin_download(version: Option<&str>) -> Option<DownloadGuard> {
    if DOWNLOADING.swap(true, Ordering::SeqCst) {
        return None;
    }
    if let Some(v) = version {
        *DOWNLOAD_VERSION.lock_recover() = Some(v.to_string());
        download_notify().notify_waiters();
    }
    Some(DownloadGuard { _private: () })
}

/// 手动“立即更新”获取独占下载槽位：若有其他版本的后台下载尚未结束，等待其释放后再接管，
/// 保证任一时刻至多只有一个更新包下载在运行且 `status().downloading` 全程为 `true`。
pub async fn acquire_manual_download_guard(
    version: &str,
    max_wait: Duration,
) -> Result<DownloadGuard, String> {
    let deadline = tokio::time::Instant::now() + max_wait;
    loop {
        let notified = download_notify().notified();
        tokio::pin!(notified);
        notified.as_mut().enable();

        if let Some(guard) = try_begin_download(Some(version)) {
            return Ok(guard);
        }

        let now = tokio::time::Instant::now();
        if now >= deadline {
            return Err("已有更新正在下载，等待超时，请稍后重试".to_string());
        }
        if tokio::time::timeout(deadline - now, notified.as_mut())
            .await
            .is_err()
        {
            return Err("已有更新正在下载，等待超时，请稍后重试".to_string());
        }
    }
}

fn next_poll_delay(consecutive_failures: u32) -> Duration {
    if consecutive_failures == 0 {
        return CHECK_INTERVAL;
    }
    let shift = consecutive_failures.saturating_sub(1).min(5);
    let secs = BACKOFF_BASE_INTERVAL
        .as_secs()
        .saturating_mul(1u64 << shift);
    Duration::from_secs(secs.min(CHECK_INTERVAL.as_secs()))
}

/// 后台自动更新获取下载槽位：手动安装进行中或已有下载在跑时返回 `None`。
/// 在 `try_begin_download` 前后双重检查 `is_installing()` 关闭 check-then-swap 竞态窗口。
fn try_acquire_background_download_slot() -> Option<DownloadGuard> {
    if is_installing() {
        return None;
    }
    let guard = try_begin_download(None)?;
    if is_installing() {
        return None;
    }
    Some(guard)
}

/// 检查并下载最新版本，放进缓存，然后通知前端和托盘。已经下好同一版本就直接返回。
/// 同时只跑一份：正在下载或手动安装时再调用，直接返回当前缓存（可能为空），避免并发重复拉取。
pub async fn download_latest(app: &AppHandle) -> Result<Option<ReadyUpdate>, String> {
    let Some(download_guard) = try_acquire_background_download_slot() else {
        return Ok(ready());
    };
    let epoch = DOWNLOAD_EPOCH.load(Ordering::SeqCst);

    let Some(update) = check_for_update(app).await? else {
        // 已是最新（或缓存的版本被撤回了）：缓存的包不能再装。
        discard_pending(app);
        return Ok(None);
    };

    let cached_same_version = pending_guard()
        .as_ref()
        .is_some_and(|pending| pending.update.version == update.version);
    if cached_same_version {
        return Ok(ready());
    }

    download_guard.set_version(&update.version);
    log::info!("后台下载应用更新: {}", update.version);
    // download_update_bytes_inner 内部会经过插件 Ed25519 验签及版本绑定校验。
    let (update, bytes) = download_update_bytes_inner(app, update).await?;

    // 下载期间用户可能关闭了自动下载开关或取消了待装更新；此时放弃缓存，避免后台继续保留安装包。
    if !enabled() || DOWNLOAD_EPOCH.load(Ordering::SeqCst) != epoch {
        log::info!(
            "下载期间自动更新被取消或关闭，放弃缓存安装包: {}",
            update.version
        );
        return Ok(None);
    }

    log::info!("应用更新已下载，等待用户确认安装: {}", update.version);

    let ready_update = ReadyUpdate {
        version: update.version.clone(),
        notes: update.body.clone(),
    };
    *pending_guard() = Some(PendingUpdate { update, bytes });

    let _ = app.emit(UPDATE_READY_EVENT, Some(&ready_update));
    let app_for_tray = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::tray::refresh_tray_menu(&app_for_tray);
    });
    Ok(Some(ready_update))
}

/// 更新器留在临时目录里的安装包目录名：`{应用名}-{x.y.z}-updater-{6 位随机字母数字}`，
/// 对得上就返回里面的版本号。
#[cfg(any(target_os = "windows", test))]
fn leftover_installer_version<'a>(dir_name: &'a str, app_name: &str) -> Option<&'a str> {
    let (version, random) = dir_name
        .strip_prefix(app_name)?
        .strip_prefix('-')?
        .rsplit_once("-updater-")?;
    (random.len() == 6 && random.bytes().all(|b| b.is_ascii_alphanumeric())).then_some(version)
}

/// 只认 `x.y.z`：正式版的版本号都是这个格式。
#[cfg(any(target_os = "windows", test))]
fn parse_release_version(version: &str) -> Option<[u64; 3]> {
    let parts = version
        .split('.')
        .map(|part| {
            part.bytes()
                .all(|b| b.is_ascii_digit())
                .then(|| part.parse().ok())?
        })
        .collect::<Option<Vec<u64>>>()?;
    parts.try_into().ok()
}

/// 删掉更新器留在临时目录里的旧安装包，返回清理掉的目录数。
///
/// Windows 上 `tauri-plugin-updater` 把 MSI 写进一个不会自动删除的临时目录，启动 msiexec 后
/// 立刻退出进程，所以每次更新都留下一份。只处理名字完全对得上的目录，里面只删那一个 MSI，
/// 目录空了才删；比当前版本新的可能正要安装，不碰。安装程序还占用着的，下次启动再删。
#[cfg(any(target_os = "windows", test))]
fn remove_leftover_installers(
    temp_dir: &std::path::Path,
    app_name: &str,
    current: [u64; 3],
) -> usize {
    let Ok(entries) = std::fs::read_dir(temp_dir) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(version) = name
            .to_str()
            .and_then(|name| leftover_installer_version(name, app_name))
        else {
            continue;
        };
        if parse_release_version(version).is_none_or(|version| version > current)
            || !entry.file_type().is_ok_and(|kind| kind.is_dir())
        {
            continue;
        }

        let dir = entry.path();
        let installer = dir.join(format!("{app_name}-{version}-installer.msi"));
        let result = match std::fs::remove_file(&installer) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => std::fs::remove_dir(&dir),
        };
        match result {
            Ok(()) => removed += 1,
            Err(e) => log::warn!("清理旧安装包失败 ({}): {e}", dir.display()),
        }
    }
    removed
}

#[cfg(target_os = "windows")]
fn clean_up_leftover_installers(app: &AppHandle) {
    let package = app.package_info();
    let version = &package.version;
    let removed = remove_leftover_installers(
        &std::env::temp_dir(),
        &package.name,
        [version.major, version.minor, version.patch],
    );
    if removed > 0 {
        log::info!("已清理 {removed} 个旧的更新安装包");
    }
}

/// 开关打开时，启动一分钟后检查一次，之后成功按 6 小时、失败按指数退避（15m..6h）重查。
/// Windows 上第一次检查前先清掉以往更新留下的安装包（不看开关；等这一分钟也是让刚装完的安装程序先退出）。
///
/// 开发构建不跑：dev 和正式版共用 `~/.cc-switch/settings.json`，开着开关的话每次 `pnpm dev`
/// 都会下一遍正式安装包，而 dev 二进制根本装不了。需要时在关于页手动触发。
pub fn spawn_background_loop(app: AppHandle) {
    if cfg!(debug_assertions) || !crate::edition::SELF_UPDATE_ENABLED {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK_DELAY).await;
        #[cfg(target_os = "windows")]
        {
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || clean_up_leftover_installers(&app));
        }
        let mut consecutive_failures: u32 = 0;
        loop {
            if enabled() && auto_install_supported() {
                match download_latest(&app).await {
                    Ok(_) => consecutive_failures = 0,
                    Err(e) => {
                        consecutive_failures = consecutive_failures.saturating_add(1);
                        log::warn!("自动更新下载失败 (第 {consecutive_failures} 次): {e}");
                    }
                }
            } else {
                consecutive_failures = 0;
            }
            tokio::time::sleep(next_poll_delay(consecutive_failures)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[serial_test::serial]
    fn only_one_install_runs_at_a_time_and_failure_releases_it() {
        let first = begin_install().expect("first install gets the slot");
        assert!(is_installing());
        assert!(begin_install().is_none(), "second entry point is refused");
        // 被拒的那次不能顺手把锁放掉，第三个入口照样要被拒
        assert!(is_installing());
        assert!(
            begin_install().is_none(),
            "third entry point is refused too"
        );
        drop(first); // 安装失败返回
        assert!(!is_installing());
        let again = begin_install();
        assert!(again.is_some());
    }

    #[test]
    fn verify_update_signature_version_accepts_base64_and_plaintext() {
        let plain = "untrusted comment: signature from key\nRWQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\ntrusted comment: timestamp:1732900000\tfile:LuchiKey-Switch_1.0.4_x64-setup.exe\tversion:1.0.4\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==";
        assert!(verify_update_signature_version(plain, "1.0.4").is_ok());

        let encoded = base64::engine::general_purpose::STANDARD
            .encode(plain.replace("version:1.0.4", "version:v1.0.4"));
        assert!(verify_update_signature_version(&encoded, "1.0.4").is_ok());

        // 兼容 CI 的 `tauri build` 签名：仅含 `file:<Name>_<ver>_...` 而不含 `version:` 键
        let ci_style = "untrusted comment: signature from tauri secret key\nRWQ=\ntrusted comment: timestamp:1732900000\tfile:LuchiKey Switch_1.0.4_x64-setup.exe\nQUFB"; // luchikey-rebrand: keep
        assert!(verify_update_signature_version(ci_style, "1.0.4").is_ok());
        let ci_macos = "untrusted comment: sig\nRWQ=\ntrusted comment: timestamp:1\tfile:LuchiKey-Switch_1.0.4_aarch64.app.tar.gz\nQUFB";
        assert!(verify_update_signature_version(ci_macos, "1.0.4").is_ok());
        let ci_prerelease = "untrusted comment: sig\nRWQ=\ntrusted comment: timestamp:1\tfile:LuchiKey Switch_1.0.4-rc.1_x64_en-US.msi\nQUFB"; // luchikey-rebrand: keep
        assert!(verify_update_signature_version(ci_prerelease, "1.0.4-rc.1").is_ok());
        let ci_rpm = "untrusted comment: sig\nRWQ=\ntrusted comment: timestamp:1\tfile:LuchiKey-Switch_1.0.54.rpm\nQUFB";
        assert!(verify_update_signature_version(ci_rpm, "1.0.54").is_ok());
        let ci_rpm_pre = "untrusted comment: sig\nRWQ=\ntrusted comment: timestamp:1\tfile:LuchiKey-Switch_1.0.54-rc.1.rpm\nQUFB";
        assert!(verify_update_signature_version(ci_rpm_pre, "1.0.54-rc.1").is_ok());
        assert!(is_known_bundle_suffix(".rpm"));
    }

    #[test]
    fn verify_update_signature_version_rejects_mismatch_missing_or_conflicting() {
        let mismatch =
            "untrusted comment: sig\nRWE=\ntrusted comment: timestamp:1\tversion:1.0.3\nQUFB";
        assert!(verify_update_signature_version(mismatch, "1.0.4").is_err());

        let file_mismatch = "untrusted comment: sig\nRWE=\ntrusted comment: timestamp:1\tfile:LuchiKey Switch_1.0.3_x64-setup.exe\nQUFB"; // luchikey-rebrand: keep
        assert!(verify_update_signature_version(file_mismatch, "1.0.4").is_err());

        let version_file_conflict = "untrusted comment: sig\nRWE=\ntrusted comment: timestamp:1\tfile:LuchiKey-Switch_1.0.3_x64-setup.exe\tversion:1.0.4\nQUFB";
        assert!(verify_update_signature_version(version_file_conflict, "1.0.4").is_err());

        let missing =
            "untrusted comment: sig\nRWE=\ntrusted comment: timestamp:1\tfile:setup.exe\nQUFB";
        assert!(verify_update_signature_version(missing, "1.0.4").is_err());

        let missing_mac = "untrusted comment: sig\nRWE=\ntrusted comment: timestamp:1\tfile:LuchiKey Switch.app.tar.gz\nQUFB"; // luchikey-rebrand: keep
        assert!(verify_update_signature_version(missing_mac, "1.0.4").is_err());

        let conflicting =
            "untrusted comment: sig\nRWE=\ntrusted comment: version:1.0.3 version:1.0.4\nQUFB";
        assert!(verify_update_signature_version(conflicting, "1.0.4").is_err());

        assert!(verify_update_signature_version("not-valid-base64!!!", "1.0.4").is_err());
        assert!(verify_update_signature_version("", "1.0.4").is_err());
    }

    #[test]
    fn next_poll_delay_backs_off_and_caps_at_check_interval() {
        assert_eq!(next_poll_delay(0), CHECK_INTERVAL);
        assert_eq!(next_poll_delay(1), Duration::from_secs(15 * 60));
        assert_eq!(next_poll_delay(2), Duration::from_secs(30 * 60));
        assert_eq!(next_poll_delay(3), Duration::from_secs(60 * 60));
        assert_eq!(next_poll_delay(4), Duration::from_secs(120 * 60));
        assert_eq!(next_poll_delay(5), Duration::from_secs(240 * 60));
        assert_eq!(next_poll_delay(6), CHECK_INTERVAL);
        assert_eq!(next_poll_delay(10), CHECK_INTERVAL);
    }

    #[test]
    fn fallback_mirror_download_urls_cover_all_four_domains() {
        let cc =
            url::Url::parse("https://static.luchi.cc/luchikey-switch/v1.0.24/setup.exe").unwrap();
        let cc_fallbacks: Vec<String> = fallback_mirror_download_urls(&cc)
            .into_iter()
            .map(String::from)
            .collect();
        assert_eq!(
            cc_fallbacks,
            vec![
                "https://static.luchikey.com/luchikey-switch/v1.0.24/setup.exe",
                "https://app.luchikey.org/luchikey-switch/v1.0.24/setup.exe",
                "https://static.luchikey.cn/luchikey-switch/v1.0.24/setup.exe",
            ]
        );

        let ai =
            url::Url::parse("https://luchikeyai.com/luchikey-switch/v1.0.24/setup.exe").unwrap();
        let ai_fallbacks: Vec<String> = fallback_mirror_download_urls(&ai)
            .into_iter()
            .map(String::from)
            .collect();
        assert_eq!(
            ai_fallbacks,
            vec![
                "https://static.luchi.cc/luchikey-switch/v1.0.24/setup.exe",
                "https://app.luchikey.org/luchikey-switch/v1.0.24/setup.exe",
                "https://static.luchikey.cn/luchikey-switch/v1.0.24/setup.exe",
                "https://static.luchikey.com/luchikey-switch/v1.0.24/setup.exe",
            ]
        );

        let org =
            url::Url::parse("https://app.luchikey.org/luchikey-switch/v1.0.24/setup.exe").unwrap();
        let org_fallbacks: Vec<String> = fallback_mirror_download_urls(&org)
            .into_iter()
            .map(String::from)
            .collect();
        assert_eq!(
            org_fallbacks,
            vec![
                "https://static.luchikey.com/luchikey-switch/v1.0.24/setup.exe",
                "https://static.luchi.cc/luchikey-switch/v1.0.24/setup.exe",
                "https://static.luchikey.cn/luchikey-switch/v1.0.24/setup.exe",
            ]
        );

        let cn = url::Url::parse("https://static.luchikey.cn/luchikey-switch/v1.0.24/setup.exe")
            .unwrap();
        let cn_fallbacks: Vec<String> = fallback_mirror_download_urls(&cn)
            .into_iter()
            .map(String::from)
            .collect();
        assert_eq!(
            cn_fallbacks,
            vec![
                "https://static.luchikey.com/luchikey-switch/v1.0.24/setup.exe",
                "https://static.luchi.cc/luchikey-switch/v1.0.24/setup.exe",
                "https://app.luchikey.org/luchikey-switch/v1.0.24/setup.exe",
            ]
        );

        let com = url::Url::parse("https://static.luchikey.com/luchikey-switch/v1.0.24/setup.exe")
            .unwrap();
        let com_fallbacks: Vec<String> = fallback_mirror_download_urls(&com)
            .into_iter()
            .map(String::from)
            .collect();
        assert_eq!(
            com_fallbacks,
            vec![
                "https://static.luchi.cc/luchikey-switch/v1.0.24/setup.exe",
                "https://app.luchikey.org/luchikey-switch/v1.0.24/setup.exe",
                "https://static.luchikey.cn/luchikey-switch/v1.0.24/setup.exe",
            ]
        );

        let external = url::Url::parse("https://evil.example/setup.exe").unwrap();
        assert!(fallback_mirror_download_urls(&external).is_empty());
    }

    #[test]
    fn prioritize_updater_endpoints_places_active_domain_first() {
        let endpoints = vec![
            url::Url::parse("https://static.luchi.cc/luchikey-switch/latest.json").unwrap(),
            url::Url::parse("https://static.luchikey.cn/luchikey-switch/latest.json").unwrap(),
            url::Url::parse("https://static.luchikey.com/luchikey-switch/latest.json").unwrap(),
        ];

        let for_cn: Vec<String> =
            prioritize_updater_endpoints(endpoints.clone(), Some("https://sub2api.luchikey.cn"))
                .into_iter()
                .map(String::from)
                .collect();
        assert_eq!(
            for_cn,
            vec![
                "https://static.luchikey.cn/luchikey-switch/latest.json",
                "https://static.luchi.cc/luchikey-switch/latest.json",
                "https://static.luchikey.com/luchikey-switch/latest.json",
            ]
        );

        let for_com: Vec<String> =
            prioritize_updater_endpoints(endpoints.clone(), Some("https://sub2api.luchikey.com"))
                .into_iter()
                .map(String::from)
                .collect();
        assert_eq!(
            for_com,
            vec![
                "https://static.luchikey.com/luchikey-switch/latest.json",
                "https://static.luchi.cc/luchikey-switch/latest.json",
                "https://static.luchikey.cn/luchikey-switch/latest.json",
            ]
        );

        let for_none: Vec<String> = prioritize_updater_endpoints(endpoints, None)
            .into_iter()
            .map(String::from)
            .collect();
        assert_eq!(
            for_none,
            vec![
                "https://static.luchi.cc/luchikey-switch/latest.json",
                "https://static.luchikey.cn/luchikey-switch/latest.json",
                "https://static.luchikey.com/luchikey-switch/latest.json",
            ]
        );

        let com_first = vec![
            url::Url::parse("https://static.luchikey.com/luchikey-switch/latest.json").unwrap(),
            url::Url::parse("https://static.luchikey.cn/luchikey-switch/latest.json").unwrap(),
            url::Url::parse("https://static.luchi.cc/luchikey-switch/latest.json").unwrap(),
            url::Url::parse("https://luchikeyai.com/luchikey-switch/latest.json").unwrap(),
        ];
        let unauthed_static_first: Vec<String> = prioritize_updater_endpoints(com_first, None)
            .into_iter()
            .map(String::from)
            .collect();
        assert_eq!(
            unauthed_static_first[0],
            "https://static.luchikey.com/luchikey-switch/latest.json"
        );
    }

    #[test]
    fn resolve_initial_download_url_prefers_hit_then_relay_then_static_com() {
        let com_dl =
            url::Url::parse("https://static.luchikey.com/luchikey-switch/v1.0.38/setup.exe")
                .unwrap();

        // 无登录态且无检查命中记录时，保持在 static.luchikey.com 避免二进制回打核心域
        assert_eq!(
            resolve_initial_download_url(&com_dl, None, None).as_str(),
            "https://static.luchikey.com/luchikey-switch/v1.0.38/setup.exe"
        );
        // 有检查命中记录时优先使用检查命中域
        assert_eq!(
            resolve_initial_download_url(
                &com_dl,
                Some("https://sub2api.luchi.cc"),
                Some("https://static.luchikey.cn")
            )
            .as_str(),
            "https://static.luchikey.cn/luchikey-switch/v1.0.38/setup.exe"
        );
        // 无检查命中记录时跟随当前登录中转域
        assert_eq!(
            resolve_initial_download_url(&com_dl, Some("https://sub2api.luchikey.cn"), None)
                .as_str(),
            "https://static.luchikey.cn/luchikey-switch/v1.0.38/setup.exe"
        );
    }

    #[test]
    fn validate_update_download_url_enforces_https_and_official_luchikey_hosts() {
        for allowed in [
            "https://luchikeyai.com/luchikey-switch/v1.0.63/setup.exe",
            "https://static.luchi.cc/luchikey-switch/v1.0.63/setup.exe",
            "https://app.luchikey.org/luchikey-switch/v1.0.63/setup.exe",
            "https://static.luchikey.cn/luchikey-switch/v1.0.63/setup.exe",
            "https://static.luchikey.com/luchikey-switch/v1.0.63/setup.exe",
        ] {
            let url = url::Url::parse(allowed).unwrap();
            assert!(validate_update_download_url(&url).is_ok(), "{allowed}");
            let candidates = resolve_validated_download_candidates(&url, None, None)
                .expect("official https url produces validated candidates");
            assert!(candidates.len() >= 4, "{candidates:?}");
            assert!(candidates
                .iter()
                .all(|c| validate_update_download_url(c).is_ok()));
        }

        for rejected in [
            "http://luchikeyai.com/luchikey-switch/v1.0.63/setup.exe",
            "http://static.luchi.cc/luchikey-switch/v1.0.63/setup.exe",
            "https://evil.example/luchikey-switch/v1.0.63/setup.exe",
            "https://evil.luchikey.com/luchikey-switch/v1.0.63/setup.exe",
            "https://luchikeyai.com.evil.example/setup.exe",
            "http://127.0.0.1:8080/setup.exe",
            "https://127.0.0.1/setup.exe",
            "https://[::1]/setup.exe",
            "https://169.254.169.254/latest/meta-data/",
            "https://user:pass@luchikeyai.com/luchikey-switch/v1.0.63/setup.exe",
            "file:///etc/passwd",
        ] {
            let url = url::Url::parse(rejected).unwrap();
            assert!(
                validate_update_download_url(&url).is_err(),
                "must reject {rejected}"
            );
            assert!(
                resolve_validated_download_candidates(
                    &url,
                    Some("https://luchikeyai.com"),
                    Some("https://static.luchi.cc"),
                )
                .is_err(),
                "candidate builder must reject tampered {rejected}"
            );
        }
    }

    #[tokio::test]
    async fn stall_watchdog_aborts_connect_and_midstream_stall_but_allows_progress() {
        // 1. 0 字节卡死：在 connect_timeout 触发中止，无需等到 total_timeout
        let watch = DownloadProgressWatch::new();
        let err = run_future_with_stall_watchdog(
            async {
                tokio::time::sleep(Duration::from_secs(5)).await;
                Ok::<Vec<u8>, &str>(Vec::new())
            },
            watch,
            Duration::from_millis(60),
            Duration::from_millis(200),
            Duration::from_secs(5),
        )
        .await
        .expect_err("hanging connect must abort early");
        assert!(err.contains("连接更新镜像超时"), "{err}");

        // 2. 收到首字节后停滞：在 stall_timeout 触发中止
        let watch = DownloadProgressWatch::new();
        let watch_for_task = watch.clone();
        let err = run_future_with_stall_watchdog(
            async move {
                watch_for_task.record_bytes(1024);
                tokio::time::sleep(Duration::from_secs(5)).await;
                Ok::<Vec<u8>, &str>(Vec::new())
            },
            watch,
            Duration::from_millis(50),
            Duration::from_millis(80),
            Duration::from_secs(5),
        )
        .await
        .expect_err("stalled stream must abort early");
        assert!(err.contains("下载更新停滞"), "{err}");

        // 3. 持续有新字节到达：即使总耗时超过 connect_timeout 和 stall_timeout 也正常完成
        let watch = DownloadProgressWatch::new();
        let watch_for_task = watch.clone();
        let bytes = run_future_with_stall_watchdog(
            async move {
                for _ in 0..4 {
                    watch_for_task.record_bytes(512);
                    tokio::time::sleep(Duration::from_millis(30)).await;
                }
                Ok::<Vec<u8>, &str>(vec![1, 2, 3])
            },
            watch,
            Duration::from_millis(80),
            Duration::from_millis(120),
            Duration::from_secs(5),
        )
        .await
        .expect("steady progress must succeed");
        assert_eq!(bytes, vec![1, 2, 3]);
    }

    #[test]
    fn macos_self_install_precheck_blocks_dmg_translocation_quote_and_readonly() {
        let dmg =
            std::path::Path::new("/Volumes/LuchiKey/LuchiKey.app/Contents/MacOS/luchikey-switch");
        assert_eq!(
            evaluate_macos_self_install_support(dmg, |_| true),
            Err("mounted_dmg_volume")
        );

        let translocated = std::path::Path::new(
            "/private/var/folders/xx/yy/T/AppTranslocation/1234/d/LuchiKey.app/Contents/MacOS/luchikey-switch",
        );
        assert_eq!(
            evaluate_macos_self_install_support(translocated, |_| true),
            Err("app_translocation")
        );

        let quoted = std::path::Path::new(
            "/Users/alice's/Applications/LuchiKey.app/Contents/MacOS/luchikey-switch",
        );
        assert_eq!(
            evaluate_macos_self_install_support(quoted, |_| true),
            Err("path_contains_single_quote")
        );

        let normal =
            std::path::Path::new("/Applications/LuchiKey.app/Contents/MacOS/luchikey-switch");
        assert_eq!(
            evaluate_macos_self_install_support(normal, |_| false),
            Err("bundle_parent_not_writable")
        );
        assert_eq!(
            evaluate_macos_self_install_support(normal, |p| p
                == std::path::Path::new("/Applications")),
            Err("bundle_not_writable")
        );
        assert_eq!(
            evaluate_macos_self_install_support(normal, |_| true),
            Ok(())
        );
    }

    #[test]
    fn update_check_total_timeout_always_exceeds_serial_endpoint_budget() {
        let per_endpoint = per_endpoint_check_timeout();
        for count in [1usize, 2, 3, 4, 5] {
            let total = compute_update_check_total_timeout(count);
            let serial_max = per_endpoint * (count as u32);
            assert!(
                total > serial_max,
                "count={count}: total ({total:?}) must exceed serial budget ({serial_max:?})"
            );
        }
        assert_eq!(
            compute_update_check_total_timeout(3),
            Duration::from_secs(47)
        );
        assert_eq!(
            compute_update_check_total_timeout(4),
            Duration::from_secs(61)
        );
    }

    #[test]
    fn direct_fallback_triggers_for_explicit_or_system_proxy() {
        let urls = vec![
            url::Url::parse("https://static.luchi.cc/luchikey-switch/latest.json").unwrap(),
            url::Url::parse("https://static.luchikey.cn/luchikey-switch/latest.json").unwrap(),
        ];
        assert!(should_attempt_direct_fallback(true, &urls, |_| None));
        assert!(should_attempt_direct_fallback(false, &urls, |u| {
            u.contains("luchi.cc")
                .then(|| "http://127.0.0.1:7890".to_string())
        }));
        assert!(!should_attempt_direct_fallback(false, &urls, |_| None));
    }

    #[test]
    fn linux_self_install_supports_appimage_and_rpm_only() {
        assert!(linux_self_install_supported(true, false));
        assert!(linux_self_install_supported(false, true));
        assert!(linux_self_install_supported(true, true));
        assert!(!linux_self_install_supported(false, false));
    }

    #[test]
    fn clear_last_check_hit_origin_resets_cached_mirror() {
        let hit =
            url::Url::parse("https://static.luchikey.cn/luchikey-switch/latest.json").unwrap();
        record_last_check_hit_url(&hit);
        assert_eq!(
            last_check_hit_origin().as_deref(),
            Some("https://static.luchikey.cn")
        );
        clear_last_check_hit_origin();
        assert_eq!(last_check_hit_origin(), None);
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn wait_for_inflight_download_does_not_lose_wakeup_between_check_and_await() {
        let mut flag = Some(try_begin_download(Some("1.0.99")).expect("acquire download guard"));

        let started = tokio::time::Instant::now();
        // 精确复现竞态窗口：DownloadGuard 在读取 DOWNLOADING 之后、进入 notified.await 之前被 drop，
        // 触发 notify_waiters()。若未提前 pin + enable()，此处会丢唤醒并卡满 30 秒超时。
        wait_for_inflight_download_inner("1.0.99", Duration::from_secs(30), || {
            drop(flag.take());
        })
        .await;

        assert!(
            started.elapsed() < Duration::from_secs(2),
            "wait_for_inflight_download suffered a lost wakeup (elapsed={:?})",
            started.elapsed()
        );
        assert!(!DOWNLOADING.load(Ordering::SeqCst));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[serial_test::serial]
    async fn wait_for_inflight_download_concurrent_stress_has_zero_lost_wakeups() {
        let started = tokio::time::Instant::now();
        for i in 0..80 {
            let version = format!("2.0.{i}");
            let flag = try_begin_download(Some(&version)).expect("acquire download guard");

            let waiter = tokio::spawn({
                let version = version.clone();
                async move {
                    wait_for_inflight_download(&version, Duration::from_secs(10)).await;
                }
            });
            // 与 waiter 并发释放 DownloadGuard，检验任意调度交错下都不丢唤醒
            let releaser = tokio::spawn(async move {
                tokio::task::yield_now().await;
                drop(flag);
            });
            releaser.await.expect("releaser task");
            waiter.await.expect("waiter task");
        }
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "concurrent inflight download waits stalled (elapsed={:?})",
            started.elapsed()
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[serial_test::serial]
    async fn manual_download_sets_downloading_flag_and_blocks_concurrent_background_download() {
        // 1. Holding a manual DownloadGuard exposes downloading=true via status()
        //    (so 5s UI polling never clears the progress bar) and blocks concurrent downloads.
        let manual_guard = acquire_manual_download_guard("1.0.99", Duration::from_secs(2))
            .await
            .expect("manual download acquires slot");
        assert!(status(false).downloading);
        assert_eq!(DOWNLOAD_VERSION.lock_recover().as_deref(), Some("1.0.99"));
        assert!(
            try_begin_download(Some("1.0.99")).is_none(),
            "concurrent background download must be blocked while manual download is active"
        );

        // 2. Another acquire_manual_download_guard waits cleanly until the first guard drops.
        let waiter = tokio::spawn(async {
            let next_guard = acquire_manual_download_guard("1.0.100", Duration::from_secs(5))
                .await
                .expect("second download acquires after release");
            assert!(status(false).downloading);
            assert_eq!(DOWNLOAD_VERSION.lock_recover().as_deref(), Some("1.0.100"));
            drop(next_guard);
        });
        tokio::time::sleep(Duration::from_millis(40)).await;
        assert!(
            !waiter.is_finished(),
            "second download must not race concurrently"
        );
        drop(manual_guard);
        waiter.await.expect("waiter finishes cleanly");
        assert!(!status(false).downloading);
        assert_eq!(DOWNLOAD_VERSION.lock_recover().as_deref(), None);

        // 3. While begin_install() is active (manual "Update Now"), background download
        //    must exit immediately without acquiring DOWNLOADING or hitting the network.
        let install_guard = begin_install().expect("begin manual install");
        assert!(
            try_acquire_background_download_slot().is_none(),
            "background download must not start while manual install is in progress"
        );
        assert!(!status(false).downloading);
        drop(install_guard);

        // Once manual install finishes, background download slot can be acquired again.
        let bg_guard = try_acquire_background_download_slot()
            .expect("background download allowed after install finishes");
        assert!(status(false).downloading);
        drop(bg_guard);
        assert!(!status(false).downloading);
    }

    const APP: &str = "LuchiKey Switch"; // luchikey-rebrand: keep

    fn installer_dir(temp: &std::path::Path, version: &str, random: &str) -> std::path::PathBuf {
        let dir = temp.join(format!("{APP}-{version}-updater-{random}"));
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join(format!("{APP}-{version}-installer.msi")), b"msi").unwrap();
        dir
    }

    #[test]
    fn leftover_installers_up_to_the_running_version_are_removed() {
        let temp = tempfile::tempdir().unwrap();
        let old = installer_dir(temp.path(), "1.0.9", "VJUvlP");
        let same_version_again = installer_dir(temp.path(), "1.0.9", "a1B2c3");
        let current = installer_dir(temp.path(), "1.0.67", "D3iWSF");
        let newer = installer_dir(temp.path(), "1.0.68", "qXobOZ");
        // 上次只删掉了 MSI、目录没删成
        let empty = temp.path().join(format!("{APP}-1.0.8-updater-qXobOZ"));
        std::fs::create_dir(&empty).unwrap();

        assert_eq!(remove_leftover_installers(temp.path(), APP, [1, 0, 67]), 4);

        for dir in [old, same_version_again, current, empty] {
            assert!(!dir.exists(), "{} should be gone", dir.display());
        }
        assert!(newer.join(format!("{APP}-1.0.68-installer.msi")).is_file());
    }

    #[test]
    fn leftover_cleanup_leaves_everything_else_in_temp_alone() {
        let temp = tempfile::tempdir().unwrap();
        let lookalikes = [
            format!("{APP}-1.0.61-updater-VJUvlPx"),
            format!("{APP}-1.0.61-updater-VJU_lP"),
            format!("{APP}-1.0.61-updater-"),
            format!("{APP}-1.0-updater-VJUvlP"),
            format!("{APP}-1.0.61-beta-updater-VJUvlP"),
            format!("{APP}-+1.0.61-updater-VJUvlP"),
            format!("{APP}-backup-updater-VJUvlP"),
            format!("{APP} Dev-1.0.61-updater-VJUvlP"),
            "LuchiKey-1.0.61-updater-VJUvlP".to_string(),
            "CC Switch-1.0.61-updater-VJUvlP".to_string(), // luchikey-rebrand: keep
            "Other-1.0.61-updater-VJUvlP".to_string(),
            "claude-lsremote-1gRfnh".to_string(),
        ];
        for name in &lookalikes {
            std::fs::create_dir(temp.path().join(name)).unwrap();
        }
        let same_name_file = temp.path().join(format!("{APP}-1.0.60-updater-VJUvlP"));
        std::fs::write(&same_name_file, b"file").unwrap();
        // 名字对得上、但里面还有别的东西：只删安装包，其余保留
        let shared = installer_dir(temp.path(), "1.0.61", "VJUvlP");
        std::fs::write(shared.join("notes.txt"), b"mine").unwrap();

        assert_eq!(remove_leftover_installers(temp.path(), APP, [1, 0, 67]), 0);

        for name in &lookalikes {
            assert!(temp.path().join(name).is_dir(), "{name} should stay");
        }
        assert!(same_name_file.is_file());
        assert!(shared.join("notes.txt").is_file());
        assert!(!shared.join(format!("{APP}-1.0.61-installer.msi")).exists());
    }

    #[test]
    fn auto_update_status_serializes_active_connections_camel_case() {
        let st = status_with_active_connections(true, 3);
        assert!(st.routing_in_use);
        assert_eq!(st.active_connections, 3);
        let value = serde_json::to_value(&st).expect("serialize AutoUpdateStatus");
        assert_eq!(value["routingInUse"], serde_json::json!(true));
        assert_eq!(value["activeConnections"], serde_json::json!(3));

        let default_st = status(false);
        assert_eq!(default_st.active_connections, 0);
    }

    #[tokio::test]
    async fn pending_revocation_check_falls_back_on_short_timeout_or_error_and_honors_revocation() {
        // 1. 远端快速确认有版本：返回 Checked
        let checked = run_pending_revocation_check(
            async { Ok::<Option<&'static str>, String>(Some("1.0.76")) },
            Duration::from_millis(200),
        )
        .await;
        assert_eq!(checked, PendingRevocationOutcome::Checked("1.0.76"));

        // 2. 远端明确返回 None（已撤回或已是最新）：返回 RevokedOrUpToDate，不得放行旧包
        let revoked = run_pending_revocation_check(
            async { Ok::<Option<&'static str>, String>(None) },
            Duration::from_millis(200),
        )
        .await;
        assert_eq!(revoked, PendingRevocationOutcome::RevokedOrUpToDate);

        // 3. 网络错误：立即放行已验签 PENDING 包
        let errored = run_pending_revocation_check(
            async { Err::<Option<&'static str>, String>("network unreachable".to_string()) },
            Duration::from_millis(200),
        )
        .await;
        assert!(matches!(
            errored,
            PendingRevocationOutcome::FallbackToPending { ref reason }
                if reason.contains("network unreachable")
        ));

        // 4. 慢网络超过短超时上限：立即中止并放行已验签 PENDING 包，不干等 150s
        let started = tokio::time::Instant::now();
        let timed_out = run_pending_revocation_check(
            async {
                tokio::time::sleep(Duration::from_secs(10)).await;
                Ok::<Option<&'static str>, String>(Some("1.0.76"))
            },
            Duration::from_millis(80),
        )
        .await;
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "short timeout must abort quickly, elapsed={:?}",
            started.elapsed()
        );
        assert!(matches!(
            timed_out,
            PendingRevocationOutcome::FallbackToPending { ref reason }
                if reason.contains("超时")
        ));
    }

    #[test]
    fn order_updater_endpoints_places_last_hit_origin_first_even_for_luchikeyai() {
        let urls: Vec<url::Url> = [
            "https://static.luchikey.com/luchikey-switch/latest.json",
            "https://static.luchi.cc/luchikey-switch/latest.json",
            "https://app.luchikey.org/luchikey-switch/latest.json",
            "https://static.luchikey.cn/luchikey-switch/latest.json",
            "https://luchikeyai.com/luchikey-switch/latest.json",
        ]
        .into_iter()
        .map(|s| url::Url::parse(s).unwrap())
        .collect();

        let ordered = order_updater_endpoints(
            urls.clone(),
            Some("https://luchikeyai.com"),
            Some("https://sub2api.luchi.cc"),
        );
        assert_eq!(ordered[0].host_str(), Some("luchikeyai.com"));
        assert_eq!(ordered[1].host_str(), Some("static.luchi.cc"));

        let ordered_cc = order_updater_endpoints(urls, Some("https://app.luchikey.org"), None);
        assert_eq!(ordered_cc[0].host_str(), Some("app.luchikey.org"));
    }

    #[tokio::test]
    async fn staggered_update_race_beats_blackhole_primary_and_aborts_losers() {
        use std::sync::Arc;

        let endpoints: Vec<url::Url> = [
            "https://static.luchikey.com/luchikey-switch/latest.json",
            "https://static.luchi.cc/luchikey-switch/latest.json",
            "https://app.luchikey.org/luchikey-switch/latest.json",
        ]
        .into_iter()
        .map(|s| url::Url::parse(s).unwrap())
        .collect();

        // Scenario 1: Primary responds fast -> backups are NEVER even launched.
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let calls_probe = Arc::clone(&calls);
        let (hit, ver) = race_update_endpoint_checks(
            &endpoints,
            false,
            Duration::from_millis(120),
            Duration::from_millis(400),
            Duration::from_secs(5),
            tokio::time::Instant::now() + Duration::from_secs(5),
            move |ep, _use_proxy, _timeout| {
                let calls_probe = Arc::clone(&calls_probe);
                async move {
                    calls_probe.fetch_add(1, Ordering::SeqCst);
                    if ep.host_str() == Some("static.luchikey.com") {
                        Ok(Some("1.0.81".to_string()))
                    } else {
                        tokio::time::sleep(Duration::from_secs(5)).await;
                        Ok(None)
                    }
                }
            },
        )
        .await
        .expect("primary must win immediately");
        assert_eq!(hit.host_str(), Some("static.luchikey.com"));
        assert_eq!(ver.as_deref(), Some("1.0.81"));
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "healthy primary must not trigger backup mirrors"
        );

        // Scenario 2: Primary hangs (blackhole) inside 5s budget -> backup wins right after stagger.
        let started = tokio::time::Instant::now();
        let (hit2, ver2) = race_update_endpoint_checks(
            &endpoints,
            false,
            Duration::from_millis(60),
            Duration::from_millis(300),
            Duration::from_secs(5),
            tokio::time::Instant::now() + Duration::from_secs(5),
            move |ep, _use_proxy, _timeout| async move {
                match ep.host_str() {
                    Some("static.luchikey.com") => {
                        tokio::time::sleep(Duration::from_secs(10)).await;
                        Ok(None)
                    }
                    Some("app.luchikey.org") => {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                        Ok(Some("1.0.81".to_string()))
                    }
                    _ => Err("502 bad gateway".to_string()),
                }
            },
        )
        .await
        .expect("healthy backup must win before blackhole primary timeout");
        assert_eq!(hit2.host_str(), Some("app.luchikey.org"));
        assert_eq!(ver2.as_deref(), Some("1.0.81"));
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "backup race must finish rapidly, elapsed={:?}",
            started.elapsed()
        );

        // Scenario 3: Proxy stalls -> no_proxy wave launches concurrently after proxy_direct_race_delay and wins.
        let started_proxy = tokio::time::Instant::now();
        let (hit3, ver3) = race_update_endpoint_checks(
            &endpoints,
            true,
            Duration::from_millis(40),
            Duration::from_millis(120),
            Duration::from_secs(5),
            tokio::time::Instant::now() + Duration::from_secs(5),
            move |_ep, use_proxy, _timeout| async move {
                if use_proxy {
                    tokio::time::sleep(Duration::from_secs(10)).await;
                    Ok(None)
                } else {
                    tokio::time::sleep(Duration::from_millis(15)).await;
                    Ok(Some("1.0.81".to_string()))
                }
            },
        )
        .await
        .expect("concurrent no_proxy wave must beat hanging proxy");
        assert_eq!(hit3.host_str(), Some("static.luchikey.com"));
        assert_eq!(ver3.as_deref(), Some("1.0.81"));
        assert!(
            started_proxy.elapsed() < Duration::from_secs(1),
            "concurrent direct race must finish rapidly, elapsed={:?}",
            started_proxy.elapsed()
        );
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn wait_for_any_inflight_download_wakes_immediately_when_guard_drops() {
        let guard = try_begin_download(Some("1.0.81")).expect("acquire download guard");
        assert!(is_downloading());

        let started = tokio::time::Instant::now();
        let waiter =
            tokio::spawn(async { wait_for_any_inflight_download(Duration::from_secs(5)).await });

        tokio::time::sleep(Duration::from_millis(30)).await;
        drop(guard);

        let _ = waiter.await.unwrap();
        assert!(!is_downloading());
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "wait_for_any_inflight_download must wake on guard drop, elapsed={:?}",
            started.elapsed()
        );
    }
}
