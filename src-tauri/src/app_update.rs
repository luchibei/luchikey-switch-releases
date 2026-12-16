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
/// 更新清单检查兜底总超时（至少大于 `endpoints.len() * 12s + 5s`）。
const UPDATE_CHECK_MIN_TOTAL_TIMEOUT: Duration = Duration::from_secs(29);
/// 安装包下载超时。
const UPDATE_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(600);
/// 下载进度事件节流间隔。
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(100);

/// 应用更新下载进度（通过 `update-download-progress` 事件发给前端）。
#[derive(Clone, Serialize)]
pub struct UpdateDownloadProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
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
    /// 这台机器能不能自动安装（便携版、Linux 非 AppImage 不行）。
    pub supported: bool,
    /// 自动下载开关（设备级）。前端查到新版本时据此立刻触发下载，不用等后台循环。
    pub enabled: bool,
    pub downloading: bool,
    /// 已下载、待安装的版本。开关关着时不报（关掉即视为不要了）。
    pub ready: Option<ReadyUpdate>,
    /// 有应用在用路由服务：重启会切断进行中的请求，安装提示里要写明。
    pub routing_in_use: bool,
}

/// 便携版：可执行文件旁边有 `portable.ini`。便携版没有安装器，只能去下载页手动换。
pub fn is_portable() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("portable.ini").is_file()))
        .unwrap_or(false)
}

/// Tauri updater 在 Linux 上只会替换 AppImage；deb / rpm 装的版本由系统包管理器管。
#[cfg(target_os = "linux")]
fn platform_supports_self_install() -> bool {
    std::env::var_os("APPIMAGE").is_some_and(|v| !v.is_empty())
}

#[cfg(not(target_os = "linux"))]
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

pub fn status(routing_in_use: bool) -> AutoUpdateStatus {
    AutoUpdateStatus {
        supported: auto_install_supported(),
        enabled: enabled(),
        downloading: DOWNLOADING.load(Ordering::SeqCst),
        ready: ready(),
        routing_in_use,
    }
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
        crate::tray::refresh_tray_menu(app);
    }
}

