use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use tauri::{Emitter, Manager};

use crate::app_config::AppType;
use crate::commands::agy_account::AgyAccountState;
use crate::commands::claude_account::ClaudeAccountState;
use crate::commands::codebuddy_account::CodebuddyAccountState;
use crate::commands::codex_oauth::CodexOAuthState;
use crate::commands::copilot::CopilotAuthState;
use crate::commands::workbuddy_account::{run_workbuddy, WorkBuddyAccountState};
use crate::commands::xai_oauth::XaiOAuthState;
use crate::database::Database;
use crate::services::provider::official_account_cards::{
    ensure_agy_native_login_card, reconcile_agy_official_current, release_hidden_current,
    sync_app_cards, OfficialAccountEntry, OFFICIAL_CARD_APPS,
};
use crate::store::AppState;

// 不看启用：按 AppType 枚举下标分配定长内存槽位，不读写停用应用
const APP_TYPE_SLOTS: usize = AppType::ALL.len();

/// 每个应用的官方卡片/供应商写版本：任何供应商表写入或外部官方卡片变更都会递增，
/// 让 `get_providers` 读路径能够识别是否已同步干净，避免重复抢占 `lock_switch_for_app`。
static OFFICIAL_CARDS_VERSIONS: [AtomicU64; APP_TYPE_SLOTS] =
    [const { AtomicU64::new(0) }; APP_TYPE_SLOTS];

struct CleanSyncSnapshot {
    db: Weak<Database>,
    accounts: Vec<OfficialAccountEntry>,
    edition: Option<crate::workbuddy_config::WorkBuddyEdition>,
    agy_current_account_id: Option<String>,
    agy_enabled: bool,
    cards_version: u64,
}

fn clean_sync_snapshots() -> &'static Mutex<Vec<Option<CleanSyncSnapshot>>> {
    static SNAPSHOTS: OnceLock<Mutex<Vec<Option<CleanSyncSnapshot>>>> = OnceLock::new();
    SNAPSHOTS.get_or_init(|| Mutex::new((0..APP_TYPE_SLOTS).map(|_| None).collect()))
}

pub(crate) fn mark_official_cards_dirty(app_type: &AppType) {
    OFFICIAL_CARDS_VERSIONS[app_type.clone() as usize].fetch_add(1, Ordering::AcqRel);
}

pub(crate) fn mark_all_official_cards_dirty() {
    for version in &OFFICIAL_CARDS_VERSIONS {
        version.fetch_add(1, Ordering::AcqRel);
    }
}

fn official_cards_version(app_type: &AppType) -> u64 {
    OFFICIAL_CARDS_VERSIONS[app_type.clone() as usize].load(Ordering::Acquire)
}

fn current_agy_sync_context(app_type: &AppType) -> (bool, Option<String>) {
    let agy_enabled = *app_type == AppType::Agy && crate::scope::app_enabled(app_type);
    let agy_current_account_id = agy_enabled
        .then(|| {
            crate::services::agy_account::last_known_status()
                .and_then(|status| status.current_account_id)
        })
        .flatten();
    (agy_enabled, agy_current_account_id)
}

fn is_clean_sync_snapshot(
    db: &Arc<Database>,
    app_type: &AppType,
    accounts: &[OfficialAccountEntry],
    edition: Option<crate::workbuddy_config::WorkBuddyEdition>,
    agy_current_account_id: Option<&str>,
    agy_enabled: bool,
    cards_version: u64,
) -> bool {
    let idx = app_type.clone() as usize;
    let db_weak = Arc::downgrade(db);
    let guard = clean_sync_snapshots()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let Some(snapshot) = guard.get(idx).and_then(Option::as_ref) else {
        return false;
    };
    snapshot.db.ptr_eq(&db_weak)
        && snapshot.cards_version == cards_version
        && snapshot.edition == edition
        && snapshot.agy_enabled == agy_enabled
        && snapshot.agy_current_account_id.as_deref() == agy_current_account_id
        && snapshot.accounts == accounts
}

