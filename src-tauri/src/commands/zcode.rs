//! ZCode provider commands
//!
//! ZCode (zcode.z.ai) uses additive mode — users may already have providers
//! configured in `~/.zcode/v2/provider_config.json`. These commands mirror the OpenCode /
//! Hermes import commands.

use crate::store::AppState;
use tauri::State;

// ============================================================================
// ZCode Provider Commands
// ============================================================================

/// Import providers from ZCode live config to database.
///
/// ZCode uses additive mode — users may already have providers
/// configured in `~/.zcode/v2/provider_config.json`.
#[tauri::command]
pub async fn import_zcode_providers_from_live(state: State<'_, AppState>) -> Result<usize, String> {
    super::run_db_task(&state, |state| {
        crate::services::provider::import_zcode_providers_from_live(state)
    })
    .await
}

/// Get provider ids in the ZCode live config.
#[tauri::command]
pub async fn get_zcode_live_provider_ids() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        crate::zcode_config::get_providers()
            .map(|providers| providers.keys().cloned().collect())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("读取 ZCode 供应商列表任务失败: {e}"))?
}