/// 若后台正在下载同一个 `version`（或尚在检查清单阶段），等待其结束以便直接复用缓存字节、避免重复拉取安装包。
pub async fn wait_for_inflight_download(version: &str, max_wait: Duration) {
    let deadline = tokio::time::Instant::now() + max_wait;
    loop {
        let notified = download_notify().notified();
        let same_inflight = DOWNLOADING.load(Ordering::SeqCst)
            && match DOWNLOAD_VERSION.lock_recover().as_deref() {
                None => true,
                Some(v) => v == version,
            };
        if !same_inflight {
            break;
        }
        let now = tokio::time::Instant::now();
        if now >= deadline {
            break;
        }
        if tokio::time::timeout(deadline - now, notified)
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
    if let Some(target_domain) = crate::edition::resolve_luchikey_domain(effective_origin) {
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
    }
    urls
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
    prioritize_updater_endpoints(urls, effective_origin)
}

fn build_updater_with_proxy(
    app: &AppHandle,
    use_configured_proxy: bool,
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
    let effective_origin = effective_relay_origin(app);
    let endpoints = updater_endpoints_for_app(app, effective_origin.as_deref());
    let total_timeout = Duration::from_secs(
        (endpoints.len().max(1) as u64) * UPDATE_ENDPOINT_TIMEOUT.as_secs() + 5,
    )
    .max(UPDATE_CHECK_MIN_TOTAL_TIMEOUT);

    let mut builder = app.updater_builder().timeout(UPDATE_ENDPOINT_TIMEOUT);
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

/// 检查是否有可用更新，拆出单 endpoint 12s 与外层总超时（>= n*12s + 5s）并验证签名中的版本绑定声明。
pub async fn check_for_update(app: &AppHandle) -> Result<Option<Update>, String> {
    let (updater, total_timeout) = build_updater_with_proxy(app, true)?;
    let has_configured_proxy = crate::proxy::http_client::get_current_proxy_url().is_some();
    let first_attempt = tokio::time::timeout(total_timeout, updater.check()).await;
    let update = match first_attempt {
        Ok(Ok(u)) => u,
        Ok(Err(e)) if has_configured_proxy => {
            log::warn!("通过代理检查更新失败，尝试直连回退: {e}");
            let (direct_updater, direct_timeout) = build_updater_with_proxy(app, false)?;
            tokio::time::timeout(direct_timeout, direct_updater.check())
                .await
                .map_err(|_| "检查更新超时，请检查网络或代理设置后重试".to_string())?
                .map_err(|err| format!("检查更新失败: {err}"))?
        }
        Ok(Err(e)) => return Err(format!("检查更新失败: {e}")),
        Err(_) => return Err("检查更新超时，请检查网络或代理设置后重试".to_string()),
    };
    if let Some(ref u) = update {
        verify_update_signature_version(&u.signature, &u.version)?;
    }
    Ok(update)
}

async fn run_download_with_progress(app: &AppHandle, update: &Update) -> Result<Vec<u8>, String> {
    let progress_handle = app.clone();
    let mut downloaded: u64 = 0;
    let mut last_emit: Option<Instant> = None;

    tokio::time::timeout(
        UPDATE_DOWNLOAD_TIMEOUT,
        update.download(
            move |chunk_len, content_len| {
                downloaded = downloaded.saturating_add(chunk_len as u64);
                let reached_end = content_len.is_some_and(|total| downloaded >= total);
                let should_emit = reached_end
                    || last_emit.is_none_or(|ts| ts.elapsed() >= PROGRESS_EMIT_INTERVAL);
                if should_emit {
                    last_emit = Some(Instant::now());
                    let _ = progress_handle.emit(
                        UPDATE_DOWNLOAD_PROGRESS_EVENT,
                        UpdateDownloadProgress {
                            downloaded,
                            total: content_len,
                        },
                    );
                }
            },
            || {},
        ),
    )
    .await
    .map_err(|_| "下载更新超时，请检查网络或代理设置后重试".to_string())?
    .map_err(|e| format!("下载更新失败: {e}"))
}

fn fallback_mirror_download_urls(url: &url::Url) -> Vec<url::Url> {
    let Some(host) = url.host_str().map(str::to_ascii_lowercase) else {
        return Vec::new();
    };
    let targets: &[&str] = if host == "luchi.cc" || host.ends_with(".luchi.cc") {
        &[
            crate::edition::HOME_ORG_URL,
            crate::edition::HOME_CN_URL,
            crate::edition::HOME_FALLBACK_URL,
        ]
    } else if host == "luchikey.org" || host.ends_with(".luchikey.org") {
        &[
            crate::edition::HOME_URL,
            crate::edition::HOME_CN_URL,
            crate::edition::HOME_FALLBACK_URL,
        ]
    } else if host == "luchikey.cn" || host.ends_with(".luchikey.cn") {
        &[
            crate::edition::HOME_URL,
            crate::edition::HOME_ORG_URL,
            crate::edition::HOME_FALLBACK_URL,
        ]
    } else if host == "luchikey.com" || host.ends_with(".luchikey.com") {
        &[
            crate::edition::HOME_URL,
            crate::edition::HOME_ORG_URL,
            crate::edition::HOME_CN_URL,
        ]
    } else {
        return Vec::new();
    };
    targets
        .iter()
        .filter_map(|target_relay| {
            let mapped = crate::edition::map_url_for_host(url.as_str(), Some(target_relay));
            url::Url::parse(&mapped).ok().filter(|u| u != url)
        })
        .collect()
}

/// 下载更新安装包（带 600 秒超时保护、`.cc`/`.cn`/`.com` 三域镜像环形回退与节流进度事件），并在插件完成 Ed25519 验签后返回。
pub async fn download_update_bytes(
    app: &AppHandle,
    mut update: Update,
) -> Result<(Update, Vec<u8>), String> {
    verify_update_signature_version(&update.signature, &update.version)?;
    // 覆盖 builder 的 12s 检查超时，避免慢速下载 15~20 MB 安装包在中途超时。
    update.timeout = Some(UPDATE_DOWNLOAD_TIMEOUT);

    if let Some(origin) = effective_relay_origin(app) {
        let mapped = crate::edition::map_url_for_host(update.download_url.as_str(), Some(&origin));
        if let Ok(mapped_url) = url::Url::parse(&mapped) {
            update.download_url = mapped_url;
        }
    }

    let initial_url = update.download_url.clone();
    let bytes = match run_download_with_progress(app, &update).await {
        Ok(bytes) => bytes,
        Err(mut last_err) => {
            let mut downloaded = None;
            for alt_url in fallback_mirror_download_urls(&initial_url) {
                log::warn!(
                    "下载更新 {} 失败（{last_err}），尝试切换镜像 {}",
                    crate::url_for_log(update.download_url.as_str()),
                    crate::url_for_log(alt_url.as_str())
                );
                update.download_url = alt_url;
                match run_download_with_progress(app, &update).await {
                    Ok(bytes) => {
                        downloaded = Some(bytes);
                        break;
                    }
                    Err(err) => {
                        last_err = err;
                    }
                }
            }
            match downloaded {
                Some(bytes) => bytes,
                None => return Err(last_err),
            }
        }
    };

    let total = bytes.len() as u64;
    let _ = app.emit(
        UPDATE_DOWNLOAD_PROGRESS_EVENT,
        UpdateDownloadProgress {
            downloaded: total,
            total: Some(total),
        },
    );
    Ok((update, bytes))
}

struct DownloadingFlag;

impl Drop for DownloadingFlag {
    fn drop(&mut self) {
        *DOWNLOAD_VERSION.lock_recover() = None;
        DOWNLOADING.store(false, Ordering::SeqCst);
        download_notify().notify_waiters();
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

/// 检查并下载最新版本，放进缓存，然后通知前端和托盘。已经下好同一版本就直接返回。
/// 同时只跑一份：正在下载时再调用，返回当前缓存（可能为空）。
pub async fn download_latest(app: &AppHandle) -> Result<Option<ReadyUpdate>, String> {
    if DOWNLOADING.swap(true, Ordering::SeqCst) {
        return Ok(ready());
    }
    let _flag = DownloadingFlag;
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

    *DOWNLOAD_VERSION.lock_recover() = Some(update.version.clone());
    download_notify().notify_waiters();
    log::info!("后台下载应用更新: {}", update.version);
    // download_update_bytes 内部会经过插件 Ed25519 验签及版本绑定校验。
    let (update, bytes) = download_update_bytes(app, update).await?;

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
    crate::tray::refresh_tray_menu(app);
    Ok(Some(ready_update))
}

/// 开关打开时，启动一分钟后检查一次，之后成功按 6 小时、失败按指数退避（15m..6h）重查。
///
/// 开发构建不跑：dev 和正式版共用 `~/.cc-switch/settings.json`，开着开关的话每次 `pnpm dev`
/// 都会下一遍正式安装包，而 dev 二进制根本装不了。需要时在关于页手动触发。
pub fn spawn_background_loop(app: AppHandle) {
    if cfg!(debug_assertions) || !crate::edition::SELF_UPDATE_ENABLED {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK_DELAY).await;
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
    fn fallback_mirror_download_urls_cover_all_three_domains() {
        let cc =
            url::Url::parse("https://static.luchi.cc/luchikey-switch/v1.0.24/setup.exe").unwrap();
        let cc_fallbacks: Vec<String> = fallback_mirror_download_urls(&cc)
            .into_iter()
            .map(String::from)
            .collect();
        assert_eq!(
            cc_fallbacks,
            vec![
                "https://static.luchikey.cn/luchikey-switch/v1.0.24/setup.exe",
                "https://static.luchikey.com/luchikey-switch/v1.0.24/setup.exe",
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
                "https://static.luchi.cc/luchikey-switch/v1.0.24/setup.exe",
                "https://static.luchikey.com/luchikey-switch/v1.0.24/setup.exe",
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
    }
}
