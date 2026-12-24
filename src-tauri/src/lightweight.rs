use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::Manager;

static LIGHTWEIGHT_MODE: AtomicBool = AtomicBool::new(false);
static LIGHTWEIGHT_OP_LOCK: Mutex<()> = Mutex::new(());

/// 进入轻量模式：销毁主窗口并回收缓存与数据库冷页。
///
/// 内部包含最长 500ms 的窗口销毁等待、设置落盘与 `PRAGMA shrink_memory`，
/// 调用方必须从后台阻塞线程（如 `spawn_blocking`）调用，不得在 UI 主线程或 Tokio 异步工作线程同步调用。
pub fn enter_lightweight_mode(app: &tauri::AppHandle) -> Result<(), String> {
    let _op_guard = crate::sync_utils::lock_file_operation(&LIGHTWEIGHT_OP_LOCK);
    #[cfg(target_os = "windows")]
    {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.set_skip_taskbar(true);
        }
    }

    if let Some(window) = app.get_webview_window("main") {
        crate::save_window_state_before_exit(app);
        window
            .destroy()
            .map_err(|e| format!("销毁主窗口失败: {e}"))?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(500);
        while app.get_webview_window("main").is_some() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
    }
    // else: already in lightweight mode or window not found, just set the flag

    #[cfg(target_os = "macos")]
    {
        crate::tray::apply_tray_policy(app, false);
    }

    LIGHTWEIGHT_MODE.store(true, Ordering::Release);
    crate::session_manager::cache::global().set_enabled(false);
    crate::session_manager::search::release_idle_connection();
    crate::session_manager::providers::agy::clear_trajectory_cache();
    crate::services::session_usage_codex::clear_codex_replay_caches();
    persist_lightweight_mode(true);
    // 托盘面板也是一个 WebView：收着的当场释放，开着的（在面板里点的轻量模式）收起时释放。
    crate::tray_panel::release_if_lightweight(app);
    crate::tray::refresh_tray_menu(app);
    if let Some(state) = app.try_state::<crate::store::AppState>() {
        state.db.shrink_memory();
    }
    log::info!("进入轻量模式");
    Ok(())
}

pub fn exit_lightweight_mode(app: &tauri::AppHandle) -> Result<(), String> {
    use tauri::WebviewWindowBuilder;
    let _op_guard = crate::sync_utils::lock_file_operation(&LIGHTWEIGHT_OP_LOCK);

    if let Some(window) = app.get_webview_window("main") {
        crate::tray::reveal_main_window(&window, "lightweight-exit");
    } else {
        let window_config = app
            .config()
            .app
            .windows
            .iter()
            .find(|w| w.label == "main")
            .ok_or("主窗口配置未找到")?;

        let builder = WebviewWindowBuilder::from_config(app, window_config)
            .map_err(|e| format!("加载主窗口配置失败: {e}"))?;
        // Create the main window as a regular app. An accessory window created
        // over another app's fullscreen Space can be stranded there on activation.
        #[cfg(target_os = "macos")]
        crate::tray::apply_tray_policy(app, true);
        let window = builder.build().map_err(|e| {
            #[cfg(target_os = "macos")]
            crate::tray::apply_tray_policy(app, false);
            format!("创建主窗口失败: {e}")
        })?;
        #[cfg(target_os = "linux")]
        {
            let _ =
                window.set_decorations(!crate::settings::get_settings().use_app_window_controls);
        }
        #[cfg(target_os = "windows")]
        {
            let _ = window.set_decorations(false);
            let _ = window.set_shadow(true);
        }
        // 重建会重新注册平台的窗口状态恢复钩子。
        crate::tray::reveal_main_window(&window, "lightweight-recreated");
    }

    LIGHTWEIGHT_MODE.store(false, Ordering::Release);
    crate::session_manager::cache::global().set_enabled(true);
    persist_lightweight_mode(false);
    crate::tray::refresh_tray_menu(app);
    log::info!("退出轻量模式");
    Ok(())
}

/// 记进 settings.json，下次启动按它恢复；写失败只记日志，不影响这次切换。
fn persist_lightweight_mode(enabled: bool) {
    if let Err(e) = crate::settings::set_lightweight_mode(enabled) {
        log::warn!("保存轻量模式状态失败: {e}");
    }
}

pub fn is_lightweight_mode() -> bool {
    LIGHTWEIGHT_MODE.load(Ordering::Acquire)
}
