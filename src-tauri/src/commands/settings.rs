use crate::app_config::AppType;
use crate::error::AppError;
use tauri::{AppHandle, Emitter, Manager};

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
    // 这个开关要同时改 ~/.cursor/hooks.json，只经 set_grok_desktop_usage_enabled 改。
    incoming.grok_desktop_usage = existing.grok_desktop_usage;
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
    // 启用名单只经 set_app_managed 改（停用前要先退出路由）；全量保存带的是前端缓存里的旧值。
    incoming.managed_apps = existing.managed_apps.clone();
    // 功能开关同理，只经 set_feature_enabled 改（重新打开时要补一次同步）。
    incoming.disabled_features = existing.disabled_features.clone();
    incoming
}

/// [`set_app_managed`] 做了什么，界面据此提示。
#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppManagedChange {
    /// 名单有没有变（本来就是这个状态时为 false）
    pub changed: bool,
    /// 停用前把这个应用从路由模式切回了直连
    pub exited_route_mode: bool,
}

/// 启用或停用一个应用（应用页的开关）。
///
/// 停用：应用从界面和托盘消失，后端不再读写它的客户端文件（见 [`crate::scope`]）；库里的数据
/// 和客户端文件原样留着。在路由模式的先切回直连，否则客户端会一直指着本地地址。
///
/// 启用：把客户端里已有的供应商导进来，再把库里的 MCP、Skills 投影过去，补上停用期间错过的
/// 同步（应用里已有的同名 MCP 先认领，不会被删）；提示词以应用里的文件为准。都是尽力而为，
/// 失败只记日志。
#[tauri::command]
pub async fn set_app_managed(
    handle: tauri::AppHandle,
    state: tauri::State<'_, crate::store::AppState>,
    app: String,
    managed: bool,
) -> Result<AppManagedChange, AppError> {
    let app_type = <AppType as std::str::FromStr>::from_str(&app)?;
    let mut change = AppManagedChange::default();

    if !managed {
        if !crate::scope::app_enabled(&app_type) {
            return Ok(change);
        }
        // 先确认停得掉（至少留一个应用），再动客户端文件。
        crate::settings::get_settings().managed_apps_after(&app_type, false)?;
        if app_type.spec().route_mode && crate::mode::current::is_proxy(&app_type) {
            crate::mode::controller::exit(&state, &app_type)
                .await
                .map_err(AppError::Message)?;
            change.exited_route_mode = true;
            crate::commands::sync_grok_desktop_after_mode_change(&handle, &app_type).await;
        }
        change.changed = crate::settings::set_app_managed(&app_type, false)?;
    } else {
        change.changed = crate::settings::set_app_managed(&app_type, true)?;
        if change.changed {
            // 导入、写文件都可能等库锁或切换锁，放到阻塞线程池里跑（同 `run_db_task`）。
            let task_state = state.inner().clone();
            let task_app = app_type.clone();
            let imported = tauri::async_runtime::spawn_blocking(move || {
                import_existing_for_app(&task_state, &task_app)
            })
            .await;
            if let Err(error) = imported {
                log::warn!("启用 {app}：导入任务失败: {error}");
            }
            {
                // 逐条写 MCP 是「读 → 改 → 写回」，和切换供应商、重新同步用同一把锁（`resync_mcp_to_apps`）。
                let _guard = state
                    .proxy_service
                    .lock_switch_for_app(app_type.as_str())
                    .await;
                let task_state = state.inner().clone();
                let task_app = app_type.clone();
                match tauri::async_runtime::spawn_blocking(move || {
                    crate::services::McpService::resume_for_app(&task_state, &task_app)
                })
                .await
                {
                    Ok(Ok(())) => {}
                    Ok(Err(err)) => log::warn!("启用 {app}：写入 MCP 失败: {err}"),
                    Err(err) => log::warn!("启用 {app}：写入 MCP 任务失败: {err}"),
                }
            }
            let task_state = state.inner().clone();
            let task_app = app_type.clone();
            let projected = tauri::async_runtime::spawn_blocking(move || {
                resume_skills_and_prompts(&task_state, &task_app)
            })
            .await;
            if let Err(error) = projected {
                log::warn!("启用 {app}：写入任务失败: {error}");
            }
            if app_type == AppType::Codex {
                // 停用期间后台检查不重写模型目录，这时 Codex 可能升级过
                crate::services::provider::codex_official_models::recheck_bundled();
            }
        }
    }

    if change.changed {
        if app_type == AppType::GrokBuild {
            reconcile_grok_desktop_usage().await;
        }
        crate::tray::schedule_tray_refresh(&handle);
    }
    Ok(change)
}

