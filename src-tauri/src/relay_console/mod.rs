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
//! 安全：窗口不在任何 capability 里，插件命令全被 Tauri 拒绝；应用命令由 `ipc_guard` 拒绝。
//! 窗口里留哪些网站、别的链接怎么处理见 [`policy`]。
//!
//! 这个窗口从不开第二个 WebView：页面要开新窗口（`target="_blank"`、`window.open`）时，
//! 别的网站和控制台的文档类页面交给系统浏览器，控制台其余的页面在本窗口里打开。
//!
//! 应用的插件脚本也会注入这个窗口，把链接点击和 `confirm` / `alert` 换成插件命令，而这个
//! 窗口调不了插件命令。`page_fixes.js` 把这两样补回来（原因和做法见脚本开头）。

pub mod policy;

use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use policy::NavigationAction;

/// 控制台窗口的标签。这个窗口显示远程网页，不给任何 capability，应用命令也不许它调用
/// （见 `ipc_guard`）。
pub const CONSOLE_LABEL: &str = "luchikey-console";

/// 控制台窗口 WebView 数据目录的名字（在应用本地数据目录下）。
const DATA_DIR_NAME: &str = "relay-console";

/// 默认窗口标题（前端会传当前语言的标题过来）。
const DEFAULT_TITLE: &str = "LuchiKey";

const DEFAULT_WIDTH: f64 = 1200.0;
const DEFAULT_HEIGHT: f64 = 820.0;
const MIN_WIDTH: f64 = 820.0;
const MIN_HEIGHT: f64 = 560.0;

/// 窗口边框和标题栏大约占的地方（逻辑像素）：内容区最多是屏幕工作区减去它。
const FRAME_WIDTH: f64 = 16.0;
const FRAME_HEIGHT: f64 = 40.0;

/// 注入控制台窗口的脚本：补上插件脚本在这个窗口里弄坏的东西——「在新窗口打开」的链接和
/// `confirm` / `alert`（原因见脚本开头）。
const PAGE_FIXES_SCRIPT: &str = include_str!("page_fixes.js");

/// 同一个地址在这么短的时间里第二次要交给系统打开时，不再打开。
const REPEAT_WINDOW: Duration = Duration::from_secs(2);

/// 冒烟测试用：设了它、并且在隔离的测试主目录里运行时，本该交给系统打开的地址只记到这个
/// 文件里，不真的打开（见 [`test_open_log`]）。
const TEST_OPEN_LOG_ENV: &str = "LUCHIKEY_CONSOLE_OPEN_LOG";

/// 最近一次交给系统打开的地址。
///
/// 控制台的付款页先 `window.open(付款地址)`，窗口没开成（这里从不开新窗口）就退回
/// `location.href = 付款地址`。两次请求都会走到「交给系统打开」，不去重的话浏览器里会开出
/// 两个一样的付款页。
static EXTERNAL_OPENS: Mutex<ExternalOpens> = Mutex::new(ExternalOpens { last: None });

struct ExternalOpens {
    last: Option<(String, Instant)>,
}

impl ExternalOpens {
    /// 这次要不要真的打开。要打开的话记下来，供下一次比较。
    fn admit(&mut self, url: &str, now: Instant) -> bool {
        let repeated = self.last.as_ref().is_some_and(|(last, at)| {
            last == url && now.saturating_duration_since(*at) < REPEAT_WINDOW
        });
        if !repeated {
            self.last = Some((url.to_string(), now));
        }
        !repeated
    }
}

/// 窗口内容区的大小和最小大小（逻辑像素）。
#[derive(Debug, Clone, Copy, PartialEq)]
struct WindowSize {
    inner: (f64, f64),
    min: (f64, f64),
}

/// 按屏幕工作区（去掉任务栏之后的地方，逻辑像素）定窗口大小：放得下就用默认的 1200×820，
/// 放不下就缩到工作区以内，最小大小跟着缩，这样小屏幕、125% / 150% 缩放下窗口不会伸到屏幕
/// 外面。不知道屏幕大小时用默认值。
fn fit_to_work_area(work_area: Option<(f64, f64)>) -> WindowSize {
    let fit = |wanted: f64, available: f64| {
        if available.is_finite() && available > 0.0 {
            wanted.min(available)
        } else {
            wanted
        }
    };
    let (width, height) = match work_area {
        Some((work_width, work_height)) => (
            fit(DEFAULT_WIDTH, work_width - FRAME_WIDTH),
            fit(DEFAULT_HEIGHT, work_height - FRAME_HEIGHT),
        ),
        None => (DEFAULT_WIDTH, DEFAULT_HEIGHT),
    };
    WindowSize {
        inner: (width, height),
        min: (MIN_WIDTH.min(width), MIN_HEIGHT.min(height)),
    }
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

/// 主屏幕的工作区（新窗口居中在主屏幕上）。
fn primary_work_area(app: &AppHandle) -> Option<(f64, f64)> {
    let monitor = app.primary_monitor().ok().flatten()?;
    let size = monitor.work_area().size;
    logical_size(size.width, size.height, monitor.scale_factor())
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

/// 打开控制台窗口；已经开着就切过去。`path` 是站内路径（如 `/keys`），给了就跳到那一页。
pub fn open(app: &AppHandle, path: Option<&str>, title: Option<&str>) -> Result<(), String> {
    let target = policy::console_url(path)?;
    if let Some(window) = app.get_webview_window(CONSOLE_LABEL) {
        if path.is_some_and(|value| !value.trim().is_empty()) {
            window
                .navigate(target)
                .map_err(|e| format!("打开控制台页面失败: {e}"))?;
        }
        reveal(&window);
        return Ok(());
    }
    let window = build(app, target, title, true)?;
    reveal(&window);
    Ok(())
}

/// 清除控制台窗口的登录状态和缓存（应用里退出登录、换账号时用）。只清这个窗口自己的数据
/// 目录，主界面不受影响。不把窗口弹出来：
///
/// - 窗口开着：清掉数据，页面回到登录页（用户正看着的话会看到它退出了）；
/// - 窗口没开：直接删数据目录。WebView2 进程还没退干净、文件删不掉时，建一个不显示的窗口
///   来清（下次打开控制台用的就是它）。
pub fn clear_data(app: &AppHandle, title: Option<&str>) -> Result<(), String> {
    let login = policy::console_url(Some("/login"))?;
    if let Some(window) = app.get_webview_window(CONSOLE_LABEL) {
        return clear_window(&window, login);
    }
    let data_dir = data_dir(app)?;
    match std::fs::remove_dir_all(&data_dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => {
            log::warn!(
                "relay console: data directory is busy ({e}); clearing through a hidden window"
            );
            let window = build(app, login.clone(), title, false)?;
            clear_window(&window, login)
        }
    }
}

fn clear_window(window: &WebviewWindow, login: Url) -> Result<(), String> {
    window
        .clear_all_browsing_data()
        .map_err(|e| format!("清除控制台登录数据失败: {e}"))?;
    window
        .navigate(login)
        .map_err(|e| format!("打开控制台登录页失败: {e}"))
}

fn data_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("找不到应用数据目录: {e}"))?
        .join(DATA_DIR_NAME))
}

