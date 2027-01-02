//! LuchiKey 版：应用里的中转站控制台窗口。
//!
//! 用户在这个窗口里登录中转站账号，用法和网页版完全一样：充值、兑换、新建 API Key、看用量、
//! 签到、工单……网页版更新了，这里立即就是新的。控制台「导入」按钮生成的 `ccswitch://` /
//! `luchikey://` 链接不经过系统，直接进本应用的导入流程（和从浏览器点进来的链接一样，导入前
//! 由主窗口确认）。
//!
//! 登录状态存在这个窗口自己的 WebView 数据目录里（`<应用本地数据目录>/relay-console`），和
//! 主窗口分开：网页读不到主界面的本地存储，清除控制台的登录数据也不影响主界面。
//!
//! 安全：窗口不在任何 capability 里，插件命令被 Tauri 拒绝；应用命令由 `ipc_guard` 拒绝。
//! 有一个例外拦不住：Tauri 内部的 `plugin:__TAURI_CHANNEL__|fetch` 不查权限（见
//! luchikey/README.md「还没做的」）。窗口里留哪些网站、别的链接怎么处理见 [`policy`]。
//!
//! 这个窗口从不开第二个 WebView：页面要开新窗口（`target="_blank"`、`window.open`）时，
//! 别的网站和控制台的文档类页面交给系统浏览器，控制台其余的页面在本窗口里打开。
//!
//! 应用的插件脚本也会注入这个窗口，把链接点击和 `confirm` / `alert` 换成插件命令，而这个
//! 窗口调不了插件命令。`page_fixes.js` 把这两样补回来（原因和做法见脚本开头）。

pub mod policy;