/// 打开或关掉一项功能（见 [`crate::scope::Feature`]）。返回名单有没有变。
///
/// 关掉只改设置：入口从界面消失，后端不再为它读写文件，已经写进各应用的内容原样留着。路由和聚合
/// 例外：正在用的应用要先退回直连，有一个退不出来就报错、开关不变。
/// 重新打开时补上关着那段时间错过的：库里还空着就先导入；MCP、Skills 再按库里的开关写一遍
/// （提示词不写，见下）。
#[tauri::command]
pub async fn set_feature_enabled(
    handle: tauri::AppHandle,
    state: tauri::State<'_, crate::store::AppState>,
    feature: String,
    enabled: bool,
) -> Result<bool, AppError> {
    use crate::scope::Feature;

    let feature = <Feature as std::str::FromStr>::from_str(&feature)?;
    if matches!(feature, Feature::Routing | Feature::Stack) {
        let changed = if enabled {
            // 不自动进路由：要用时用户自己去供应商页切
            crate::settings::set_feature_enabled(feature, true)
        } else {
            crate::mode::controller::turn_off_feature(state.inner(), feature).await
        };
        crate::tray::schedule_tray_refresh(&handle);
        return changed;
    }
    let changed = crate::settings::set_feature_enabled(feature, enabled)?;
    if changed && feature == Feature::Usage {
        reconcile_grok_desktop_usage().await;
    }
    if !changed || !enabled {
        return Ok(changed);
    }
    match feature {
        Feature::Mcp => {
            let task_state = state.inner().clone();
            let imported = tauri::async_runtime::spawn_blocking(move || {
                crate::services::McpService::import_when_empty(&task_state)
            })
            .await;
            if let Err(error) = imported {
                log::warn!("打开 MCP 功能：导入任务失败: {error}");
            }
            // 和「立即重新同步」一样逐应用拿切换锁再写
            for app in crate::services::McpService::live_sync_apps() {
                let _guard = state.proxy_service.lock_switch_for_app(app.as_str()).await;
                let task_state = state.inner().clone();
                let task_app = app.clone();
                match tauri::async_runtime::spawn_blocking(move || {
                    crate::services::McpService::resume_for_app(&task_state, &task_app)
                })
                .await
                {
                    Ok(Ok(())) => {}
                    Ok(Err(err)) => log::warn!("打开 MCP 功能：写入 {} 失败: {err}", app.as_str()),
                    Err(err) => log::warn!("打开 MCP 功能：写入 {} 任务失败: {err}", app.as_str()),
                }
            }
        }
        Feature::Skills => {
            let db = state.db.clone();
            let synced = tauri::async_runtime::spawn_blocking(move || {
                crate::services::SkillService::resync_all_apps(&db)
            })
            .await;
            if let Err(error) = synced {
                log::warn!("打开 Skills 功能：同步任务失败: {error}");
            }
        }
        Feature::Prompts => {
            // 不重写文件：启用的那条提示词以应用里的文件为准（`PromptService::get_prompts`
            // 每次读列表都把文件里的改动回填进来），关着时手改的内容和开着时手改的一样读回来
            let task_state = state.inner().clone();
            let imported = tauri::async_runtime::spawn_blocking(move || {
                crate::services::PromptService::import_when_empty(&task_state)
            })
            .await;
            if let Err(error) = imported {
                log::warn!("打开提示词功能：导入任务失败: {error}");
            }
        }
        // 插件和授权中心关着时只隐藏入口；会话列表下次打开时现扫；用量由后台定时同步和用量页
        // 自己补上
        Feature::Plugins
        | Feature::Sessions
        | Feature::Auth
        | Feature::Usage
        | Feature::Routing
        | Feature::Stack => {}
    }
    Ok(changed)
}

/// 首启的初始设置：写下要管的应用（`None`＝全部，跳过教程时就是这样）和关掉的功能，再按
/// 这个范围跑启动时推迟的导入（`run_startup_imports`）。
///
/// 只在全新安装时可用，其他时候什么都不做，返回 false：老用户在教程里选、存过之后又改，都走 `set_app_managed` / `set_feature_enabled`，
/// 它们会处理路由模式、补同步这些这里用不到的情况。
#[tauri::command]
pub async fn complete_initial_setup(
    handle: tauri::AppHandle,
    state: tauri::State<'_, crate::store::AppState>,
    apps: Option<Vec<String>>,
    disabled_features: Vec<String>,
) -> Result<bool, AppError> {
    use std::str::FromStr;

    if !crate::scope::initial_setup_pending() {
        return Ok(false);
    }
    let apps = apps
        .map(|ids| {
            ids.iter()
                .map(|id| AppType::from_str(id))
                .collect::<Result<Vec<_>, _>>()
        })
        .transpose()?;
    let disabled = disabled_features
        .iter()
        .map(|id| crate::scope::Feature::from_str(id))
        .collect::<Result<Vec<_>, _>>()?;
    crate::settings::apply_initial_setup(apps.as_deref(), &disabled)?;
    // 并发的第二次调用（比如点了下一步又马上关教程）只写设置，导入只跑一次
    if !crate::scope::finish_initial_setup() {
        return Ok(false);
    }
    let task_state = state.inner().clone();
    if let Err(error) =
        tauri::async_runtime::spawn_blocking(move || crate::run_startup_imports(&task_state)).await
    {
        log::warn!("初始设置：导入任务失败: {error}");
    }
    reconcile_grok_desktop_usage().await;
    crate::tray::schedule_tray_refresh(&handle);
    Ok(true)
}

/// 应用或功能的开关变了：Grok Build Desktop 的用量 hook 跟着装上或去掉（尽力而为）。
async fn reconcile_grok_desktop_usage() {
    let _ = tauri::async_runtime::spawn_blocking(crate::grok_desktop_usage::reconcile_logged).await;
}

/// 用量设置里「Grok Build Desktop 用量」一行的状态。
#[tauri::command]
pub async fn get_grok_desktop_usage_status(
) -> Result<crate::grok_desktop_usage::GrokDesktopUsageStatus, AppError> {
    tauri::async_runtime::spawn_blocking(crate::grok_desktop_usage::status)
        .await
        .map_err(|e| AppError::Message(e.to_string()))
}

/// 打开或关掉 Grok Build Desktop 的用量记录（往 `~/.cursor/hooks.json` 加 / 去掉我们的 hook）。
#[tauri::command]
pub async fn set_grok_desktop_usage_enabled(enabled: bool) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || crate::grok_desktop_usage::set_enabled(enabled))
        .await
        .map_err(|e| AppError::Message(e.to_string()))?
}

/// 正在用 CC Switch 管着的应用：在路由模式、有当前供应商，或者（累加式）添加过供应商。
/// 教程默认勾选用：装在探测不到的地方（WSL、自定义路径）的也不能让用户一路点下去就停用了。
#[tauri::command]
pub async fn get_apps_in_use(
    state: tauri::State<'_, crate::store::AppState>,
) -> Result<Vec<String>, AppError> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || apps_in_use(&db))
        .await
        .map_err(|e| AppError::Message(e.to_string()))?
}

fn apps_in_use(db: &crate::database::Database) -> Result<Vec<String>, AppError> {
    use crate::mode::current::{is_proxy, provider_for, Purpose};

    let mut ids = Vec::new();
    for app in crate::scope::enabled_apps() {
        // 官方卡是启动时给每个应用都放的，不算用过
        let in_use = if app.spec().additive {
            db.has_non_official_seed_provider(&app)?
        } else {
            is_proxy(&app) || provider_for(db, &app, Purpose::InUse)?.is_some()
        };
        if in_use {
            ids.push(app.as_str().to_string());
        }
    }
    Ok(ids)
}