fn build(
    app: &AppHandle,
    url: Url,
    title: Option<&str>,
    visible: bool,
) -> Result<WebviewWindow, String> {
    let data_dir = data_dir(app)?;
    let title = title
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(DEFAULT_TITLE);
    let navigation_app = app.clone();
    let popup_app = app.clone();
    let size = fit_to_work_area(primary_work_area(app));
    WebviewWindowBuilder::new(app, CONSOLE_LABEL, WebviewUrl::External(url))
        .title(title)
        .inner_size(size.inner.0, size.inner.1)
        .min_inner_size(size.min.0, size.min.1)
        // 上面按估计的边框大小算过一遍；这里再让 Tauri 按真实的标题栏高度把关
        .prevent_overflow()
        .center()
        .visible(visible)
        .data_directory(data_dir)
        .initialization_script(PAGE_FIXES_SCRIPT)
        .on_navigation(move |url| handle_navigation(&navigation_app, url))
        .on_new_window(move |url, _features| {
            handle_new_window(&popup_app, url);
            NewWindowResponse::Deny
        })
        .build()
        .map_err(|e| format!("创建控制台窗口失败: {e}"))
}

fn reveal(window: &WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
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
            let app = app.clone();
            tauri::async_runtime::spawn(async move { import_deeplink(&app, &target) });
        }
        NavigationAction::External => {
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
                if let Err(e) = crate::host_open::open_url(&app, &target) {
                    log::warn!(
                        "[relay_console] 用浏览器打开 {} 失败: {e}",
                        crate::url_for_log(&target)
                    );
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
        let mut opens = ExternalOpens { last: None };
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
        let mut opens = ExternalOpens { last: None };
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
        let mut opens = ExternalOpens { last: None };
        let later = Instant::now() + Duration::from_secs(5);
        assert!(opens.admit("https://a.example.com/", later));
        assert!(!opens.admit("https://a.example.com/", later - Duration::from_secs(1)));
    }

    #[test]
    fn the_window_uses_the_default_size_when_the_screen_has_room() {
        let size = fit_to_work_area(Some((1920.0, 1040.0)));
        assert_eq!(size.inner, (DEFAULT_WIDTH, DEFAULT_HEIGHT));
        assert_eq!(size.min, (MIN_WIDTH, MIN_HEIGHT));
        assert_eq!(fit_to_work_area(None), size);
    }

    #[test]
    fn the_window_shrinks_to_a_small_work_area() {
        // 1366×768 的笔记本，任务栏 40：工作区 1366×728
        let size = fit_to_work_area(Some((1366.0, 728.0)));
        assert_eq!(size.inner, (DEFAULT_WIDTH, 728.0 - FRAME_HEIGHT));
        assert_eq!(size.min, (MIN_WIDTH, MIN_HEIGHT));

        // 同一台笔记本开 150% 缩放：逻辑工作区约 911×485，比默认的最小大小还小
        let work = logical_size(1366, 728, 1.5).unwrap();
        let size = fit_to_work_area(Some(work));
        assert!(size.inner.0 <= work.0 - FRAME_WIDTH + 1e-9);
        assert!(size.inner.1 <= work.1 - FRAME_HEIGHT + 1e-9);
        assert!(size.inner.0 > 800.0 && size.inner.1 > 400.0);
        // 最小大小不能比窗口本身还大，否则系统会把窗口撑回去
        assert_eq!(size.min, (MIN_WIDTH, size.inner.1));
        assert!(size.min.0 <= size.inner.0);
    }

    #[test]
    fn nonsense_screen_sizes_fall_back_to_the_default() {
        for work in [(0.0, 0.0), (10.0, 10.0), (f64::NAN, f64::INFINITY)] {
            let size = fit_to_work_area(Some(work));
            assert_eq!(size.inner, (DEFAULT_WIDTH, DEFAULT_HEIGHT), "{work:?}");
        }
        assert_eq!(logical_size(1920, 1080, 0.0), None);
        assert_eq!(logical_size(1920, 1080, f64::NAN), None);
        assert_eq!(logical_size(1920, 1080, 1.25), Some((1536.0, 864.0)));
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
}
