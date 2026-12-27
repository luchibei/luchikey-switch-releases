use crate::error::AppError;
use tauri::AppHandle;
#[cfg(target_os = "windows")]
use tauri::Manager;

fn merge_settings_for_save(
    mut incoming: crate::settings::AppSettings,
    existing: &crate::settings::AppSettings,
) -> crate::settings::AppSettings {
    // webdav_sync 与 s3_sync 均由专用命令（webdav_sync_save_settings / s3_sync_save_settings /
    // clear）及后台同步状态机独占管理。全量 save_settings 往往携带前端缓存的旧快照
    // （包含陈旧 status.last_remote_manifest_hash、旧 encryption_key、清空后的残留配置或被脱敏的空密码），
    // 因此无条件保留后端现有值，防止无关设置保存误冲云同步状态或复活已清空配置。
    incoming.webdav_sync = existing.webdav_sync.clone();
    incoming.s3_sync = existing.s3_sync.clone();
    // local_migrations 是纯后端状态（迁移完成标记），前端没有合法的修改场景，
    // 无条件取现有值。若按 incoming 透传：后端清掉 marker（如关闭统一会话
    // 开关）后、前端 query 缓存刷新前的一次全量保存会把旧 marker 重放回来，
    // 重新开启时被"复活"的标记挡住而漏迁。
    incoming.local_migrations = existing.local_migrations.clone();
    // 客户端地址只经 set_proxy_client_host 保存（它还要重写客户端）；全量保存带的是前端
    // 缓存里的旧值，透传会把刚保存的地址冲掉。
    incoming.proxy_client_host = existing.proxy_client_host.clone();
    // 轻量模式状态只由进入 / 退出轻量模式时写，前端缓存里的值总是旧的。
    incoming.lightweight_mode = existing.lightweight_mode;
    // LuchiKey 网关域名固定配置仅由 relay_set_preferred_origin 命令独占管理，
    // 前端 Settings 类型不包含该字段，全量保存不得将其清零或回写为旧快照。
    incoming.relay_preferred_origin = existing.relay_preferred_origin.clone();
    // 各应用的当前供应商 ID（设备级）由切供应商 / 托盘切换 / 故障转移写库时同步更新，
    // 不会刷新前端 ["settings"] 缓存，全量保存必须保留后端最新值。
    incoming.current_provider_claude = existing.current_provider_claude.clone();
    incoming.current_provider_claude_desktop = existing.current_provider_claude_desktop.clone();
    incoming.current_provider_codex = existing.current_provider_codex.clone();
    incoming.current_provider_gemini = existing.current_provider_gemini.clone();
    incoming.current_provider_grokbuild = existing.current_provider_grokbuild.clone();
    incoming.current_provider_opencode = existing.current_provider_opencode.clone();
    incoming.current_provider_openclaw = existing.current_provider_openclaw.clone();
    incoming.current_provider_hermes = existing.current_provider_hermes.clone();
    incoming.current_provider_agy = existing.current_provider_agy.clone();
    incoming.current_provider_copilot = existing.current_provider_copilot.clone();
    incoming.current_provider_zcode = existing.current_provider_zcode.clone();
    // Skill 存储位置只允许经由 migrate_skill_storage 完成物理搬运后原子更新，
    // 全量 save_settings 不得在未搬运文件的情况下回写陈旧目录。
    incoming.skill_storage_location = existing.skill_storage_location;
    // 旧版 webdav_backup 在 get_settings_for_frontend() 中已被脱敏为 None，全量保存不得清空。
    incoming.webdav_backup = existing.webdav_backup.clone();
    incoming
}

/// 尽力而为：某一项写不进去只记日志，下次开关或编辑时还会再写。
fn reproject_qoder_edition(state: &crate::store::AppState) {
    if let Err(err) = crate::mcp::qoder::sync_enabled(state) {
        log::warn!("切换 Qoder 版本后写入 MCP 失败: {err}");
    }
    if let Err(err) =
        crate::services::SkillService::sync_to_app(&state.db, &crate::app_config::AppType::Qoder)
    {
        log::warn!("切换 Qoder 版本后写入 Skills 失败: {err:#}");
    }
    if let Err(err) =
        crate::services::PromptService::sync_to_live(state, crate::app_config::AppType::Qoder)
    {
        log::warn!("切换 Qoder 版本后写入提示词失败: {err}");
    }
}

/// 尽力而为：切换 WorkBuddy 版本后把已开启的 MCP、Skills、提示词重新写进选中版本的目录。
fn reproject_workbuddy_edition(state: &crate::store::AppState) {
    if let Err(err) = crate::mcp::workbuddy::sync_enabled(state) {
        log::warn!("切换 WorkBuddy 版本后写入 MCP 失败: {err}");
    }
    if let Err(err) = crate::services::SkillService::sync_to_app(
        &state.db,
        &crate::app_config::AppType::WorkBuddy,
    ) {
        log::warn!("切换 WorkBuddy 版本后写入 Skills 失败: {err:#}");
    }
    if let Err(err) = crate::services::PromptService::sync_to_live_preserving_existing(
        state,
        crate::app_config::AppType::WorkBuddy,
    ) {
        log::warn!("切换 WorkBuddy 版本后写入提示词失败: {err}");
    }
}

#[tauri::command]
pub async fn get_settings() -> Result<crate::settings::AppSettings, String> {
    Ok(crate::settings::get_settings_for_frontend())
}