fn record_clean_sync_snapshot(app_type: &AppType, snapshot: Option<CleanSyncSnapshot>) {
    let idx = app_type.clone() as usize;
    let mut guard = clean_sync_snapshots()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(slot) = guard.get_mut(idx) {
        *slot = snapshot;
    }
}

fn emit_official_cards_updated_only<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    app_type: &AppType,
) {
    let _ = app.emit(
        "official-account-cards-updated",
        serde_json::json!({ "appType": app_type.as_str() }),
    );
}

pub(crate) fn emit_official_cards_updated<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    app_type: &AppType,
) {
    mark_official_cards_dirty(app_type);
    emit_official_cards_updated_only(app, app_type);
}

/// 供高频只读命令 `get_providers` 使用的快路径：若本机账号集合、版本脏标与 Agy/WorkBuddy
/// 上下文均与上次成功同步一致，直接返回当前账号列表，免抢 `lock_switch_for_app` 且跳过重复
/// 的 SQLite 同步扫描；否则回退到加锁完整同步。
pub(super) async fn sync_saved_accounts_for_read<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    state: &AppState,
    app_type: &AppType,
) -> Result<Vec<OfficialAccountEntry>, String> {
    if crate::services::provider::official_account_cards::auth_provider_for_app(app_type).is_none()
    {
        return Ok(Vec::new());
    }
    let Some(accounts) = collect_saved_official_accounts(app, app_type, None).await else {
        return Ok(Vec::new());
    };
    let effective_edition =
        (*app_type == AppType::WorkBuddy).then(crate::workbuddy_config::current_edition);
    let (agy_enabled, agy_current_account_id) = current_agy_sync_context(app_type);
    let cards_version = official_cards_version(app_type);
    if is_clean_sync_snapshot(
        &state.db,
        app_type,
        &accounts,
        effective_edition,
        agy_current_account_id.as_deref(),
        agy_enabled,
        cards_version,
    ) {
        return Ok(accounts);
    }
    let (synced_accounts, _) = sync_saved_accounts(app, state, app_type, None, false).await?;
    Ok(synced_accounts)
}

/// Read the account list under the same lock as explicit removal so an older snapshot
/// cannot recreate a card after its account has been deleted. The count covers created cards and
/// a direct pointer moved off a hidden card.
pub(super) async fn sync_saved_accounts<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    state: &AppState,
    app_type: &AppType,
    edition: Option<crate::workbuddy_config::WorkBuddyEdition>,
    adopt_unbound_official: bool,
) -> Result<(Vec<OfficialAccountEntry>, usize), String> {
    if crate::services::provider::official_account_cards::auth_provider_for_app(app_type).is_none()
    {
        return Ok((Vec::new(), 0));
    }
    let guard = state
        .proxy_service
        .lock_switch_for_app(app_type.as_str())
        .await;
    // Without a readable account list nothing is known about which accounts are gone.
    let Some(accounts) = collect_saved_official_accounts(app, app_type, edition).await else {
        return Ok((Vec::new(), 0));
    };
    let effective_edition = (*app_type == AppType::WorkBuddy)
        .then(|| edition.unwrap_or_else(crate::workbuddy_config::current_edition));
    // Antigravity 停用着就不对齐直连指针：对齐要读它的客户端文件
    let (agy_enabled, agy_current_account_id) = current_agy_sync_context(app_type);
    let version_before = official_cards_version(app_type);
    let db = state.db.clone();
    let app_type = app_type.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let created = sync_app_cards(&db, &app_type, &accounts)?;
        let released = release_hidden_current(&db, &app_type, &accounts)?;
        let native = app_type == AppType::Agy
            && ensure_agy_native_login_card(&db, |id| {
                accounts.iter().any(|account| account.id.trim() == id)
            })?;
        let reconciled = app_type == AppType::Agy
            && reconcile_agy_official_current(
                &db,
                agy_current_account_id.as_deref(),
                None,
                adopt_unbound_official,
            )?;
        let changed =
            created + usize::from(released) + usize::from(native) + usize::from(reconciled);
        let version_after = official_cards_version(&app_type);
        if changed > 0 || version_after == version_before {
            record_clean_sync_snapshot(
                &app_type,
                Some(CleanSyncSnapshot {
                    db: Arc::downgrade(&db),
                    accounts: accounts.clone(),
                    edition: effective_edition,
                    agy_current_account_id,
                    agy_enabled,
                    cards_version: version_after,
                }),
            );
        } else {
            record_clean_sync_snapshot(&app_type, None);
        }
        Ok((accounts, changed))
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) async fn sync_official_cards_and_emit<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    state: &AppState,
    app_type: &AppType,
    edition: Option<crate::workbuddy_config::WorkBuddyEdition>,
    notify_account_change: bool,
) -> bool {
    match sync_saved_accounts(app, state, app_type, edition, notify_account_change).await {
        Ok((_, changed)) => {
            if changed > 0 || notify_account_change {
                emit_official_cards_updated_only(app, app_type);
            }
            changed > 0
        }
        Err(error) => {
            log::warn!("[OfficialAccountCards] 同步 {app_type} 官方账号卡片失败: {error}");
            false
        }
    }
}

