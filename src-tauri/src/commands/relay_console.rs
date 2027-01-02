//! LuchiKey 版：中转站控制台窗口的命令（窗口本身见 `crate::relay_console`）。
//!
//! 两个命令都是 async 的：在后台线程上建窗口，Windows 上不会卡住界面线程。

use tauri::{AppHandle, State};

use crate::commands::RelayAccountState;

/// 打开中转站控制台窗口（已经开着就切过去）。`path` 是站内路径，如 `/keys`；`title` 是
/// 当前语言的窗口标题。
///
/// 安全护栏：始终先执行 `run_pending_console_clear` 完成切号隔离清理。在确认无待清切号、
/// 无新 `path`、代理与源站均未变更且窗口已打开时，直接 0ms `reveal` 聚焦而不发换票请求或
/// 触发重载（避免冲毁表单/充值页）；其余场景通过 `StudioTarget::Console` 3–4s 短超时换票
/// 免密进入，超时或不支持时静默降级直开健康镜像。
#[tauri::command]
pub async fn open_relay_console(
    app: AppHandle,
    relay_state: State<'_, RelayAccountState>,
    path: Option<String>,
    title: Option<String>,
) -> Result<(), String> {
    let expected_origin = match relay_state.0.as_ref() {
        Ok(account) => {
            let app_for_clear = app.clone();
            if let Err(e) = account
                .run_pending_console_clear(|| async move {
                    tauri::async_runtime::spawn_blocking(move || {
                        crate::relay_console::clear_data(&app_for_clear, None)
                    })
                    .await
                    .map_err(|err| format!("清理控制台数据任务失败: {err}"))?
                })
                .await
            {
                log::warn!("[relay_console] 切号后自动清理控制台数据失败，已阻止打开窗口: {e}");
                return Err(format!(
                    "切号后清理控制台数据失败，为防止会话串号已取消打开，请关闭占用后重试: {e}"
                ));
            }
            Some(account.effective_origin().to_string())
        }
        Err(_) => None,
    };

    let has_new_path = path
        .as_deref()
        .is_some_and(|value| !value.trim().is_empty());
    if !has_new_path {
        let app_for_focus = app.clone();
        let title_for_focus = title.clone();
        let origin_for_focus = expected_origin.clone();
        let focused = tauri::async_runtime::spawn_blocking(move || {
            crate::relay_console::try_focus_existing(
                &app_for_focus,
                origin_for_focus.as_deref(),
                None,
                title_for_focus.as_deref(),
            )
        })
        .await
        .map_err(|e| format!("聚焦控制台任务失败: {e}"))?;
        if focused {
            return Ok(());
        }
    }

    let sso_url = match relay_state.0.as_ref() {
        Ok(account) => {
            let url = account.console_handoff_url(path.as_deref()).await;
            if url.is_none() {
                // 冷启动未登录、换票超时或 SSO 不可用时，先探测最优镜像域再打开控制台，避免卡在死默认域。
                account.ensure_preferred_origin().await;
            }
            url
        }
        Err(_) => None,
    };
    tauri::async_runtime::spawn_blocking(move || match sso_url {
        Some(target) => crate::relay_console::open_with_url(&app, target, true, title.as_deref()),
        None => crate::relay_console::open(&app, path.as_deref(), title.as_deref()),
    })
    .await
    .map_err(|e| format!("打开控制台任务失败: {e}"))?
}

/// 清除控制台窗口的登录状态和缓存（应用里退出登录、换账号时用），不把窗口弹出来。
#[tauri::command]
pub async fn clear_relay_console_data(
    app: AppHandle,
    relay_state: State<'_, RelayAccountState>,
    title: Option<String>,
) -> Result<(), String> {
    let clear_target = relay_state
        .0
        .as_ref()
        .ok()
        .map(|account| account.current_console_clear_target());
    tauri::async_runtime::spawn_blocking(move || {
        crate::relay_console::clear_data(&app, title.as_deref())
    })
    .await
    .map_err(|e| format!("清除控制台数据任务失败: {e}"))??;
    if let (Ok(account), Some(target)) = (relay_state.0.as_ref(), clear_target) {
        account.complete_console_clear(target);
    }
    Ok(())
}
