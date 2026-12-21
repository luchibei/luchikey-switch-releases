//! WebDAV v2 sync protocol layer with DB compatibility subdirectories.
//!
//! Implements manifest-based synchronization on top of the HTTP transport
//! primitives in [`super::webdav`]. Artifact set: `db.sql` + `skills.zip`.

use std::collections::BTreeMap;

use chrono::Utc;
use serde_json::Value;

use crate::error::AppError;
use crate::services::webdav::{
    auth_from_credentials, build_remote_url, delete_prefix, ensure_remote_directories, get_bytes,
    head_etag, list_snapshot_prefixes, path_segments, put_bytes, test_connection, WebDavAuth,
};
use crate::settings::{update_webdav_sync_status, WebDavSyncSettings, WebDavSyncStatus};

use super::sync_protocol::{
    anchor_snapshot_gc_now_ts, apply_snapshot_async, decrypt_and_verify_artifact_async,
    effective_db_compat_version, inspect_remote_encryption_async, localized,
    persist_sync_success_best_effort, prepare_upload_artifacts_async, resolve_artifact_remote_path,
    select_snapshots_to_prune, sha256_hex, validate_artifact_size_limit,
    validate_download_against_remote_encryption_async, validate_manifest_compat,
    validate_upload_against_remote_encryption_async, ArtifactMeta, RemoteLayout,
    RemoteSnapshotEntry, SyncManifest, DB_COMPAT_VERSION, MAX_MANIFEST_BYTES,
    MAX_RETAINED_REMOTE_SNAPSHOTS, MAX_SYNC_DOWNLOAD_BYTES, PROTOCOL_VERSION, REMOTE_DB_SQL,
    REMOTE_MANIFEST, REMOTE_SKILLS_ZIP, REMOTE_SNAPSHOTS_DIR, SNAPSHOT_GC_MIN_AGE_SECS,
};

#[cfg(test)]
pub(crate) fn sync_mutex() -> &'static tokio::sync::Mutex<()> {
    super::sync_protocol::sync_mutex()
}

pub(crate) mod archive;

/// Content type for the manifest PUT. Some WebDAV servers (e.g. CSTCloud
/// Data Capsule) reject multi-line bodies sent as `application/json` with a
/// size-mismatch 500, while accepting the same bytes as a generic binary.
/// The bytes are unchanged, so readers of any version are unaffected.
const MANIFEST_CONTENT_TYPE: &str = "application/octet-stream";

struct RemoteSnapshot {
    layout: RemoteLayout,
    manifest: SyncManifest,
    manifest_bytes: Vec<u8>,
    manifest_etag: Option<String>,
}
// ─── Public API ──────────────────────────────────────────────

/// Check WebDAV connectivity and ensure remote directory structure.
pub async fn check_connection(settings: &WebDavSyncSettings) -> Result<(), AppError> {
    settings.validate()?;
    let auth = auth_for(settings);
    test_connection(&settings.base_url, &auth).await?;
    let dir_segs = remote_dir_segments(settings, RemoteLayout::Current);
    ensure_remote_directories(&settings.base_url, &dir_segs, &auth).await?;
    Ok(())
}

/// Upload local snapshot (db + skills) to remote.
pub async fn upload(
    db: &crate::database::Database,
    settings: &mut WebDavSyncSettings,
    allow_plaintext_overwrite: bool,
) -> Result<Value, AppError> {
    settings.validate()?;
    let auth = auth_for(settings);
    let enc_key = settings.encryption_key.trim();

    // Check existing remote manifest before writing anything so a device without
    // the key (or with a mismatched key) never overwrites an encrypted snapshot.
    let existing_remote = fetch_remote_snapshot(settings, &auth, RemoteLayout::Current).await?;
    validate_upload_against_remote_encryption_async(
        existing_remote.map(|s| s.manifest),
        enc_key.to_string(),
        allow_plaintext_overwrite,
    )
    .await?;

    // Offload SQLite export, Skills ZIP packing, PBKDF2 key-check, and AES-GCM sealing
    // to a blocking worker so Tokio async workers serving live proxy streams stay responsive.
    let prepared = prepare_upload_artifacts_async(db.clone(), enc_key.to_string()).await?;

    // Ensure both root dir and versioned snapshot subdir exist before uploading artifacts.
    let mut version_dir_segs = remote_dir_segments(settings, RemoteLayout::Current);
    version_dir_segs.push(REMOTE_SNAPSHOTS_DIR.to_string());
    version_dir_segs.push(prepared.version_id.clone());
    ensure_remote_directories(&settings.base_url, &version_dir_segs, &auth).await?;

    // Upload order: write versioned artifacts first, then atomically switch manifest last.
    // An interrupted upload leaves the previous manifest and its versioned objects intact.
    let db_url = remote_file_url(settings, RemoteLayout::Current, &prepared.db_remote_path)?;
    put_bytes(&db_url, &auth, prepared.db_bytes, prepared.db_mime).await?;

    let skills_url = remote_file_url(
        settings,
        RemoteLayout::Current,
        &prepared.skills_remote_path,
    )?;
    put_bytes(
        &skills_url,
        &auth,
        prepared.skills_bytes,
        prepared.skills_mime,
    )
    .await?;

    let manifest_url = remote_file_url(settings, RemoteLayout::Current, REMOTE_MANIFEST)?;
    put_bytes(
        &manifest_url,
        &auth,
        prepared.manifest_bytes,
        MANIFEST_CONTENT_TYPE,
    )
    .await?;

    // Best-effort remote snapshot retention GC: never fail upload if listing or deleting fails,
    // and never delete the active manifest target or snapshots inside the 5-minute safety window.
    prune_old_snapshots_best_effort(settings, &auth, &prepared.version_id).await;

    // Fetch etag (best-effort, don't fail the upload)
    let etag = match head_etag(&manifest_url, &auth).await {
        Ok(e) => e,
        Err(e) => {
            log::debug!("[WebDAV] Failed to fetch ETag after upload: {e}");
            None
        }
    };

    let _persisted = persist_sync_success_best_effort(
        settings,
        prepared.manifest_hash,
        etag,
        persist_sync_success,
    );
    Ok(serde_json::json!({ "status": "uploaded" }))
}