#[tauri::command]
pub async fn save_settings(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::store::AppState>,
    settings: crate::settings::AppSettings,
) -> Result<bool, String> {
    let next_copilot_vscode = settings.copilot_vscode.clone();
    let (existing, merged) = tauri::async_runtime::spawn_blocking(move || {
        // 先读取当前 copilot_vscode 判断是否需要同步 VS Code 目标文件；
        // 真正的合并、校验与落盘在 `save_merged_settings` 的同一把设置写锁内原子完成，
        // 避免并发后台写入（如轻量模式、迁移标记）被旧快照覆盖。
        let previous_copilot_vscode = crate::settings::get_settings().copilot_vscode;
        crate::copilot_config::save_vscode_settings(
            &previous_copilot_vscode,
            &next_copilot_vscode,
            || crate::settings::save_merged_settings(settings, merge_settings_for_save),
        )
    })
    .await
    .map_err(|error| format!("Settings save task failed: {error}"))??;

    let unify_codex_changed =
        merged.unify_codex_session_history != existing.unify_codex_session_history;
    let unify_codex_enabled = merged.unify_codex_session_history;
    // 经典子 agent 开关、聚合子 agent 模型/强度和聚合自动审批模型都只影响 Stack 模式下
    // 写给 Codex 的内容。
    let stack_settings_changed = merged.codex_stack_classic_tools
        != existing.codex_stack_classic_tools
        || merged.codex_stack_subagent_model != existing.codex_stack_subagent_model
        || merged.codex_stack_subagent_reasoning_effort
            != existing.codex_stack_subagent_reasoning_effort
        || merged.codex_stack_auto_review_model != existing.codex_stack_auto_review_model;
    let tray_style_changed = merged.native_tray_menu != existing.native_tray_menu;
    let visible_apps_changed = merged.visible_apps.clone().unwrap_or_default()
        != existing.visible_apps.clone().unwrap_or_default();
    let auto_update_disabled = existing.auto_update_enabled && !merged.auto_update_enabled;
    let without_login_changed =
        merged.codex_proxy_without_official_login != existing.codex_proxy_without_official_login;
    let preserve_login_changed = merged.preserve_codex_official_auth_on_switch
        != existing.preserve_codex_official_auth_on_switch;
    let prev_qoder_edition = crate::qoder_config::edition_for(&existing);
    let next_qoder_edition = crate::qoder_config::edition_for(&merged);
    let qoder_edition_changed = next_qoder_edition != prev_qoder_edition;
    let qoder_dir_changed = match next_qoder_edition {
        crate::qoder_config::QoderEdition::Global => {
            merged.qoder_config_dir != existing.qoder_config_dir
        }
        crate::qoder_config::QoderEdition::Cn => {
            merged.qoder_cn_config_dir != existing.qoder_cn_config_dir
        }
    };
    let prev_workbuddy_edition = crate::workbuddy_config::edition_for(&existing);
    let next_workbuddy_edition = crate::workbuddy_config::edition_for(&merged);
    let workbuddy_edition_changed = next_workbuddy_edition != prev_workbuddy_edition;
    let workbuddy_dir_changed = match next_workbuddy_edition {
        crate::workbuddy_config::WorkBuddyEdition::Cn => {
            merged.workbuddy_config_dir != existing.workbuddy_config_dir
        }
        crate::workbuddy_config::WorkBuddyEdition::Global => {
            merged.workbuddy_ai_config_dir != existing.workbuddy_ai_config_dir
        }
    };

    // Qoder / WorkBuddy 只写选中的那个版本：换了版本或目录就把 MCP、Skills、提示词重新写进目标目录。
    if qoder_edition_changed
        || qoder_dir_changed
        || workbuddy_edition_changed
        || workbuddy_dir_changed
    {
        let reproject_state = state.inner().clone();
        let reproject_qoder = qoder_edition_changed || qoder_dir_changed;
        let reproject_workbuddy = workbuddy_edition_changed || workbuddy_dir_changed;
        if let Err(err) = tauri::async_runtime::spawn_blocking(move || {
            if reproject_qoder {
                reproject_qoder_edition(&reproject_state);
            }
            if reproject_workbuddy {
                reproject_workbuddy_edition(&reproject_state);
            }
        })
        .await
        {
            log::warn!("版本目录重投影任务失败: {err}");
        }
    }

    // 原生托盘菜单 / 托盘面板当场切换，不用重启。
    if tray_style_changed {
        let app_for_tray = app.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            crate::tray::apply_tray_style(&app_for_tray);
        })
        .await;
    } else if visible_apps_changed
        || qoder_edition_changed
        || qoder_dir_changed
        || workbuddy_edition_changed
        || workbuddy_dir_changed
    {
        // 托盘只列应用页里开着的应用：不管从哪条路径保存（侧栏「从侧栏隐藏」不会再调
        // update_tray_menu），开关一变就重建托盘。Qoder / WorkBuddy 的「已添加」按当前版本的文件现算，
        // 换了版本或目录也要重建。
        let app_for_tray = app.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            crate::tray::refresh_tray_menu(&app_for_tray);
        })
        .await;
    }

    // 关闭自动更新时立即释放内存里已下载的安装包字节，避免几十 MB 常驻进程。
    if auto_update_disabled {
        crate::app_update::discard_pending(&app);
    }

    // 立即重写，失败时回滚设置，免得界面显示已改好、客户端还是旧的。
    if stack_settings_changed {
        if let Err(err) = crate::mode::controller::resync_codex_stack_catalog(state.inner()).await {
            log::warn!("Codex 聚合设置变更后重写客户端配置失败，按 CAS 回滚未变更字段: {err}");
            let expected_classic = merged.codex_stack_classic_tools;
            let expected_subagent_model = merged.codex_stack_subagent_model.clone();
            let expected_subagent_effort = merged.codex_stack_subagent_reasoning_effort.clone();
            let expected_auto_review = merged.codex_stack_auto_review_model.clone();
            let prev_classic = existing.codex_stack_classic_tools;
            let prev_subagent_model = existing.codex_stack_subagent_model.clone();
            let prev_subagent_effort = existing.codex_stack_subagent_reasoning_effort.clone();
            let prev_auto_review = existing.codex_stack_auto_review_model.clone();
            match tauri::async_runtime::spawn_blocking(move || {
                crate::settings::mutate_settings(|s| {
                    rollback_field_if_unchanged(
                        &mut s.codex_stack_classic_tools,
                        &expected_classic,
                        prev_classic,
                    );
                    rollback_field_if_unchanged(
                        &mut s.codex_stack_subagent_model,
                        &expected_subagent_model,
                        prev_subagent_model,
                    );
                    rollback_field_if_unchanged(
                        &mut s.codex_stack_subagent_reasoning_effort,
                        &expected_subagent_effort,
                        prev_subagent_effort,
                    );
                    rollback_field_if_unchanged(
                        &mut s.codex_stack_auto_review_model,
                        &expected_auto_review,
                        prev_auto_review,
                    );
                })
            })
            .await
            {
                Ok(Ok(())) => {}
                Ok(Err(rollback_err)) => log::error!("回滚 Codex 聚合设置失败: {rollback_err}"),
                Err(join_err) => log::error!("回滚 Codex 聚合设置任务失败: {join_err}"),
            }
            return Err(format!(
                "聚合设置未生效（Codex 配置重写失败） (The aggregation setting did not take effect: rewriting the Codex config failed): {err}"
            ));
        }
    }

    // 「暂停使用官方登录」只影响路由 / 聚合模式下写给 Codex 的内容：立即重写，失败按 CAS 回滚。
    if without_login_changed {
        if let Err(err) = crate::mode::controller::resync_codex_proxy(state.inner()).await {
            log::warn!("「暂停使用官方登录」变更后重写 Codex 配置失败，按 CAS 回滚设置: {err}");
            let expected_without_login = merged.codex_proxy_without_official_login;
            let prev_without_login = existing.codex_proxy_without_official_login;
            match tauri::async_runtime::spawn_blocking(move || {
                crate::settings::mutate_settings(|s| {
                    rollback_field_if_unchanged(
                        &mut s.codex_proxy_without_official_login,
                        &expected_without_login,
                        prev_without_login,
                    );
                })
            })
            .await
            {
                Ok(Ok(())) => {}
                Ok(Err(rollback_err)) => {
                    log::error!("回滚「暂停使用官方登录」设置失败: {rollback_err}")
                }
                Err(join_err) => {
                    log::error!("回滚「暂停使用官方登录」设置任务失败: {join_err}")
                }
            }
            return Err(format!(
                "「暂停使用官方登录」未生效（Codex 配置重写失败） (\"Pause the official login\" did not take effect: rewriting the Codex config failed): {err}"
            ));
        }
    }

    // 「非接管切换时保留官方登录」只影响直连切到第三方：当前就是直连第三方时立即重写，
    // 不必先切回官方卡再切回来；失败按 CAS 回滚。
    if preserve_login_changed {
        let reapply_state = state.inner().clone();
        let reapply_res = tauri::async_runtime::spawn_blocking(move || {
            crate::services::provider::reapply_current_codex_third_party_live(&reapply_state)
        })
        .await
        .map_err(|e| format!("重应用 Codex 第三方 live 配置任务失败: {e}"))?;
        if let Err(err) = reapply_res {
            log::warn!(
                "「非接管切换时保留官方登录」变更后重写 Codex 配置失败，按 CAS 回滚设置: {err}"
            );
            let expected_preserve_login = merged.preserve_codex_official_auth_on_switch;
            let prev_preserve_login = existing.preserve_codex_official_auth_on_switch;
            match tauri::async_runtime::spawn_blocking(move || {
                crate::settings::mutate_settings(|s| {
                    rollback_field_if_unchanged(
                        &mut s.preserve_codex_official_auth_on_switch,
                        &expected_preserve_login,
                        prev_preserve_login,
                    );
                })
            })
            .await
            {
                Ok(Ok(())) => {}
                Ok(Err(rollback_err)) => {
                    log::error!("回滚「非接管切换时保留官方登录」设置失败: {rollback_err}")
                }
                Err(join_err) => {
                    log::error!("回滚「非接管切换时保留官方登录」设置任务失败: {join_err}")
                }
            }
            return Err(format!(
                "「非接管切换时保留官方登录」未生效（Codex 配置重写失败） (\"Keep official login for direct switches\" did not take effect: rewriting the Codex config failed): {err}"
            ));
        }
    }

    // 统一会话开关变更时立即重写当前官方 Codex 供应商的 live 配置，
    // 不必等下一次切换才生效。
    if unify_codex_changed {
        // live 重写失败时按 CAS 仅当当前值仍等于本次写入值时回滚统一会话相关字段，
        // 避免并发 save_settings 交错时把另一方已生效的新设置冲回旧值。
        let reapply_state = state.inner().clone();
        let reapply_res = tauri::async_runtime::spawn_blocking(move || {
            crate::services::provider::reapply_current_codex_official_live(&reapply_state)
        })
        .await
        .map_err(|e| format!("重应用 Codex 官方 live 配置任务失败: {e}"))?;
        if let Err(err) = reapply_res {
            log::warn!("统一 Codex 会话历史开关变更后重写 live 配置失败，按 CAS 回滚设置: {err}");
            let expected_unify = merged.unify_codex_session_history;
            let expected_migrate = merged.unify_codex_migrate_existing;
            let prev_unify = existing.unify_codex_session_history;
            let prev_migrate = existing.unify_codex_migrate_existing;
            match tauri::async_runtime::spawn_blocking(move || {
                crate::settings::mutate_settings(|s| {
                    rollback_field_if_unchanged(
                        &mut s.unify_codex_session_history,
                        &expected_unify,
                        prev_unify,
                    );
                    rollback_field_if_unchanged(
                        &mut s.unify_codex_migrate_existing,
                        &expected_migrate,
                        prev_migrate,
                    );
                })
            })
            .await
            {
                Ok(Ok(())) => {}
                Ok(Err(rollback_err)) => log::error!("回滚统一会话开关设置失败: {rollback_err}"),
                Err(join_err) => log::error!("回滚统一会话开关设置任务失败: {join_err}"),
            }
            return Err(format!(
                "统一 Codex 会话历史开关未生效（live 配置重写失败）: {err}"
            ));
        }

        if unify_codex_enabled {
            // 后台把留在 openai 桶的会话迁进 custom 桶（仅当用户勾选了迁入既有
            // 会话，函数内部自门控）；失败时下次启动自动重试。迁完（或失败）发
            // `codex-unify-migration-finished` 事件，前端提示此刻重启 Codex。
            // LuchiKey 版：和启动、切换时一样交给后台调度，等 Codex 退出后再迁。
            // Codex 开着时一直往当前会话文件追加，迁移替换文件会丢掉它之后写的内容。
            crate::codex_history_migration::schedule_codex_history_migration(app.clone());
        } else {
            // 清除标记与迁移意愿，让重新开启并再次勾选时能补迁
            // 关闭期间落入 openai 桶的官方会话。
            let _ = tauri::async_runtime::spawn_blocking(|| {
                if let Err(err) = crate::settings::clear_codex_official_history_unify_migration() {
                    log::warn!("清除统一会话迁移标记失败: {err}");
                }
                if let Err(err) = crate::settings::clear_codex_unify_migrate_existing() {
                    log::warn!("清除统一会话迁移意愿失败: {err}");
                }
            })
            .await;
        }
    }
    Ok(true)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexUnifyHistoryRestoreResult {
    pub restored_jsonl_files: usize,
    pub restored_state_rows: usize,
    /// 还原被跳过的原因（如当前目录没有账本），前端据此提示而非报"成功 0 项"。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skipped_reason: Option<String>,
}

