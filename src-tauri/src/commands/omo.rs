use super::{run_blocking_app_task, run_db_task};
use crate::app_config::AppType;
use crate::error::AppError;
use tauri::State;

use crate::services::omo::{OmoLocalFileData, SLIM, STANDARD};
use crate::services::OmoService;
use crate::store::AppState;

#[tauri::command]
pub async fn read_omo_local_file() -> Result<OmoLocalFileData, AppError> {
    run_blocking_app_task(|| OmoService::read_local_file(&STANDARD)).await
}

#[tauri::command]
pub async fn get_current_omo_provider_id(state: State<'_, AppState>) -> Result<String, String> {
    let provider = run_db_task(&state, |state| {
        state.db.get_current_omo_provider(&AppType::OpenCode, "omo")
    })
    .await?;
    Ok(provider.map(|p| p.id).unwrap_or_default())
}

#[tauri::command]
pub async fn disable_current_omo(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    run_db_task(&state, |state| {
        OmoService::disable_current(state, &STANDARD)
    })
    .await?;
    crate::tray::refresh_tray_menu(&app);
    Ok(())
}

// ── OMO Slim commands ───────────────────────────────────────

#[tauri::command]
pub async fn read_omo_slim_local_file() -> Result<OmoLocalFileData, AppError> {
    run_blocking_app_task(|| OmoService::read_local_file(&SLIM)).await
}

#[tauri::command]
pub async fn get_current_omo_slim_provider_id(
    state: State<'_, AppState>,
) -> Result<String, String> {
    let provider = run_db_task(&state, |state| {
        state
            .db
            .get_current_omo_provider(&AppType::OpenCode, "omo-slim")
    })
    .await?;
    Ok(provider.map(|p| p.id).unwrap_or_default())
}

#[tauri::command]
pub async fn disable_current_omo_slim(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    run_db_task(&state, |state| OmoService::disable_current(state, &SLIM)).await?;
    crate::tray::refresh_tray_menu(&app);
    Ok(())
}
