//! LuchiKey 版：中转站控制台窗口的命令（窗口本身见 `crate::relay_console`）。
//!
//! 两个命令都是 async 的：在后台线程上建窗口，Windows 上不会卡住界面线程。

use tauri::AppHandle;

/// 打开中转站控制台窗口（已经开着就切过去）。`path` 是站内路径，如 `/keys`；`title` 是
/// 当前语言的窗口标题。
#[tauri::command]
pub async fn open_relay_console(
    app: AppHandle,
    path: Option<String>,
    title: Option<String>,
) -> Result<(), String> {
    crate::relay_console::open(&app, path.as_deref(), title.as_deref())
}

/// 清除控制台窗口的登录状态和缓存，然后显示登录页（退出登录、换账号用）。
#[tauri::command]
pub async fn clear_relay_console_data(
    app: AppHandle,
    title: Option<String>,
) -> Result<(), String> {
    crate::relay_console::clear_data(&app, title.as_deref())
}