/// 是否存在统一会话开关的迁移备份（决定关闭弹窗里是否显示"恢复备份"勾选）。
#[tauri::command]
pub async fn has_codex_unify_history_backup() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(
        crate::codex_history_migration::has_codex_official_history_unify_backup,
    )
    .await
    .map_err(|e| e.to_string())
}

/// Codex 的 `config.toml` 是不是用 `[features] multi_agent_v2` 强制了新版子 agent 工具
/// （这时「经典子 agent 工具」开关不生效，界面上提示）。
#[tauri::command]
pub async fn codex_forces_multi_agent_v2() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(|| {
        crate::codex_config::read_codex_config_text()
            .map(|text| crate::codex_config::codex_config_forces_multi_agent_v2(&text))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(Into::into)
}

/// Codex 会话压缩开关（`[features] local_thread_store_compression`）当前是否开启。
#[tauri::command]
pub async fn get_codex_session_compression() -> Result<bool, AppError> {
    tauri::async_runtime::spawn_blocking(crate::services::codex_session_compression::is_enabled)
        .await
        .map_err(|e| AppError::Message(format!("Codex session compression task failed: {e}")))?
}

/// 开关 Codex 会话压缩，返回写入后的状态。
#[tauri::command]
pub async fn set_codex_session_compression(
    state: tauri::State<'_, crate::store::AppState>,
    enabled: bool,
) -> Result<bool, String> {
    let db = state.db.clone();
    Ok(tauri::async_runtime::spawn_blocking(move || {
        crate::services::codex_session_compression::set_enabled(&db, enabled)
    })
    .await
    .map_err(|e| e.to_string())??)
}

/// Codex 会话目录（sessions + archived_sessions）当前占用的字节数。
#[tauri::command]
pub async fn get_codex_sessions_disk_usage() -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(
        crate::services::codex_session_compression::sessions_disk_usage,
    )
    .await
    .map_err(|e| e.to_string())
}

