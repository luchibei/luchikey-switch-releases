use std::future::Future;

use serde_json::{json, Value};

use crate::database::Database;
use crate::error::AppError;
use crate::services::sync_protocol::run_with_sync_lock;
use crate::services::{model_pricing, PromptService, ProviderService};
use crate::settings::{self, WebDavSyncStatus};
use crate::store::AppState;

/// A remote sync backend (WebDAV or S3). Both backends' Tauri commands run
/// the shared logic below; a backend only supplies its settings, service
/// calls, and messages.
pub(crate) trait SyncBackend: 'static {
    type Settings: Send + Sync + 'static;
    /// Used in the "connection ok" message and the log prefix.
    const NAME: &'static str;
    /// `(key, zh, en)` of the "not configured" error.
    const NOT_CONFIGURED: [&'static str; 3];
    /// `(key, zh, en)` of the "disabled" error.
    const DISABLED: [&'static str; 3];

    fn load() -> Option<Self::Settings>;
    fn store(settings: Option<Self::Settings>) -> Result<(), AppError>;
    fn settings_slot_mut(
        app_settings: &mut crate::settings::AppSettings,
    ) -> &mut Option<Self::Settings>;
    fn store_error(error: String, source: String) -> Result<(), AppError>;
    fn is_enabled(settings: &Self::Settings) -> bool;
    fn status_mut(settings: &mut Self::Settings) -> &mut WebDavSyncStatus;
    /// The credential the frontend sends empty when the user did not edit it.
    fn secret_mut(settings: &mut Self::Settings) -> &mut String;
    /// The cloud encryption key the frontend sends empty when the user did not edit it.
    fn encryption_key_mut(settings: &mut Self::Settings) -> &mut String;
    fn normalize_and_validate(settings: &mut Self::Settings) -> Result<(), AppError>;
    /// Keeps this backend's auto sync from reacting to DB writes while alive.
    fn suppress_auto_sync() -> impl Send;
    fn check_connection(
        settings: &Self::Settings,
    ) -> impl Future<Output = Result<(), AppError>> + Send + '_;
    fn upload<'a>(
        db: &'a Database,
        settings: &'a mut Self::Settings,
        allow_plaintext_overwrite: bool,
    ) -> impl Future<Output = Result<Value, AppError>> + Send + 'a;
    fn download<'a>(
        db: &'a Database,
        settings: &'a mut Self::Settings,
    ) -> impl Future<Output = Result<Value, AppError>> + Send + 'a;
    fn fetch_remote_info(
        settings: &Self::Settings,
    ) -> impl Future<Output = Result<Option<Value>, AppError>> + Send + '_;
}