/// `None` when the account list cannot be read, which says nothing about removed accounts.
pub(super) async fn collect_saved_official_accounts<R: tauri::Runtime>(
    app_handle: &tauri::AppHandle<R>,
    app_type: &AppType,
    edition: Option<crate::workbuddy_config::WorkBuddyEdition>,
) -> Option<Vec<OfficialAccountEntry>> {
    let accounts = match app_type {
        AppType::Claude => {
            let state = app_handle.try_state::<ClaudeAccountState>()?;
            state
                .0
                .list()
                .await
                .into_iter()
                .map(|account| OfficialAccountEntry {
                    login: account.label(),
                    id: account.id,
                })
                .collect()
        }
        AppType::Codex => {
            let state = app_handle.try_state::<CodexOAuthState>()?;
            state
                .0
                .list_accounts()
                .await
                .into_iter()
                .map(|account| OfficialAccountEntry {
                    id: account.id,
                    login: account.login,
                })
                .collect()
        }
        AppType::GrokBuild => {
            let state = app_handle.try_state::<XaiOAuthState>()?;
            let manager = state.0.read().await;
            manager
                .list_accounts()
                .await
                .into_iter()
                .map(|account| OfficialAccountEntry {
                    id: account.id,
                    login: account.login,
                })
                .collect()
        }
        AppType::Agy => {
            let state = app_handle.try_state::<AgyAccountState>()?;
            state
                .0
                .list()
                .await
                .into_iter()
                .map(|account| OfficialAccountEntry {
                    login: account.label(),
                    id: account.id,
                })
                .collect()
        }
        AppType::Copilot => {
            let state = app_handle.try_state::<CopilotAuthState>()?;
            let manager = state.0.read().await;
            manager
                .list_accounts()
                .await
                .into_iter()
                .map(|account| OfficialAccountEntry {
                    id: account.id,
                    login: account.login,
                })
                .collect()
        }
        AppType::WorkBuddy => {
            let state = app_handle.try_state::<WorkBuddyAccountState>()?;
            let edition = edition.unwrap_or_else(crate::workbuddy_config::current_edition);
            run_workbuddy(&state.0, move |manager| Ok(manager.list_for(edition)))
                .await
                .map(|accounts| {
                    accounts
                        .into_iter()
                        .map(|account| OfficialAccountEntry {
                            login: account.label(),
                            id: account.id,
                        })
                        .collect()
                })
                .ok()?
        }
        AppType::Codebuddy => {
            let state = app_handle.try_state::<CodebuddyAccountState>()?;
            state
                .0
                .list()
                .await
                .into_iter()
                .map(|account| OfficialAccountEntry {
                    login: account.label(),
                    id: account.id,
                })
                .collect()
        }
        AppType::StepCode => {
            let state = app_handle
                .try_state::<crate::commands::stepcode_account::StepCodeAccountState>()?;
            state
                .0
                .list_accounts()
                .await
                .into_iter()
                .map(|account| OfficialAccountEntry {
                    id: account.id,
                    login: account.login,
                })
                .collect()
        }
        _ => Vec::new(),
    };
    Some(accounts)
}