/// 按迁移备份账本把当时迁入共享桶的官方会话还原回 "openai" 桶。
/// 由关闭统一会话开关的确认弹窗触发；幂等，可安全重试。
#[tauri::command]
pub async fn restore_codex_unified_history() -> Result<CodexUnifyHistoryRestoreResult, String> {
    let outcome = tauri::async_runtime::spawn_blocking(|| {
        crate::codex_history_migration::restore_codex_official_history_from_backups()
    })
    .await
    .map_err(|e| e.to_string())??;

    if let Some(reason) = &outcome.skipped_reason {
        log::debug!("○ Codex official history restore skipped: {reason}");
    } else {
        log::info!(
            "✓ Codex official history restored from backups: jsonl_files={}, state_rows={}",
            outcome.restored_jsonl_files,
            outcome.restored_state_rows
        );
    }

    Ok(CodexUnifyHistoryRestoreResult {
        restored_jsonl_files: outcome.restored_jsonl_files,
        restored_state_rows: outcome.restored_state_rows,
        skipped_reason: outcome.skipped_reason,
    })
}

/// 重启应用程序（当 app_config_dir 变更后使用）
#[tauri::command]
pub async fn restart_app(app: AppHandle) -> Result<bool, String> {
    crate::save_window_state_before_exit(&app);

    // 在后台延迟重启，让函数有时间返回响应
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;
        // 本命令用于 app_config_dir 变更后的重启：新实例会切到新数据库，拿不到
        // 旧库里的 Live 备份，无法恢复被接管的 Live 配置。因此必须趁旧实例的
        // 事件循环仍存活，在这里同步完成恢复（保留代理状态，新实例启动时自动
        // 重新接管）。
        crate::cleanup_before_exit(&app).await;
        // 与自更新共用 restart_process，而不是 app.restart()：macOS 上经
        // LaunchServices 启动，新窗口才能回到前台。
        crate::restart_process(&app);
    });
    Ok(true)
}

/// 下载并安装应用更新，然后由后端直接重启应用。
///
/// 自动更新已经在后台下好同一版本时直接用缓存的包（见 `app_update`）；检查更新失败
/// （离线）但手里有下好的包，也装那个包。
#[tauri::command]
pub async fn install_update_and_restart(app: AppHandle) -> Result<bool, String> {
    if !crate::edition::SELF_UPDATE_ENABLED || !crate::app_update::auto_install_supported() {
        return Ok(false);
    }
    // 弹窗、关于页、托盘可能先后点了安装：第二次直接拒绝，避免两次安装同时替换应用、做退出清理
    let Some(_installing) = crate::app_update::begin_install() else {
        return Err("正在安装更新，请稍候".to_string());
    };
    let checked = match crate::app_update::check_for_update(&app).await {
        Ok(update) => update,
        Err(e) => {
            if let Some((update, bytes)) = crate::app_update::take_any_pending() {
                log::warn!("检查更新失败（{e}），改装已下载的 {}", update.version);
                return install_and_restart(app, update, bytes).await;
            }
            return Err(e);
        }
    };
    let Some(update) = checked else {
        // 已是最新（下好的版本被撤回了）：缓存的包不能再装，提示和托盘入口一起收起
        crate::app_update::discard_pending(&app);
        return Ok(false);
    };

    let cached = match crate::app_update::take_pending_bytes_for(&update.version) {
        Some(pending) => Some(pending),
        None => {
            // 若后台恰好在下载同一个版本，等待其完成并直接复用，避免重复拉取 15~20 MB 安装包
            crate::app_update::wait_for_inflight_download(
                &update.version,
                std::time::Duration::from_secs(600),
            )
            .await;
            crate::app_update::take_pending_bytes_for(&update.version)
        }
    };

    let (update, bytes) = match cached {
        Some((pending_update, bytes)) => {
            log::info!("使用已下载的应用更新: {}", pending_update.version);
            (pending_update, bytes)
        }
        None => {
            log::info!("开始下载应用更新: {}", update.version);
            crate::app_update::download_update_bytes(&app, update).await?
        }
    };

    install_and_restart(app, update, bytes).await
}