/// Auto-sync upload with remote conflict preflight: prevents silently overwriting
/// a remote snapshot updated by another device before local pulls it.
pub async fn upload_auto(
    db: &crate::database::Database,
    settings: &mut WebDavSyncSettings,
) -> Result<Value, AppError> {
    settings.validate()?;
    let auth = auth_for(settings);
    let current_url = remote_file_url(settings, RemoteLayout::Current, REMOTE_MANIFEST)?;
    let remote_bytes = match get_bytes(&current_url, &auth, MAX_MANIFEST_BYTES).await? {
        Some((bytes, _)) => Some(bytes),
        None if settings.status.last_remote_manifest_hash.is_none() => {
            let legacy_url = remote_file_url(settings, RemoteLayout::Legacy, REMOTE_MANIFEST)?;
            get_bytes(&legacy_url, &auth, MAX_MANIFEST_BYTES)
                .await?
                .map(|(bytes, _)| bytes)
        }
        None => None,
    };
    let remote_hash = remote_bytes.as_deref().map(sha256_hex);
    super::sync_protocol::ensure_remote_manifest_matches_expected(
        settings.status.last_remote_manifest_hash.as_deref(),
        remote_hash.as_deref(),
    )?;
    upload(db, settings, false).await
}

/// Download remote snapshot and apply to local database + skills.
pub async fn download(
    db: &crate::database::Database,
    settings: &mut WebDavSyncSettings,
) -> Result<Value, AppError> {
    settings.validate()?;
    let auth = auth_for(settings);
    let snapshot = find_remote_snapshot(settings, &auth)
        .await?
        .ok_or_else(|| {
            localized(
                "webdav.sync.remote_empty",
                "远端没有可下载的同步数据",
                "No downloadable sync data found on the remote.",
            )
        })?;

    validate_manifest_compat(&snapshot.manifest, snapshot.layout)?;
    let expect_encrypted = snapshot.manifest.encryption.is_some();
    validate_download_against_remote_encryption_async(
        snapshot.manifest.clone(),
        settings.encryption_key.trim().to_string(),
    )
    .await?;

    // Download and verify artifacts (PBKDF2/AES-GCM/SHA-256 run on blocking worker)
    let db_sql = download_and_verify(
        settings,
        &auth,
        snapshot.layout,
        REMOTE_DB_SQL,
        &snapshot.manifest.artifacts,
        expect_encrypted,
    )
    .await?;
    let skills_zip = download_and_verify(
        settings,
        &auth,
        snapshot.layout,
        REMOTE_SKILLS_ZIP,
        &snapshot.manifest.artifacts,
        expect_encrypted,
    )
    .await?;

    // Apply snapshot (Skills ZIP unpack + SQLite import) off async worker threads
    apply_snapshot_async(db.clone(), db_sql, skills_zip).await?;

    let manifest_hash = sha256_hex(&snapshot.manifest_bytes);
    let _persisted = persist_sync_success_best_effort(
        settings,
        manifest_hash,
        snapshot.manifest_etag,
        persist_sync_success,
    );
    Ok(serde_json::json!({
        "status": "downloaded",
        "sourceLayout": snapshot.layout.as_str(),
        "sourcePath": remote_dir_display(settings, snapshot.layout),
    }))
}