/// 应用刚启用：把客户端里已有的供应商导进数据库（只读客户端文件）。
fn import_existing_for_app(state: &crate::store::AppState, app: &AppType) {
    use crate::services::provider;

    let name = app.as_str();
    if provider::should_import_default_config_on_enable(state, app).unwrap_or(false) {
        if let Err(err) = provider::import_default_config(state, app.clone()) {
            log::debug!("启用 {name}：没有可导入的现有配置: {err}");
        }
    }
    if let Some(Err(err)) = provider::import_additive_providers_from_live(state, app) {
        log::warn!("启用 {name}：导入已有供应商失败: {err}");
    }
    if *app == AppType::Dsh {
        if let Err(err) = provider::initialize_dsh_profiles(state) {
            log::warn!("启用 {name}：初始化 profile 失败: {err}");
        }
    }
}

/// 应用刚启用：把库里开着的 Skills 写过去，补上停用期间错过的同步。提示词以应用里的文件
/// 为准，停用期间手改的内容不会被盖掉（见 `PromptService::resume_for_app`）。
fn resume_skills_and_prompts(state: &crate::store::AppState, app: &AppType) {
    let name = app.as_str();
    if let Err(err) = crate::services::SkillService::sync_to_app(&state.db, app) {
        log::warn!("启用 {name}：写入 Skills 失败: {err:#}");
    }
    if let Err(err) = crate::services::PromptService::resume_for_app(state, app.clone()) {
        log::warn!("启用 {name}：恢复提示词失败: {err}");
    }
}

/// 尽力而为：某一项写不进去只记日志，下次开关或编辑时还会再写。
fn reproject_qoder_edition(state: &crate::store::AppState) {
    // Skills、提示词的同步自己看功能开关和应用启用；MCP 这里直接调的是应用自己的写入，要先问一句
    if crate::scope::Feature::Mcp.enabled_for(&AppType::Qoder) {
        if let Err(err) = crate::mcp::qoder::sync_enabled(state) {
            log::warn!("切换 Qoder 版本后写入 MCP 失败: {err}");
        }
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
    if crate::scope::Feature::Mcp.enabled_for(&AppType::WorkBuddy) {
        if let Err(err) = crate::mcp::workbuddy::sync_enabled(state) {
            log::warn!("切换 WorkBuddy 版本后写入 MCP 失败: {err}");
        }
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
        crate::tray::schedule_tray_refresh(&app);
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
            // Codex 停用着就不动它的会话；重新启用后，下次启动会补迁。
            if crate::scope::app_enabled(&AppType::Codex) {
                // 后台把留在 openai 桶的会话迁进 custom 桶（仅当用户勾选了迁入既有
                // 会话，函数内部自门控）；失败时下次启动自动重试。迁完（或失败）发
                // `codex-unify-migration-finished` 事件，前端提示此刻重启 Codex。
                // LuchiKey 版：和启动、切换时一样交给后台调度，等 Codex 退出后再迁。
                // Codex 开着时一直往当前会话文件追加，迁移替换文件会丢掉它之后写的内容。
                crate::codex_history_migration::schedule_codex_history_migration(app.clone());
            }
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

/// 更新安装前等待活跃代理请求/WS 对话自然排空的最大时长。
const ACTIVE_REQUESTS_DRAIN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(90);

/// 更新排空等待进度事件名（载荷字段：`activeRequests`, `elapsedSecs`, `timeoutSecs`）。
pub const UPDATE_DRAIN_PROGRESS_EVENT: &str = "update-drain-progress";

static UPDATE_DRAIN_CONTROLLER: std::sync::Mutex<
    Option<tokio::sync::watch::Sender<Option<crate::services::proxy::ActiveRequestDrainAction>>>,
> = std::sync::Mutex::new(None);

struct UpdateDrainControllerGuard;

impl Drop for UpdateDrainControllerGuard {
    fn drop(&mut self) {
        *UPDATE_DRAIN_CONTROLLER
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
    }
}

fn register_update_drain_controller() -> (
    UpdateDrainControllerGuard,
    tokio::sync::watch::Receiver<Option<crate::services::proxy::ActiveRequestDrainAction>>,
) {
    let (tx, rx) = tokio::sync::watch::channel(None);
    *UPDATE_DRAIN_CONTROLLER
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(tx);
    (UpdateDrainControllerGuard, rx)
}

fn parse_update_drain_action(
    action: &str,
) -> Result<crate::services::proxy::ActiveRequestDrainAction, String> {
    match action.trim().to_ascii_lowercase().as_str() {
        "cancel" => Ok(crate::services::proxy::ActiveRequestDrainAction::Cancel),
        "force" => Ok(crate::services::proxy::ActiveRequestDrainAction::Force),
        _ => Err(format!("不支持的更新排空操作: {action}")),
    }
}

/// 控制正在进行的更新活跃请求排空等待：
/// - `"cancel"`：取消等待并中止本次安装（保留已下载缓存包）；
/// - `"force"`：立即结束排空等待并继续执行安装与重启。
#[tauri::command]
pub async fn control_update_drain(action: String) -> Result<(), String> {
    let parsed = parse_update_drain_action(&action)?;
    if let Some(tx) = UPDATE_DRAIN_CONTROLLER
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_ref()
    {
        let _ = tx.send(Some(parsed));
    }
    Ok(())
}

#[cfg(any(target_os = "windows", test))]
const WINDOWS_UAC_CANCELLED_PREFIX: &str = "UAC_CANCELLED:";

#[cfg(any(target_os = "windows", test))]
fn contains_error_code_1223(lower: &str) -> bool {
    let bytes = lower.as_bytes();
    let mut start = 0;
    while let Some(pos) = lower[start..].find("1223") {
        let abs = start + pos;
        let left_ok = abs == 0 || !bytes[abs - 1].is_ascii_digit();
        let right_ok = abs + 4 == bytes.len() || !bytes[abs + 4].is_ascii_digit();
        if left_ok && right_ok {
            return true;
        }
        start = abs + 4;
    }
    false
}

#[cfg(any(target_os = "windows", test))]
fn is_windows_uac_cancelled_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    contains_error_code_1223(&lower)
        || lower.contains("canceled by the user")
        || lower.contains("cancelled")
}

#[cfg(any(target_os = "windows", test))]
fn format_windows_install_error(err: &str) -> String {
    if is_windows_uac_cancelled_error(err) {
        format!(
            "{WINDOWS_UAC_CANCELLED_PREFIX} 已取消管理员权限确认（UAC），更新未安装。安装前已执行退出清理，单实例保护、代理或 Live 接管可能已暂停，请重启应用以恢复正常运行。（{err}）"
        )
    } else {
        format!(
            "Windows 更新安装失败: {err}。已恢复主窗口与托盘入口；安装前已执行退出清理，单实例保护、代理或 Live 接管可能已暂停，请重启应用后再试。"
        )
    }
}

/// Windows 更新安装失败（如取消 UAC）后的恢复重启：
/// 安装前已执行过退出清理与单实例锁释放，调用 `app.restart()` 拉起新实例恢复代理与保护。
#[tauri::command]
pub async fn restart_app_to_recover(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;
        app.restart();
    });
    Ok(())
}

