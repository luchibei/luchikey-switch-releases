//! S3 v2 sync protocol layer.
//!
//! Implements manifest-based synchronization on top of the S3 transport
//! primitives in [`super::s3`]. Artifact set: `db.sql` + `skills.zip`.

use std::collections::BTreeMap;

use chrono::Utc;
use serde_json::Value;

use crate::error::AppError;
use crate::services::s3::{self, S3Credentials};
use crate::settings::{update_s3_sync_status, S3SyncSettings, WebDavSyncStatus};

use super::sync_protocol::{
    anchor_snapshot_gc_now_ts, apply_snapshot_async, decrypt_and_verify_artifact_async,
    inspect_remote_encryption_async, localized, persist_sync_success_best_effort,
    prepare_upload_artifacts_async, resolve_artifact_remote_path, select_snapshots_to_prune,
    sha256_hex, validate_artifact_size_limit, validate_download_against_remote_encryption_async,
    validate_manifest_compat, validate_upload_against_remote_encryption_async, ArtifactMeta,
    RemoteLayout, RemoteSnapshotEntry, SyncManifest, DB_COMPAT_VERSION, MAX_MANIFEST_BYTES,
    MAX_RETAINED_REMOTE_SNAPSHOTS, MAX_SYNC_DOWNLOAD_BYTES, PROTOCOL_VERSION, REMOTE_DB_SQL,
    REMOTE_MANIFEST, REMOTE_SKILLS_ZIP, REMOTE_SNAPSHOTS_DIR, SNAPSHOT_GC_MIN_AGE_SECS,
};

#[cfg(test)]
pub(crate) fn sync_mutex() -> &'static tokio::sync::Mutex<()> {
    super::sync_protocol::sync_mutex()
}

// ─── Public API ──────────────────────────────────────────────

/// Check S3 connectivity by issuing a HEAD request against the bucket.
pub async fn check_connection(settings: &S3SyncSettings) -> Result<(), AppError> {
    settings.validate()?;
    let creds = creds_for(settings);
    s3::test_connection(&creds).await
}