/// macOS 更新会原地替换 `.app` bundle。如果先返回前端、再让旧 WebView 调
/// `process.relaunch()`，旧进程可能已经处在 bundle 被替换后的不稳定窗口期。
/// 这里把退出清理、安装和重启串在同一个后端流程中，避免依赖旧前端继续执行。
async fn install_and_restart(
    app: AppHandle,
    update: tauri_plugin_updater::Update,
    bytes: Vec<u8>,
) -> Result<bool, String> {
    crate::app_update::verify_update_signature_version(&update.signature, &update.version)?;
    log::info!("开始安装应用更新: {}", update.version);

    #[cfg(target_os = "windows")]
    {
        // Windows updater 会在 install() 内启动安装器并直接退出当前进程
        // （插件内部 std::process::exit(0)，绕过 TrayIcon::drop、不发
        // NIM_DELETE，会残留死图标——与托盘"退出"路径相同的问题）。
        // 因此清理只能放在 install 前执行，且必须显式移除托盘图标。
        crate::save_window_state_before_exit(&app);
        crate::cleanup_before_exit(&app).await;
        crate::remove_tray_icon_before_exit(&app);
        crate::destroy_single_instance_lock(&app);
        tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;
        let install_res = tauri::async_runtime::spawn_blocking(move || {
            match crate::app_update::install_update(&update, &bytes) {
                Ok(()) => Ok(()),
                Err(e) => Err(Box::new((update, bytes, e))),
            }
        })
        .await
        .map_err(|e| format!("Windows 更新安装任务失败: {e}"))?;
        if let Err(boxed) = install_res {
            let (update, bytes, e) = *boxed;
            crate::app_update::restore_pending(update, bytes);
            if let Some(tray) = app.tray_by_id(crate::tray::TRAY_ID) {
                let _ = tray.set_visible(true);
            }
            let app_for_tray = app.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                crate::tray::refresh_tray_menu(&app_for_tray);
            })
            .await;
            if let Some(window) = app.get_webview_window("main") {
                crate::tray::reveal_main_window(&window, "update-install-failed");
            }
            return Err(format!(
                "Windows 更新安装失败: {e}。已恢复主窗口与托盘入口；安装前已执行退出清理，单实例保护、代理或 Live 接管可能已暂停，请重启应用后再试。"
            ));
        }
        Ok(true)
    }

    #[cfg(not(target_os = "windows"))]
    {
        // macOS/Linux install() 会返回；先安装，避免安装失败时误停代理/撤回接管。
        let install_res = tauri::async_runtime::spawn_blocking(move || {
            match crate::app_update::install_update(&update, &bytes) {
                Ok(()) => Ok(()),
                Err(e) => Err(Box::new((update, bytes, e))),
            }
        })
        .await
        .map_err(|e| format!("安装更新任务失败: {e}"))?;
        if let Err(boxed) = install_res {
            let (update, bytes, e) = *boxed;
            crate::app_update::restore_pending(update, bytes);
            return Err(format!("安装更新失败: {e}"));
        }

        crate::save_window_state_before_exit(&app);
        crate::cleanup_before_exit(&app).await;

        log::info!("应用更新安装完成，正在重启应用");
        tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;
        crate::restart_process(&app);
    }
}

/// 自动更新的状态：能不能自动安装、是否在下载、已下好待装的版本。
#[tauri::command]
pub async fn get_auto_update_status(
    state: tauri::State<'_, crate::store::AppState>,
) -> Result<crate::app_update::AutoUpdateStatus, String> {
    Ok(crate::app_update::status(crate::tray::routing_in_use(
        state.inner(),
    )))
}

/// 立刻在后台检查并下载最新版本（打开自动更新开关时调用）。不支持自动安装的机器直接返回空。
#[tauri::command]
pub async fn download_app_update(
    app: AppHandle,
) -> Result<Option<crate::app_update::ReadyUpdate>, String> {
    if !crate::app_update::auto_install_supported() {
        return Ok(None);
    }
    crate::app_update::download_latest(&app).await
}

/// 可用更新详情（统一由后端走代理、超时与签名版本绑定检查）。
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateDetails {
    pub version: String,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
}

async fn fetch_available_update_details(
    app: &AppHandle,
) -> Result<Option<AppUpdateDetails>, String> {
    if !crate::edition::SELF_UPDATE_ENABLED {
        return Ok(None);
    }
    let Some(update) = crate::app_update::check_for_update(app).await? else {
        return Ok(None);
    };
    let pub_date = update
        .raw_json
        .get("pub_date")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Ok(Some(AppUpdateDetails {
        version: update.version,
        notes: update.body,
        pub_date,
    }))
}

/// 检查是否有可用的应用更新，返回可用的新版本号（无更新时返回 None）。
///
/// 数据库版本过新的恢复界面用它判断：升级应用能否解决问题。若返回 None，说明
/// 已是最新版本，但数据库仍不兼容（通常由第三方客户端或更高版本创建），应提示用户
/// 升级无法解决，而不是让其反复尝试。
#[tauri::command]
pub async fn check_app_update_available(app: AppHandle) -> Result<Option<String>, String> {
    Ok(fetch_available_update_details(&app)
        .await?
        .map(|details| details.version))
}

/// 检查可用的应用更新详情（版本号、更新说明与发布时间）。
#[tauri::command]
pub async fn check_app_update_details(app: AppHandle) -> Result<Option<AppUpdateDetails>, String> {
    fetch_available_update_details(&app).await
}

/// 获取 app_config_dir 覆盖配置 (从 Store)
#[tauri::command]
pub async fn get_app_config_dir_override(app: AppHandle) -> Result<Option<String>, String> {
    Ok(crate::app_store::refresh_app_config_dir_override(&app)
        .map(|p| p.to_string_lossy().to_string()))
}

/// 设置 app_config_dir 覆盖配置 (到 Store)
#[tauri::command]
pub async fn set_app_config_dir_override(
    app: AppHandle,
    path: Option<String>,
) -> Result<bool, String> {
    crate::app_store::set_app_config_dir_to_store(&app, path.as_deref())?;
    Ok(true)
}