use std::collections::VecDeque;
use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use tauri::webview::NewWindowResponse;
use tauri::{
    AppHandle, LogicalSize, Manager, Monitor, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

use policy::NavigationAction;

/// 控制台窗口的标签。这个窗口显示远程网页，不给任何 capability，应用命令也不许它调用
/// （见 `ipc_guard`）。
pub const CONSOLE_LABEL: &str = "luchikey-console";

/// 控制台窗口 WebView 数据目录前缀（按代数递增 `<应用本地数据目录>/relay-console-g<N>`）。
const DATA_DIR_NAME: &str = "relay-console";
const DATA_GEN_FILE: &str = "relay-console.gen";

/// 默认窗口标题（前端会传当前语言的标题过来）。
const DEFAULT_TITLE: &str = "LuchiKey";

/// 控制台窗口深浅主题初始背景色（对齐 `theme.css` `--lk-window`，消除暗色首帧白闪）。
const CONSOLE_BG_DARK: tauri::window::Color = tauri::window::Color(12, 16, 32, 255);
const CONSOLE_BG_LIGHT: tauri::window::Color = tauri::window::Color(243, 245, 251, 255);

fn console_background_color_for_theme(theme: Option<tauri::Theme>) -> tauri::window::Color {
    match theme {
        Some(tauri::Theme::Dark) => CONSOLE_BG_DARK,
        _ => CONSOLE_BG_LIGHT,
    }
}

fn resolve_console_theme(app: &AppHandle) -> Option<tauri::Theme> {
    if let Some(theme) = app
        .get_webview_window("main")
        .and_then(|window| window.theme().ok())
    {
        return Some(theme);
    }
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        let light = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize")
            .and_then(|key| key.get_value::<u32, _>("AppsUseLightTheme"))
            .map(|value| value == 1)
            .ok();
        light.map(|is_light| {
            if is_light {
                tauri::Theme::Light
            } else {
                tauri::Theme::Dark
            }
        })
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

fn should_reuse_existing_console_window(
    has_window: bool,
    has_new_path: bool,
    applied_proxy: Option<&Option<String>>,
    desired_proxy: &Option<String>,
    current_url: Option<&Url>,
    expected_origin: Option<&Url>,
) -> bool {
    if !has_window || has_new_path {
        return false;
    }
    if applied_proxy != Some(desired_proxy) {
        return false;
    }
    let Some(current) = current_url else {
        return false;
    };
    if !policy::is_console_origin(current) {
        return false;
    }
    if let Some(expected) = expected_origin {
        if current.origin() != expected.origin() {
            return false;
        }
    }
    true
}

const DEFAULT_WIDTH: f64 = 1200.0;
const DEFAULT_HEIGHT: f64 = 820.0;
const MIN_WIDTH: f64 = 820.0;
const MIN_HEIGHT: f64 = 560.0;

/// 窗口边框和标题栏大约占的地方（逻辑像素），用来估一块屏幕上内容区能有多大：建窗口之前
/// （还没有窗口可量），以及最小大小要照顾到的所有屏幕（包括窗口所在的那块，见
/// [`minimum_for`]）。Windows 和 macOS 的实际边框都不比它大（200% 缩放下实际是 13×35.5），
/// 所以估出来的地方略小，最小大小略宽松，无害。
const FRAME_WIDTH: f64 = 16.0;
const FRAME_HEIGHT: f64 = 40.0;

/// 打开、清理控制台窗口一次只做一个。窗口是先建好（不显示）、收回屏幕、再显示的；不排队的
/// 话，紧跟着的第二次「打开」会找到还没收好的窗口并把它提前显示出来（用户看到窗口先出现在
/// 旧位置再跳一下），两次同时去建还会有一次报「窗口已存在」。两个命令都跑在后台线程上，
/// 等锁不会卡住界面。
static WINDOW_OPS: Mutex<()> = Mutex::new(());
/// 记录当前已创建控制台窗口所绑定的代理 URL；代理变化后触发窗口重建以立即生效。
static APPLIED_PROXY: Mutex<Option<Option<String>>> = Mutex::new(None);

/// 注入控制台窗口的脚本：补上插件脚本在这个窗口里弄坏的东西——「在新窗口打开」的链接和
/// `confirm` / `alert`（原因见脚本开头）。
const PAGE_FIXES_SCRIPT: &str = include_str!("page_fixes.js");

/// 同一个地址在这么短的时间里第二次要交给系统打开时，不再打开。
const REPEAT_WINDOW: Duration = Duration::from_secs(2);
/// 外部链接短时突发窗口（滑窗上限，防止异常页面连续弹窗拉起大量外部浏览器标签）
const EXTERNAL_BURST_WINDOW: Duration = Duration::from_secs(3);
const EXTERNAL_BURST_MAX: usize = 5;

/// 冒烟测试用：设了它、并且在隔离的测试主目录里运行时，本该交给系统打开的地址只记到这个
/// 文件里，不真的打开（见 [`test_open_log`]）。
const TEST_OPEN_LOG_ENV: &str = "LUCHIKEY_CONSOLE_OPEN_LOG";

/// 最近交给系统打开的地址（同 URL 去重 + 滑窗限频）。
///
/// 控制台的付款页先 `window.open(付款地址)`，窗口没开成（这里从不开新窗口）就退回
/// `location.href = 付款地址`。两次请求都会走到「交给系统打开」，不去重的话浏览器里会开出
/// 两个一样的付款页。
static EXTERNAL_OPENS: Mutex<ExternalOpens> = Mutex::new(ExternalOpens::new());

struct ExternalOpens {
    last: Option<(String, Instant)>,
    window: VecDeque<Instant>,
}

impl ExternalOpens {
    const fn new() -> Self {
        Self {
            last: None,
            window: VecDeque::new(),
        }
    }

    /// 这次要不要真的打开。要打开的话记下来，供下一次比较与限频。
    fn admit(&mut self, url: &str, now: Instant) -> bool {
        let repeated = self.last.as_ref().is_some_and(|(last, at)| {
            last == url && now.saturating_duration_since(*at) < REPEAT_WINDOW
        });
        if repeated {
            return false;
        }
        while self
            .window
            .front()
            .is_some_and(|at| now.saturating_duration_since(*at) >= EXTERNAL_BURST_WINDOW)
        {
            self.window.pop_front();
        }
        if self.window.len() >= EXTERNAL_BURST_MAX {
            return false;
        }
        self.last = Some((url.to_string(), now));
        self.window.push_back(now);
        true
    }
}

/// 窗口的最小内容区大小：默认 820×560，屏幕上放不下时降到放得下为止。`available` 是屏幕
/// 工作区（去掉任务栏之后的地方）里内容区最多能有多大，逻辑像素。屏幕小、缩放比例又高的
/// 机器上（1366×768 开 125%：可用高度只有五百多）默认的最小高度放不下，不降的话系统会把
/// 窗口撑回最小大小、伸到屏幕外面。读不到屏幕大小或读到的不正常时用默认值。
fn minimum_within(available: Option<(f64, f64)>) -> (f64, f64) {
    size_within((MIN_WIDTH, MIN_HEIGHT), available)
}

/// 新建窗口（没有记下的大小可恢复时）的内容区大小：默认 1200×820，屏幕上放不下时缩到放得
/// 下。和 [`minimum_within`] 用同一个 `available`，所以不会比最小大小还小。
fn first_size_within(available: Option<(f64, f64)>) -> (f64, f64) {
    size_within((DEFAULT_WIDTH, DEFAULT_HEIGHT), available)
}

/// 想要的大小，宽、高各不超过 `available`；`available` 读不到或不正常时就是想要的大小。
fn size_within(wanted: (f64, f64), available: Option<(f64, f64)>) -> (f64, f64) {
    match available {
        Some(area) if usable(area) => (wanted.0.min(area.0), wanted.1.min(area.1)),
        _ => wanted,
    }
}

/// 一块地方的宽、高都是正常的正数。
fn usable((width, height): (f64, f64)) -> bool {
    width.is_finite() && height.is_finite() && width > 0.0 && height > 0.0
}

/// 把屏幕的物理像素大小换成逻辑像素；缩放比例不正常时不算。
fn logical_size(width: u32, height: u32, scale_factor: f64) -> Option<(f64, f64)> {
    (scale_factor.is_finite() && scale_factor > 0.0).then(|| {
        (
            f64::from(width) / scale_factor,
            f64::from(height) / scale_factor,
        )
    })
}

/// 各块屏幕的工作区里内容区大约能有多大（逻辑像素），宽、高各取最小的；读不到屏幕列表时只
/// 看主屏幕。最小大小按它定：window-state 插件会把窗口放回上次所在的那块屏幕，用户之后还会
/// 把它拖到别的屏幕上，哪块都要放得下（见 [`first_sizes`]、[`minimum_for`]）。
fn smallest_inner_area(app: &AppHandle) -> Option<(f64, f64)> {
    let monitors = app.available_monitors().unwrap_or_default();
    smallest(monitors.iter().filter_map(estimated_inner_area)).or_else(|| primary_inner_area(app))
}

/// 主屏幕的工作区里内容区大约能有多大（逻辑像素）。第一次打开的窗口居中在主屏幕上。
fn primary_inner_area(app: &AppHandle) -> Option<(f64, f64)> {
    estimated_inner_area(&app.primary_monitor().ok().flatten()?)
}

/// 新建窗口的内容区大小和最小大小（逻辑像素）。`primary` 是主屏幕、`everywhere` 是各块屏幕
/// 里最小的可用地方（[`smallest_inner_area`]）。
///
/// - 第一次的大小只在没有记下的大小时用得上（第一次打开），那时窗口居中在主屏幕上（Tauri 的
///   `center()`），所以按主屏幕定；读不到主屏幕时按最小那块。
/// - 最小大小按最小那块屏幕定。
/// - 第一次的大小不比最小大小小。
fn first_sizes(
    primary: Option<(f64, f64)>,
    everywhere: Option<(f64, f64)>,
) -> ((f64, f64), (f64, f64)) {
    let minimum = minimum_within(everywhere);
    let size = first_size_within(primary.filter(|&area| usable(area)).or(everywhere));
    ((size.0.max(minimum.0), size.1.max(minimum.1)), minimum)
}

/// 显示之前的最小大小：窗口所在屏幕按实际边框算的地方（`here`）和各块屏幕的估值
/// （`everywhere`）中小的，窗口之后被拖到更小的屏幕上也缩得下。都读不到时用默认值。
fn minimum_for(here: Option<(f64, f64)>, everywhere: Option<(f64, f64)>) -> (f64, f64) {
    minimum_within(smallest(here.into_iter().chain(everywhere)))
}

/// 一块屏幕的工作区里内容区大约能有多大（逻辑像素），见 [`inner_area_estimate`]。
fn estimated_inner_area(monitor: &Monitor) -> Option<(f64, f64)> {
    let size = monitor.work_area().size;
    inner_area_estimate(size.width, size.height, monitor.scale_factor())
}

/// 工作区（物理像素）里内容区大约能有多大（逻辑像素）：换成逻辑像素，减去估计的边框和标题
/// 栏。读数不正常（缩放比例不对、减完没有地方了）时不算：拔显示器的那一刻，正在消失的那块
/// 屏幕读出来是 0×0。
fn inner_area_estimate(work_width: u32, work_height: u32, scale: f64) -> Option<(f64, f64)> {
    let (width, height) = logical_size(work_width, work_height, scale)?;
    let area = (width - FRAME_WIDTH, height - FRAME_HEIGHT);
    usable(area).then_some(area)
}

/// 几块地方里宽、高各取最小的；读数不正常的那块不算，免得它把别的屏幕一起作废。
fn smallest(areas: impl IntoIterator<Item = (f64, f64)>) -> Option<(f64, f64)> {
    areas
        .into_iter()
        .filter(|&area| usable(area))
        .reduce(|a, b| (a.0.min(b.0), a.1.min(b.1)))
}

/// 这个窗口所在屏幕的工作区里，内容区最多能有多大（逻辑像素）：工作区减去窗口实际的边框和
/// 标题栏。
fn inner_work_area(window: &WebviewWindow) -> Option<(f64, f64)> {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())?;
    let (outer, inner) = (window.outer_size().ok()?, window.inner_size().ok()?);
    let frame_width = outer.width.saturating_sub(inner.width);
    let frame_height = outer.height.saturating_sub(inner.height);
    let work = monitor.work_area().size;
    logical_size(
        work.width.saturating_sub(frame_width),
        work.height.saturating_sub(frame_height),
        window.scale_factor().unwrap_or(monitor.scale_factor()),
    )
}

/// 显示之前把窗口收回它所在屏幕的工作区（去掉任务栏之后的地方），最小大小按 [`minimum_for`]
/// 重新算。
///
/// 上游的 window-state 插件会在窗口建好之后把上次记下的大小和位置恢复回来，那可能是在另一块
/// 屏幕、另一个缩放比例下记的，也可能是旧版本记的（2026-11-23 真机上：恢复出来的窗口底部伸到
/// 任务栏下面 115 像素）。所以只能在建好之后收，用的是主窗口那一套（`window_fit`）。
///
/// 最小大小取「这块屏幕按实际边框算的」和「各块屏幕的估值」中小的：窗口之后被拖到更小的
/// 屏幕上，也还能缩到放得下。
///
/// 上次是最大化的窗口不动：最大化的大小归系统管，而改最小大小会把它取消最大化（tao 的
/// `set_min_inner_size` 会按当前大小重设一次窗口，重设时清掉最大化）。代价是它取消最大化
/// 之后回到的那个大小没有收过，要等下一次以普通状态打开。
///
/// 只在 Windows 和 macOS 上做。GTK 窗口还没显示过的时候，tao 报的大小、位置和所在屏幕都是
/// 建窗口时的旧值（它只在 configure-event 里更新），看不到 window-state 插件刚恢复的结果；
/// 按旧值去收，会把恢复出来的大小和位置盖回默认值，按旧值算的最小大小也不对。所以 Linux 上
/// 窗口只用建窗口时按最小那块屏幕估的大小和最小大小（见 [`build`]）。这一条是读 tao 和 GTK
/// 的源码得出的，没有在 Linux 真机上验证过（目前只出 Windows 安装包）。
fn fit_before_show(window: &WebviewWindow) {
    if !cfg!(any(windows, target_os = "macos")) {
        return;
    }
    if window.is_maximized().unwrap_or(false)
        || window.is_minimized().unwrap_or(false)
        || window.is_fullscreen().unwrap_or(false)
    {
        return;
    }
    let minimum = minimum_for(
        inner_work_area(window),
        smallest_inner_area(window.app_handle()),
    );
    let minimum = LogicalSize::new(minimum.0, minimum.1);
    if let Err(e) = window.set_min_size(Some(minimum)) {
        log::warn!("[relay_console] 调整窗口最小大小失败: {e}");
    }
    crate::window_fit::fit_to_work_area_with(
        window,
        minimum,
        LogicalSize::new(DEFAULT_WIDTH, DEFAULT_HEIGHT),
    );
}

/// 测试时把「交给系统打开」的地址记到哪个文件：只有在隔离的测试主目录里运行（`test_home`
/// 有值）、并且文件就在这个主目录里面时才生效。正式使用时 `test_home` 是 `None`，永远照常
/// 打开。这样能在真实的安装包上验证控制台的链接，又不会在用户桌面上弹出浏览器。
fn test_open_log(test_home: Option<&Path>, requested: Option<&OsStr>) -> Option<PathBuf> {
    let home = test_home?;
    let path = PathBuf::from(requested?);
    let inside = path.is_absolute()
        && path != home
        && path.starts_with(home)
        && !path
            .components()
            .any(|part| matches!(part, Component::ParentDir));
    inside.then_some(path)
}

/// 这次运行里「交给系统打开」的地址是不是只记录、不打开（见 [`test_open_log`]）。
fn open_log_for_this_run() -> Option<PathBuf> {
    let test_home = crate::config::has_test_home_override().then(crate::config::get_home_dir);
    test_open_log(
        test_home.as_deref(),
        std::env::var_os(TEST_OPEN_LOG_ENV).as_deref(),
    )
}

fn record_instead_of_opening(log_file: &Path, url: &str) {
    use std::io::Write;
    let written = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_file)
        .and_then(|mut file| writeln!(file, "{url}"));
    if let Err(e) = written {
        log::warn!("[relay_console] 记录测试用的打开请求失败: {e}");
    }
}