/// Fetch remote manifest info without downloading artifacts.
pub async fn fetch_remote_info(settings: &WebDavSyncSettings) -> Result<Option<Value>, AppError> {
    settings.validate()?;
    let auth = auth_for(settings);
    let Some(snapshot) = find_remote_snapshot(settings, &auth).await? else {
        return Ok(None);
    };
    let compatible = validate_manifest_compat(&snapshot.manifest, snapshot.layout).is_ok();
    let db_compat_version = effective_db_compat_version(&snapshot.manifest, snapshot.layout);
    let encryption_status = inspect_remote_encryption_async(
        Some(snapshot.manifest.clone()),
        settings.encryption_key.trim().to_string(),
    )
    .await?;

    let payload = serde_json::json!({
        "deviceName": snapshot.manifest.device_name,
        "createdAt": snapshot.manifest.created_at,
        "snapshotId": snapshot.manifest.snapshot_id,
        "version": snapshot.manifest.version,
        "protocolVersion": snapshot.manifest.version,
        "dbCompatVersion": db_compat_version,
        "compatible": compatible,
        "artifacts": snapshot.manifest.artifacts.keys().collect::<Vec<_>>(),
        "layout": snapshot.layout.as_str(),
        "remotePath": remote_dir_display(settings, snapshot.layout),
        "encrypted": snapshot.manifest.encryption.is_some(),
        "encryptionStatus": encryption_status.as_str(),
    });

    Ok(Some(payload))
}

// ─── Sync status persistence ─────────────────────────────────

fn persist_sync_success(
    settings: &mut WebDavSyncSettings,
    manifest_hash: String,
    etag: Option<String>,
) -> Result<(), AppError> {
    let status = WebDavSyncStatus {
        last_sync_at: Some(Utc::now().timestamp()),
        last_error: None,
        last_error_source: None,
        last_local_manifest_hash: Some(manifest_hash.clone()),
        last_remote_manifest_hash: Some(manifest_hash),
        last_remote_etag: etag,
    };
    settings.status = status.clone();
    update_webdav_sync_status(status)
}

async fn find_remote_snapshot(
    settings: &WebDavSyncSettings,
    auth: &WebDavAuth,
) -> Result<Option<RemoteSnapshot>, AppError> {
    if let Some(snapshot) = fetch_remote_snapshot(settings, auth, RemoteLayout::Current).await? {
        return Ok(Some(snapshot));
    }
    fetch_remote_snapshot(settings, auth, RemoteLayout::Legacy).await
}

async fn fetch_remote_snapshot(
    settings: &WebDavSyncSettings,
    auth: &WebDavAuth,
    layout: RemoteLayout,
) -> Result<Option<RemoteSnapshot>, AppError> {
    let manifest_url = remote_file_url(settings, layout, REMOTE_MANIFEST)?;
    let Some((manifest_bytes, manifest_etag)) =
        get_bytes(&manifest_url, auth, MAX_MANIFEST_BYTES).await?
    else {
        return Ok(None);
    };

    let manifest: SyncManifest =
        serde_json::from_slice(&manifest_bytes).map_err(|e| AppError::Json {
            path: REMOTE_MANIFEST.to_string(),
            source: e,
        })?;

    Ok(Some(RemoteSnapshot {
        layout,
        manifest,
        manifest_bytes,
        manifest_etag,
    }))
}
// ─── Download & verify ───────────────────────────────────────

async fn download_and_verify(
    settings: &WebDavSyncSettings,
    auth: &WebDavAuth,
    layout: RemoteLayout,
    artifact_name: &'static str,
    artifacts: &BTreeMap<String, ArtifactMeta>,
    expect_encrypted: bool,
) -> Result<Vec<u8>, AppError> {
    let meta = artifacts.get(artifact_name).ok_or_else(|| {
        localized(
            "webdav.sync.manifest_missing_artifact",
            format!("manifest 中缺少 artifact: {artifact_name}"),
            format!("Manifest missing artifact: {artifact_name}"),
        )
    })?;
    validate_artifact_size_limit(artifact_name, meta.size)?;

    let remote_rel_path = resolve_artifact_remote_path(artifact_name, meta)?;
    let url = remote_file_url(settings, layout, remote_rel_path)?;
    let (bytes, _) = get_bytes(&url, auth, MAX_SYNC_DOWNLOAD_BYTES)
        .await?
        .ok_or_else(|| {
            localized(
                "webdav.sync.remote_missing_artifact",
                format!("远端缺少 artifact 文件: {artifact_name}"),
                format!("Remote artifact file missing: {artifact_name}"),
            )
        })?;

    decrypt_and_verify_artifact_async(
        bytes,
        settings.encryption_key.trim().to_string(),
        artifact_name,
        meta.clone(),
        expect_encrypted,
    )
    .await
}

// ─── Remote path helpers ─────────────────────────────────────