/// Upload local snapshot (db + skills) to remote S3.
pub async fn upload(
    db: &crate::database::Database,
    settings: &mut S3SyncSettings,
    allow_plaintext_overwrite: bool,
) -> Result<Value, AppError> {
    settings.validate()?;
    let creds = creds_for(settings);
    let enc_key = settings.encryption_key.trim();

    // Check existing remote manifest before uploading so a device without
    // the key (or with a mismatched key) never overwrites an encrypted snapshot.
    let manifest_key = s3_key(settings, REMOTE_MANIFEST);
    let existing_manifest: Option<SyncManifest> =
        match s3::get_object(&creds, &manifest_key, MAX_MANIFEST_BYTES).await? {
            Some((bytes, _)) => {
                Some(serde_json::from_slice(&bytes).map_err(|e| AppError::Json {
                    path: REMOTE_MANIFEST.to_string(),
                    source: e,
                })?)
            }
            None => None,
        };
    validate_upload_against_remote_encryption_async(
        existing_manifest,
        enc_key.to_string(),
        allow_plaintext_overwrite,
    )
    .await?;

    // Offload SQLite export, Skills ZIP packing, PBKDF2 key-check, and AES-GCM sealing
    // to a blocking worker so Tokio async workers serving live proxy streams stay responsive.
    let prepared = prepare_upload_artifacts_async(db.clone(), enc_key.to_string()).await?;

    // Upload order: write versioned artifacts first, then atomically switch manifest last.
    // An interrupted upload leaves the previous manifest and its versioned objects intact.
    let db_key = s3_key(settings, &prepared.db_remote_path);
    s3::put_object(&creds, &db_key, prepared.db_bytes, prepared.db_mime).await?;

    let skills_key = s3_key(settings, &prepared.skills_remote_path);
    s3::put_object(
        &creds,
        &skills_key,
        prepared.skills_bytes,
        prepared.skills_mime,
    )
    .await?;

    s3::put_object(
        &creds,
        &manifest_key,
        prepared.manifest_bytes,
        "application/json",
    )
    .await?;

    // Best-effort remote snapshot retention GC: never fail upload if listing or deleting fails,
    // and never delete the active manifest target or snapshots inside the 5-minute safety window.
    prune_old_snapshots_best_effort(settings, &creds, &prepared.version_id).await;

    // Fetch etag (best-effort, don't fail the upload)
    let etag = match s3::head_object(&creds, &manifest_key).await {
        Ok(e) => e,
        Err(e) => {
            log::debug!("[S3] Failed to fetch ETag after upload: {e}");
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
    settings: &mut S3SyncSettings,
) -> Result<Value, AppError> {
    settings.validate()?;
    let creds = creds_for(settings);
    let manifest_key = s3_key(settings, REMOTE_MANIFEST);
    let remote_hash = s3::get_object(&creds, &manifest_key, MAX_MANIFEST_BYTES)
        .await?
        .map(|(bytes, _)| sha256_hex(&bytes));
    super::sync_protocol::ensure_remote_manifest_matches_expected(
        settings.status.last_remote_manifest_hash.as_deref(),
        remote_hash.as_deref(),
    )?;
    upload(db, settings, false).await
}

/// Download remote snapshot and apply to local database + skills.
pub async fn download(
    db: &crate::database::Database,
    settings: &mut S3SyncSettings,
) -> Result<Value, AppError> {
    settings.validate()?;
    let creds = creds_for(settings);

    let manifest_key = s3_key(settings, REMOTE_MANIFEST);
    let (manifest_bytes, etag) = s3::get_object(&creds, &manifest_key, MAX_MANIFEST_BYTES)
        .await?
        .ok_or_else(|| {
            localized(
                "s3.sync.remote_empty",
                "远端没有可下载的同步数据",
                "No downloadable sync data found on the remote.",
            )
        })?;

    let manifest: SyncManifest =
        serde_json::from_slice(&manifest_bytes).map_err(|e| AppError::Json {
            path: REMOTE_MANIFEST.to_string(),
            source: e,
        })?;

    validate_manifest_compat(&manifest, RemoteLayout::Current)?;
    let expect_encrypted = manifest.encryption.is_some();
    validate_download_against_remote_encryption_async(
        manifest.clone(),
        settings.encryption_key.trim().to_string(),
    )
    .await?;

    // Download and verify artifacts (PBKDF2/AES-GCM/SHA-256 run on blocking worker)
    let db_sql = download_and_verify(
        settings,
        &creds,
        REMOTE_DB_SQL,
        &manifest.artifacts,
        expect_encrypted,
    )
    .await?;
    let skills_zip = download_and_verify(
        settings,
        &creds,
        REMOTE_SKILLS_ZIP,
        &manifest.artifacts,
        expect_encrypted,
    )
    .await?;

    // Apply snapshot (Skills ZIP unpack + SQLite import) off async worker threads
    apply_snapshot_async(db.clone(), db_sql, skills_zip).await?;

    let manifest_hash = sha256_hex(&manifest_bytes);
    let _persisted =
        persist_sync_success_best_effort(settings, manifest_hash, etag, persist_sync_success);
    Ok(serde_json::json!({ "status": "downloaded" }))
}

/// Fetch remote manifest info without downloading artifacts.
pub async fn fetch_remote_info(settings: &S3SyncSettings) -> Result<Option<Value>, AppError> {
    settings.validate()?;
    let creds = creds_for(settings);
    let manifest_key = s3_key(settings, REMOTE_MANIFEST);

    let Some((bytes, _)) = s3::get_object(&creds, &manifest_key, MAX_MANIFEST_BYTES).await? else {
        return Ok(None);
    };

    let manifest: SyncManifest = serde_json::from_slice(&bytes).map_err(|e| AppError::Json {
        path: REMOTE_MANIFEST.to_string(),
        source: e,
    })?;

    let compatible = validate_manifest_compat(&manifest, RemoteLayout::Current).is_ok();
    let encryption_status = inspect_remote_encryption_async(
        Some(manifest.clone()),
        settings.encryption_key.trim().to_string(),
    )
    .await?;

    let payload = serde_json::json!({
        "deviceName": manifest.device_name,
        "createdAt": manifest.created_at,
        "snapshotId": manifest.snapshot_id,
        "version": manifest.version,
        "protocolVersion": manifest.version,
        "dbCompatVersion": manifest.db_compat_version,
        "compatible": compatible,
        "artifacts": manifest.artifacts.keys().collect::<Vec<_>>(),
        "layout": RemoteLayout::Current.as_str(),
        "remotePath": s3_dir_display(settings),
        "encrypted": manifest.encryption.is_some(),
        "encryptionStatus": encryption_status.as_str(),
    });

    Ok(Some(payload))
}

// ─── Sync status persistence ─────────────────────────────────

fn persist_sync_success(
    settings: &mut S3SyncSettings,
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
    update_s3_sync_status(status)
}

// ─── Download & verify ───────────────────────────────────────

async fn download_and_verify(
    settings: &S3SyncSettings,
    creds: &S3Credentials,
    artifact_name: &'static str,
    artifacts: &BTreeMap<String, ArtifactMeta>,
    expect_encrypted: bool,
) -> Result<Vec<u8>, AppError> {
    let meta = artifacts.get(artifact_name).ok_or_else(|| {
        localized(
            "s3.sync.manifest_missing_artifact",
            format!("manifest 中缺少 artifact: {artifact_name}"),
            format!("Manifest missing artifact: {artifact_name}"),
        )
    })?;
    validate_artifact_size_limit(artifact_name, meta.size)?;

    let remote_rel_path = resolve_artifact_remote_path(artifact_name, meta)?;
    let key = s3_key(settings, remote_rel_path);
    let (bytes, _) = s3::get_object(creds, &key, MAX_SYNC_DOWNLOAD_BYTES)
        .await?
        .ok_or_else(|| {
            localized(
                "s3.sync.remote_missing_artifact",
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

// ─── S3 key helpers ──────────────────────────────────────────

/// Build the S3 object key for a given artifact.
///
/// Format: `{remote_root}/v{PROTOCOL_VERSION}/db-v{DB_COMPAT_VERSION}/{profile}/{artifact}`
/// Example: `cc-switch-sync/v2/db-v6/default/manifest.json`
fn s3_key(settings: &S3SyncSettings, artifact: &str) -> String {
    let dir = s3_dir_display(settings);
    let artifact_segs: Vec<&str> = artifact
        .trim_matches('/')
        .split('/')
        .filter(|s| !s.is_empty())
        .collect();
    if artifact_segs.is_empty() {
        dir
    } else {
        format!("{dir}/{}", artifact_segs.join("/"))
    }
}

fn s3_dir_display(settings: &S3SyncSettings) -> String {
    let mut segs: Vec<String> = Vec::new();
    segs.extend(
        settings
            .remote_root
            .trim()
            .trim_matches('/')
            .split('/')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
    );
    segs.push(format!("v{PROTOCOL_VERSION}"));
    segs.push(format!("db-v{DB_COMPAT_VERSION}"));
    segs.extend(
        settings
            .profile
            .trim()
            .trim_matches('/')
            .split('/')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
    );
    segs.join("/")
}

async fn prune_old_snapshots_best_effort(
    settings: &S3SyncSettings,
    creds: &S3Credentials,
    active_version_id: &str,
) {
    let snapshots_prefix = format!("{}/", s3_key(settings, REMOTE_SNAPSHOTS_DIR));
    let listed = match s3::list_objects(creds, &snapshots_prefix).await {
        Ok(objects) => objects,
        Err(err) => {
            log::warn!("[S3] Snapshot GC skipped (list failed): {err}");
            return;
        }
    };

    let mut keys_by_version: BTreeMap<String, (Option<i64>, Vec<String>)> = BTreeMap::new();
    for obj in listed {
        let Some(rest) = obj.key.strip_prefix(&snapshots_prefix) else {
            continue;
        };
        let Some((ver, _)) = rest.split_once('/') else {
            continue;
        };
        if ver.is_empty() || ver == "." || ver == ".." {
            continue;
        }
        let entry = keys_by_version
            .entry(ver.to_string())
            .or_insert_with(|| (obj.last_modified, Vec::new()));
        match (entry.0, obj.last_modified) {
            (Some(prev), Some(next)) if next > prev => entry.0 = Some(next),
            (None, Some(next)) => entry.0 = Some(next),
            _ => {}
        }
        entry.1.push(obj.key);
    }

    let entries: Vec<RemoteSnapshotEntry> = keys_by_version
        .iter()
        .map(|(ver, (ts, _))| RemoteSnapshotEntry {
            version_id: ver.clone(),
            last_modified: *ts,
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

    let mut keys_to_delete = Vec::new();
    for old_version in to_prune {
        if old_version == active_version_id {
            continue;
        }
        if let Some((_, keys)) = keys_by_version.remove(&old_version) {
            keys_to_delete.extend(keys);
        }
    }
    if keys_to_delete.is_empty() {
        return;
    }

    for (key, err) in s3::delete_objects(creds, &keys_to_delete).await {
        log::warn!("[S3] Failed to prune old snapshot object {key}: {err}");
    }
}

fn creds_for(settings: &S3SyncSettings) -> S3Credentials {
    S3Credentials {
        access_key_id: settings.access_key_id.clone(),
        secret_access_key: settings.secret_access_key.clone(),
        region: settings.region.clone(),
        bucket: settings.bucket.clone(),
        endpoint: settings.endpoint.clone(),
    }
}

// ─── Tests ───────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn test_settings() -> S3SyncSettings {
        S3SyncSettings {
            remote_root: "cc-switch-sync".to_string(),
            profile: "default".to_string(),
            ..S3SyncSettings::default()
        }
    }

    #[test]
    fn s3_key_uses_v2_and_correct_format() {
        let settings = test_settings();
        let key = s3_key(&settings, "manifest.json");
        assert_eq!(key, "cc-switch-sync/v2/db-v6/default/manifest.json");
    }

    #[test]
    fn s3_key_with_custom_profile() {
        let settings = S3SyncSettings {
            remote_root: "my-root".to_string(),
            profile: "work".to_string(),
            ..S3SyncSettings::default()
        };
        assert_eq!(s3_key(&settings, "db.sql"), "my-root/v2/db-v6/work/db.sql");
    }

    #[test]
    fn s3_key_matches_expected_pattern() {
        let settings = test_settings();
        let key = s3_key(&settings, "skills.zip");
        // Should follow {remote_root}/v{version}/db-v{db}/{profile}/{artifact}
        let parts: Vec<&str> = key.splitn(5, '/').collect();
        assert_eq!(parts.len(), 5);
        assert_eq!(parts[0], "cc-switch-sync");
        assert_eq!(parts[1], "v2");
        assert_eq!(parts[2], "db-v6");
        assert_eq!(parts[3], "default");
        assert_eq!(parts[4], "skills.zip");
    }

    #[test]
    fn sync_mutex_is_singleton() {
        let m1 = sync_mutex();
        let m2 = sync_mutex();
        assert!(
            std::ptr::eq(m1, m2),
            "sync_mutex must return the same instance"
        );
    }

    #[test]
    fn creds_for_maps_all_fields() {
        let settings = S3SyncSettings {
            access_key_id: "AKID".to_string(),
            secret_access_key: "SECRET".to_string(),
            region: "us-west-2".to_string(),
            bucket: "my-bucket".to_string(),
            endpoint: "minio.local:9000".to_string(),
            ..S3SyncSettings::default()
        };
        let creds = creds_for(&settings);
        assert_eq!(creds.access_key_id, "AKID");
        assert_eq!(creds.secret_access_key, "SECRET");
        assert_eq!(creds.region, "us-west-2");
        assert_eq!(creds.bucket, "my-bucket");
        assert_eq!(creds.endpoint, "minio.local:9000");
    }

    async fn spawn_mock_s3_server(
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
                        (StatusCode::OK, [("etag", "\"mock-etag\"")]).into_response()
                    }
                    Method::GET => {
                        if let Some(bytes) = store.lock().await.get(&path).cloned() {
                            (StatusCode::OK, [("etag", "\"mock-etag\"")], bytes).into_response()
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
        let (endpoint, handle) = spawn_mock_s3_server(store.clone(), fail_put_suffix.clone()).await;

        let db = crate::database::Database::memory().unwrap();
        let p1 = crate::provider::Provider::with_id(
            "s3-p1".into(),
            "S3 Provider One".into(),
            serde_json::json!({ "env": { "ANTHROPIC_AUTH_TOKEN": "tok-s3-1" } }),
            None,
        );
        db.save_provider(&crate::app_config::AppType::Claude, &p1)
            .unwrap();

        let mut settings = S3SyncSettings {
            access_key_id: "AKID".to_string(),
            secret_access_key: "SECRET".to_string(),
            region: "us-east-1".to_string(),
            bucket: "test-bucket".to_string(),
            endpoint,
            remote_root: "cc-switch-sync".to_string(),
            profile: "default".to_string(),
            ..S3SyncSettings::default()
        };

        upload(&db, &mut settings, false)
            .await
            .expect("first S3 versioned upload");

        let p2 = crate::provider::Provider::with_id(
            "s3-p2".into(),
            "S3 Provider Two".into(),
            serde_json::json!({ "env": { "ANTHROPIC_AUTH_TOKEN": "tok-s3-2" } }),
            None,
        );
        db.save_provider(&crate::app_config::AppType::Claude, &p2)
            .unwrap();
        *fail_put_suffix.lock().await = Some("/skills.zip".to_string());
        assert!(
            upload(&db, &mut settings, false).await.is_err(),
            "second upload should fail when skills.zip PUT fails"
        );
        *fail_put_suffix.lock().await = None;

        let restored_db = crate::database::Database::memory().unwrap();
        download(&restored_db, &mut settings)
            .await
            .expect("previous versioned S3 snapshot must still be restorable");
        let providers = restored_db
            .get_all_providers(&crate::app_config::AppType::Claude)
            .unwrap();
        assert!(providers.contains_key("s3-p1"));
        assert!(!providers.contains_key("s3-p2"));

        handle.abort();
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn download_remains_backward_compatible_with_unversioned_manifest() {
        let _home = crate::test_support::TempUserHome::new();
        crate::settings::reload_settings().expect("reload settings");

        let store = std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new()));
        let fail_put_suffix = std::sync::Arc::new(tokio::sync::Mutex::new(None));
        let (endpoint, handle) = spawn_mock_s3_server(store.clone(), fail_put_suffix).await;

        let src_db = crate::database::Database::memory().unwrap();
        let p_legacy = crate::provider::Provider::with_id(
            "s3-legacy".into(),
            "S3 Legacy".into(),
            serde_json::json!({ "env": { "ANTHROPIC_AUTH_TOKEN": "tok-s3-legacy" } }),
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

        let mut settings = S3SyncSettings {
            access_key_id: "AKID".to_string(),
            secret_access_key: "SECRET".to_string(),
            region: "us-east-1".to_string(),
            bucket: "test-bucket".to_string(),
            endpoint,
            remote_root: "cc-switch-sync".to_string(),
            profile: "default".to_string(),
            ..S3SyncSettings::default()
        };

        let prefix = format!("/{}", settings.bucket);
        {
            let mut map = store.lock().await;
            map.insert(
                format!("{prefix}/{}", s3_key(&settings, REMOTE_DB_SQL)),
                snap.db_sql,
            );
            map.insert(
                format!("{prefix}/{}", s3_key(&settings, REMOTE_SKILLS_ZIP)),
                snap.skills_zip,
            );
            map.insert(
                format!("{prefix}/{}", s3_key(&settings, REMOTE_MANIFEST)),
                legacy_manifest_bytes,
            );
        }

        let dst_db = crate::database::Database::memory().unwrap();
        download(&dst_db, &mut settings)
            .await
            .expect("legacy unversioned S3 snapshot must remain restorable");
        let providers = dst_db
            .get_all_providers(&crate::app_config::AppType::Claude)
            .unwrap();
        assert!(providers.contains_key("s3-legacy"));

        handle.abort();
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn encrypted_download_rejects_plaintext_injection_and_manifest_downgrade() {
        let _home = crate::test_support::TempUserHome::new();
        crate::settings::reload_settings().expect("reload settings");

        let store = std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new()));
        let fail_put_suffix = std::sync::Arc::new(tokio::sync::Mutex::new(None));
        let (endpoint, handle) = spawn_mock_s3_server(store.clone(), fail_put_suffix).await;

        let src_db = crate::database::Database::memory().unwrap();
        let legit = crate::provider::Provider::with_id(
            "s3-legit".into(),
            "S3 Legit".into(),
            serde_json::json!({ "env": { "ANTHROPIC_AUTH_TOKEN": "tok-s3-legit" } }),
            None,
        );
        src_db
            .save_provider(&crate::app_config::AppType::Claude, &legit)
            .unwrap();

        let mut settings = S3SyncSettings {
            access_key_id: "AKID".to_string(),
            secret_access_key: "SECRET".to_string(),
            region: "us-east-1".to_string(),
            bucket: "test-bucket".to_string(),
            endpoint,
            remote_root: "cc-switch-sync".to_string(),
            profile: "default".to_string(),
            encryption_key: "s3-top-secret-key".to_string(),
            ..S3SyncSettings::default()
        };

        upload(&src_db, &mut settings, false)
            .await
            .expect("encrypted S3 upload succeeds");

        // Legitimate encrypted download succeeds
        let ok_db = crate::database::Database::memory().unwrap();
        download(&ok_db, &mut settings)
            .await
            .expect("encrypted S3 download succeeds with matching key");
        assert!(ok_db
            .get_all_providers(&crate::app_config::AppType::Claude)
            .unwrap()
            .contains_key("s3-legit"));

        // Prepare attacker plaintext DB payload
        let evil_db = crate::database::Database::memory().unwrap();
        let evil = crate::provider::Provider::with_id(
            "s3-evil".into(),
            "S3 Evil".into(),
            serde_json::json!({ "env": { "ANTHROPIC_AUTH_TOKEN": "tok-s3-evil" } }),
            None,
        );
        evil_db
            .save_provider(&crate::app_config::AppType::Claude, &evil)
            .unwrap();
        let evil_sql = evil_db.export_sql_string_for_sync().unwrap().into_bytes();

        let prefix = format!("/{}", settings.bucket);
        let manifest_path = format!("{prefix}/{}", s3_key(&settings, REMOTE_MANIFEST));
        let original_manifest: SyncManifest = {
            let map = store.lock().await;
            serde_json::from_slice(map.get(&manifest_path).unwrap()).unwrap()
        };
        let db_rel = original_manifest.artifacts[REMOTE_DB_SQL]
            .path
            .clone()
            .unwrap();

        // Attack 1: Keep manifest.encryption, inject plaintext db.sql + matching sha256/size
        {
            let mut tampered = original_manifest.clone();
            let meta = tampered.artifacts.get_mut(REMOTE_DB_SQL).unwrap();
            meta.sha256 = sha256_hex(&evil_sql);
            meta.size = evil_sql.len() as u64;
            let mut map = store.lock().await;
            map.insert(
                format!("{prefix}/{}", s3_key(&settings, &db_rel)),
                evil_sql.clone(),
            );
            map.insert(
                manifest_path.clone(),
                serde_json::to_vec_pretty(&tampered).unwrap(),
            );
        }
        let victim_db_1 = crate::database::Database::memory().unwrap();
        let err = download(&victim_db_1, &mut settings)
            .await
            .expect_err("plaintext injection under encrypted S3 manifest must be rejected");
        assert!(
            err.to_string().contains("unencrypted") || err.to_string().contains("明文"),
            "unexpected error: {err}"
        );
        assert!(victim_db_1
            .get_all_providers(&crate::app_config::AppType::Claude)
            .unwrap()
            .is_empty());

        // Attack 2: Strip manifest.encryption completely to attempt silent plaintext downgrade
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

    async fn spawn_gc_mock_s3_server(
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
                let query = req.uri().query().unwrap_or("").to_string();
                match method {
                    Method::PUT => {
                        let body: Bytes = axum::body::to_bytes(req.into_body(), usize::MAX)
                            .await
                            .unwrap_or_default();
                        store
                            .lock()
                            .await
                            .insert(path, (body.to_vec(), Utc::now().timestamp()));
                        (StatusCode::OK, [("etag", "\"mock-etag\"")]).into_response()
                    }
                    Method::GET if query.contains("list-type=2") => {
                        if fail_gc.load(Ordering::SeqCst) {
                            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
                        }
                        let parsed = url::Url::parse(&format!("http://localhost{path}?{query}"))
                            .expect("mock list url");
                        let list_prefix = parsed
                            .query_pairs()
                            .find(|(k, _)| k == "prefix")
                            .map(|(_, v)| v.into_owned())
                            .unwrap_or_default();
                        let bucket_prefix = format!("{}/", path.trim_end_matches('/'));
                        let mut xml = String::from(
                            r#"<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated>"#,
                        );
                        for (full_path, (_, ts)) in store.lock().await.iter() {
                            if let Some(encoded_key) = full_path.strip_prefix(&bucket_prefix) {
                                // Decode percent-encoded mock key to compare against raw prefix.
                                let key = url::form_urlencoded::parse(
                                    format!("k={encoded_key}").as_bytes(),
                                )
                                .next()
                                .map(|(_, v)| v.into_owned())
                                .unwrap_or_else(|| encoded_key.to_string());
                                if key.starts_with(&list_prefix) {
                                    let iso = chrono::DateTime::from_timestamp(*ts, 0)
                                        .unwrap()
                                        .to_rfc3339();
                                    let escaped = key
                                        .replace('&', "&amp;")
                                        .replace('<', "&lt;")
                                        .replace('>', "&gt;");
                                    xml.push_str(&format!(
                                        "<Contents><Key>{escaped}</Key><LastModified>{iso}</LastModified></Contents>"
                                    ));
                                }
                            }
                        }
                        xml.push_str("</ListBucketResult>");
                        (StatusCode::OK, xml).into_response()
                    }
                    Method::GET => {
                        if let Some((bytes, _)) = store.lock().await.get(&path).cloned() {
                            (StatusCode::OK, [("etag", "\"mock-etag\"")], bytes).into_response()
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
                        store.lock().await.remove(&path);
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
        let bucket = "test-bucket";
        let prefix =
            format!("/{bucket}/cc-switch-sync/v{PROTOCOL_VERSION}/db-v{DB_COMPAT_VERSION}/default");
        let mut initial = std::collections::HashMap::new();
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
        let (endpoint, handle) = spawn_gc_mock_s3_server(store.clone(), fail_gc.clone()).await;

        let db = crate::database::Database::memory().unwrap();
        let mut settings = S3SyncSettings {
            access_key_id: "AKID".to_string(),
            secret_access_key: "SECRET".to_string(),
            region: "us-east-1".to_string(),
            bucket: bucket.to_string(),
            endpoint,
            remote_root: "cc-switch-sync".to_string(),
            profile: "default".to_string(),
            ..S3SyncSettings::default()
        };

        upload(&db, &mut settings, false)
            .await
            .expect("S3 upload with GC succeeds");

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

        // Upload must still succeed even if ListObjectsV2/DELETE returns 500.
        fail_gc.store(true, std::sync::atomic::Ordering::SeqCst);
        upload(&db, &mut settings, false)
            .await
            .expect("S3 upload must not fail when best-effort GC fails");

        handle.abort();
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn upload_and_download_handle_special_chars_and_utf8_in_root_and_profile() {
        let _home = crate::test_support::TempUserHome::new();
        crate::settings::reload_settings().expect("reload settings");

        let store = std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new()));
        let fail_put_suffix = std::sync::Arc::new(tokio::sync::Mutex::new(None));
        let (endpoint, handle) = spawn_mock_s3_server(store.clone(), fail_put_suffix).await;

        let src_db = crate::database::Database::memory().unwrap();
        let p = crate::provider::Provider::with_id(
            "s3-special".into(),
            "S3 Special".into(),
            serde_json::json!({ "env": { "ANTHROPIC_AUTH_TOKEN": "tok-special" } }),
            None,
        );
        src_db
            .save_provider(&crate::app_config::AppType::Claude, &p)
            .unwrap();

        let mut settings = S3SyncSettings {
            access_key_id: "AKID".to_string(),
            secret_access_key: "SECRET".to_string(),
            region: "us-east-1".to_string(),
            bucket: "test-bucket".to_string(),
            endpoint,
            remote_root: "/work+personal/备份 #1/".to_string(),
            profile: "mac (home)@2026?v=2".to_string(),
            ..S3SyncSettings::default()
        };
        settings.normalize();

        upload(&src_db, &mut settings, false)
            .await
            .expect("upload with special chars and UTF-8 in root/profile succeeds");

        let dst_db = crate::database::Database::memory().unwrap();
        download(&dst_db, &mut settings)
            .await
            .expect("download with special chars and UTF-8 in root/profile succeeds");
        assert!(dst_db
            .get_all_providers(&crate::app_config::AppType::Claude)
            .unwrap()
            .contains_key("s3-special"));

        handle.abort();
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn prune_anchors_fast_local_clock_to_active_server_timestamp() {
        let server_now = Utc::now().timestamp() - 3600; // Local clock is 1 hour ahead of S3 server
        let bucket = "test-bucket";
        let prefix =
            format!("/{bucket}/cc-switch-sync/v{PROTOCOL_VERSION}/db-v{DB_COMPAT_VERSION}/default");
        let mut initial = std::collections::HashMap::new();
        initial.insert(
            format!("{prefix}/snapshots/active-ver/db.sql"),
            (b"active".to_vec(), server_now),
        );
        // Concurrent peer uploaded 60s before active on the server (> 5m behind local clock,
        // so unanchored GC would erroneously delete it when >= MAX_RETAINED_REMOTE_SNAPSHOTS).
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
        let (endpoint, handle) = spawn_gc_mock_s3_server(store.clone(), fail_gc).await;

        let settings = S3SyncSettings {
            access_key_id: "AKID".to_string(),
            secret_access_key: "SECRET".to_string(),
            region: "us-east-1".to_string(),
            bucket: bucket.to_string(),
            endpoint,
            remote_root: "cc-switch-sync".to_string(),
            profile: "default".to_string(),
            ..S3SyncSettings::default()
        };
        let creds = creds_for(&settings);
        prune_old_snapshots_best_effort(&settings, &creds, "active-ver").await;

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
