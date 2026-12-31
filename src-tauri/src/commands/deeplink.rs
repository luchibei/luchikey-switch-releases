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
            let outcome = tauri::async_runtime::spawn_blocking(move || {
                import_provider_deeplink_with_outcome(&state_cloned, request)
            })
            .await
            .map_err(|e| format!("导入供应商任务执行失败: {e}"))?
            .map_err(|e| e.to_string())?;
            if switches_codex && outcome.activation_error.is_none() {
                crate::codex_history_migration::schedule_codex_history_migration(app.clone());
            }
            crate::tray::refresh_tray_menu(&app);
            Ok(finalize_provider_import_response(outcome))
        }
        "prompt" => {
            let state_cloned = state.inner().clone();
            let imported = tauri::async_runtime::spawn_blocking(move || {
                import_prompt_from_deeplink(&state_cloned, request)
            })
            .await
            .map_err(|e| format!("导入提示词任务执行失败: {e}"))?
            .map_err(|e| e.to_string())?;
            Ok(serde_json::json!({
                "type": "prompt",
                "id": imported.id,
                "activationError": imported.activation_error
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

#[derive(Debug, Clone, PartialEq, Eq)]
struct ProviderDeepLinkOutcome {
    id: String,
    activated: bool,
    skipped_reason: Option<&'static str>,
    activation_error: Option<String>,
}

fn import_provider_deeplink_with_outcome(
    state: &AppState,
    request: DeepLinkImportRequest,
) -> Result<ProviderDeepLinkOutcome, AppError> {
    let app_str = request.app.clone();
    let requested_enabled = request.enabled;
    let imported = import_provider_from_deeplink(state, request)?;
    let provider_id = imported.id;
    let activation_error = imported.activation_error;

    let app_type = app_str
        .as_deref()
        .and_then(|s| s.parse::<crate::AppType>().ok());
    let (activated, skipped_reason) = match app_type {
        Some(ref app_type) => {
            let additive = app_type.spec().additive;
            let activate = if additive {
                requested_enabled.unwrap_or(true)
            } else {
                requested_enabled.unwrap_or(false)
            };
            let skip_desktop_direct_switch = !additive
                && activate
                && matches!(app_type, crate::AppType::ClaudeDesktop)
                && state
                    .db
                    .get_provider_by_id(&provider_id, app_type)
                    .ok()
                    .flatten()
                    .is_some_and(|p| crate::claude_desktop_config::needs_routing(&p))
                && !crate::mode::current::is_proxy(&crate::AppType::ClaudeDesktop);
            if skip_desktop_direct_switch {
                (false, Some("desktop_needs_routing"))
            } else {
                (activate && activation_error.is_none(), None)
            }
        }
        None => (false, None),
    };

    Ok(ProviderDeepLinkOutcome {
        id: provider_id,
        activated,
        skipped_reason,
        activation_error,
    })
}

fn finalize_provider_import_response(outcome: ProviderDeepLinkOutcome) -> serde_json::Value {
    let mut payload = serde_json::json!({
        "type": "provider",
        "id": outcome.id,
        "activated": outcome.activated,
        "activationError": outcome.activation_error,
    });
    if let Some(reason) = outcome.skipped_reason {
        payload["skippedReason"] = serde_json::json!(reason);
    }
    payload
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
    use super::{
        finalize_mcp_import_response, finalize_provider_import_response,
        import_provider_deeplink_with_outcome,
    };
    use crate::deeplink::{parse_deeplink_url, McpImportError, McpImportResult};
    use crate::store::AppState;
    use crate::test_support::TempUserHome;
    use crate::Database;
    use std::sync::Arc;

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

    #[test]
    #[serial_test::serial]
    fn provider_import_response_reports_desktop_needs_routing_skip_and_activation_state() {
        let _home = TempUserHome::new();
        let state = AppState::new(Arc::new(Database::memory().unwrap()));

        // 1. Proxy-mode Claude Desktop link with enabled=true in Direct mode:
        //    must report activated=false and skippedReason="desktop_needs_routing".
        let proxy_req = parse_deeplink_url(
            "ccswitch://v1/import?resource=provider&app=claude-desktop&name=DeepSeek&endpoint=https%3A%2F%2Fapi.deepseek.com&apiKey=sk-ds&model=deepseek-chat&enabled=true",
        )
        .unwrap();
        let skipped = finalize_provider_import_response(
            import_provider_deeplink_with_outcome(&state, proxy_req).unwrap(),
        );
        assert_eq!(skipped["type"], "provider");
        assert!(skipped["id"].as_str().is_some_and(|id| !id.is_empty()));
        assert_eq!(skipped["activated"], false);
        assert_eq!(skipped["skippedReason"], "desktop_needs_routing");

        // 2. Proxy-mode Claude Desktop link with enabled=false:
        //    user did not request activation -> activated=false and no skippedReason.
        let disabled_req = parse_deeplink_url(
            "ccswitch://v1/import?resource=provider&app=claude-desktop&name=DeepSeekOff&endpoint=https%3A%2F%2Fapi.deepseek.com&apiKey=sk-ds-2&model=deepseek-chat&enabled=false",
        )
        .unwrap();
        let saved_only = finalize_provider_import_response(
            import_provider_deeplink_with_outcome(&state, disabled_req).unwrap(),
        );
        assert_eq!(saved_only["type"], "provider");
        assert_eq!(saved_only["activated"], false);
        assert!(saved_only.get("skippedReason").is_none());

        // 3. Switch-mode Claude link with enabled=true:
        //    activated=true and no skippedReason.
        let claude_req = parse_deeplink_url(
            "ccswitch://v1/import?resource=provider&app=claude&name=Relay&endpoint=https%3A%2F%2Fapi.example.com&apiKey=sk-c&enabled=true",
        )
        .unwrap();
        let activated = finalize_provider_import_response(
            import_provider_deeplink_with_outcome(&state, claude_req).unwrap(),
        );
        assert_eq!(activated["type"], "provider");
        assert_eq!(activated["activated"], true);
        assert!(activated.get("skippedReason").is_none());
    }
}
