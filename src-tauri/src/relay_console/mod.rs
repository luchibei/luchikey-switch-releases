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

pub mod policy;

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
    WebviewWindowBuilder::new(app, CONSOLE_LABEL, WebviewUrl::External(url))
        .title(title)
        .inner_size(DEFAULT_WIDTH, DEFAULT_HEIGHT)
        .min_inner_size(MIN_WIDTH, MIN_HEIGHT)
        .center()
        .visible(visible)
        .data_directory(data_dir)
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

/// 页面要开新窗口（`target="_blank"`、`window.open`）：不开新的 WebView。控制台自己的页面
/// 在控制台窗口里打开，其余交给系统（见 [`policy::classify_new_window`]）。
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
