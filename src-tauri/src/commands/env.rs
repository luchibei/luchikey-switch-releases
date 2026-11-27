use crate::services::env_checker::{check_env_conflicts as check_conflicts, EnvConflict};
use crate::services::env_manager::{delete_env_vars as delete_vars, BackupInfo};

/// Check environment variable conflicts for a specific app
#[tauri::command]
pub async fn check_env_conflicts(app: String) -> Result<Vec<EnvConflict>, String> {
    tokio::task::spawn_blocking(move || check_conflicts(&app))
        .await
        .map_err(|e| format!("检查环境变量冲突任务失败: {e}"))?
}

/// Delete environment variables with backup
#[tauri::command]
pub async fn delete_env_vars(conflicts: Vec<EnvConflict>) -> Result<BackupInfo, String> {
    tokio::task::spawn_blocking(move || delete_vars(conflicts))
        .await
        .map_err(|e| format!("删除环境变量任务失败: {e}"))?
}