fn drain_control_is_cancelled(
    rx: Option<
        &tokio::sync::watch::Receiver<Option<crate::services::proxy::ActiveRequestDrainAction>>,
    >,
) -> bool {
    rx.and_then(|rx| *rx.borrow()) == Some(crate::services::proxy::ActiveRequestDrainAction::Cancel)
}

async fn run_cancellable_pre_drain<T, Fut>(
    rx: Option<
        &mut tokio::sync::watch::Receiver<Option<crate::services::proxy::ActiveRequestDrainAction>>,
    >,
    fut: Fut,
) -> Option<T>
where
    Fut: std::future::Future<Output = T>,
{
    let Some(rx) = rx else {
        return Some(fut.await);
    };
    if *rx.borrow() == Some(crate::services::proxy::ActiveRequestDrainAction::Cancel) {
        return None;
    }
    tokio::pin!(fut);
    loop {
        tokio::select! {
            biased;
            changed = rx.changed() => {
                if *rx.borrow() == Some(crate::services::proxy::ActiveRequestDrainAction::Cancel) {
                    return None;
                }
                if changed.is_err() {
                    return Some(fut.await);
                }
            }
            output = &mut fut => {
                return Some(output);
            }
        }
    }
}

fn should_reuse_fresh_inflight_pending(
    prev_pending: Option<&str>,
    next_pending: Option<&str>,
) -> bool {
    next_pending.is_some() && (prev_pending.is_none() || next_pending != prev_pending)
}

/// 下载并安装应用更新，然后由后端直接重启应用。
///
/// 自动更新已经在后台下好同一版本时，安装前撤回校验仅给 5s 短超时，超时或离线直接
/// 放行已验签的 `PENDING` 包（见 `app_update`）；若后台恰好正在下载，先等在途下载
/// 落盘并直接复用已校验版本，避免重跑全套 `check_for_update`；`wait_for_active == Some(true)`
/// 时在停机清理前先等待活跃请求排空（最长 90s，可经 `control_update_drain` 在预排空与排空全流程中随时取消或强装）。
#[tauri::command]
pub async fn install_update_and_restart(
    app: AppHandle,
    wait_for_active: Option<bool>,
) -> Result<bool, String> {
    if !crate::edition::SELF_UPDATE_ENABLED || !crate::app_update::auto_install_supported() {
        return Ok(false);
    }
    let wait_for_active = wait_for_active.unwrap_or(false);
    // 弹窗、关于页、托盘可能先后点了安装：第二次直接拒绝，避免两次安装同时替换应用、做退出清理
    let Some(_installing) = crate::app_update::begin_install() else {
        return Err("正在安装更新，请稍候".to_string());
    };
    // 只要开启 wait_for_active，拿到安装权后立即注册排空控制器，避免在预排空阶段
    // （等待在途下载、5s 撤回校验、下载安装包）丢失前端发来的 cancel / force 信号。
    let (drain_guard, mut drain_rx) = if wait_for_active {
        let (guard, rx) = register_update_drain_controller();
        (Some(guard), Some(rx))
    } else {
        (None, None)
    };
    let prev_pending_version = crate::app_update::pending_version();
    if crate::app_update::is_downloading() {
        log::info!("检测到后台更新正在下载，先等待在途下载完成以直接复用已校验版本");
        let Some(next_pending_version) = run_cancellable_pre_drain(
            drain_rx.as_mut(),
            crate::app_update::wait_for_any_inflight_download(std::time::Duration::from_secs(600)),
        )
        .await
        else {
            log::info!("用户在等待在途后台下载阶段取消了更新安装");
            return Ok(false);
        };
        if should_reuse_fresh_inflight_pending(
            prev_pending_version.as_deref(),
            next_pending_version.as_deref(),
        ) {
            if let Some((update, bytes)) = crate::app_update::take_any_pending() {
                log::info!(
                    "在途后台更新下载已完成，直接复用已校验版本: {}",
                    update.version
                );
                return install_and_restart(app, update, bytes, drain_guard, drain_rx).await;
            }
        }
    }
    let checked = if crate::app_update::pending_version().is_some() {
        let Some(revocation) = run_cancellable_pre_drain(
            drain_rx.as_mut(),
            crate::app_update::check_for_update_for_pending(&app),
        )
        .await
        else {
            log::info!("用户在安装前撤回校验阶段取消了更新安装");
            return Ok(false);
        };
        match revocation {
            crate::app_update::PendingRevocationOutcome::Checked(update) => Some(update),
            crate::app_update::PendingRevocationOutcome::RevokedOrUpToDate => None,
            crate::app_update::PendingRevocationOutcome::FallbackToPending { reason } => {
                if drain_control_is_cancelled(drain_rx.as_ref()) {
                    log::info!("用户在安装前撤回校验阶段取消了更新安装");
                    return Ok(false);
                }
                if let Some((update, bytes)) = crate::app_update::take_any_pending() {
                    log::warn!(
                        "安装前短超时撤回校验未完成（{reason}），直接放行已验签的 {}",
                        update.version
                    );
                    return install_and_restart(app, update, bytes, drain_guard, drain_rx).await;
                }
                return Err(reason);
            }
        }
    } else {
        let Some(check_res) =
            run_cancellable_pre_drain(drain_rx.as_mut(), crate::app_update::check_for_update(&app))
                .await
        else {
            log::info!("用户在检查更新阶段取消了更新安装");
            return Ok(false);
        };
        match check_res {
            Ok(update) => update,
            Err(e) => {
                if drain_control_is_cancelled(drain_rx.as_ref()) {
                    log::info!("用户在检查更新阶段取消了更新安装");
                    return Ok(false);
                }
                if let Some((update, bytes)) = crate::app_update::take_any_pending() {
                    log::warn!("检查更新失败（{e}），改装已下载的 {}", update.version);
                    return install_and_restart(app, update, bytes, drain_guard, drain_rx).await;
                }
                return Err(e);
            }
        }
    };
    let Some(update) = checked else {
        // 已是最新（下好的版本被撤回了）：缓存的包不能再装，提示和托盘入口一起收起
        crate::app_update::discard_pending(&app);
        return Ok(false);
    };

    if drain_control_is_cancelled(drain_rx.as_ref()) {
        log::info!("用户在下载安装包前取消了更新安装");
        return Ok(false);
    }

    let cached = match crate::app_update::take_pending_bytes_for(&update.version) {
        Some(pending) => Some(pending),
        None => {
            // 若后台恰好在下载同一个版本，等待其完成并直接复用，避免重复拉取 15~20 MB 安装包
            let Some(()) = run_cancellable_pre_drain(
                drain_rx.as_mut(),
                crate::app_update::wait_for_inflight_download(
                    &update.version,
                    std::time::Duration::from_secs(600),
                ),
            )
            .await
            else {
                log::info!("用户在等待同版本下载阶段取消了更新安装");
                return Ok(false);
            };
            crate::app_update::take_pending_bytes_for(&update.version)
        }
    };

    let (update, bytes) = match cached {
        Some((pending_update, bytes)) => {
            log::info!("使用已下载的应用更新: {}", pending_update.version);
            (pending_update, bytes)
        }
        None => {
            if drain_control_is_cancelled(drain_rx.as_ref()) {
                log::info!("用户在开始下载更新包前取消了更新安装");
                return Ok(false);
            }
            log::info!("开始下载应用更新: {}", update.version);
            let Some(download_res) = run_cancellable_pre_drain(
                drain_rx.as_mut(),
                crate::app_update::download_update_bytes(&app, update),
            )
            .await
            else {
                log::info!("用户在下载安装包阶段取消了更新安装");
                return Ok(false);
            };
            download_res?
        }
    };

    install_and_restart(app, update, bytes, drain_guard, drain_rx).await
}