#[tauri::command]
pub async fn set_auto_launch(enabled: bool) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        if enabled {
            crate::auto_launch::enable_auto_launch().map_err(|e| format!("启用开机自启失败: {e}"))
        } else {
            crate::auto_launch::disable_auto_launch().map_err(|e| format!("禁用开机自启失败: {e}"))
        }
    })
    .await
    .map_err(|e| format!("开机自启任务失败: {e}"))??;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::merge_settings_for_save;
    use crate::settings::{
        AppSettings, CodexOfficialHistoryUnifyMigration, CodexProviderTemplateMigration,
        CodexThirdPartyHistoryProviderBucketMigration, LocalMigrations, S3SyncSettings,
        WebDavSyncSettings,
    };

    #[test]
    #[serial_test::serial]
    fn frontend_save_keeps_latest_current_provider_of_every_app() {
        use crate::app_config::AppType;
        use crate::settings;

        let _home = crate::test_support::TestHome::new();
        let set_all = |id: Option<&str>| {
            for app in AppType::all() {
                settings::set_current_provider(&app, id).unwrap();
            }
        };
        set_all(Some("old"));
        // 没有当前供应商概念的应用写不进去，不用查。
        let apps: Vec<AppType> = AppType::all()
            .filter(|app| settings::get_current_provider(app).is_some())
            .collect();
        assert!(apps.contains(&AppType::Claude) && apps.contains(&AppType::Agy));
        let mut stale = settings::get_settings_for_frontend();
        stale.language = Some("en".into());

        for target in [Some("new"), None] {
            // 1. 生产路径：save_merged_settings 在写锁内原子合并并强制保留全部 11 个当前供应商。
            set_all(target);
            settings::save_merged_settings(stale.clone(), merge_settings_for_save).unwrap();
            settings::reload_settings().unwrap();
            for app in &apps {
                assert_eq!(
                    settings::get_current_provider(app).as_deref(),
                    target,
                    "save_merged_settings: {}",
                    app.as_str()
                );
            }
            assert_eq!(settings::get_settings().language.as_deref(), Some("en"));

            // 即使自定义 merge 闭包未手动拷贝 current_provider_*，写锁内兜底仍保留最新值。
            settings::save_merged_settings(stale.clone(), |inc, _| inc).unwrap();
            settings::reload_settings().unwrap();
            for app in &apps {
                assert_eq!(
                    settings::get_current_provider(app).as_deref(),
                    target,
                    "save_merged_settings fallback: {}",
                    app.as_str()
                );
            }

            // 2. 兼容上游测试语义：update_settings_from_frontend 在写锁内覆盖旧快照。
            let merged = merge_settings_for_save(stale.clone(), &settings::get_settings());
            set_all(target);
            settings::update_settings_from_frontend(merged).unwrap();
            settings::reload_settings().unwrap();
            for app in &apps {
                assert_eq!(
                    settings::get_current_provider(app).as_deref(),
                    target,
                    "update_settings_from_frontend: {}",
                    app.as_str()
                );
            }
            assert_eq!(settings::get_settings().language.as_deref(), Some("en"));
        }
    }

    #[test]
    fn save_settings_preserves_backend_owned_fields_and_sync_configs() {
        let existing = AppSettings {
            lightweight_mode: true,
            proxy_client_host: Some("172.25.144.1".to_string()),
            webdav_sync: Some(WebDavSyncSettings {
                enabled: true,
                auto_sync: true,
                base_url: "https://dav.example.com".to_string(),
                username: "alice".to_string(),
                password: "secret".to_string(),
                encryption_key: "real-enc-key".to_string(),
                status: crate::settings::WebDavSyncStatus {
                    last_sync_at: Some(1_770_000_000),
                    last_remote_manifest_hash: Some("fresh-dav-hash".to_string()),
                    ..Default::default()
                },
                ..WebDavSyncSettings::default()
            }),
            s3_sync: Some(S3SyncSettings {
                enabled: true,
                auto_sync: true,
                bucket: "bucket".to_string(),
                access_key_id: "ak".to_string(),
                secret_access_key: "s3-secret".to_string(),
                encryption_key: "real-s3-enc-key".to_string(),
                status: crate::settings::WebDavSyncStatus {
                    last_sync_at: Some(1_770_000_001),
                    last_remote_manifest_hash: Some("fresh-s3-hash".to_string()),
                    ..Default::default()
                },
                ..S3SyncSettings::default()
            }),
            ..AppSettings::default()
        };

        // Omitted incoming sync configs preserve backend state.
        let merged = merge_settings_for_save(AppSettings::default(), &existing);
        assert!(merged.lightweight_mode);
        assert_eq!(merged.proxy_client_host.as_deref(), Some("172.25.144.1"));
        assert_eq!(
            merged.webdav_sync.as_ref().map(|v| v.base_url.as_str()),
            Some("https://dav.example.com")
        );
        assert_eq!(
            merged
                .s3_sync
                .as_ref()
                .map(|v| v.secret_access_key.as_str()),
            Some("s3-secret")
        );

        // Stale full-Settings saves from unrelated dialogs CANNOT clobber status hashes,
        // encryption keys, auto_sync flags, or credentials.
        let stale_incoming = AppSettings {
            auto_sync_confirmed: Some(true),
            webdav_sync: Some(WebDavSyncSettings {
                enabled: false,
                auto_sync: false,
                base_url: "https://dav.stale.example.com".to_string(),
                username: "stale".to_string(),
                password: String::new(),
                encryption_key: String::new(),
                status: crate::settings::WebDavSyncStatus {
                    last_remote_manifest_hash: Some("stale-dav-hash".to_string()),
                    ..Default::default()
                },
                ..WebDavSyncSettings::default()
            }),
            s3_sync: Some(S3SyncSettings {
                enabled: false,
                auto_sync: false,
                bucket: "stale-bucket".to_string(),
                access_key_id: "stale-ak".to_string(),
                secret_access_key: String::new(),
                encryption_key: String::new(),
                status: crate::settings::WebDavSyncStatus {
                    last_remote_manifest_hash: Some("stale-s3-hash".to_string()),
                    ..Default::default()
                },
                ..S3SyncSettings::default()
            }),
            ..AppSettings::default()
        };
        let preserved = merge_settings_for_save(stale_incoming.clone(), &existing);
        assert_eq!(preserved.auto_sync_confirmed, Some(true));
        let dav = preserved.webdav_sync.as_ref().expect("webdav preserved");
        assert_eq!(dav.base_url, "https://dav.example.com");
        assert_eq!(dav.password, "secret");
        assert_eq!(dav.encryption_key, "real-enc-key");
        assert!(dav.auto_sync);
        assert_eq!(
            dav.status.last_remote_manifest_hash.as_deref(),
            Some("fresh-dav-hash")
        );
        let s3 = preserved.s3_sync.as_ref().expect("s3 preserved");
        assert_eq!(s3.bucket, "bucket");
        assert_eq!(s3.secret_access_key, "s3-secret");
        assert_eq!(s3.encryption_key, "real-s3-enc-key");
        assert!(s3.auto_sync);
        assert_eq!(
            s3.status.last_remote_manifest_hash.as_deref(),
            Some("fresh-s3-hash")
        );

        // Stale incoming sync configs CANNOT resurrect sync configs cleared to None on backend.
        let cleared_backend = AppSettings::default();
        let after_clear = merge_settings_for_save(stale_incoming, &cleared_backend);
        assert!(
            after_clear.webdav_sync.is_none(),
            "stale save must not resurrect cleared webdav_sync"
        );
        assert!(
            after_clear.s3_sync.is_none(),
            "stale save must not resurrect cleared s3_sync"
        );
    }

    /// Frontend receives redacted empty secrets from `get_settings_for_frontend()`;
    /// saving a spread settings object must never wipe stored credentials.
    #[test]
    fn save_settings_preserves_existing_secrets_when_incoming_is_empty() {
        let existing = AppSettings {
            webdav_sync: Some(WebDavSyncSettings {
                base_url: "https://dav.example.com".to_string(),
                username: "alice".to_string(),
                password: "secret".to_string(),
                ..WebDavSyncSettings::default()
            }),
            s3_sync: Some(S3SyncSettings {
                bucket: "bucket".to_string(),
                access_key_id: "ak".to_string(),
                secret_access_key: "s3-secret".to_string(),
                ..S3SyncSettings::default()
            }),
            ..AppSettings::default()
        };
        let incoming = AppSettings {
            webdav_sync: Some(WebDavSyncSettings {
                base_url: "https://dav.example.com".to_string(),
                username: "alice".to_string(),
                password: String::new(),
                ..WebDavSyncSettings::default()
            }),
            s3_sync: Some(S3SyncSettings {
                bucket: "bucket".to_string(),
                access_key_id: "ak".to_string(),
                secret_access_key: String::new(),
                ..S3SyncSettings::default()
            }),
            ..AppSettings::default()
        };
        let merged = merge_settings_for_save(incoming.clone(), &existing);
        assert_eq!(
            merged.webdav_sync.as_ref().map(|v| v.password.as_str()),
            Some("secret")
        );
        assert_eq!(
            merged
                .s3_sync
                .as_ref()
                .map(|v| v.secret_access_key.as_str()),
            Some("s3-secret")
        );

        // Both empty stays empty without panicking.
        let both_empty = merge_settings_for_save(incoming.clone(), &incoming);
        assert_eq!(
            both_empty.webdav_sync.as_ref().map(|v| v.password.as_str()),
            Some("")
        );
    }

    #[test]
    fn save_settings_always_keeps_backend_local_migrations_authoritative() {
        let sample_migrations = LocalMigrations {
            codex_third_party_history_provider_bucket_v1: Some(
                CodexThirdPartyHistoryProviderBucketMigration {
                    completed_at: "2026-05-20T00:00:00Z".to_string(),
                    target_provider_id: "custom".to_string(),
                    source_provider_ids: vec!["rightcode".to_string()],
                    migrated_jsonl_files: 2,
                    migrated_state_rows: 3,
                    scanned_history_files: true,
                },
            ),
            codex_provider_template_v1: Some(CodexProviderTemplateMigration {
                completed_at: "2026-05-20T00:01:00Z".to_string(),
                migrated_provider_ids: vec!["legacy".to_string()],
            }),
            codex_official_history_unify_v1: Some(CodexOfficialHistoryUnifyMigration {
                completed_at: "2026-06-12T00:00:00Z".to_string(),
                target_provider_id: "custom".to_string(),
                migrated_jsonl_files: 5,
                migrated_state_rows: 7,
                codex_config_dir: None,
            }),
            ..LocalMigrations::default()
        };

        let existing = AppSettings {
            local_migrations: Some(sample_migrations.clone()),
            ..AppSettings::default()
        };
        // Both omitted and empty incoming `local_migrations` preserve backend markers.
        for incoming_migrations in [None, Some(LocalMigrations::default())] {
            let incoming = AppSettings {
                local_migrations: incoming_migrations,
                ..AppSettings::default()
            };
            let merged = merge_settings_for_save(incoming, &existing);
            let m = merged.local_migrations.as_ref().unwrap();
            assert!(m.codex_third_party_history_provider_bucket_v1.is_some());
            assert!(m.codex_provider_template_v1.is_some());
            assert!(m.codex_official_history_unify_v1.is_some());
        }

        // Stale incoming markers cannot resurrect cleared backend markers.
        let stale_incoming = AppSettings {
            local_migrations: Some(sample_migrations),
            ..AppSettings::default()
        };
        assert!(
            merge_settings_for_save(stale_incoming, &AppSettings::default())
                .local_migrations
                .is_none()
        );
    }

    #[test]
    fn save_settings_preserves_all_14_backend_owned_fields_against_stale_frontend_saves() {
        use crate::services::skill::SkillStorageLocation;

        let legacy_backup = serde_json::json!({ "url": "https://legacy.dav.example/backup" });
        let existing = AppSettings {
            relay_preferred_origin: Some("https://sub2api.luchikey.cn".to_string()),
            current_provider_claude: Some("claude-new".to_string()),
            current_provider_claude_desktop: Some("cd-new".to_string()),
            current_provider_codex: Some("codex-new".to_string()),
            current_provider_gemini: Some("gemini-new".to_string()),
            current_provider_grokbuild: Some("grok-new".to_string()),
            current_provider_opencode: Some("opencode-new".to_string()),
            current_provider_openclaw: Some("openclaw-new".to_string()),
            current_provider_hermes: Some("hermes-new".to_string()),
            current_provider_agy: Some("agy-new".to_string()),
            current_provider_copilot: Some("copilot-new".to_string()),
            current_provider_zcode: Some("zcode-new".to_string()),
            skill_storage_location: SkillStorageLocation::Unified,
            webdav_backup: Some(legacy_backup.clone()),
            ..AppSettings::default()
        };

        let stale_incoming = AppSettings {
            language: Some("en".to_string()),
            relay_preferred_origin: None,
            current_provider_claude: Some("claude-stale".to_string()),
            current_provider_claude_desktop: None,
            current_provider_codex: Some("codex-stale".to_string()),
            current_provider_gemini: None,
            current_provider_grokbuild: Some("grok-stale".to_string()),
            current_provider_opencode: None,
            current_provider_openclaw: Some("openclaw-stale".to_string()),
            current_provider_hermes: None,
            current_provider_agy: Some("agy-stale".to_string()),
            current_provider_copilot: None,
            current_provider_zcode: Some("zcode-stale".to_string()),
            skill_storage_location: SkillStorageLocation::CcSwitch,
            webdav_backup: None,
            ..AppSettings::default()
        };

        let merged = merge_settings_for_save(stale_incoming.clone(), &existing);
        assert_eq!(merged.language.as_deref(), Some("en"));
        assert_eq!(
            merged.relay_preferred_origin.as_deref(),
            Some("https://sub2api.luchikey.cn")
        );
        assert_eq!(
            merged.current_provider_claude.as_deref(),
            Some("claude-new")
        );
        assert_eq!(
            merged.current_provider_claude_desktop.as_deref(),
            Some("cd-new")
        );
        assert_eq!(merged.current_provider_codex.as_deref(), Some("codex-new"));
        assert_eq!(
            merged.current_provider_gemini.as_deref(),
            Some("gemini-new")
        );
        assert_eq!(
            merged.current_provider_grokbuild.as_deref(),
            Some("grok-new")
        );
        assert_eq!(
            merged.current_provider_opencode.as_deref(),
            Some("opencode-new")
        );
        assert_eq!(
            merged.current_provider_openclaw.as_deref(),
            Some("openclaw-new")
        );
        assert_eq!(
            merged.current_provider_hermes.as_deref(),
            Some("hermes-new")
        );
        assert_eq!(merged.current_provider_agy.as_deref(), Some("agy-new"));
        assert_eq!(
            merged.current_provider_copilot.as_deref(),
            Some("copilot-new")
        );
        assert_eq!(merged.current_provider_zcode.as_deref(), Some("zcode-new"));
        assert_eq!(merged.skill_storage_location, SkillStorageLocation::Unified);
        assert_eq!(merged.webdav_backup, Some(legacy_backup));

        // Stale incoming values also cannot resurrect fields that backend reset to None/default.
        let reset_backend = AppSettings::default();
        let after_reset = merge_settings_for_save(stale_incoming, &reset_backend);
        assert_eq!(after_reset.relay_preferred_origin, None);
        assert_eq!(after_reset.current_provider_claude, None);
        assert_eq!(after_reset.current_provider_codex, None);
        assert_eq!(after_reset.current_provider_grokbuild, None);
        assert_eq!(after_reset.current_provider_openclaw, None);
        assert_eq!(after_reset.current_provider_agy, None);
        assert_eq!(after_reset.current_provider_zcode, None);
        assert_eq!(
            after_reset.skill_storage_location,
            SkillStorageLocation::CcSwitch
        );
        assert_eq!(after_reset.webdav_backup, None);
    }
}