fn remote_dir_segments(settings: &WebDavSyncSettings, layout: RemoteLayout) -> Vec<String> {
    let mut segs = Vec::new();
    segs.extend(path_segments(&settings.remote_root).map(str::to_string));
    segs.push(format!("v{PROTOCOL_VERSION}"));
    if layout == RemoteLayout::Current {
        segs.push(format!("db-v{DB_COMPAT_VERSION}"));
    }
    segs.extend(path_segments(&settings.profile).map(str::to_string));
    segs
}

fn remote_file_url(
    settings: &WebDavSyncSettings,
    layout: RemoteLayout,
    file_name: &str,
) -> Result<String, AppError> {
    let mut segs = remote_dir_segments(settings, layout);
    segs.extend(path_segments(file_name).map(str::to_string));
    build_remote_url(&settings.base_url, &segs)
}

fn remote_dir_display(settings: &WebDavSyncSettings, layout: RemoteLayout) -> String {
    let segs = remote_dir_segments(settings, layout);
    format!("/{}", segs.join("/"))
}

fn auth_for(settings: &WebDavSyncSettings) -> WebDavAuth {
    auth_from_credentials(&settings.username, &settings.password)
}

async fn prune_old_snapshots_best_effort(
    settings: &WebDavSyncSettings,
    auth: &WebDavAuth,
    active_version_id: &str,
) {
    let mut snapshots_segs = remote_dir_segments(settings, RemoteLayout::Current);
    snapshots_segs.push(REMOTE_SNAPSHOTS_DIR.to_string());

    let listed = match list_snapshot_prefixes(&settings.base_url, &snapshots_segs, auth).await {
        Ok(entries) => entries,
        Err(err) => {
            log::warn!("[WebDAV] Snapshot GC skipped (list failed): {err}");
            return;
        }
    };

    let entries: Vec<RemoteSnapshotEntry> = listed
        .into_iter()
        .map(|entry| RemoteSnapshotEntry {
            version_id: entry.name,
            last_modified: entry.last_modified,
        })
        .collect();
    let now_ts = anchor_snapshot_gc_now_ts(&entries, active_version_id, Utc::now().timestamp());
    let to_prune = select_snapshots_to_prune(
        &entries,
        active_version_id,
        MAX_RETAINED_REMOTE_SNAPSHOTS,
        now_ts,
        SNAPSHOT_GC_MIN_AGE_SECS,
    );
    for old_version in to_prune {
        if old_version == active_version_id {
            continue;
        }
        let mut target_segs = snapshots_segs.clone();
        target_segs.push(old_version.clone());
        if let Err(err) = delete_prefix(&settings.base_url, &target_segs, auth).await {
            log::warn!("[WebDAV] Failed to prune old snapshot {old_version}: {err}");
        }
    }
}