/// Adds missing cards for the local accounts at startup, preserving synced cards and metadata.
pub(crate) async fn sync_all_official_account_cards_on_startup(app_handle: &tauri::AppHandle) {
    let Some(app_state) = app_handle.try_state::<AppState>() else {
        return;
    };
    let mut changed = false;
    for (app_type, _) in OFFICIAL_CARD_APPS {
        // 停用着就不读它的登录（钥匙串 / 凭据文件）
        if *app_type == AppType::Agy
            && crate::scope::app_enabled(app_type)
            && crate::services::agy_account::last_known_status()
                .and_then(|status| status.current_account_id)
                .is_none()
        {
            if let Some(agy_state) = app_handle.try_state::<AgyAccountState>() {
                if !agy_state.0.list().await.is_empty() {
                    let _ = agy_state.0.current_account_id().await;
                }
            }
        }
        changed |=
            sync_official_cards_and_emit(app_handle, app_state.inner(), app_type, None, false)
                .await;
    }
    if changed {
        crate::tray::schedule_tray_refresh(app_handle);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;
    use crate::test_support::TestHome;
    use std::sync::Arc;

    #[test]
    #[serial_test::serial]
    fn pending_sync_reads_accounts_after_removal_releases_the_switch_lock() {
        let _home = TestHome::new();
        let state = AppState::new(Arc::new(Database::memory().unwrap()));
        let app = tauri::test::mock_builder()
            .manage(CodexOAuthState(state.codex_oauth_manager.clone()))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        tauri::async_runtime::block_on(async {
            state
                .codex_oauth_manager
                .add_test_account_with_user_identity("gone", "token", "user")
                .await
                .unwrap();
            let guard = state.proxy_service.lock_switch_for_app("codex").await;
            let sync = sync_saved_accounts(app.handle(), &state, &AppType::Codex, None, false);
            futures::pin_mut!(sync);
            assert!(futures::poll!(sync.as_mut()).is_pending());
            state
                .codex_oauth_manager
                .remove_account("gone")
                .await
                .unwrap();
            drop(guard);
            let (accounts, created) = sync.await.unwrap();
            assert!(accounts.is_empty());
            assert_eq!(created, 0);
            assert!(state
                .db
                .get_all_providers(&AppType::Codex)
                .unwrap()
                .is_empty());
        });
    }

    #[test]
    #[serial_test::serial]
    fn clean_read_fast_path_skips_switch_lock_and_invalidates_on_account_or_db_change() {
        let _home = TestHome::new();
        let state = AppState::new(Arc::new(Database::memory().unwrap()));
        let app = tauri::test::mock_builder()
            .manage(CodexOAuthState(state.codex_oauth_manager.clone()))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        tauri::async_runtime::block_on(async {
            state
                .codex_oauth_manager
                .add_test_account_with_user_identity("acc-1", "token-1", "user-1")
                .await
                .unwrap();

            // 首次读取走加锁完整同步并建立卡片与干净快照
            let first = sync_saved_accounts_for_read(app.handle(), &state, &AppType::Codex)
                .await
                .unwrap();
            assert_eq!(first.len(), 1);
            assert_eq!(
                state.db.get_all_providers(&AppType::Codex).unwrap().len(),
                1
            );

            // 干净命中：即使持有 switch 锁也不再等待锁，立即返回账号列表
            let guard = state.proxy_service.lock_switch_for_app("codex").await;
            let fast_hit = tokio::time::timeout(
                std::time::Duration::from_millis(200),
                sync_saved_accounts_for_read(app.handle(), &state, &AppType::Codex),
            )
            .await
            .expect("clean read fast path must not wait for switch lock")
            .unwrap();
            assert_eq!(fast_hit, first);

            // 新增账号后立即失效快路径，必须等 switch 锁并补建新卡片
            state
                .codex_oauth_manager
                .add_test_account_with_user_identity("acc-2", "token-2", "user-2")
                .await
                .unwrap();
            let dirty_read = sync_saved_accounts_for_read(app.handle(), &state, &AppType::Codex);
            futures::pin_mut!(dirty_read);
            assert!(
                futures::poll!(dirty_read.as_mut()).is_pending(),
                "account change must invalidate fast path and wait for switch lock"
            );
            drop(guard);
            let after_add = dirty_read.await.unwrap();
            assert_eq!(after_add.len(), 2);
            assert_eq!(
                state.db.get_all_providers(&AppType::Codex).unwrap().len(),
                2
            );

            // 删除供应商卡片（数据库写脏标递增）后快路径失效，再次读取会等锁重建
            let card_id =
                crate::services::provider::official_account_cards::official_account_card_id(
                    &AppType::Codex,
                    "acc-2",
                );
            state.db.delete_provider(&AppType::Codex, &card_id).unwrap();
            let guard = state.proxy_service.lock_switch_for_app("codex").await;
            let dirty_db_read = sync_saved_accounts_for_read(app.handle(), &state, &AppType::Codex);
            futures::pin_mut!(dirty_db_read);
            assert!(
                futures::poll!(dirty_db_read.as_mut()).is_pending(),
                "provider table write must invalidate fast path and wait for switch lock"
            );
            drop(guard);
            let _ = dirty_db_read.await.unwrap();
            assert_eq!(
                state.db.get_all_providers(&AppType::Codex).unwrap().len(),
                2
            );
        });
    }

    #[test]
    #[serial_test::serial]
    fn replace_from_staging_and_direct_sql_invalidate_clean_read_fast_path() {
        let _home = TestHome::new();
        let state = AppState::new(Arc::new(Database::memory().unwrap()));
        let app = tauri::test::mock_builder()
            .manage(CodexOAuthState(state.codex_oauth_manager.clone()))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        tauri::async_runtime::block_on(async {
            state
                .codex_oauth_manager
                .add_test_account_with_user_identity("acc-backup", "token-1", "user-1")
                .await
                .unwrap();

            // 1. 首次同步建立卡片与干净快照
            let first = sync_saved_accounts_for_read(app.handle(), &state, &AppType::Codex)
                .await
                .unwrap();
            assert_eq!(first.len(), 1);
            assert_eq!(
                state.db.get_all_providers(&AppType::Codex).unwrap().len(),
                1
            );

            // 2. 通过 import_sql_string -> replace_from_staging 覆盖整库（模拟恢复备份/云同步）
            let empty_sql = Database::memory().unwrap().export_sql_string().unwrap();
            state.db.import_sql_string(&empty_sql).unwrap();
            assert!(state
                .db
                .get_all_providers(&AppType::Codex)
                .unwrap()
                .is_empty());

            // 快路径必须失效：持 switch 锁时挂起，放锁后重新补建官方卡片
            let guard = state.proxy_service.lock_switch_for_app("codex").await;
            let after_restore = sync_saved_accounts_for_read(app.handle(), &state, &AppType::Codex);
            futures::pin_mut!(after_restore);
            assert!(
                futures::poll!(after_restore.as_mut()).is_pending(),
                "import_sql_string / replace_from_staging must invalidate clean read fast path"
            );
            drop(guard);
            let _ = after_restore.await.unwrap();
            assert_eq!(
                state.db.get_all_providers(&AppType::Codex).unwrap().len(),
                1
            );

            // 3. 绕过 DAO 直接写 providers 表（模拟 OMO 或其他直接写语句），update_hook 必须失效快路径
            state
                .db
                .conn
                .lock()
                .unwrap()
                .execute("DELETE FROM providers WHERE app_type = 'codex'", [])
                .unwrap();
            let guard = state.proxy_service.lock_switch_for_app("codex").await;
            let after_raw_sql = sync_saved_accounts_for_read(app.handle(), &state, &AppType::Codex);
            futures::pin_mut!(after_raw_sql);
            assert!(
                futures::poll!(after_raw_sql.as_mut()).is_pending(),
                "direct SQL write to providers must invalidate clean read fast path via update_hook"
            );
            drop(guard);
            let _ = after_raw_sql.await.unwrap();
            assert_eq!(
                state.db.get_all_providers(&AppType::Codex).unwrap().len(),
                1
            );
        });
    }
}