#[cfg(any(not(target_os = "macos"), test))]
fn dir_for_generation(base_dir: &Path, generation: u64) -> PathBuf {
    base_dir.join(format!("{DATA_DIR_NAME}-g{generation}"))
}

/// 从控制台数据根目录 + 代数派生确定性 RFC 4122 UUID（供 macOS 14+ `WKWebsiteDataStore` 隔离存储）。
#[cfg(any(target_os = "macos", test))]
fn console_data_store_identifier(base_dir: &Path, generation: u64) -> [u8; 16] {
    use sha2::{Digest, Sha256};

    let mut hasher = Sha256::new();
    hasher.update(b"luchikey-switch:relay-console:wk-data-store:v1\0");
    hasher.update(base_dir.to_string_lossy().as_bytes());
    hasher.update(b"\0");
    hasher.update(generation.to_be_bytes());
    let digest = hasher.finalize();
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    bytes
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_major_version(raw: &str) -> Option<u32> {
    let trimmed = raw.trim().trim_end_matches('\0');
    let major = trimmed.split('.').next()?;
    major.parse::<u32>().ok()
}

/// macOS >= 14 支持 `WKWebsiteDataStore::dataStoreForIdentifier` / `removeDataStoreForIdentifier`；
/// 低版本回退 `.incognito(true)`，避免和主窗口共用 `defaultDataStore`。
#[cfg(target_os = "macos")]
fn macos_supports_data_store_identifier() -> bool {
    let mut buf = [0u8; 64];
    let mut len = buf.len();
    // SAFETY: `kern.osproductversion` 是 macOS 内核只读字符串 sysctl，传入有效 NUL 结尾名与缓冲区指针。
    let rc = unsafe {
        libc::sysctlbyname(
            c"kern.osproductversion".as_ptr(),
            buf.as_mut_ptr().cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc != 0 || len == 0 {
        return false;
    }
    let slice = &buf[..len.min(buf.len())];
    std::str::from_utf8(slice)
        .ok()
        .and_then(parse_macos_major_version)
        .is_some_and(|major| major >= 14)
}

fn read_generation(base_dir: &Path) -> u64 {
    std::fs::read_to_string(base_dir.join(DATA_GEN_FILE))
        .ok()
        .and_then(|raw| raw.trim().parse::<u64>().ok())
        .filter(|&gen| gen > 0)
        .unwrap_or(1)
}

fn bump_generation(base_dir: &Path) -> Result<u64, String> {
    let next = read_generation(base_dir).saturating_add(1).max(2);
    std::fs::create_dir_all(base_dir).map_err(|e| format!("创建应用数据目录失败: {e}"))?;
    crate::config::atomic_write_private(&base_dir.join(DATA_GEN_FILE), next.to_string().as_bytes())
        .map_err(|e| format!("保存控制台目录代数失败: {e}"))?;
    Ok(next)
}

fn remove_dir_best_effort(dir: &Path) {
    match std::fs::remove_dir_all(dir) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => {
            log::debug!(
                "relay console: failed to remove stale data dir {}: {e}",
                dir.display()
            );
        }
    }
}

fn sweep_old_data_dirs(base_dir: &Path, keep_generation: u64) {
    remove_dir_best_effort(&base_dir.join(DATA_DIR_NAME));
    remove_dir_best_effort(&base_dir.join("relay-console.pending-clear"));
    let Ok(entries) = std::fs::read_dir(base_dir) else {
        return;
    };
    let prefix = format!("{DATA_DIR_NAME}-g");
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if let Some(gen_str) = name_str.strip_prefix(&prefix) {
            if gen_str.parse::<u64>().ok() != Some(keep_generation) {
                remove_dir_best_effort(&entry.path());
            }
        }
    }
}

fn console_base_dir(_app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::config::get_app_config_dir().join("webview-console"))
}