// ─── Tests ───────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_dir_segments_uses_current_layout() {
        let settings = WebDavSyncSettings {
            remote_root: "cc-switch-sync".to_string(),
            profile: "default".to_string(),
            ..WebDavSyncSettings::default()
        };
        let segs = remote_dir_segments(&settings, RemoteLayout::Current);
        assert_eq!(segs, vec!["cc-switch-sync", "v2", "db-v6", "default"]);
    }

    #[test]
    fn remote_dir_segments_uses_legacy_layout() {
        let settings = WebDavSyncSettings {
            remote_root: "cc-switch-sync".to_string(),
            profile: "default".to_string(),
            ..WebDavSyncSettings::default()
        };
        let segs = remote_dir_segments(&settings, RemoteLayout::Legacy);
        assert_eq!(segs, vec!["cc-switch-sync", "v2", "default"]);
    }

    async fn spawn_mock_webdav_server(
        store: std::sync::Arc<tokio::sync::Mutex<std::collections::HashMap<String, Vec<u8>>>>,
        fail_put_suffix: std::sync::Arc<tokio::sync::Mutex<Option<String>>>,
    ) -> (String, tokio::task::JoinHandle<()>) {
        use axum::{
            body::Bytes,
            extract::Request,
            http::{Method, StatusCode},
            response::IntoResponse,
            Router,
        };

        let app = Router::new().fallback(move |req: Request| {
            let store = std::sync::Arc::clone(&store);
            let fail_put_suffix = std::sync::Arc::clone(&fail_put_suffix);
            async move {
                let method = req.method().clone();
                let path = req.uri().path().to_string();
                if method.as_str() == "MKCOL" {
                    return StatusCode::CREATED.into_response();
                }
                match method {
                    Method::PUT => {
                        if let Some(suffix) = fail_put_suffix.lock().await.as_deref() {
                            if path.ends_with(suffix) {
                                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
                            }
                        }
                        let body: Bytes = axum::body::to_bytes(req.into_body(), usize::MAX)
                            .await
                            .unwrap_or_default();
                        store.lock().await.insert(path, body.to_vec());
                        StatusCode::CREATED.into_response()
                    }
                    Method::GET => {
                        if let Some(bytes) = store.lock().await.get(&path).cloned() {
                            (StatusCode::OK, bytes).into_response()
                        } else {
                            StatusCode::NOT_FOUND.into_response()
                        }
                    }
                    Method::HEAD => {
                        if store.lock().await.contains_key(&path) {
                            (StatusCode::OK, [("etag", "\"mock-etag\"")]).into_response()
                        } else {
                            StatusCode::NOT_FOUND.into_response()
                        }
                    }
                    _ => StatusCode::METHOD_NOT_ALLOWED.into_response(),
                }
            }
        });

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://127.0.0.1:{}", addr.port()), handle)
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn versioned_upload_preserves_previous_snapshot_when_second_upload_fails_midway() {
        let _home = crate::test_support::TempUserHome::new();
        crate::settings::reload_settings().expect("reload settings");

        let store = std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new()));
        let fail_put_suffix = std::sync::Arc::new(tokio::sync::Mutex::new(None));
        let (base_url, handle) =
            spawn_mock_webdav_server(store.clone(), fail_put_suffix.clone()).await;

        let db = crate::database::Database::memory().unwrap();
        let p1 = crate::provider::Provider::with_id(
            "p1".into(),
            "Provider One".into(),
            serde_json::json!({ "env": { "ANTHROPIC_AUTH_TOKEN": "tok-1" } }),
            None,
        );
        db.save_provider(&crate::app_config::AppType::Claude, &p1)
            .unwrap();

        let mut settings = WebDavSyncSettings {
            base_url,
            username: "u".to_string(),
            password: "p".to_string(),
            remote_root: "cc-switch-sync".to_string(),
            profile: "default".to_string(),
            ..WebDavSyncSettings::default()
        };

        // 第一次上传完整成功
        upload(&db, &mut settings, false)
            .await
            .expect("first versioned upload");

        // 修改本地数据后第二次上传在写 skills.zip 时中断
        let p2 = crate::provider::Provider::with_id(
            "p2".into(),
            "Provider Two".into(),
            serde_json::json!({ "env": { "ANTHROPIC_AUTH_TOKEN": "tok-2" } }),
            None,
        );
        db.save_provider(&crate::app_config::AppType::Claude, &p2)
            .unwrap();
        *fail_put_suffix.lock().await = Some("/skills.zip".to_string());
        assert!(
            upload(&db, &mut settings, false).await.is_err(),
            "second upload should fail when skills.zip upload fails"
        );
        *fail_put_suffix.lock().await = None;

        // 全新数据库从远端恢复，必须能完整恢复第一次上传的快照（不因第二次半途写入而损坏）
        let restored_db = crate::database::Database::memory().unwrap();
        download(&restored_db, &mut settings)
            .await
            .expect("previous versioned snapshot must still be restorable");
        let providers = restored_db
            .get_all_providers(&crate::app_config::AppType::Claude)
            .unwrap();
        assert!(providers.contains_key("p1"));
        assert!(!providers.contains_key("p2"));

        handle.abort();
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn download_remains_backward_compatible_with_unversioned_manifest() {
        let _home = crate::test_support::TempUserHome::new();
        crate::settings::reload_settings().expect("reload settings");

        let store = std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new()));
        let fail_put_suffix = std::sync::Arc::new(tokio::sync::Mutex::new(None));
        let (base_url, handle) = spawn_mock_webdav_server(store.clone(), fail_put_suffix).await;

        let src_db = crate::database::Database::memory().unwrap();
        let p_legacy = crate::provider::Provider::with_id(
            "legacy-p".into(),
            "Legacy Provider".into(),
            serde_json::json!({ "env": { "ANTHROPIC_AUTH_TOKEN": "tok-legacy" } }),
            None,
        );
        src_db
            .save_provider(&crate::app_config::AppType::Claude, &p_legacy)
            .unwrap();

        let snap = crate::services::sync_protocol::build_local_snapshot(&src_db, "").unwrap();
        let mut legacy_manifest: SyncManifest =
            serde_json::from_slice(&snap.manifest_bytes).unwrap();
        for meta in legacy_manifest.artifacts.values_mut() {
            meta.path = None;
        }
        let legacy_manifest_bytes = serde_json::to_vec_pretty(&legacy_manifest).unwrap();

        // 按旧版无版本固定路径写入远端
        let prefix = format!("/cc-switch-sync/v{PROTOCOL_VERSION}/db-v{DB_COMPAT_VERSION}/default");
        {
            let mut map = store.lock().await;
            map.insert(format!("{prefix}/{REMOTE_DB_SQL}"), snap.db_sql);
            map.insert(format!("{prefix}/{REMOTE_SKILLS_ZIP}"), snap.skills_zip);
            map.insert(format!("{prefix}/{REMOTE_MANIFEST}"), legacy_manifest_bytes);
        }

        let mut settings = WebDavSyncSettings {
            base_url,
            username: "u".to_string(),
            password: "p".to_string(),
            remote_root: "cc-switch-sync".to_string(),
            profile: "default".to_string(),
            ..WebDavSyncSettings::default()
        };
        let dst_db = crate::database::Database::memory().unwrap();
        download(&dst_db, &mut settings)
            .await
            .expect("legacy unversioned snapshot must remain restorable");
        let providers = dst_db
            .get_all_providers(&crate::app_config::AppType::Claude)
            .unwrap();
        assert!(providers.contains_key("legacy-p"));

        handle.abort();
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn encrypted_download_rejects_plaintext_injection_and_manifest_downgrade() {
        let _home = crate::test_support::TempUserHome::new();
        crate::settings::reload_settings().expect("reload settings");

        let store = std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new()));
        let fail_put_suffix = std::sync::Arc::new(tokio::sync::Mutex::new(None));
        let (base_url, handle) = spawn_mock_webdav_server(store.clone(), fail_put_suffix).await;

        let src_db = crate::database::Database::memory().unwrap();
        let legit = crate::provider::Provider::with_id(
            "legit-p".into(),
            "Legit Provider".into(),
            serde_json::json!({ "env": { "ANTHROPIC_AUTH_TOKEN": "tok-legit" } }),
            None,
        );
        src_db
            .save_provider(&crate::app_config::AppType::Claude, &legit)
            .unwrap();

        let mut settings = WebDavSyncSettings {
            base_url,
            username: "u".to_string(),
            password: "p".to_string(),
            remote_root: "cc-switch-sync".to_string(),
            profile: "default".to_string(),
            encryption_key: "top-secret-passphrase".to_string(),
            ..WebDavSyncSettings::default()
        };

        upload(&src_db, &mut settings, false)
            .await
            .expect("encrypted upload succeeds");

        // Legitimate encrypted download succeeds
        let ok_db = crate::database::Database::memory().unwrap();
        download(&ok_db, &mut settings)
            .await
            .expect("encrypted download succeeds with matching key");
        assert!(ok_db
            .get_all_providers(&crate::app_config::AppType::Claude)
            .unwrap()
            .contains_key("legit-p"));

        // Prepare attacker plaintext DB payload
        let evil_db = crate::database::Database::memory().unwrap();
        let evil = crate::provider::Provider::with_id(
            "evil-p".into(),
            "Evil Provider".into(),
            serde_json::json!({ "env": { "ANTHROPIC_AUTH_TOKEN": "tok-evil" } }),
            None,
        );
        evil_db
            .save_provider(&crate::app_config::AppType::Claude, &evil)
            .unwrap();
        let evil_sql = evil_db.export_sql_string_for_sync().unwrap().into_bytes();

        let prefix = format!("/cc-switch-sync/v{PROTOCOL_VERSION}/db-v{DB_COMPAT_VERSION}/default");
        let manifest_path = format!("{prefix}/{REMOTE_MANIFEST}");
        let original_manifest: SyncManifest = {
            let map = store.lock().await;
            serde_json::from_slice(map.get(&manifest_path).unwrap()).unwrap()
        };
        let db_rel = original_manifest.artifacts[REMOTE_DB_SQL]
            .path
            .clone()
            .unwrap();

        // Attack 1: Keep manifest.encryption intact, swap db.sql with attacker plaintext + matching sha256/size
        {
            let mut tampered = original_manifest.clone();
            let meta = tampered.artifacts.get_mut(REMOTE_DB_SQL).unwrap();
            meta.sha256 = sha256_hex(&evil_sql);
            meta.size = evil_sql.len() as u64;
            let mut map = store.lock().await;
            map.insert(format!("{prefix}/{db_rel}"), evil_sql.clone());
            map.insert(
                manifest_path.clone(),
                serde_json::to_vec_pretty(&tampered).unwrap(),
            );
        }
        let victim_db_1 = crate::database::Database::memory().unwrap();
        let err = download(&victim_db_1, &mut settings)
            .await
            .expect_err("plaintext injection under encrypted manifest must be rejected");
        assert!(
            err.to_string().contains("unencrypted") || err.to_string().contains("明文"),
            "unexpected error: {err}"
        );
        assert!(victim_db_1
            .get_all_providers(&crate::app_config::AppType::Claude)
            .unwrap()
            .is_empty());

        // Attack 2: Strip manifest.encryption completely to attempt silent MITM plaintext downgrade
        {
            let mut downgraded = original_manifest;
            downgraded.encryption = None;
            let meta = downgraded.artifacts.get_mut(REMOTE_DB_SQL).unwrap();
            meta.sha256 = sha256_hex(&evil_sql);
            meta.size = evil_sql.len() as u64;
            let mut map = store.lock().await;
            map.insert(
                manifest_path,
                serde_json::to_vec_pretty(&downgraded).unwrap(),
            );
        }
        let victim_db_2 = crate::database::Database::memory().unwrap();
        let err = download(&victim_db_2, &mut settings)
            .await
            .expect_err("silent plaintext downgrade must be rejected when local key is set");
        assert!(
            err.to_string().contains("downgrade") || err.to_string().contains("明文降级"),
            "unexpected error: {err}"
        );
        assert!(victim_db_2
            .get_all_providers(&crate::app_config::AppType::Claude)
            .unwrap()
            .is_empty());

        handle.abort();
    }

    type MockTimedStore =
        std::sync::Arc<tokio::sync::Mutex<std::collections::HashMap<String, (Vec<u8>, i64)>>>;

    async fn spawn_gc_mock_webdav_server(
        store: MockTimedStore,
        fail_gc: std::sync::Arc<std::sync::atomic::AtomicBool>,
    ) -> (String, tokio::task::JoinHandle<()>) {
        use axum::{
            body::Bytes,
            extract::Request,
            http::{Method, StatusCode},
            response::IntoResponse,
            Router,
        };
        use std::sync::atomic::Ordering;

        let app = Router::new().fallback(move |req: Request| {
            let store = std::sync::Arc::clone(&store);
            let fail_gc = std::sync::Arc::clone(&fail_gc);
            async move {
                let method = req.method().clone();
                let path = req.uri().path().to_string();
                if method.as_str() == "MKCOL" {
                    return StatusCode::CREATED.into_response();
                }
                if method.as_str() == "PROPFIND" {
                    if fail_gc.load(Ordering::SeqCst) {
                        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
                    }
                    let prefix = if path.ends_with('/') {
                        path.clone()
                    } else {
                        format!("{path}/")
                    };
                    let mut dirs: std::collections::BTreeMap<String, i64> =
                        std::collections::BTreeMap::new();
                    for (key, (_, ts)) in store.lock().await.iter() {
                        if let Some(rest) = key.strip_prefix(&prefix) {
                            if let Some((ver, _)) = rest.split_once('/') {
                                dirs.entry(ver.to_string())
                                    .and_modify(|prev| *prev = (*prev).max(*ts))
                                    .or_insert(*ts);
                            }
                        }
                    }
                    let mut xml = String::from(
                        r#"<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">"#,
                    );
                    xml.push_str(&format!("<D:response><D:href>{prefix}</D:href></D:response>"));
                    for (ver, ts) in dirs {
                        let rfc3339 = chrono::DateTime::from_timestamp(ts, 0)
                            .unwrap()
                            .to_rfc3339();
                        xml.push_str(&format!(
                            "<D:response><D:href>{prefix}{ver}/</D:href><D:propstat><D:prop><D:getlastmodified>{rfc3339}</D:getlastmodified></D:prop></D:propstat></D:response>"
                        ));
                    }
                    xml.push_str("</D:multistatus>");
                    return (StatusCode::MULTI_STATUS, xml).into_response();
                }
                match method {
                    Method::PUT => {
                        let body: Bytes = axum::body::to_bytes(req.into_body(), usize::MAX)
                            .await
                            .unwrap_or_default();
                        store
                            .lock()
                            .await
                            .insert(path, (body.to_vec(), Utc::now().timestamp()));
                        StatusCode::CREATED.into_response()
                    }
                    Method::GET => {
                        if let Some((bytes, _)) = store.lock().await.get(&path).cloned() {
                            (StatusCode::OK, bytes).into_response()
                        } else {
                            StatusCode::NOT_FOUND.into_response()
                        }
                    }
                    Method::HEAD => {
                        if store.lock().await.contains_key(&path) {
                            (StatusCode::OK, [("etag", "\"mock-etag\"")]).into_response()
                        } else {
                            StatusCode::NOT_FOUND.into_response()
                        }
                    }
                    Method::DELETE => {
                        if fail_gc.load(Ordering::SeqCst) {
                            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
                        }
                        let prefix = if path.ends_with('/') {
                            path.clone()
                        } else {
                            format!("{path}/")
                        };
                        store
                            .lock()
                            .await
                            .retain(|k, _| k != &path && !k.starts_with(&prefix));
                        StatusCode::NO_CONTENT.into_response()
                    }
                    _ => StatusCode::METHOD_NOT_ALLOWED.into_response(),
                }
            }
        });

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://127.0.0.1:{}", addr.port()), handle)
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn upload_prunes_old_snapshots_and_preserves_active_and_recent() {
        let _home = crate::test_support::TempUserHome::new();
        crate::settings::reload_settings().expect("reload settings");

        let now = Utc::now().timestamp();
        let prefix = format!("/cc-switch-sync/v{PROTOCOL_VERSION}/db-v{DB_COMPAT_VERSION}/default");
        let mut initial = std::collections::HashMap::new();
        // Seed 20 old snapshots (>5m old) plus 1 fresh snapshot (<5m old)
        for i in 0..20 {
            let ts = now - 3600 - (i as i64) * 60;
            initial.insert(
                format!("{prefix}/snapshots/old-{i:02}/db.sql"),
                (b"sql".to_vec(), ts),
            );
            initial.insert(
                format!("{prefix}/snapshots/old-{i:02}/skills.zip"),
                (b"zip".to_vec(), ts),
            );
        }
        initial.insert(
            format!("{prefix}/snapshots/recent-peer/db.sql"),
            (b"sql".to_vec(), now - 60),
        );

        let store = std::sync::Arc::new(tokio::sync::Mutex::new(initial));
        let fail_gc = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (base_url, handle) = spawn_gc_mock_webdav_server(store.clone(), fail_gc.clone()).await;

        let db = crate::database::Database::memory().unwrap();
        let mut settings = WebDavSyncSettings {
            base_url,
            username: "u".to_string(),
            password: "p".to_string(),
            remote_root: "cc-switch-sync".to_string(),
            profile: "default".to_string(),
            ..WebDavSyncSettings::default()
        };

        upload(&db, &mut settings, false)
            .await
            .expect("upload with GC succeeds");

        let map = store.lock().await;
        let manifest: SyncManifest =
            serde_json::from_slice(&map.get(&format!("{prefix}/{REMOTE_MANIFEST}")).unwrap().0)
                .unwrap();
        let active_db = manifest.artifacts[REMOTE_DB_SQL].path.as_deref().unwrap();
        assert!(
            map.contains_key(&format!("{prefix}/{active_db}")),
            "active manifest target must never be deleted"
        );
        assert!(
            map.contains_key(&format!("{prefix}/snapshots/recent-peer/db.sql")),
            "snapshot inside 5-minute safety window must be kept"
        );
        // Count remaining distinct snapshot version dirs:
        // active (1) + recent-peer (1) + 13 newest old snaps (old-00..=old-12) = 15 total.
        let mut remaining_versions = std::collections::BTreeSet::new();
        for key in map.keys() {
            if let Some(rest) = key.strip_prefix(&format!("{prefix}/snapshots/")) {
                if let Some((ver, _)) = rest.split_once('/') {
                    remaining_versions.insert(ver.to_string());
                }
            }
        }
        assert_eq!(remaining_versions.len(), MAX_RETAINED_REMOTE_SNAPSHOTS);
        for i in 13..20 {
            assert!(
                !remaining_versions.contains(&format!("old-{i:02}")),
                "old-{i:02} should have been pruned"
            );
        }
        drop(map);

        // Upload must still succeed even if PROPFIND/DELETE fails with 500.
        fail_gc.store(true, std::sync::atomic::Ordering::SeqCst);
        upload(&db, &mut settings, false)
            .await
            .expect("upload must not fail when best-effort GC fails");

        handle.abort();
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn prune_anchors_fast_local_clock_to_active_server_timestamp() {
        let server_now = Utc::now().timestamp() - 3600; // Local clock is 1 hour ahead of WebDAV server
        let prefix = format!("/cc-switch-sync/v{PROTOCOL_VERSION}/db-v{DB_COMPAT_VERSION}/default");
        let mut initial = std::collections::HashMap::new();
        initial.insert(
            format!("{prefix}/snapshots/active-ver/db.sql"),
            (b"active".to_vec(), server_now),
        );
        initial.insert(
            format!("{prefix}/snapshots/0000-peer-recent/db.sql"),
            (b"peer".to_vec(), server_now - 60),
        );
        for i in 0..20 {
            let ts = server_now - 7200 - (i as i64) * 60;
            initial.insert(
                format!("{prefix}/snapshots/old-{i:02}/db.sql"),
                (b"old".to_vec(), ts),
            );
        }

        let store = std::sync::Arc::new(tokio::sync::Mutex::new(initial));
        let fail_gc = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (base_url, handle) = spawn_gc_mock_webdav_server(store.clone(), fail_gc).await;

        let settings = WebDavSyncSettings {
            base_url,
            username: "u".to_string(),
            password: "p".to_string(),
            remote_root: "cc-switch-sync".to_string(),
            profile: "default".to_string(),
            ..WebDavSyncSettings::default()
        };
        let auth = auth_for(&settings);
        prune_old_snapshots_best_effort(&settings, &auth, "active-ver").await;

        let map = store.lock().await;
        assert!(
            map.contains_key(&format!("{prefix}/snapshots/0000-peer-recent/db.sql")),
            "recent concurrent snapshot must survive even when local clock runs 1h fast"
        );
        assert!(map.contains_key(&format!("{prefix}/snapshots/active-ver/db.sql")));
        assert!(
            !map.contains_key(&format!("{prefix}/snapshots/old-19/db.sql")),
            "genuinely old snapshots beyond retention window should still be pruned"
        );

        handle.abort();
    }
}