#[tauri::command]
pub async fn get_rectifier_config(
    state: tauri::State<'_, crate::AppState>,
) -> Result<crate::proxy::types::RectifierConfig, AppError> {
    state.db.run_blocking(|db| db.get_rectifier_config()).await
}

#[tauri::command]
pub async fn set_rectifier_config(
    state: tauri::State<'_, crate::AppState>,
    config: crate::proxy::types::RectifierConfig,
) -> Result<bool, String> {
    state
        .db
        .run_blocking(move |db| db.set_rectifier_config(&config))
        .await?;
    Ok(true)
}

#[tauri::command]
pub async fn get_optimizer_config(
    state: tauri::State<'_, crate::AppState>,
) -> Result<crate::proxy::types::OptimizerConfig, AppError> {
    state.db.run_blocking(|db| db.get_optimizer_config()).await
}

#[tauri::command]
pub async fn set_optimizer_config(
    state: tauri::State<'_, crate::AppState>,
    config: crate::proxy::types::OptimizerConfig,
) -> Result<bool, String> {
    state
        .db
        .run_blocking(move |db| db.set_optimizer_config(&config))
        .await?;
    Ok(true)
}

#[tauri::command]
pub async fn get_privacy_filter_config(
    state: tauri::State<'_, crate::AppState>,
) -> Result<crate::proxy::types::PrivacyFilterConfig, AppError> {
    state
        .db
        .run_blocking(|db| db.get_privacy_filter_config())
        .await
}