/// 规范化控制台 WebView 代理 URL：仅放行 `http`/`https`/`socks5`，并将 `socks5h://`
/// 归一为 `socks5://`（WebView2/WKWebView/WebKitGTK 不识别 `socks5h` scheme）。
fn normalize_webview_proxy_url(raw: &str) -> Option<Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let normalized = if trimmed
        .get(..10)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("socks5h://"))
    {
        format!("socks5://{}", &trimmed[10..])
    } else {
        trimmed.to_string()
    };
    let parsed = match Url::parse(&normalized) {
        Ok(url) => url,
        Err(e) => {
            log::warn!(
                "[relay_console] 忽略无效的代理地址 {}: {e}",
                crate::url_for_log(trimmed)
            );
            return None;
        }
    };
    if !matches!(parsed.scheme(), "http" | "https" | "socks5") || parsed.host_str().is_none() {
        log::warn!(
            "[relay_console] 忽略 WebView 不支持的代理协议: {}",
            parsed.scheme()
        );
        return None;
    }
    Some(parsed)
}

fn wait_for_window_destroyed(app: &AppHandle) -> bool {
    // `window.destroy()` runs asynchronously on the main UI thread; waiting on this
    // background task prevents label collisions or immediate reopen races.
    for _ in 0..50 {
        if app.get_webview_window(CONSOLE_LABEL).is_none() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    false
}

fn schedule_delayed_sweep(base_dir: PathBuf) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(800)).await;
        let _ = tokio::task::spawn_blocking(move || {
            let _guard = WINDOW_OPS.lock().unwrap_or_else(PoisonError::into_inner);
            let keep = read_generation(&base_dir);
            sweep_old_data_dirs(&base_dir, keep);
        })
        .await;
    });
}

/// 打开控制台窗口；已经开着就切过去。`path` 是站内路径（如 `/keys`），给了就跳到那一页。
pub fn open(app: &AppHandle, path: Option<&str>, title: Option<&str>) -> Result<(), String> {
    let origin = app
        .try_state::<crate::commands::RelayAccountState>()
        .and_then(|state| {
            state
                .0
                .as_ref()
                .ok()
                .map(|acc| acc.effective_origin().to_string())
        })
        .unwrap_or_else(|| policy::CONSOLE_ORIGIN.to_string());
    let target = policy::console_url_for_origin(&origin, path)?;
    let navigate_existing = path.is_some_and(|value| !value.trim().is_empty());
    open_with_url(app, target, navigate_existing, title)
}

/// 在确认无待清切号状态后，尝试 0ms 聚焦已打开的控制台窗口而不触发换票或重载：
/// 仅当窗口已存在、无新 `path`、全局代理未变更且当前页仍停留在预期控制台源站时返回 `true`。
pub fn try_focus_existing(
    app: &AppHandle,
    expected_origin: Option<&str>,
    path: Option<&str>,
    title: Option<&str>,
) -> bool {
    let has_new_path = path.is_some_and(|value| !value.trim().is_empty());
    if has_new_path {
        return false;
    }
    let expected_origin_url = expected_origin.and_then(|raw| Url::parse(raw.trim()).ok());
    let desired_proxy_str = crate::proxy::http_client::get_current_proxy_url()
        .as_deref()
        .and_then(normalize_webview_proxy_url)
        .map(|u| u.as_str().to_string());

    let _one_at_a_time = WINDOW_OPS.lock().unwrap_or_else(PoisonError::into_inner);
    let Some(window) = app.get_webview_window(CONSOLE_LABEL) else {
        return false;
    };
    let applied_proxy = APPLIED_PROXY
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone();
    let current_url = window.url().ok();
    if !should_reuse_existing_console_window(
        true,
        false,
        applied_proxy.as_ref(),
        &desired_proxy_str,
        current_url.as_ref(),
        expected_origin_url.as_ref(),
    ) {
        return false;
    }
    if let Some(next_title) = title.map(str::trim).filter(|value| !value.is_empty()) {
        let _ = window.set_title(next_title);
    }
    if !window.is_visible().unwrap_or(true) {
        fit_before_show(&window);
    }
    reveal(&window);
    true
}

/// 使用已构造好的同源目标 URL（如免密 SSO 链接）打开控制台窗口。
pub fn open_with_url(
    app: &AppHandle,
    target: Url,
    navigate_existing: bool,
    title: Option<&str>,
) -> Result<(), String> {
    if !policy::is_console_origin(&target) {
        return Err(format!(
            "不允许的控制台目标地址: {}",
            crate::url_for_log(target.as_str())
        ));
    }
    let desired_proxy = crate::proxy::http_client::get_current_proxy_url()
        .as_deref()
        .and_then(normalize_webview_proxy_url);
    let desired_proxy_str = desired_proxy.as_ref().map(|u| u.as_str().to_string());

    let _one_at_a_time = WINDOW_OPS.lock().unwrap_or_else(PoisonError::into_inner);
    let mut proxy_recreated = false;
    if let Some(window) = app.get_webview_window(CONSOLE_LABEL) {
        let proxy_changed = APPLIED_PROXY
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            .is_some_and(|applied| *applied != desired_proxy_str);
        if proxy_changed {
            log::info!(
                "[relay_console] 全局代理已变更，重建控制台窗口以应用新代理（保留登录态目录）"
            );
            let _ = window.destroy();
            drop(window);
            *APPLIED_PROXY.lock().unwrap_or_else(PoisonError::into_inner) = None;
            if !wait_for_window_destroyed(app) {
                log::warn!("[relay_console] 等待旧控制台窗口销毁超时（代理切换重建）");
                return Err("等待旧控制台窗口关闭超时，请稍后重试".to_string());
            }
            proxy_recreated = true;
        } else {
            if let Some(next_title) = title.map(str::trim).filter(|value| !value.is_empty()) {
                let _ = window.set_title(next_title);
            }
            let origin_changed = window
                .url()
                .ok()
                .is_some_and(|current| current.origin() != target.origin());
            if navigate_existing || origin_changed {
                window
                    .navigate(target)
                    .map_err(|e| format!("打开控制台页面失败: {e}"))?;
            }
            // 建好之后还没显示过的窗口（清理登录数据时建的那个）：从那时到现在屏幕可能换过，
            // 显示之前再收一次。用户正看着的、或者自己最小化了的窗口不动。
            if !window.is_visible().unwrap_or(true) {
                fit_before_show(&window);
            }
            reveal(&window);
            return Ok(());
        }
    }
    let base_dir = console_base_dir(app)?;
    let generation = read_generation(&base_dir);
    sweep_old_data_dirs(&base_dir, generation);
    if proxy_recreated {
        schedule_delayed_sweep(base_dir.clone());
    }
    let window = build(app, target, title, &base_dir, generation, desired_proxy)?;
    reveal(&window);
    Ok(())
}

