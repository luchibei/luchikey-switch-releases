use crate::deeplink::{
    format_mcp_import_failures, import_mcp_from_deeplink, import_prompt_from_deeplink,
    import_provider_from_deeplink, import_skill_from_deeplink, DeepLinkImportRequest,
    PendingDeepLinkEntry,
};
use crate::error::AppError;
use crate::store::AppState;
use tauri::State;

/// Read the deep link waiting for the frontend without clearing it (see `PendingDeepLink`)
#[tauri::command]
pub fn peek_pending_deeplink() -> Option<PendingDeepLinkEntry> {
    crate::deeplink::peek_pending_deeplink()
}

/// Clear the pending deep link once the frontend has shown it; ignored if `id` is stale
#[tauri::command]
pub fn ack_pending_deeplink(id: u64) {
    crate::deeplink::ack_pending_deeplink(id);
}

/// Merge inline Base64 configuration into a deep link request (remote URLs are not supported)
/// This is used by the frontend to show the complete configuration in the confirmation dialog
#[tauri::command]
pub fn merge_deeplink_config(
    request: DeepLinkImportRequest,
) -> Result<DeepLinkImportRequest, AppError> {
    log::info!("Merging config for deep link request: {:?}", request.name);
    crate::deeplink::parse_and_merge_config(&request)
}

/// 下载深链接 `iconUrl` 指向的图标，返回核对过类型的 data URI；任何失败都返回 None，
/// 确认框退回内置图标或首字母（原因只写日志，见 `deeplink::icon_fetch`）
#[tauri::command]
pub async fn fetch_deeplink_icon(url: String) -> Option<String> {
    crate::deeplink::fetch_deeplink_icon(&url).await
}

/// Import resource from a deep link request (unified handler)
#[tauri::command]
pub async fn import_from_deeplink_unified(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    skill_service: State<'_, crate::commands::skill::SkillServiceState>,
    request: DeepLinkImportRequest,
) -> Result<serde_json::Value, String> {
    log::info!("Importing {} resource from deep link", request.resource);

    match request.resource.as_str() {
        "provider" => {
            // 导入后立即切换的 Codex 供应商：和手动切换一样，随后把留在别的组里的旧会话迁进来。
            let switches_codex =
                request.app.as_deref() == Some("codex") && request.enabled == Some(true);
            let state_cloned = state.inner().clone();
            let provider_id = tauri::async_runtime::spawn_blocking(move || {
                import_provider_from_deeplink(&state_cloned, request)
            })
            .await
            .map_err(|e| format!("导入供应商任务执行失败: {e}"))?
            .map_err(|e| e.to_string())?;
            if switches_codex {
                crate::codex_history_migration::schedule_codex_history_migration(app.clone());
            }
            crate::tray::refresh_tray_menu(&app);
            Ok(serde_json::json!({
                "type": "provider",
                "id": provider_id
            }))
        }
        "prompt" => {
            let state_cloned = state.inner().clone();
            let prompt_id = tauri::async_runtime::spawn_blocking(move || {
                import_prompt_from_deeplink(&state_cloned, request)
            })
            .await
            .map_err(|e| format!("导入提示词任务执行失败: {e}"))?
            .map_err(|e| e.to_string())?;
            Ok(serde_json::json!({
                "type": "prompt",
                "id": prompt_id
            }))
        }
        "mcp" => {
            let _guards = super::mcp::lock_all_mcp_apps(&state).await;
            let state_cloned = state.inner().clone();
            let result = tauri::async_runtime::spawn_blocking(move || {
                import_mcp_from_deeplink(&state_cloned, request)
            })
            .await
            .map_err(|e| format!("导入 MCP 任务执行失败: {e}"))?
            .map_err(|e| e.to_string())?;
            finalize_mcp_import_response(result)
        }
        "skill" => {
            let result = import_skill_from_deeplink(&state, &skill_service.0, request)
                .await
                .map_err(|e| e.to_string())?;
            Ok(serde_json::json!({
                "type": "skill",
                "key": result.key,
                "repo": result.repo,
                "installedDirectory": result.installed_directory,
                "installedSkillId": result.installed_skill_id
            }))
        }
        _ => Err(format!("Unsupported resource type: {}", request.resource)),
    }
}

fn finalize_mcp_import_response(
    result: crate::deeplink::McpImportResult,
) -> Result<serde_json::Value, String> {
    if result.imported_count == 0 && !result.failed.is_empty() {
        return Err(format!(
            "MCP 导入失败（0/{} 成功）：{}",
            result.failed.len(),
            format_mcp_import_failures(&result.failed)
        ));
    }
    let failure_summary = if result.failed.is_empty() {
        None
    } else {
        Some(format_mcp_import_failures(&result.failed))
    };
    Ok(serde_json::json!({
        "type": "mcp",
        "importedCount": result.imported_count,
        "importedIds": result.imported_ids,
        "failed": result.failed,
        "failureSummary": failure_summary
    }))
}

#[cfg(test)]
mod tests {
    use super::finalize_mcp_import_response;
    use crate::deeplink::{McpImportError, McpImportResult};

    #[test]
    fn mcp_import_response_rejects_zero_of_n_with_per_item_reasons() {
        let err = finalize_mcp_import_response(McpImportResult {
            imported_count: 0,
            imported_ids: vec![],
            failed: vec![
                McpImportError {
                    id: "srv-a".into(),
                    error: "UNC path forbidden".into(),
                },
                McpImportError {
                    id: "srv-b".into(),
                    error: "env var reference forbidden".into(),
                },
            ],
        })
        .expect_err("0/2 MCP import must return Err instead of partial success");
        assert!(err.contains("0/2"), "{err}");
        assert!(err.contains("srv-a: UNC path forbidden"), "{err}");
        assert!(err.contains("srv-b: env var reference forbidden"), "{err}");
    }

    #[test]
    fn mcp_import_response_preserves_failure_details_on_true_partial_success() {
        let value = finalize_mcp_import_response(McpImportResult {
            imported_count: 1,
            imported_ids: vec!["ok-srv".into()],
            failed: vec![McpImportError {
                id: "bad-srv".into(),
                error: "invalid url".into(),
            }],
        })
        .expect("1/2 partial success returns Ok with failure details");
        assert_eq!(value["importedCount"], 1);
        assert_eq!(value["failed"][0]["id"], "bad-srv");
        assert_eq!(value["failed"][0]["error"], "invalid url");
        assert_eq!(value["failureSummary"], "bad-srv: invalid url");
    }
}