#[tauri::command]
pub async fn set_privacy_filter_config(
    state: tauri::State<'_, crate::AppState>,
    config: crate::proxy::types::PrivacyFilterConfig,
) -> Result<bool, String> {
    let enabled = config.enabled;
    state
        .db
        .run_blocking(move |db| db.set_privacy_filter_config(&config))
        .await?;
    if enabled {
        // 规则编译有一次性耗时，开关打开时在后台预热，不压到第一个请求上
        std::thread::spawn(crate::proxy::privacy_filter::warm_up);
    }
    Ok(true)
}

#[tauri::command]
pub async fn get_log_config(
    state: tauri::State<'_, crate::AppState>,
) -> Result<crate::proxy::types::LogConfig, AppError> {
    state.db.run_blocking(|db| db.get_log_config()).await
}

#[tauri::command]
pub async fn set_log_config(
    state: tauri::State<'_, crate::AppState>,
    config: crate::proxy::types::LogConfig,
) -> Result<bool, String> {
    let level_filter = config.to_level_filter();
    let enabled = config.enabled;
    let level = config.level.clone();
    state
        .db
        .run_blocking(move |db| db.set_log_config(&config))
        .await?;
    log::set_max_level(level_filter);
    log::info!("日志配置已更新: enabled={}, level={}", enabled, level);
    Ok(true)
}

/// CAS 字段回滚：仅当当前存储中的值仍等于本次写入的 `expected` 时才恢复为 `previous`，
/// 防止并发 `save_settings` 交错时把另一方已生效的新值冲回旧值。
fn rollback_field_if_unchanged<T: PartialEq>(slot: &mut T, expected: &T, previous: T) -> bool {
    if slot == expected {
        *slot = previous;
        true
    } else {
        false
    }
}

#[cfg(test)]
mod cas_rollback_tests {
    use super::rollback_field_if_unchanged;

    #[test]
    fn cas_rollback_restores_only_when_current_matches_expected() {
        let mut current = Some("new-model".to_string());
        assert!(rollback_field_if_unchanged(
            &mut current,
            &Some("new-model".to_string()),
            Some("old-model".to_string()),
        ));
        assert_eq!(current, Some("old-model".to_string()));

        // 并发写入已把字段改成 third-model：本次失败回滚不得将其冲回 old-model
        let mut concurrent = Some("third-model".to_string());
        assert!(!rollback_field_if_unchanged(
            &mut concurrent,
            &Some("new-model".to_string()),
            Some("old-model".to_string()),
        ));
        assert_eq!(concurrent, Some("third-model".to_string()));
    }
}