/// macOS 更新会原地替换 `.app` bundle。如果先返回前端、再让旧 WebView 调
/// `process.relaunch()`，旧进程可能已经处在 bundle 被替换后的不稳定窗口期。
/// 这里把退出清理、安装和重启串在同一个后端流程中，避免依赖旧前端继续执行。
async fn install_and_restart(
    app: AppHandle,
    update: tauri_plugin_updater::Update,
    bytes: Vec<u8>,
    drain_guard: Option<UpdateDrainControllerGuard>,
    drain_rx: Option<
        tokio::sync::watch::Receiver<Option<crate::services::proxy::ActiveRequestDrainAction>>,
    >,
) -> Result<bool, String> {
    if drain_control_is_cancelled(drain_rx.as_ref()) {
        log::info!("进入安装阶段前检测到用户已取消更新排空等待，中止本次安装");
        crate::app_update::restore_pending(update, bytes);
        return Ok(false);
    }
    crate::app_update::verify_update_signature_version(&update.signature, &update.version)?;
    if let Some(drain_rx) = drain_rx {
        if let Some(state) = app.try_state::<crate::store::AppState>() {
            log::info!(
                "等待活跃代理请求与 WS 对话排空后再安装更新（最长 {}s）",
                ACTIVE_REQUESTS_DRAIN_TIMEOUT.as_secs()
            );
            let outcome = state
                .proxy_service
                .wait_for_active_requests_drain_controlled(
                    ACTIVE_REQUESTS_DRAIN_TIMEOUT,
                    Some(drain_rx),
                    |progress| {
                        let _ = app.emit(UPDATE_DRAIN_PROGRESS_EVENT, progress);
                    },
                )
                .await;
            drop(drain_guard);
            match outcome {
                crate::services::proxy::ActiveRequestDrainOutcome::Drained => {
                    log::info!("活跃请求已全部排空，开始安装应用更新");
                }
                crate::services::proxy::ActiveRequestDrainOutcome::Forced { remaining } => {
                    log::warn!(
                        "用户选择跳过排空等待（剩余 {remaining} 条活跃请求），立即继续安装与重启"
                    );
                }
                crate::services::proxy::ActiveRequestDrainOutcome::TimedOut { remaining } => {
                    log::warn!(
                        "等待活跃请求排空超时（{}s，剩余 {} 条），继续执行更新安装与重启",
                        ACTIVE_REQUESTS_DRAIN_TIMEOUT.as_secs(),
                        remaining
                    );
                }
                crate::services::proxy::ActiveRequestDrainOutcome::Cancelled { remaining } => {
                    log::info!(
                        "用户已取消等待活跃请求排空（剩余 {remaining} 条），中止本次更新安装"
                    );
                    crate::app_update::restore_pending(update, bytes);
                    return Ok(false);
                }
            }
        } else {
            drop(drain_guard);
        }
    } else {
        drop(drain_guard);
    }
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
            crate::tray::schedule_tray_refresh(&app);
            if let Some(window) = app.get_webview_window("main") {
                crate::tray::reveal_main_window(&window, "update-install-failed");
            }
            return Err(format_windows_install_error(&e));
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

/// 自动更新的状态：能不能自动安装、是否在下载、已下好待装的版本、实时活跃连接数。
#[tauri::command]
pub async fn get_auto_update_status(
    state: tauri::State<'_, crate::store::AppState>,
) -> Result<crate::app_update::AutoUpdateStatus, String> {
    Ok(crate::app_update::snapshot(state.inner()).await)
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
            grok_desktop_usage: false,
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
        assert!(!merged.grok_desktop_usage);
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

    #[test]
    #[serial_test::serial]
    fn frontend_save_keeps_app_and_feature_changes_made_after_the_merge() {
        use crate::app_config::AppType;
        use crate::settings;

        let _home = crate::test_support::TestHome::new();
        let merged = merge_settings_for_save(
            settings::get_settings_for_frontend(),
            &settings::get_settings(),
        );
        // 合并快照之后、落盘之前停用了 Codex、关掉了 MCP
        assert!(settings::set_app_managed(&AppType::Codex, false).unwrap());
        assert!(settings::set_feature_enabled(crate::scope::Feature::Mcp, false).unwrap());
        settings::update_settings_from_frontend(merged).unwrap();
        assert!(!settings::get_settings().manages(&AppType::Codex));
        assert!(settings::get_settings().manages(&AppType::Claude));
        assert!(settings::feature_disabled(crate::scope::Feature::Mcp));
    }

    #[test]
    fn full_save_cannot_change_the_disabled_features_list() {
        let existing = AppSettings {
            disabled_features: Some(vec!["mcp".into()]),
            ..AppSettings::default()
        };
        // 前端缓存里是旧名单：整份保存不改它，只有 set_feature_enabled 能改。
        for stale in [None, Some(vec!["skills".to_string()])] {
            let incoming = AppSettings {
                disabled_features: stale,
                ..AppSettings::default()
            };
            assert_eq!(
                merge_settings_for_save(incoming, &existing).disabled_features,
                existing.disabled_features
            );
        }
    }

    #[test]
    fn full_save_cannot_change_the_managed_apps_list() {
        let existing = AppSettings {
            managed_apps: Some(vec!["claude".into(), "codex".into()]),
            ..AppSettings::default()
        };
        // 前端缓存里是旧名单（或没有名单）：整份保存不改它，只有 set_app_managed 能改。
        for stale in [None, Some(vec!["claude".to_string()])] {
            let incoming = AppSettings {
                managed_apps: stale,
                ..AppSettings::default()
            };
            assert_eq!(
                merge_settings_for_save(incoming, &existing).managed_apps,
                existing.managed_apps
            );
        }
    }

    #[test]
    fn windows_uac_cancelled_error_classification_and_prefix() {
        use super::{
            format_windows_install_error, is_windows_uac_cancelled_error,
            WINDOWS_UAC_CANCELLED_PREFIX,
        };

        for uac_err in [
            "The operation was canceled by the user. (os error 1223)",
            "os error 1223",
            "failed to launch installer: error 1223",
            "User Cancelled elevation prompt",
            "ERROR_CANCELLED while spawning msiexec",
            "ShellExecuteEx failed: Canceled by the user",
        ] {
            assert!(
                is_windows_uac_cancelled_error(uac_err),
                "should classify as UAC cancel: {uac_err}"
            );
            let formatted = format_windows_install_error(uac_err);
            assert!(
                formatted.starts_with(WINDOWS_UAC_CANCELLED_PREFIX),
                "expected UAC_CANCELLED: prefix for {uac_err}, got: {formatted}"
            );
            assert!(formatted.contains(uac_err));
        }

        for non_uac_err in [
            "Access is denied. (os error 5)",
            "There is not enough space on the disk. (os error 112)",
            "failed to bind port 12230",
            "installer exited with code 91223",
        ] {
            assert!(
                !is_windows_uac_cancelled_error(non_uac_err),
                "must not misclassify non-UAC error: {non_uac_err}"
            );
            let formatted = format_windows_install_error(non_uac_err);
            assert!(
                !formatted.starts_with(WINDOWS_UAC_CANCELLED_PREFIX),
                "unexpected UAC_CANCELLED: prefix for {non_uac_err}, got: {formatted}"
            );
            assert!(formatted.contains("Windows 更新安装失败"));
        }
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
    let mut config = state
        .db
        .run_blocking(|db| db.get_privacy_filter_config())
        .await?;
    crate::proxy::privacy_filter::normalize_config(&mut config);
    Ok(config)
}

#[tauri::command]
pub async fn set_privacy_filter_config(
    state: tauri::State<'_, crate::AppState>,
    mut config: crate::proxy::types::PrivacyFilterConfig,
) -> Result<bool, String> {
    crate::proxy::privacy_filter::normalize_config(&mut config);
    let errors = crate::proxy::privacy_filter::validate_config(&config);
    if let Some(first) = errors.first() {
        return Err(format!("{}: {}", first.rule_id, first.message));
    }
    let config_for_save = config.clone();
    state
        .db
        .run_blocking(move |db| db.set_privacy_filter_config(&config_for_save))
        .await?;
    if config.enabled {
        // 规则编译有一次性耗时，仅在总开关开启时后台预热，不压到第一个请求上
        std::thread::spawn(move || {
            crate::proxy::privacy_filter::warm_up_with_config(config);
        });
    }
    Ok(true)
}

#[tauri::command]
pub async fn get_privacy_filter_builtin_rules(
) -> Result<Vec<crate::proxy::types::PrivacyBuiltinRuleInfo>, String> {
    tokio::task::spawn_blocking(crate::proxy::privacy_filter::builtin_rules)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn preview_privacy_filter(
    config: crate::proxy::types::PrivacyFilterConfig,
    sample_text: String,
    language: Option<String>,
) -> Result<crate::proxy::types::PrivacyFilterPreviewResult, String> {
    tokio::task::spawn_blocking(move || {
        let lang = language.unwrap_or_else(crate::tray::tray_language);
        let placeholders = crate::proxy::privacy_filter::Placeholders::for_language(&lang);
        crate::proxy::privacy_filter::preview(&config, &sample_text, placeholders)
    })
    .await
    .map_err(|e| e.to_string())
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

#[cfg(test)]
mod enable_later_tests {
    use std::sync::Arc;

    use super::{import_existing_for_app, resume_skills_and_prompts};
    use crate::app_config::AppType;
    use crate::database::Database;
    use crate::scope::Feature;
    use crate::services::McpService;
    use crate::store::AppState;
    use crate::test_support::TestHome;

    /// 全新安装时只选了 Claude Code，别的应用里也已经有用户自己的配置。
    fn only_claude_chosen(home: &TestHome) -> AppState {
        for (path, text) in [
            (
                ".claude.json",
                r#"{"mcpServers":{"shared":{"type":"stdio","command":"npx"}}}"#,
            ),
            (
                ".claude/settings.json",
                r#"{"env":{"ANTHROPIC_BASE_URL":"https://a.example","ANTHROPIC_AUTH_TOKEN":"key-a"}}"#,
            ),
            (".codex/auth.json", r#"{"OPENAI_API_KEY":"key-codex"}"#),
            (
                ".codex/config.toml",
                r#"model_provider = "relay"

[model_providers.relay]
name = "relay"
base_url = "https://relay.example/v1"
wire_api = "responses"

[mcp_servers.shared]
command = "npx"

[mcp_servers.own]
command = "own"
"#,
            ),
            (".gemini/.env", "GEMINI_API_KEY=key-gemini\n"),
            (
                ".gemini/settings.json",
                r#"{"mcpServers":{"shared":{"command":"npx"},"own":{"command":"own"}}}"#,
            ),
            (
                ".grok/config.toml",
                "[mcp_servers.shared]\ncommand = \"npx\"\n\n[mcp_servers.own]\ncommand = \"own\"\n",
            ),
            (
                ".config/opencode/opencode.json",
                r#"{"mcp":{"shared":{"type":"local","command":["npx"]},"own":{"type":"local","command":["own"]}}}"#,
            ),
            (
                ".hermes/config.yaml",
                "mcp_servers:\n  shared:\n    command: npx\n  own:\n    command: own\n",
            ),
        ] {
            let file = home.path().join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
        }
        let state = AppState::new(Arc::new(Database::memory().unwrap()));
        crate::settings::apply_initial_setup(Some(&[AppType::Claude]), &[]).unwrap();
        crate::run_startup_imports(&state);
        state
    }

    /// `set_app_managed(app, true)` 里碰数据库和客户端文件的那几步。
    fn enable(state: &AppState, app: &AppType) {
        assert!(crate::settings::set_app_managed(app, true).unwrap());
        import_existing_for_app(state, app);
        McpService::resume_for_app(state, app).unwrap();
        resume_skills_and_prompts(state, app);
    }

    fn mcp_ids(home: &TestHome, path: &str) -> (bool, bool) {
        let text = std::fs::read_to_string(home.path().join(path)).unwrap();
        (text.contains("shared"), text.contains("own"))
    }

    #[test]
    #[serial_test::serial]
    fn enabling_an_app_later_keeps_its_own_mcp_servers() {
        let home = TestHome::new();
        let state = only_claude_chosen(&home);

        for (app, path) in [
            (AppType::Codex, ".codex/config.toml"),
            (AppType::Gemini, ".gemini/settings.json"),
            (AppType::GrokBuild, ".grok/config.toml"),
            (AppType::OpenCode, ".config/opencode/opencode.json"),
            (AppType::Hermes, ".hermes/config.yaml"),
        ] {
            let name = app.as_str();
            enable(&state, &app);
            assert_eq!(mcp_ids(&home, path), (true, true), "{name}");
            // 以后切换供应商还会再投影一次，同样不能删
            McpService::sync_enabled_for_app(&state, &app).unwrap();
            assert_eq!(mcp_ids(&home, path), (true, true), "{name}");

            let servers = McpService::get_all_servers(&state).unwrap();
            assert!(servers["shared"].apps.is_enabled_for(&app), "{name}");
            // 应用里独有的留给 MCP 页提示导入
            assert!(!servers.contains_key("own"), "{name}");
        }
    }

    fn claude_only_skill(id: &str, directory: &str) -> crate::app_config::InstalledSkill {
        crate::app_config::InstalledSkill {
            id: id.into(),
            name: directory.into(),
            description: None,
            directory: directory.into(),
            repo_host: None,
            repo_owner: None,
            repo_name: None,
            repo_branch: None,
            readme_url: None,
            apps: crate::app_config::SkillApps::only(&AppType::Claude),
            installed_at: 1,
            content_hash: None,
            updated_at: 0,
        }
    }

    #[test]
    #[serial_test::serial]
    fn enabling_an_app_later_keeps_its_own_skill_of_the_same_name() {
        use crate::services::SkillService;

        let home = TestHome::new();
        let state = only_claude_chosen(&home);
        let write = |path: &str, text: &str| {
            let file = home.path().join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
        };
        // 只启用 Claude 时装了 foo、bar。Codex 里有用户自己的 foo；bar 是以前同步过去的副本
        for name in ["foo", "bar"] {
            write(
                &format!(".luchikey-switch/skills/{name}/SKILL.md"),
                "managed",
            );
            state
                .db
                .save_skill(&claude_only_skill(&format!("local:{name}"), name))
                .unwrap();
        }
        write(".codex/skills/foo/SKILL.md", "user copy");
        write(".codex/skills/foo/notes.txt", "only here");
        write(".codex/skills/bar/SKILL.md", "managed");
        let notes = home.path().join(".codex/skills/foo/notes.txt");

        enable(&state, &AppType::Codex);
        assert!(notes.exists(), "启用后");
        assert!(
            !home.path().join(".codex/skills/bar").exists(),
            "LuchiKey 放的、已关掉的副本照常清理"
        );
        // 以后切换供应商还会再同步一次
        SkillService::sync_to_app(&state.db, &AppType::Codex).unwrap();
        assert!(notes.exists(), "再次同步后");
        // 没给 Codex 勾选，卸载也不该带走它自己的
        SkillService::uninstall(&state.db, "local:foo").unwrap();
        assert!(notes.exists(), "卸载后");
        assert!(!home.path().join(".luchikey-switch/skills/foo").exists());
    }

    #[test]
    #[serial_test::serial]
    fn apps_in_use_leave_out_the_official_seeds() {
        let home = TestHome::new();
        let state = AppState::new(Arc::new(Database::memory().unwrap()));
        state.db.init_default_official_providers().unwrap();
        assert!(super::apps_in_use(&state.db).unwrap().is_empty());

        // 官方卡被设为当前＝在用；累加式应用看有没有添加过供应商
        crate::settings::set_current_provider(&AppType::Codex, Some("codex-official")).unwrap();
        state
            .db
            .save_provider(
                &AppType::OpenCode,
                &crate::provider::Provider::with_id(
                    "mine".into(),
                    "Mine".into(),
                    serde_json::json!({}),
                    None,
                ),
            )
            .unwrap();
        assert_eq!(
            super::apps_in_use(&state.db).unwrap(),
            ["codex", "opencode"]
        );
        drop(home);
    }

    #[test]
    #[serial_test::serial]
    fn turning_mcp_back_on_keeps_servers_of_apps_enabled_meanwhile() {
        let home = TestHome::new();
        let state = only_claude_chosen(&home);

        crate::settings::set_feature_enabled(Feature::Mcp, false).unwrap();
        enable(&state, &AppType::Codex);
        let shared = &McpService::get_all_servers(&state).unwrap()["shared"];
        assert!(!shared.apps.codex, "MCP 关着时不认领");

        crate::settings::set_feature_enabled(Feature::Mcp, true).unwrap();
        for app in McpService::live_sync_apps() {
            McpService::resume_for_app(&state, &app).unwrap();
        }
        assert_eq!(mcp_ids(&home, ".codex/config.toml"), (true, true));
    }

    #[test]
    #[serial_test::serial]
    fn enabling_an_app_later_imports_its_provider_despite_the_official_seed() {
        let home = TestHome::new();
        let state = only_claude_chosen(&home);
        let ids = |app: &AppType| {
            let mut ids: Vec<_> = state
                .db
                .get_all_providers(app)
                .unwrap()
                .into_keys()
                .collect();
            ids.sort();
            ids
        };

        for (app, seed, key) in [
            (AppType::Codex, "codex-official", "key-codex"),
            (AppType::Gemini, "gemini-official", "key-gemini"),
        ] {
            assert_eq!(ids(&app), [seed]);
            enable(&state, &app);
            assert_eq!(ids(&app).len(), 2);
            let imported = state.db.get_provider_by_id("default", &app).unwrap();
            assert!(imported.unwrap().settings_config.to_string().contains(key));
            assert_eq!(
                crate::settings::get_current_provider(&app).as_deref(),
                Some("default")
            );
        }
    }

    #[test]
    #[serial_test::serial]
    fn re_enabling_an_app_on_its_official_card_imports_nothing() {
        let home = TestHome::new();
        let state = only_claude_chosen(&home);
        let app = AppType::Codex;
        // 停用前用的就是官方卡
        state
            .db
            .set_current_provider(&app, "codex-official")
            .unwrap();
        crate::settings::set_current_provider(&app, Some("codex-official")).unwrap();

        enable(&state, &app);

        assert_eq!(state.db.get_all_providers(&app).unwrap().len(), 1);
        assert_eq!(
            crate::settings::get_current_provider(&app).as_deref(),
            Some("codex-official")
        );
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn control_update_drain_dispatches_cancel_and_force_and_rejects_unknown() {
        // 无在途排空时保持幂等成功，不误报错误
        super::control_update_drain("cancel".to_string())
            .await
            .expect("cancel without active drain is a no-op");
        super::control_update_drain("force".to_string())
            .await
            .expect("force without active drain is a no-op");
        assert!(super::control_update_drain("unknown".to_string())
            .await
            .is_err());

        // 有在途排空时能立即投递 cancel / force，并在 guard 释放后自动清理
        {
            let (_guard, mut rx) = super::register_update_drain_controller();
            super::control_update_drain("cancel".to_string())
                .await
                .unwrap();
            rx.changed().await.unwrap();
            assert_eq!(
                *rx.borrow(),
                Some(crate::services::proxy::ActiveRequestDrainAction::Cancel)
            );
        }
        {
            let (_guard, mut rx) = super::register_update_drain_controller();
            super::control_update_drain("FORCE".to_string())
                .await
                .unwrap();
            rx.changed().await.unwrap();
            assert_eq!(
                *rx.borrow(),
                Some(crate::services::proxy::ActiveRequestDrainAction::Force)
            );
        }
        assert!(
            super::UPDATE_DRAIN_CONTROLLER.lock().unwrap().is_none(),
            "controller guard drop must clear global sender"
        );
    }

    #[test]
    fn fresh_inflight_pending_reuse_predicate_distinguishes_fresh_vs_stale_cache() {
        assert!(super::should_reuse_fresh_inflight_pending(
            None,
            Some("1.0.81")
        ));
        assert!(super::should_reuse_fresh_inflight_pending(
            Some("1.0.80"),
            Some("1.0.81")
        ));
        assert!(!super::should_reuse_fresh_inflight_pending(
            Some("1.0.80"),
            Some("1.0.80")
        ));
        assert!(!super::should_reuse_fresh_inflight_pending(None, None));
        assert!(!super::should_reuse_fresh_inflight_pending(
            Some("1.0.80"),
            None
        ));
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn pre_drain_cancel_and_force_signals_are_preserved_across_async_stages() {
        use std::time::Duration;

        // 1. Pre-drain Cancel arrives while waiting on a slow async stage -> aborts immediately.
        {
            let (_guard, mut rx) = super::register_update_drain_controller();
            let started = tokio::time::Instant::now();
            let cancel_task = tokio::spawn(async {
                tokio::time::sleep(Duration::from_millis(30)).await;
                super::control_update_drain("cancel".to_string())
                    .await
                    .unwrap();
            });
            let stage_result = super::run_cancellable_pre_drain(Some(&mut rx), async {
                tokio::time::sleep(Duration::from_secs(10)).await;
                "should_not_complete"
            })
            .await;
            cancel_task.await.unwrap();
            assert_eq!(stage_result, None, "pre-drain cancel must abort slow stage");
            assert!(
                started.elapsed() < Duration::from_secs(1),
                "pre-drain cancel must wake immediately, elapsed={:?}",
                started.elapsed()
            );
            assert!(super::drain_control_is_cancelled(Some(&rx)));
        }

        // 2. Pre-drain Force arrives during an async stage -> does NOT cancel the stage and remains stored in rx!
        {
            let (_guard, mut rx) = super::register_update_drain_controller();
            let force_task = tokio::spawn(async {
                tokio::time::sleep(Duration::from_millis(20)).await;
                super::control_update_drain("force".to_string())
                    .await
                    .unwrap();
            });
            let stage_result = super::run_cancellable_pre_drain(Some(&mut rx), async {
                tokio::time::sleep(Duration::from_millis(60)).await;
                "checked_ok"
            })
            .await;
            force_task.await.unwrap();
            assert_eq!(
                stage_result,
                Some("checked_ok"),
                "pre-drain force must let check finish and carry Force into drain wait"
            );
            assert!(!super::drain_control_is_cancelled(Some(&rx)));
            assert_eq!(
                *rx.borrow(),
                Some(crate::services::proxy::ActiveRequestDrainAction::Force)
            );
        }
    }
}