fn localized_app_error([key, zh, en]: [&'static str; 3]) -> AppError {
    AppError::localized(key, zh, en)
}

#[cfg_attr(not(test), allow(dead_code))]
fn persist_sync_error<B: SyncBackend>(settings: &mut B::Settings, error: &AppError, source: &str) {
    let message = error.to_string();
    let status = B::status_mut(settings);
    status.last_error = Some(message.clone());
    status.last_error_source = Some(source.to_string());
    let _ = B::store_error(message, source.to_string());
}

async fn persist_sync_error_async<B: SyncBackend>(
    settings: &mut B::Settings,
    error: &AppError,
    source: &'static str,
) {
    let message = error.to_string();
    let status = B::status_mut(settings);
    status.last_error = Some(message.clone());
    status.last_error_source = Some(source.to_string());
    let source_owned = source.to_string();
    let _ = tokio::task::spawn_blocking(move || B::store_error(message, source_owned)).await;
}

fn require_enabled_settings<B: SyncBackend>() -> Result<B::Settings, AppError> {
    let settings = B::load().ok_or_else(|| localized_app_error(B::NOT_CONFIGURED))?;
    if !B::is_enabled(&settings) {
        return Err(localized_app_error(B::DISABLED));
    }
    Ok(settings)
}

async fn require_enabled_settings_async<B: SyncBackend>() -> Result<B::Settings, AppError> {
    tokio::task::spawn_blocking(require_enabled_settings::<B>)
        .await
        .map_err(|e| AppError::Message(format!("读取同步配置任务失败: {e}")))?
}

fn resolve_secret_for_request<B: SyncBackend>(
    mut incoming: B::Settings,
    existing: Option<B::Settings>,
    preserve_empty_secret: bool,
    preserve_empty_encryption_key: bool,
) -> B::Settings {
    if let Some(mut existing_settings) = existing {
        if preserve_empty_secret && B::secret_mut(&mut incoming).is_empty() {
            *B::secret_mut(&mut incoming) = std::mem::take(B::secret_mut(&mut existing_settings));
        }
        if preserve_empty_encryption_key && B::encryption_key_mut(&mut incoming).is_empty() {
            *B::encryption_key_mut(&mut incoming) =
                std::mem::take(B::encryption_key_mut(&mut existing_settings));
        }
    }
    incoming
}

pub(crate) fn suppress_all_auto_sync() -> (
    crate::services::webdav_auto_sync::AutoSyncSuppressionGuard,
    crate::services::s3_auto_sync::AutoSyncSuppressionGuard,
) {
    (
        crate::services::webdav_auto_sync::AutoSyncSuppressionGuard::new(),
        crate::services::s3_auto_sync::AutoSyncSuppressionGuard::new(),
    )
}

async fn run_download_with_lock<B, T, U, DownloadFut, Project, ProjectFut>(
    download: DownloadFut,
    project: Project,
) -> Result<U, AppError>
where
    B: SyncBackend,
    DownloadFut: Future<Output = Result<T, AppError>>,
    Project: FnOnce(T) -> ProjectFut,
    ProjectFut: Future<Output = Result<U, AppError>>,
{
    run_with_sync_lock(async {
        let result = {
            let _auto_sync_suppression = B::suppress_auto_sync();
            let _all_auto_sync_suppression = suppress_all_auto_sync();
            download.await?
        };
        project(result).await
    })
    .await
}

pub(crate) async fn test_connection<B: SyncBackend>(
    settings: B::Settings,
    preserve_empty_secret: Option<bool>,
) -> Result<Value, String> {
    let preserve_empty = preserve_empty_secret.unwrap_or(true);
    let existing = tokio::task::spawn_blocking(B::load)
        .await
        .map_err(|e| format!("读取同步配置任务失败: {e}"))?;
    let resolved = resolve_secret_for_request::<B>(settings, existing, preserve_empty, true);
    B::check_connection(&resolved).await?;
    Ok(json!({
        "success": true,
        "message": format!("{} connection ok", B::NAME)
    }))
}

pub(crate) async fn sync_upload<B: SyncBackend>(
    state: &AppState,
    allow_plaintext_overwrite: bool,
) -> Result<Value, String> {
    let db = state.db.clone();
    // Read active settings and persist any error status inside `sync_mutex()` so
    // queued manual uploads observe settings edits/disables made by prior holders
    // and never overwrite a newer sync's committed status hash after lock release.
    run_with_sync_lock(async {
        let mut settings = require_enabled_settings_async::<B>().await?;
        match B::upload(&db, &mut settings, allow_plaintext_overwrite).await {
            Ok(value) => Ok(value),
            Err(error) => {
                persist_sync_error_async::<B>(&mut settings, &error, "manual").await;
                Err(error)
            }
        }
    })
    .await
    .map_err(|err| err.to_string())
}

pub(crate) async fn sync_download<B: SyncBackend>(
    state: &AppState,
    app: &tauri::AppHandle,
) -> Result<Value, String> {
    let db = state.db.clone();
    let app_state_for_sync = state.clone();

    // Keep settings load, snapshot restore, error status persistence, and the
    // derived live configuration refresh inside the same global sync lock.
    let (mut result, post_sync_result) = run_download_with_lock::<B, _, _, _, _, _>(
        async {
            let mut settings = require_enabled_settings_async::<B>().await?;
            match B::download(&db, &mut settings).await {
                Ok(value) => Ok(value),
                Err(error) => {
                    persist_sync_error_async::<B>(&mut settings, &error, "manual").await;
                    Err(error)
                }
            }
        },
        |result| async move {
            let post_sync_result = tauri::async_runtime::spawn_blocking(move || {
                run_post_import_sync(&app_state_for_sync)
            })
            .await
            .map_err(|e| e.to_string());
            Ok((result, post_sync_result))
        },
    )
    .await
    .map_err(|err| err.to_string())?;

    // Post-download sync is best-effort: snapshot restore has already succeeded.
    let warning = post_sync_warning_from_result(post_sync_result);
    if let Some(msg) = warning.as_ref() {
        log::warn!("[{}] post-download sync warning: {msg}", B::NAME);
    }
    result = attach_warning(result, warning);
    crate::tray::refresh_tray_menu(app);

    Ok(result)
}

pub(crate) async fn sync_save_settings<B: SyncBackend>(
    settings: B::Settings,
    password_touched: Option<bool>,
    encryption_key_touched: Option<bool>,
) -> Result<Value, String>
where
    B::Settings: Clone,
{
    let password_touched = password_touched.unwrap_or(false);
    let encryption_key_touched = encryption_key_touched.unwrap_or(false);
    tokio::task::spawn_blocking(move || {
        settings::try_mutate_settings(|app_settings| {
            let slot = B::settings_slot_mut(app_settings);
            let mut existing = slot.clone();
            // Preserve server-owned fields and untouched secrets atomically under SETTINGS_STORE's
            // write lock so concurrent status commits (e.g. `last_remote_manifest_hash`) cannot be
            // overwritten between read and write.
            let existing_status = existing.as_mut().map(|s| B::status_mut(s).clone());
            let mut sync_settings = resolve_secret_for_request::<B>(
                settings,
                existing,
                !password_touched,
                !encryption_key_touched,
            );
            if let Some(status) = existing_status {
                *B::status_mut(&mut sync_settings) = status;
            }

            B::normalize_and_validate(&mut sync_settings)?;
            *slot = Some(sync_settings);
            Ok(())
        })
    })
    .await
    .map_err(|e| format!("保存同步配置任务失败: {e}"))??;
    Ok(json!({ "success": true }))
}

/// Forget the saved config (connection, credentials, remote root, status) on
/// this device. Remote snapshots are left untouched.
pub(crate) async fn sync_clear_settings<B: SyncBackend>() -> Result<Value, String> {
    run_with_sync_lock(async {
        tokio::task::spawn_blocking(|| B::store(None))
            .await
            .map_err(|e| AppError::Message(format!("清理同步配置任务失败: {e}")))?
    })
    .await?;
    Ok(json!({ "success": true }))
}

pub(crate) async fn sync_fetch_remote_info<B: SyncBackend>() -> Result<Value, String> {
    let settings = require_enabled_settings_async::<B>().await?;
    let info = B::fetch_remote_info(&settings).await?;
    Ok(info.unwrap_or(json!({ "empty": true })))
}

pub(crate) fn run_post_import_sync(app_state: &AppState) -> Result<(), AppError> {
    let _auto_sync_suppression = suppress_all_auto_sync();
    let mut failures = Vec::new();

    if let Err(error) = ProviderService::sync_current_to_live(app_state) {
        failures.push(format!("live configuration: {error}"));
    }
    if let Err(error) = PromptService::sync_all_to_live(app_state) {
        failures.push(format!("prompts: {error}"));
    }
    if let Err(error) = model_pricing::sync_local_model_pricing(&app_state.db) {
        failures.push(format!("model pricing: {error}"));
    }
    if let Err(error) = settings::reload_settings() {
        failures.push(format!("settings cache: {error}"));
    }

    match app_state.db.get_log_config() {
        Ok(log_config) => log::set_max_level(log_config.to_level_filter()),
        Err(error) => {
            log::set_max_level(log::LevelFilter::Info);
            failures.push(format!("runtime log level: {error}"));
        }
    }
    if let Err(error) = super::global_proxy::reload_global_proxy_from_db(&app_state.db) {
        failures.push(format!("global proxy: {error}"));
    }
    app_state.usage_cache.invalidate_all();

    if failures.is_empty() {
        Ok(())
    } else {
        Err(AppError::Message(format!(
            "部分导入后同步失败: {}",
            failures.join("; ")
        )))
    }
}

fn post_sync_warning<E: std::fmt::Display>(err: E) -> String {
    AppError::localized(
        "sync.post_operation_sync_failed",
        format!("后置同步状态失败: {err}"),
        format!("Post-operation synchronization failed: {err}"),
    )
    .to_string()
}

pub(crate) fn post_sync_warning_from_result(
    result: Result<Result<(), AppError>, String>,
) -> Option<String> {
    match result {
        Ok(Ok(())) => None,
        Ok(Err(err)) => Some(post_sync_warning(err)),
        Err(err) => Some(post_sync_warning(err)),
    }
}

pub(crate) fn attach_warning(mut value: Value, warning: Option<String>) -> Value {
    if let Some(message) = warning {
        if let Some(obj) = value.as_object_mut() {
            let merged = match obj.get("warning").and_then(Value::as_str) {
                Some(existing) if !existing.trim().is_empty() => format!("{existing}; {message}"),
                _ => message,
            };
            obj.insert("warning".to_string(), Value::String(merged));
        }
    }
    value
}

pub(crate) fn success_payload_with_warning(backup_id: String, warning: Option<String>) -> Value {
    attach_warning(
        json!({
            "success": true,
            "message": "SQL imported successfully",
            "backupId": backup_id
        }),
        warning,
    )
}

#[cfg(test)]
mod tests {
    use super::{
        attach_warning, persist_sync_error, post_sync_warning_from_result,
        require_enabled_settings, resolve_secret_for_request, run_download_with_lock,
        run_post_import_sync, sync_clear_settings, sync_save_settings, sync_upload, SyncBackend,
    };
    use crate::commands::{s3_sync::S3Backend, webdav_sync::WebDavBackend};
    use crate::error::AppError;
    use crate::services::sync_protocol::{run_with_sync_lock, sync_mutex};
    use crate::settings::{AppSettings, S3SyncSettings, WebDavSyncSettings};
    use serde::{de::DeserializeOwned, Serialize};
    use serde_json::json;
    use serial_test::serial;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;

    fn webdav_sample(enabled: bool) -> WebDavSyncSettings {
        WebDavSyncSettings {
            enabled,
            base_url: "https://dav.example.com/dav/".to_string(),
            username: "alice".to_string(),
            password: "secret".to_string(),
            remote_root: "cc-switch-sync".to_string(),
            profile: "default".to_string(),
            ..WebDavSyncSettings::default()
        }
    }

    fn s3_sample(enabled: bool) -> S3SyncSettings {
        S3SyncSettings {
            enabled,
            region: "us-east-1".to_string(),
            bucket: "my-bucket".to_string(),
            access_key_id: "AKID".to_string(),
            secret_access_key: "SECRET".to_string(),
            ..S3SyncSettings::default()
        }
    }

    fn use_test_home<B: SyncBackend>(name: &str) {
        let test_home = std::env::temp_dir().join(format!(
            "cc-switch-{}-sync-{name}-test",
            B::NAME.to_lowercase()
        ));
        let _ = std::fs::remove_dir_all(&test_home);
        std::fs::create_dir_all(&test_home).expect("create test home");
        std::env::set_var("CC_SWITCH_TEST_HOME", &test_home);
        crate::settings::update_settings(AppSettings::default()).expect("reset settings");
    }

    /// Settings as JSON without the status, to compare everything else.
    fn without_status<S: Serialize>(settings: &S) -> serde_json::Value {
        let mut value = serde_json::to_value(settings).expect("serialize settings");
        value
            .as_object_mut()
            .expect("settings object")
            .remove("status");
        value
    }

    async fn download_suppression_starts_after_lock_acquisition<B: SyncBackend>(
        is_suppressed: fn() -> bool,
    ) {
        assert!(!is_suppressed());
        let guard = sync_mutex().lock().await;
        let download_entered = AtomicBool::new(false);
        let projection_entered = AtomicBool::new(false);
        let download = run_download_with_lock::<B, _, _, _, _, _>(
            async {
                download_entered.store(true, Ordering::SeqCst);
                assert!(is_suppressed());
                Ok::<(), AppError>(())
            },
            |_| async {
                projection_entered.store(true, Ordering::SeqCst);
                assert!(!is_suppressed());
                Ok::<(), AppError>(())
            },
        );
        tokio::pin!(download);

        assert!(
            tokio::time::timeout(Duration::from_millis(40), download.as_mut())
                .await
                .is_err(),
            "download must wait while another sync operation holds the global lock"
        );
        assert!(!download_entered.load(Ordering::SeqCst));
        assert!(!projection_entered.load(Ordering::SeqCst));
        assert!(
            !is_suppressed(),
            "local changes must remain observable while the download waits for the global lock"
        );

        drop(guard);
        tokio::time::timeout(Duration::from_secs(1), download.as_mut())
            .await
            .expect("download should start after lock release")
            .expect("download operation should complete");

        assert!(download_entered.load(Ordering::SeqCst));
        assert!(projection_entered.load(Ordering::SeqCst));
        assert!(!is_suppressed());
    }

    /// `secret_field` is the JSON name of the field the frontend sends empty
    /// when the user did not retype the secret.
    fn resolve_secret_for_request_honours_preserve_flag<B: SyncBackend>(
        sample: fn(bool) -> B::Settings,
        secret_field: &str,
    ) where
        B::Settings: Serialize + DeserializeOwned,
    {
        let secret_of = |settings: &B::Settings| {
            serde_json::to_value(settings).expect("serialize settings")[secret_field].clone()
        };
        let empty_secret = || {
            let mut value = serde_json::to_value(sample(true)).expect("serialize settings");
            value[secret_field] = json!("");
            serde_json::from_value::<B::Settings>(value).expect("deserialize settings")
        };

        let preserved =
            resolve_secret_for_request::<B>(empty_secret(), Some(sample(true)), true, true);
        assert_eq!(secret_of(&preserved), secret_of(&sample(true)));
        assert_eq!(without_status(&preserved), without_status(&sample(true)));

        let cleared =
            resolve_secret_for_request::<B>(empty_secret(), Some(sample(true)), false, true);
        assert_eq!(secret_of(&cleared), json!(""));

        let mut with_enc = sample(true);
        *B::encryption_key_mut(&mut with_enc) = "my-e2ee-key".to_string();
        let mut empty_enc_incoming = sample(true);
        *B::encryption_key_mut(&mut empty_enc_incoming) = String::new();
        let mut preserved_enc = resolve_secret_for_request::<B>(
            serde_json::from_value(serde_json::to_value(&empty_enc_incoming).unwrap()).unwrap(),
            Some(serde_json::from_value(serde_json::to_value(&with_enc).unwrap()).unwrap()),
            true,
            true,
        );
        assert_eq!(B::encryption_key_mut(&mut preserved_enc), "my-e2ee-key");
        let mut cleared_enc =
            resolve_secret_for_request::<B>(empty_enc_incoming, Some(with_enc), true, false);
        assert_eq!(B::encryption_key_mut(&mut cleared_enc), "");
    }

    fn persist_sync_error_updates_status_without_overwriting_credentials<B: SyncBackend>(
        sample: fn(bool) -> B::Settings,
    ) where
        B::Settings: Serialize,
    {
        use_test_home::<B>("error-status");
        B::store(Some(sample(true))).expect("seed settings");

        let mut current = sample(true);
        persist_sync_error::<B>(
            &mut current,
            &AppError::Config("boom".to_string()),
            "manual",
        );

        let mut after = B::load().expect("read settings");
        assert_eq!(without_status(&after), without_status(&sample(true)));
        let status = B::status_mut(&mut after);
        assert!(
            status
                .last_error
                .as_deref()
                .unwrap_or_default()
                .contains("boom"),
            "status error should be updated"
        );
        assert_eq!(status.last_error_source.as_deref(), Some("manual"));
    }

    fn require_enabled_settings_checks_enabled<B: SyncBackend>(sample: fn(bool) -> B::Settings)
    where
        B::Settings: Serialize,
    {
        use_test_home::<B>("enabled");
        B::store(Some(sample(false))).expect("seed disabled settings");
        let err = require_enabled_settings::<B>()
            .err()
            .expect("disabled settings should fail")
            .to_string();
        assert!(
            err.contains("disabled") || err.contains("未启用"),
            "unexpected error: {err}"
        );

        B::store(Some(sample(true))).expect("seed enabled settings");
        let settings =
            require_enabled_settings::<B>().expect("enabled settings should be accepted");
        assert_eq!(without_status(&settings), without_status(&sample(true)));
    }

    async fn clear_waits_for_lock_then_forgets<B: SyncBackend>(sample: fn(bool) -> B::Settings) {
        use_test_home::<B>("clear");
        B::store(Some(sample(true))).expect("seed settings");

        let guard = sync_mutex().lock().await;
        let clear = sync_clear_settings::<B>();
        tokio::pin!(clear);
        assert!(
            tokio::time::timeout(Duration::from_millis(40), clear.as_mut())
                .await
                .is_err(),
            "clearing must wait while a sync operation holds the global lock"
        );
        assert!(
            B::load().is_some(),
            "the config must survive until the lock is free"
        );

        drop(guard);
        let result = tokio::time::timeout(Duration::from_secs(1), clear.as_mut())
            .await
            .expect("clear should finish after lock release")
            .expect("clear should succeed");
        assert_eq!(result, json!({ "success": true }));
        assert!(B::load().is_none(), "the saved config must be gone");
    }

    async fn save_settings_atomically_preserves_status_and_secret<B: SyncBackend>(
        sample: fn(bool) -> B::Settings,
        secret_field: &str,
    ) where
        B::Settings: Clone + Serialize + DeserializeOwned,
    {
        use_test_home::<B>("atomic-save");
        let mut seeded = sample(true);
        B::status_mut(&mut seeded).last_sync_at = Some(1_770_000_123);
        B::status_mut(&mut seeded).last_remote_manifest_hash =
            Some("committed-manifest-hash".to_string());
        B::store(Some(seeded)).expect("seed settings with status");

        // Incoming payload from frontend has empty redacted secret and empty/stale status.
        let mut incoming_val = serde_json::to_value(sample(true)).expect("serialize sample");
        incoming_val[secret_field] = json!("");
        let mut incoming: B::Settings =
            serde_json::from_value(incoming_val).expect("deserialize incoming");
        B::status_mut(&mut incoming).last_remote_manifest_hash = Some("stale-hash".to_string());

        let result = sync_save_settings::<B>(incoming, Some(false), None)
            .await
            .expect("atomic save succeeds");
        assert_eq!(result, json!({ "success": true }));

        let mut after = B::load().expect("reload saved settings");
        assert_eq!(
            B::status_mut(&mut after)
                .last_remote_manifest_hash
                .as_deref(),
            Some("committed-manifest-hash"),
            "atomic save must preserve committed remote manifest hash"
        );
        assert_eq!(B::status_mut(&mut after).last_sync_at, Some(1_770_000_123));
        assert_eq!(
            serde_json::to_value(&after).unwrap()[secret_field],
            serde_json::to_value(sample(true)).unwrap()[secret_field],
            "atomic save must preserve untouched secret"
        );

        // Concurrent status commits interleaved with repeated sync_save_settings calls must never
        // regress `last_remote_manifest_hash` to stale/None.
        let mut handles = Vec::new();
        for i in 0..8usize {
            handles.push(std::thread::spawn(move || {
                crate::settings::mutate_settings(|app_settings| {
                    if let Some(slot) = B::settings_slot_mut(app_settings).as_mut() {
                        B::status_mut(slot).last_remote_manifest_hash =
                            Some(format!("concurrent-hash-{i}"));
                    }
                })
                .expect("concurrent status commit");
            }));
        }
        for _ in 0..8usize {
            let mut stale = sample(true);
            B::status_mut(&mut stale).last_remote_manifest_hash = None;
            sync_save_settings::<B>(stale, Some(false), Some(false))
                .await
                .expect("interleaved save succeeds");
        }
        for handle in handles {
            handle.join().expect("status writer thread");
        }
        let mut final_settings = B::load().expect("reload final settings");
        let final_hash = B::status_mut(&mut final_settings)
            .last_remote_manifest_hash
            .as_deref();
        assert!(
            final_hash.is_some_and(|h| h.starts_with("concurrent-hash-")),
            "concurrent status commit must never be clobbered to None/stale: {final_hash:?}"
        );
    }

    async fn save_settings_preserves_and_updates_encryption_key<B: SyncBackend>(
        sample: fn(bool) -> B::Settings,
    ) where
        B::Settings: Clone + Serialize + DeserializeOwned,
    {
        use_test_home::<B>("encryption-key");
        let mut seeded = sample(true);
        *B::encryption_key_mut(&mut seeded) = "stored-e2ee-key".to_string();
        B::store(Some(seeded)).expect("seed settings with encryption key");

        // 1. Omitting encryptionKeyTouched (None) or passing Some(false) with empty incoming key
        //    preserves the existing encryption_key.
        let mut untouched_none = sample(true);
        *B::encryption_key_mut(&mut untouched_none) = String::new();
        sync_save_settings::<B>(untouched_none, Some(false), None)
            .await
            .expect("save with omitted encryptionKeyTouched");
        let mut after_none = B::load().expect("reload after None");
        assert_eq!(B::encryption_key_mut(&mut after_none), "stored-e2ee-key");

        let mut untouched_false = sample(true);
        *B::encryption_key_mut(&mut untouched_false) = String::new();
        sync_save_settings::<B>(untouched_false, Some(false), Some(false))
            .await
            .expect("save with encryptionKeyTouched=false");
        let mut after_false = B::load().expect("reload after false");
        assert_eq!(B::encryption_key_mut(&mut after_false), "stored-e2ee-key");

        // 2. Passing encryptionKeyTouched=true with a new key updates it.
        let mut updated = sample(true);
        *B::encryption_key_mut(&mut updated) = "rotated-e2ee-key".to_string();
        sync_save_settings::<B>(updated, Some(false), Some(true))
            .await
            .expect("save with updated encryption key");
        let mut after_update = B::load().expect("reload after update");
        assert_eq!(B::encryption_key_mut(&mut after_update), "rotated-e2ee-key");

        // 3. Passing encryptionKeyTouched=true with empty string explicitly clears it.
        let mut cleared = sample(true);
        *B::encryption_key_mut(&mut cleared) = String::new();
        sync_save_settings::<B>(cleared, Some(false), Some(true))
            .await
            .expect("save clearing encryption key");
        let mut after_clear = B::load().expect("reload after clear");
        assert_eq!(B::encryption_key_mut(&mut after_clear), "");
    }

    /// Every behavior test runs for each backend, so a backend can only
    /// differ in its `SyncBackend` impl, never in the command logic.
    macro_rules! backend_tests {
        ($name:ident, $backend:ty, $sample:expr, $secret_field:expr, $is_suppressed:path) => {
            mod $name {
                use super::*;

                #[tokio::test]
                #[serial]
                async fn download_suppression_starts_after_lock_acquisition() {
                    super::download_suppression_starts_after_lock_acquisition::<$backend>(
                        $is_suppressed,
                    )
                    .await;
                }

                #[test]
                fn resolve_secret_for_request_honours_preserve_flag() {
                    super::resolve_secret_for_request_honours_preserve_flag::<$backend>(
                        $sample,
                        $secret_field,
                    );
                }

                #[test]
                #[serial]
                fn persist_sync_error_updates_status_without_overwriting_credentials() {
                    super::persist_sync_error_updates_status_without_overwriting_credentials::<
                        $backend,
                    >($sample);
                }

                #[test]
                #[serial]
                fn require_enabled_settings_checks_enabled() {
                    super::require_enabled_settings_checks_enabled::<$backend>($sample);
                }

                #[tokio::test]
                #[serial]
                async fn clear_settings_waits_for_the_sync_lock_then_forgets_the_config() {
                    super::clear_waits_for_lock_then_forgets::<$backend>($sample).await;
                }

                #[tokio::test]
                #[serial]
                async fn save_settings_atomically_preserves_status_and_secret() {
                    super::save_settings_atomically_preserves_status_and_secret::<$backend>(
                        $sample,
                        $secret_field,
                    )
                    .await;
                }

                #[tokio::test]
                #[serial]
                async fn save_settings_preserves_and_updates_encryption_key() {
                    super::save_settings_preserves_and_updates_encryption_key::<$backend>($sample)
                        .await;
                }
            }
        };
    }

    backend_tests!(
        webdav,
        WebDavBackend,
        webdav_sample,
        "password",
        crate::services::webdav_auto_sync::is_auto_sync_suppressed
    );
    backend_tests!(
        s3,
        S3Backend,
        s3_sample,
        "secretAccessKey",
        crate::services::s3_auto_sync::is_auto_sync_suppressed
    );

    #[tokio::test]
    #[serial]
    async fn sync_upload_reads_settings_and_persists_error_inside_sync_mutex() {
        use_test_home::<WebDavBackend>("lock-boundary");
        let mut seeded = webdav_sample(true);
        seeded.status.last_sync_at = Some(1_770_000_000);
        seeded.status.last_remote_manifest_hash = Some("committed-hash-1".to_string());
        WebDavBackend::store(Some(seeded)).expect("seed enabled settings");

        let db = std::sync::Arc::new(crate::database::Database::memory().expect("memory db"));
        let state = crate::store::AppState::new(db);

        // Hold sync_mutex while queuing a manual sync_upload, then disable sync before releasing.
        let guard = sync_mutex().lock().await;
        let upload_fut = sync_upload::<WebDavBackend>(&state, false);
        tokio::pin!(upload_fut);
        assert!(
            tokio::time::timeout(Duration::from_millis(40), upload_fut.as_mut())
                .await
                .is_err(),
            "manual upload must wait for sync_mutex before reading settings"
        );
        WebDavBackend::store(Some(webdav_sample(false))).expect("disable while locked");
        drop(guard);

        let err = tokio::time::timeout(Duration::from_secs(2), upload_fut.as_mut())
            .await
            .expect("upload should complete after lock release")
            .expect_err("disabled settings read under lock must prevent upload");
        assert!(
            err.contains("disabled") || err.contains("未启用"),
            "unexpected error: {err}"
        );

        // Error persistence must patch only error fields while preserving committed sync status.
        let mut with_status = webdav_sample(true);
        with_status.status.last_sync_at = Some(1_770_000_000);
        with_status.status.last_remote_manifest_hash = Some("committed-hash-2".to_string());
        WebDavBackend::store(Some(with_status)).expect("re-seed with status");

        let mut stale_copy = webdav_sample(true);
        stale_copy.status.last_remote_manifest_hash = Some("stale-hash".to_string());
        let mut lock_held_during_persist = false;
        let _ = run_with_sync_lock(async {
            persist_sync_error::<WebDavBackend>(
                &mut stale_copy,
                &AppError::Config("boom".to_string()),
                "manual",
            );
            lock_held_during_persist = sync_mutex().try_lock().is_err();
            Err::<(), AppError>(AppError::Config("boom".to_string()))
        })
        .await;
        assert!(lock_held_during_persist);
        let stored = WebDavBackend::load().expect("reload settings");
        assert_eq!(
            stored.status.last_remote_manifest_hash.as_deref(),
            Some("committed-hash-2"),
            "error persistence must not overwrite committed remote manifest hash"
        );
        assert_eq!(stored.status.last_sync_at, Some(1_770_000_000));
        assert!(stored
            .status
            .last_error
            .as_deref()
            .unwrap_or_default()
            .contains("boom"));
        assert_eq!(stored.status.last_error_source.as_deref(), Some("manual"));
    }

    #[test]
    #[serial]
    fn run_post_import_sync_reloads_global_proxy_only_once() {
        use_test_home::<WebDavBackend>("single-proxy-reload");
        let db = std::sync::Arc::new(crate::database::Database::memory().expect("memory db"));
        db.set_global_proxy_url(Some("not-a-valid-proxy-scheme://bad"))
            .expect("seed invalid proxy url");
        let state = crate::store::AppState::new(db);
        let err = run_post_import_sync(&state)
            .expect_err("invalid global proxy should surface post-import warning error");
        let msg = err.to_string();
        assert_eq!(
            msg.matches("global proxy:").count(),
            1,
            "global proxy must only be reloaded once (no duplicate apply_proxy error): {msg}"
        );
    }

    #[test]
    fn post_sync_warning_formats_errors_and_attaches_to_payload() {
        assert!(post_sync_warning_from_result(Ok(Ok(()))).is_none());
        assert!(post_sync_warning_from_result(Ok(Err(AppError::Config("boom".into())))).is_some());
        assert!(post_sync_warning_from_result(Err("task panicked".into())).is_some());

        let updated = attach_warning(
            json!({ "status": "downloaded" }),
            Some("post sync warning".to_string()),
        );
        assert_eq!(
            updated.get("status").and_then(|v| v.as_str()),
            Some("downloaded")
        );
        assert_eq!(
            updated.get("warning").and_then(|v| v.as_str()),
            Some("post sync warning")
        );
    }
}