/// 清除控制台窗口的登录状态和缓存（应用里退出登录、换账号时用）。只清这个窗口自己的数据
/// 目录 / WKWebsiteDataStore，主界面不受影响。不把窗口弹出来：
///
/// - 递增代际目录名（`relay-console-g<N>`），确保下次打开强制使用全新干净目录 / 独立 DataStore UUID；
/// - 窗口正开着时清浏览数据并销毁旧窗口；
/// - macOS 14+ 经 `remove_data_store` 删除旧代 `WKWebsiteDataStore`；
/// - 尽力清扫历史目录与前代目录，并延时复扫以回收 Windows WebView2 延迟释放的文件锁。
pub fn clear_data(app: &AppHandle, _title: Option<&str>) -> Result<(), String> {
    let _one_at_a_time = WINDOW_OPS.lock().unwrap_or_else(PoisonError::into_inner);
    let base_dir = console_base_dir(app)?;
    let prev_generation = read_generation(&base_dir);
    let next_generation = bump_generation(&base_dir)?;
    if let Some(window) = app.get_webview_window(CONSOLE_LABEL) {
        let _ = window.clear_all_browsing_data();
        let _ = window.destroy();
        drop(window);
        if !wait_for_window_destroyed(app) {
            log::warn!("[relay_console] 清除控制台数据时等待旧窗口销毁超时");
        }
    }
    *APPLIED_PROXY.lock().unwrap_or_else(PoisonError::into_inner) = None;
    #[cfg(target_os = "macos")]
    if macos_supports_data_store_identifier() {
        let prev_store_id = console_data_store_identifier(&base_dir, prev_generation);
        let app_for_rm = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(err) = app_for_rm.remove_data_store(prev_store_id).await {
                log::debug!(
                    "[relay_console] first remove_data_store attempt failed ({err}); retrying after delay"
                );
                tokio::time::sleep(Duration::from_millis(800)).await;
                if let Err(retry_err) = app_for_rm.remove_data_store(prev_store_id).await {
                    log::debug!("[relay_console] delayed remove_data_store failed: {retry_err}");
                }
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = prev_generation;
    sweep_old_data_dirs(&base_dir, next_generation);
    schedule_delayed_sweep(base_dir);
    Ok(())
}

/// 建控制台窗口并收回屏幕以内，先不显示：要不要显示由调用方定（见 [`reveal`]）。
///
/// 第一次的大小按主屏幕估、最小大小按最小那块屏幕估（[`first_sizes`]）：没有记下的大小可恢复
/// 时（第一次打开），窗口不会比主屏幕大。Linux 上之后不再调整，靠的就是这一步。
fn build(
    app: &AppHandle,
    url: Url,
    title: Option<&str>,
    base_dir: &Path,
    generation: u64,
    proxy_url: Option<Url>,
) -> Result<WebviewWindow, String> {
    let title = title
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(DEFAULT_TITLE);
    let navigation_app = app.clone();
    let popup_app = app.clone();
    let (size, minimum) = first_sizes(primary_inner_area(app), smallest_inner_area(app));
    let bg_color = console_background_color_for_theme(resolve_console_theme(app));
    let mut builder = WebviewWindowBuilder::new(app, CONSOLE_LABEL, WebviewUrl::External(url))
        .title(title)
        .inner_size(size.0, size.1)
        .min_inner_size(minimum.0, minimum.1)
        .background_color(bg_color)
        .center()
        .visible(false)
        .initialization_script_for_all_frames(PAGE_FIXES_SCRIPT);
    #[cfg(target_os = "macos")]
    {
        if macos_supports_data_store_identifier() {
            builder =
                builder.data_store_identifier(console_data_store_identifier(base_dir, generation));
        } else {
            builder = builder.incognito(true);
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.data_directory(dir_for_generation(base_dir, generation));
    }
    let recorded_proxy = proxy_url.as_ref().map(|u| u.as_str().to_string());
    if let Some(proxy) = proxy_url {
        builder = builder.proxy_url(proxy);
    }
    let window = builder
        .on_navigation(move |url| handle_navigation(&navigation_app, url))
        .on_new_window(move |url, _features| {
            handle_new_window(&popup_app, url);
            NewWindowResponse::Deny
        })
        .build()
        .map_err(|e| {
            format!(
                "创建控制台窗口失败: {}",
                crate::error_for_log(&e.to_string())
            )
        })?;
    *APPLIED_PROXY.lock().unwrap_or_else(PoisonError::into_inner) = Some(recorded_proxy);
    // 走到这里时 window-state 插件已经把上次的大小和位置恢复完了：Tauri 在建窗口时把插件的
    // 回调排进界面线程的队列（manager/window.rs 的 attach_window），下面读窗口大小的调用
    // 排在它后面（这个函数跑在后台线程上；在界面线程上的话回调是当场执行的，同样在前）。
    fit_before_show(&window);
    Ok(window)
}

fn reveal(window: &WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

fn current_page_is_console(app: &AppHandle) -> bool {
    app.get_webview_window(CONSOLE_LABEL)
        .and_then(|w| w.url().ok())
        .is_some_and(|u| policy::is_console_origin(&u))
}

/// 页面要跳转：返回 `true` 让它在窗口里打开，`false` 拦下（交给别处或不打开）。
fn handle_navigation(app: &AppHandle, url: &Url) -> bool {
    let action = policy::classify(url);
    if action == NavigationAction::Stay {
        return true;
    }
    dispatch_elsewhere(app, url, action);
    false
}

/// 页面要开新窗口（`target="_blank"`、`window.open`）：不开新的 WebView。别的网站和控制台
/// 的文档类页面交给系统，控制台其余的页面在控制台窗口里打开（见
/// [`policy::classify_new_window`]）。
fn handle_new_window(app: &AppHandle, url: Url) {
    match policy::classify_new_window(&url) {
        NavigationAction::Stay => {
            if let Some(window) = app.get_webview_window(CONSOLE_LABEL) {
                if let Err(e) = window.navigate(url) {
                    log::warn!("[relay_console] 在控制台窗口里打开新页面失败: {e}");
                }
            }
        }
        action => dispatch_elsewhere(app, &url, action),
    }
}

/// 不在控制台窗口里打开的地址：深链接交给导入流程，别的网站交给系统浏览器，其余不打开。
/// 回调要尽快返回（Windows 上导航回调在界面线程上），实际的处理放到后台任务里。
fn dispatch_elsewhere(app: &AppHandle, url: &Url, action: NavigationAction) {
    let target = url.to_string();
    match action {
        NavigationAction::Stay => {}
        NavigationAction::Import => {
            if !current_page_is_console(app) {
                log::warn!(
                    "[relay_console] 拦截非控制台源站发起的导入深链接: {}",
                    crate::url_for_log(&target)
                );
                return;
            }
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || import_deeplink(&app, &target));
        }
        NavigationAction::External => {
            if policy::is_client_scheme(url) && !current_page_is_console(app) {
                log::warn!(
                    "[relay_console] 拦截非控制台源站发起的客户端协议跳转: {}",
                    crate::url_for_log(&target)
                );
                return;
            }
            let admitted = EXTERNAL_OPENS
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .admit(&target, Instant::now());
            if !admitted {
                log::debug!(
                    "[relay_console] 刚交给系统打开过，不重复打开: {}",
                    crate::url_for_log(&target)
                );
                return;
            }
            if let Some(log_file) = open_log_for_this_run() {
                record_instead_of_opening(&log_file, &target);
                return;
            }
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let target_for_open = target.clone();
                let app_for_open = app.clone();
                let opened = tauri::async_runtime::spawn_blocking(move || {
                    crate::host_open::open_external_app_url(&app_for_open, &target_for_open)
                })
                .await;
                match opened {
                    Ok(Ok(())) => {}
                    Ok(Err(e)) => {
                        log::warn!(
                            "[relay_console] 用浏览器打开 {} 失败: {}",
                            crate::url_for_log(&target),
                            crate::relay_account::redact_open_error_for_log(&e, None)
                        );
                    }
                    Err(e) => {
                        log::warn!(
                            "[relay_console] 用浏览器打开 {} 任务失败: {e}",
                            crate::url_for_log(&target)
                        );
                    }
                }
            });
        }
        NavigationAction::Block => {
            log::warn!(
                "[relay_console] 拦下了控制台里的跳转: {}",
                crate::url_for_log(&target)
            );
        }
    }
}

/// 控制台里点了「导入」：和从系统收到的深链接走同一条路（主窗口确认后导入）。轻量模式下
/// 主窗口已经销毁，先重建。
fn import_deeplink(app: &AppHandle, url: &str) {
    if crate::lightweight::is_lightweight_mode() {
        if let Err(e) = crate::lightweight::exit_lightweight_mode(app) {
            log::error!("[relay_console] 退出轻量模式重建主窗口失败: {e}");
        }
    }
    if !crate::handle_deeplink_url(app, url, true, "relay-console") {
        log::warn!(
            "[relay_console] 不是本应用能处理的链接: {}",
            crate::url_for_log(url)
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_same_address_is_handed_to_the_system_once() {
        let mut opens = ExternalOpens::new();
        let start = Instant::now();
        let pay = "https://pay.example.com/cashier?order=1";
        // 付款页：先 window.open，没开成再 location.href，前后只差几毫秒
        assert!(opens.admit(pay, start));
        assert!(!opens.admit(pay, start + Duration::from_millis(5)));
        assert!(!opens.admit(pay, start + Duration::from_millis(1900)));
        // 过了这段时间，用户再点一次是新的请求
        assert!(opens.admit(pay, start + Duration::from_millis(2100)));
    }

    #[test]
    fn a_different_address_is_not_a_repeat() {
        let mut opens = ExternalOpens::new();
        let start = Instant::now();
        assert!(opens.admit("https://shop.example.com/", start));
        assert!(opens.admit(
            "https://shop.example.com/?order=2",
            start + Duration::from_millis(5)
        ));
        // 只和上一个比：中间隔了别的地址，回头再开前一个算新的请求
        assert!(opens.admit(
            "https://shop.example.com/",
            start + Duration::from_millis(10)
        ));
    }

    #[test]
    fn a_clock_that_goes_backwards_does_not_panic() {
        let mut opens = ExternalOpens::new();
        let later = Instant::now() + Duration::from_secs(5);
        assert!(opens.admit("https://a.example.com/", later));
        assert!(!opens.admit("https://a.example.com/", later - Duration::from_secs(1)));
    }

    #[test]
    fn the_minimum_size_follows_a_small_screen() {
        // 放得下：默认的最小大小
        assert_eq!(
            minimum_within(Some((1900.0, 1000.0))),
            (MIN_WIDTH, MIN_HEIGHT)
        );
        assert_eq!(minimum_within(None), (MIN_WIDTH, MIN_HEIGHT));
        // 1366×768 开 125%，任务栏 60 物理像素：按实际边框（约 18×46 物理像素）算，内容区最多
        // 约 1078×530，比默认的最小高度矮
        assert_eq!(minimum_within(Some((1078.4, 529.6))), (MIN_WIDTH, 529.6));
        // 同一块屏幕开 175%（任务栏 84 物理像素）：约 765×351，宽和高都放不下
        assert_eq!(minimum_within(Some((764.6, 350.9))), (764.6, 350.9));
        // 读到不正常的屏幕大小时不动（宽、高哪一个不正常都算）
        for available in [
            (0.0, 0.0),
            (-5.0, 300.0),
            (f64::NAN, 500.0),
            (1000.0, 0.0),
            (1000.0, f64::NAN),
        ] {
            assert_eq!(
                minimum_within(Some(available)),
                (MIN_WIDTH, MIN_HEIGHT),
                "{available:?}"
            );
        }
    }

    /// 两个浮点大小在误差范围内相等（换成逻辑像素时有除法）。
    fn about(actual: Option<(f64, f64)>, expected: (f64, f64)) -> bool {
        actual.is_some_and(|(width, height)| {
            (width - expected.0).abs() < 1e-9 && (height - expected.1).abs() < 1e-9
        })
    }

    #[test]
    fn the_estimate_before_the_window_exists_covers_the_smallest_screen() {
        // 大的主屏（2560×1440、100%，任务栏 40）加笔记本屏（1366×768 开 125%，任务栏 48 逻辑
        // 像素，也就是 60 物理像素）：以小的为准
        let big = inner_area_estimate(2560, 1400, 1.0).unwrap();
        let laptop = inner_area_estimate(1366, 708, 1.25).unwrap();
        assert!(about(Some(big), (2544.0, 1360.0)));
        assert!(about(Some(laptop), (1076.8, 526.4)));
        assert_eq!(smallest([big, laptop]), Some(laptop));
        assert_eq!(
            minimum_within(smallest([big, laptop])),
            (MIN_WIDTH, laptop.1)
        );
        // 一块又宽又矮、一块又窄又高：宽和高分别取小的
        assert_eq!(
            smallest([(3000.0, 500.0), (700.0, 1400.0)]),
            Some((700.0, 500.0))
        );
        // 只有一块屏幕：就是它；一块都读不到：不估（用默认的最小大小）
        assert_eq!(smallest([(1900.0, 1000.0)]), Some((1900.0, 1000.0)));
        assert_eq!(smallest([]), None);
        assert_eq!(minimum_within(smallest([])), (MIN_WIDTH, MIN_HEIGHT));
    }

    #[test]
    fn a_screen_with_a_broken_reading_does_not_spoil_the_estimate() {
        // 拔显示器的那一刻，正在消失的那块屏幕读出 0×0；减去边框是负数：不算它
        assert_eq!(inner_area_estimate(0, 0, 1.0), None);
        assert_eq!(inner_area_estimate(10, 1000, 1.0), None);
        assert_eq!(inner_area_estimate(1920, 1080, 0.0), None);
        assert_eq!(inner_area_estimate(1920, 1080, f64::NAN), None);
        // 混在别的屏幕里也不算，别的屏幕照常
        assert_eq!(
            smallest([(1076.8, 526.4), (-16.0, -40.0)]),
            Some((1076.8, 526.4))
        );
        assert_eq!(
            smallest([(f64::NAN, 500.0), (900.0, 600.0)]),
            Some((900.0, 600.0))
        );
        assert_eq!(smallest([(-16.0, -40.0)]), None);
        // 0 也不算（窗口所在的屏幕读出 0×0 时，按实际边框算出来正好是 0）；高度不正常也一样
        assert_eq!(smallest([(0.0, 0.0), (900.0, 600.0)]), Some((900.0, 600.0)));
        assert_eq!(smallest([(900.0, 0.0)]), None);
        assert_eq!(inner_area_estimate(1920, 30, 1.0), None);
    }

    #[test]
    fn the_minimum_is_the_smaller_of_this_screen_and_every_screen() {
        // 窗口在大屏上、另接一块笔记本屏：按笔记本屏，拖过去也缩得下
        assert_eq!(
            minimum_for(Some((1267.0, 716.5)), Some((1076.8, 526.4))),
            (MIN_WIDTH, 526.4)
        );
        // 窗口所在的屏幕比估值小（实际边框比估的大）：按这块屏幕
        assert_eq!(
            minimum_for(Some((1000.0, 500.0)), Some((1264.0, 712.0))),
            (MIN_WIDTH, 500.0)
        );
        // 窗口所在的屏幕读出 0×0：只看估值，不退回默认的最小大小
        assert_eq!(
            minimum_for(Some((0.0, 0.0)), Some((1076.8, 526.4))),
            (MIN_WIDTH, 526.4)
        );
        // 只读到一边，或者都读不到
        assert_eq!(minimum_for(None, Some((1076.8, 526.4))), (MIN_WIDTH, 526.4));
        assert_eq!(
            minimum_for(Some((1267.0, 716.5)), None),
            (MIN_WIDTH, MIN_HEIGHT)
        );
        assert_eq!(minimum_for(None, None), (MIN_WIDTH, MIN_HEIGHT));
    }

    #[test]
    fn the_first_window_is_sized_for_the_primary_screen() {
        // 大主屏加小笔记本屏：第一次打开居中在大主屏上，用默认大小；最小大小照顾笔记本屏
        assert_eq!(
            first_sizes(Some((2544.0, 1360.0)), Some((1076.8, 526.4))),
            ((DEFAULT_WIDTH, DEFAULT_HEIGHT), (MIN_WIDTH, 526.4))
        );
        // 只有一块屏幕（这台开发机）：高度缩到放得下
        assert_eq!(
            first_sizes(Some((1264.0, 712.0)), Some((1264.0, 712.0))),
            ((DEFAULT_WIDTH, 712.0), (MIN_WIDTH, MIN_HEIGHT))
        );
        // 读不到主屏幕、或者主屏幕读数不正常：按最小那块
        assert_eq!(
            first_sizes(None, Some((1076.8, 526.4))),
            ((1076.8, 526.4), (MIN_WIDTH, 526.4))
        );
        assert_eq!(
            first_sizes(Some((0.0, 0.0)), Some((1264.0, 712.0))),
            ((DEFAULT_WIDTH, 712.0), (MIN_WIDTH, MIN_HEIGHT))
        );
        // 什么都读不到：默认值
        assert_eq!(
            first_sizes(None, None),
            ((DEFAULT_WIDTH, DEFAULT_HEIGHT), (MIN_WIDTH, MIN_HEIGHT))
        );
        // 第一次的大小不比最小大小小（读数前后不一致时）
        assert_eq!(
            first_sizes(Some((700.0, 400.0)), Some((900.0, 600.0))),
            ((MIN_WIDTH, MIN_HEIGHT), (MIN_WIDTH, MIN_HEIGHT))
        );
    }

    #[test]
    fn the_first_size_fits_the_screen() {
        // 2560×1600 开 200%、任务栏 96 物理像素（这台开发机）：内容区最多约 1264×712，默认的
        // 820 高放不下
        let screen = inner_area_estimate(2560, 1504, 2.0);
        assert_eq!(screen, Some((1264.0, 712.0)));
        assert_eq!(first_size_within(screen), (DEFAULT_WIDTH, 712.0));
        assert_eq!(minimum_within(screen), (MIN_WIDTH, MIN_HEIGHT));
        // 放得下、读不到屏幕：都是默认大小
        assert_eq!(
            first_size_within(Some((1900.0, 1000.0))),
            (DEFAULT_WIDTH, DEFAULT_HEIGHT)
        );
        assert_eq!(first_size_within(None), (DEFAULT_WIDTH, DEFAULT_HEIGHT));
        // 很小的屏幕：第一次的大小和最小大小一起缩到放得下
        let tiny = Some((800.0, 450.0));
        assert_eq!(first_size_within(tiny), (800.0, 450.0));
        assert_eq!(minimum_within(tiny), (800.0, 450.0));
    }

    #[test]
    fn screen_sizes_are_converted_to_logical_pixels() {
        assert_eq!(logical_size(1920, 1080, 1.25), Some((1536.0, 864.0)));
        assert_eq!(logical_size(1366, 728, 1.0), Some((1366.0, 728.0)));
        // 缩放比例读不出来或不正常：不算
        assert_eq!(logical_size(1920, 1080, 0.0), None);
        assert_eq!(logical_size(1920, 1080, f64::NAN), None);
        assert_eq!(logical_size(1920, 1080, f64::INFINITY), None);
    }

    #[test]
    fn opens_are_only_recorded_inside_a_test_home() {
        let home = if cfg!(windows) {
            Path::new(r"C:\Temp\smoke-home")
        } else {
            Path::new("/tmp/smoke-home")
        };
        let inside = home.join("opens.log");
        let request = Some(inside.as_os_str());

        // 正式使用（没有隔离的主目录）：永远照常打开
        assert_eq!(test_open_log(None, request), None);
        // 隔离的主目录里、没要求记录：照常打开
        assert_eq!(test_open_log(Some(home), None), None);
        // 两个条件都满足才只记录
        assert_eq!(test_open_log(Some(home), request), Some(inside.clone()));

        // 主目录外面的文件、相对路径、绕出去的路径、主目录本身：都不认
        let outside = home.parent().unwrap().join("elsewhere.log");
        let escaping = home.join("..").join("elsewhere.log");
        for rejected in [
            outside.as_os_str(),
            OsStr::new("opens.log"),
            escaping.as_os_str(),
            home.as_os_str(),
        ] {
            assert_eq!(
                test_open_log(Some(home), Some(rejected)),
                None,
                "{rejected:?}"
            );
        }
    }

    #[test]
    fn the_page_script_is_self_contained() {
        // 脚本原样注入远程网页：不能依赖应用里的任何东西，也不该去碰 Tauri 的接口
        assert!(PAGE_FIXES_SCRIPT.trim_start().starts_with("//"));
        assert!(PAGE_FIXES_SCRIPT.contains("document.addEventListener('click'"));
        assert!(PAGE_FIXES_SCRIPT.contains("window.open("));
        assert!(PAGE_FIXES_SCRIPT.contains("window.confirm = "));
        assert!(PAGE_FIXES_SCRIPT.contains("window.alert = "));
        assert!(!PAGE_FIXES_SCRIPT.contains("__TAURI"));
        assert!(!PAGE_FIXES_SCRIPT.contains("invoke("));
    }

    #[test]
    fn generational_console_dirs_isolate_and_sweep_old_generations() {
        let root = tempfile::tempdir().unwrap();
        let base = root.path();
        assert_eq!(read_generation(base), 1);

        let g1 = dir_for_generation(base, 1);
        let legacy = base.join(DATA_DIR_NAME);
        std::fs::create_dir_all(&g1).unwrap();
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::write(g1.join("cookies.sqlite"), b"old").unwrap();

        let next = bump_generation(base).unwrap();
        assert_eq!(next, 2);
        assert_eq!(read_generation(base), 2);
        sweep_old_data_dirs(base, next);

        assert!(!g1.exists());
        assert!(!legacy.exists());
        assert_eq!(
            dir_for_generation(base, next),
            base.join("relay-console-g2")
        );
    }

    #[test]
    fn webview_proxy_normalization_filters_schemes_and_maps_socks5h() {
        assert_eq!(normalize_webview_proxy_url(""), None);
        assert_eq!(
            normalize_webview_proxy_url("http://127.0.0.1:7890")
                .unwrap()
                .as_str(),
            "http://127.0.0.1:7890/"
        );
        assert_eq!(
            normalize_webview_proxy_url("socks5h://127.0.0.1:1080")
                .unwrap()
                .as_str(),
            "socks5://127.0.0.1:1080"
        );
        assert_eq!(
            normalize_webview_proxy_url("SOCKS5H://user:pass@127.0.0.1:1080")
                .unwrap()
                .scheme(),
            "socks5"
        );
        assert_eq!(normalize_webview_proxy_url("socks4://127.0.0.1:1080"), None);
        assert_eq!(normalize_webview_proxy_url("not a proxy"), None);
    }

    #[test]
    fn macos_data_store_identifier_is_deterministic_rfc4122_and_isolated() {
        let base_a = Path::new("/Users/alice/.luchikey-switch/webview-console");
        let base_b = Path::new("/Users/bob/.luchikey-switch/webview-console");
        let g1_a = console_data_store_identifier(base_a, 1);
        let g1_a_again = console_data_store_identifier(base_a, 1);
        let g2_a = console_data_store_identifier(base_a, 2);
        let g1_b = console_data_store_identifier(base_b, 1);

        assert_eq!(g1_a, g1_a_again);
        assert_ne!(
            g1_a, g2_a,
            "generation bump must produce a fresh store UUID"
        );
        assert_ne!(
            g1_a, g1_b,
            "distinct config dirs must produce distinct store UUIDs"
        );
        // RFC 4122 version 5 + variant 10xx
        assert_eq!(g1_a[6] & 0xf0, 0x50);
        assert_eq!(g1_a[8] & 0xc0, 0x80);

        assert_eq!(parse_macos_major_version("14.5\0"), Some(14));
        assert_eq!(parse_macos_major_version("15.2.1"), Some(15));
        assert_eq!(parse_macos_major_version("13.6.9"), Some(13));
        assert_eq!(parse_macos_major_version(""), None);
    }

    #[test]
    fn fast_focus_reuse_predicate_requires_open_window_same_proxy_same_origin_and_empty_path() {
        let com_page = Url::parse("https://sub2api.luchikey.com/recharge").unwrap();
        let com_origin = Url::parse("https://sub2api.luchikey.com").unwrap();
        let cn_origin = Url::parse("https://sub2api.luchikey.cn").unwrap();
        let blank = Url::parse("about:blank").unwrap();
        let no_proxy: Option<String> = None;
        let http_proxy: Option<String> = Some("http://127.0.0.1:7890/".to_string());

        // Happy path: open window, no new path, same proxy, same console origin -> 0ms focus!
        assert!(should_reuse_existing_console_window(
            true,
            false,
            Some(&no_proxy),
            &no_proxy,
            Some(&com_page),
            Some(&com_origin),
        ));
        assert!(should_reuse_existing_console_window(
            true,
            false,
            Some(&http_proxy),
            &http_proxy,
            Some(&com_page),
            None,
        ));

        // Reject when window missing
        assert!(!should_reuse_existing_console_window(
            false,
            false,
            Some(&no_proxy),
            &no_proxy,
            Some(&com_page),
            Some(&com_origin),
        ));
        // Reject when explicit new path requested (e.g. /keys)
        assert!(!should_reuse_existing_console_window(
            true,
            true,
            Some(&no_proxy),
            &no_proxy,
            Some(&com_page),
            Some(&com_origin),
        ));
        // Reject when proxy changed or unrecorded (None)
        assert!(!should_reuse_existing_console_window(
            true,
            false,
            Some(&no_proxy),
            &http_proxy,
            Some(&com_page),
            Some(&com_origin),
        ));
        assert!(!should_reuse_existing_console_window(
            true,
            false,
            None,
            &no_proxy,
            Some(&com_page),
            Some(&com_origin),
        ));
        // Reject when mirror origin changed (.com -> .cn)
        assert!(!should_reuse_existing_console_window(
            true,
            false,
            Some(&no_proxy),
            &no_proxy,
            Some(&com_page),
            Some(&cn_origin),
        ));
        // Reject when current page is not a console origin (e.g. about:blank) or unreadable
        assert!(!should_reuse_existing_console_window(
            true,
            false,
            Some(&no_proxy),
            &no_proxy,
            Some(&blank),
            Some(&com_origin),
        ));
        assert!(!should_reuse_existing_console_window(
            true,
            false,
            Some(&no_proxy),
            &no_proxy,
            None,
            Some(&com_origin),
        ));
    }

    #[test]
    fn console_background_color_matches_dark_and_light_theme() {
        assert_eq!(
            console_background_color_for_theme(Some(tauri::Theme::Dark)),
            CONSOLE_BG_DARK
        );
        assert_eq!(
            console_background_color_for_theme(Some(tauri::Theme::Light)),
            CONSOLE_BG_LIGHT
        );
        assert_eq!(console_background_color_for_theme(None), CONSOLE_BG_LIGHT);
    }
}
