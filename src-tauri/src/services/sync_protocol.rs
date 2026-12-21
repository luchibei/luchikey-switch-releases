//! Transport-agnostic sync protocol layer.
//!
//! Shared by WebDAV, S3, and future transports. Artifact set: `db.sql` + `skills.zip`.

use std::collections::BTreeMap;
use std::fs;
use std::future::Future;
use std::process::Command;
use std::sync::OnceLock;
use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tempfile::tempdir;

use crate::error::AppError;
use crate::services::skill::{skill_state_read_guard, skill_state_write_guard};
use crate::services::sync_crypto;

// Re-export archive functions for use by transport layers.
pub(crate) use super::webdav_sync::archive::{
    backup_current_skills, restore_skills_zip, zip_skills_ssot,
};

// ─── Protocol constants ──────────────────────────────────────

/// Wire-format identifier stored in remote manifests.
/// Retains historic "webdav" naming for backward compatibility with existing remotes.
pub(crate) const PROTOCOL_FORMAT: &str = "cc-switch-webdav-sync";
pub(crate) const PROTOCOL_VERSION: u32 = 2;
pub(crate) const DB_COMPAT_VERSION: u32 = 6;
pub(crate) const LEGACY_DB_COMPAT_VERSION: u32 = 5;
pub(crate) const REMOTE_DB_SQL: &str = "db.sql";
pub(crate) const REMOTE_SKILLS_ZIP: &str = "skills.zip";
pub(crate) const REMOTE_MANIFEST: &str = "manifest.json";
pub(crate) const REMOTE_SNAPSHOTS_DIR: &str = "snapshots";
/// Maximum number of versioned remote snapshots (`snapshots/<version_id>/`) retained after upload.
pub(crate) const MAX_RETAINED_REMOTE_SNAPSHOTS: usize = 15;
/// Minimum age before an old remote snapshot can be pruned (guards racing readers).
pub(crate) const SNAPSHOT_GC_MIN_AGE_SECS: i64 = 5 * 60;
pub(crate) const MAX_DEVICE_NAME_LEN: usize = 64;
pub(crate) const MAX_MANIFEST_BYTES: usize = 1024 * 1024;
pub(crate) const MAX_SYNC_ARTIFACT_BYTES: u64 = 512 * 1024 * 1024;
/// Download size cap allowing for encryption framing overhead on top of [`MAX_SYNC_ARTIFACT_BYTES`].
pub(crate) const MAX_SYNC_DOWNLOAD_BYTES: usize =
    MAX_SYNC_ARTIFACT_BYTES as usize + sync_crypto::ENCRYPTION_OVERHEAD;

// ─── Transfer timeouts ──────────────────────────────────────

/// Floor of the overall timeout for large transfers (db.sql, skills.zip).
const TRANSFER_BASE_TIMEOUT_SECS: u64 = 300;
/// Slowest throughput the overall timeout still accommodates (16 KiB/s).
const TRANSFER_MIN_BYTES_PER_SEC: u64 = 16 * 1024;
/// A transfer that makes no progress for this long (waiting for response
/// headers, or between two body chunks) is treated as stalled.
pub(crate) const TRANSFER_IDLE_TIMEOUT: Duration = Duration::from_secs(120);

/// Overall timeout for transferring up to `len` bytes.
///
/// reqwest's request timeout covers the whole body, so a fixed 300 s cut off
/// healthy-but-slow downloads of large skills.zip archives mid-stream (#8428).
/// The budget now grows with the payload size; stalls are caught separately by
/// [`TRANSFER_IDLE_TIMEOUT`] where the transport can observe progress.
pub(crate) fn transfer_timeout(len: u64) -> Duration {
    Duration::from_secs(TRANSFER_BASE_TIMEOUT_SECS.saturating_add(len / TRANSFER_MIN_BYTES_PER_SEC))
}

/// Describe a WebDAV/S3 transport failure as `(zh, en)`: a short category plus
/// the reqwest cause chain (URL stripped).
///
/// `is_request()` means the request was built but failed while being sent
/// (connection reset or closed mid-body, TLS / HTTP-2 errors…); only
/// `is_builder()` is a request build failure. Labelling the former "request
/// build failed" and dropping the cause left users with nothing to act on (#9559).
pub(crate) fn transport_failure_reason(err: reqwest::Error) -> (String, String) {
    let (zh, en) = if err.is_timeout() {
        ("请求超时", "request timed out")
    } else if err.is_connect() {
        ("连接失败", "connection failed")
    } else if err.is_builder() {
        ("请求构造失败", "request build failed")
    } else if err.is_request() {
        ("发送失败", "failed to send")
    } else {
        ("网络请求失败", "network request failed")
    };
    let detail = crate::proxy::error::describe_reqwest_error(err);
    (format!("{zh}: {detail}"), format!("{en}: {detail}"))
}

// ─── Sync operation lock ────────────────────────────────────

/// Serialize every snapshot upload/download across all transports.
///
/// WebDAV and S3 used to own separate mutexes, which allowed two transports to
/// restore the database and Skills SSOT concurrently. Keep the lock in this
/// transport-agnostic layer so future transports automatically share it too.
pub(crate) fn sync_mutex() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

pub(crate) async fn run_with_sync_lock<T, Fut>(operation: Fut) -> Result<T, AppError>
where
    Fut: Future<Output = Result<T, AppError>>,
{
    let _guard = sync_mutex().lock().await;
    operation.await
}

/// Tables whose changes make the remote configuration snapshot stale.
///
/// Keep this transport-agnostic so WebDAV and S3 cannot silently drift apart.
/// `model_pricing` is intentionally excluded while its local JSON sidecar is
/// the user-owned SSOT.
pub(crate) fn should_trigger_auto_sync_for_table(table: &str) -> bool {
    let normalized = table.trim().to_ascii_lowercase();
    matches!(
        normalized.as_str(),
        "providers"
            | "provider_endpoints"
            | "mcp_servers"
            | "prompts"
            | "skills"
            | "skill_repos"
            | "profiles"
            | "settings"
            | "proxy_config"
    )
}

// ─── Error helpers ───────────────────────────────────────────

pub(crate) fn localized(
    key: &'static str,
    zh: impl Into<String>,
    en: impl Into<String>,
) -> AppError {
    AppError::localized(key, zh, en)
}

pub(crate) fn io_context_localized(
    _key: &'static str,
    zh: impl Into<String>,
    en: impl Into<String>,
    source: std::io::Error,
) -> AppError {
    let zh_msg = zh.into();
    let en_msg = en.into();
    AppError::IoContext {
        context: format!("{zh_msg} ({en_msg})"),
        source,
    }
}

// ─── Cloud-data encryption helpers ───────────────────────────

/// Seal an artifact before upload when an encryption key is configured.
///
/// Returns `(bytes, content_type)`. Encrypted payloads are opaque binary
/// (`application/octet-stream`) because the ciphertext no longer matches the
/// artifact's natural format; when no key is set the plaintext and its
/// original content type pass through unchanged. Call this in every transport
/// upload path (WebDAV, S3, ...) so remote copies are encrypted uniformly.
pub(crate) fn encrypt_artifact_for_upload(
    plaintext: Vec<u8>,
    plaintext_content_type: &'static str,
    key: &str,
) -> Result<(Vec<u8>, &'static str), AppError> {
    let key = key.trim();
    if key.is_empty() {
        return Ok((plaintext, plaintext_content_type));
    }
    let sealed = sync_crypto::encrypt(&plaintext, key)
        .map_err(|e| AppError::Config(format!("Encryption failed: {e}")))?;
    Ok((sealed, "application/octet-stream"))
}

/// Open a downloaded artifact and enforce encryption authenticity & anti-downgrade invariants.
///
/// - When `expect_encrypted` is `true` (manifest advertises `encryption: Some(...)`),
///   plaintext artifacts MUST be rejected so a compromised remote or MITM cannot bypass
///   AES-256-GCM authentication by swapping in plaintext + a matching plaintext SHA-256.
/// - When a non-empty local encryption `key` is configured, plaintext artifacts are also
///   rejected even if `expect_encrypted` is `false` (defense-in-depth against silent
///   manifest downgrade).
/// - An encrypted artifact without a configured key is always a hard error.
pub(crate) fn decrypt_artifact_from_download(
    bytes: Vec<u8>,
    key: &str,
    artifact_name: &str,
    expect_encrypted: bool,
) -> Result<Vec<u8>, AppError> {
    let key = key.trim();
    let has_encrypted_envelope = sync_crypto::is_encrypted(&bytes);
    if expect_encrypted {
        if !has_encrypted_envelope {
            return Err(localized(
                "sync.encryption.plaintext_artifact_rejected",
                format!(
                    "远端 artifact {artifact_name} 为明文，但 manifest 要求加密校验，已拒绝下载以防篡改或明文降级。"
                ),
                format!(
                    "Remote artifact {artifact_name} is unencrypted while the remote manifest requires encryption; download rejected to prevent tampering or downgrade."
                ),
            ));
        }
    } else if !has_encrypted_envelope {
        if !key.is_empty() {
            return Err(localized(
                "sync.encryption.remote_unencrypted_with_local_key",
                format!(
                    "当前设备已配置云数据加密密钥，但远端 artifact {artifact_name} 未加密，已阻止下载以防明文降级。"
                ),
                format!(
                    "This device has a Cloud Data Encryption Key configured, but remote artifact {artifact_name} is unencrypted; download refused to prevent plaintext downgrade."
                ),
            ));
        }
        return Ok(bytes);
    }

    if key.is_empty() {
        return Err(localized(
            "sync.encryption.missing_key",
            format!(
                "远端 artifact {artifact_name} 已加密，但未配置加密密钥。请在同步设置中填写云数据加密密钥。"
            ),
            format!(
                "Remote artifact {artifact_name} is encrypted but no encryption key is configured. Set the cloud data encryption key in sync settings."
            ),
        ));
    }
    sync_crypto::decrypt(&bytes, key)
        .map_err(|e| AppError::Config(format!("Decryption of {artifact_name} failed: {e}")))
}

/// Result of inspecting a remote manifest's encryption metadata against this device's key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RemoteEncryptionStatus {
    Unencrypted,
    Matched,
    MissingKey,
    KeyMismatch,
    UnsupportedVersion(u32),
    Malformed,
}

impl RemoteEncryptionStatus {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Unencrypted => "none",
            Self::Matched => "matched",
            Self::MissingKey => "missing_key",
            Self::KeyMismatch => "key_mismatch",
            Self::UnsupportedVersion(_) => "unsupported_version",
            Self::Malformed => "malformed",
        }
    }
}

/// Inspect whether the remote manifest is encrypted and whether `local_key` matches it.
pub(crate) fn inspect_remote_encryption(
    remote_manifest: Option<&SyncManifest>,
    local_key: &str,
) -> RemoteEncryptionStatus {
    let Some(enc) = remote_manifest.and_then(|m| m.encryption.as_ref()) else {
        return RemoteEncryptionStatus::Unencrypted;
    };

    if enc.version != sync_crypto::FORMAT_VERSION {
        return RemoteEncryptionStatus::UnsupportedVersion(enc.version);
    }

    let key = local_key.trim();
    if key.is_empty() {
        return RemoteEncryptionStatus::MissingKey;
    }

    match sync_crypto::verify_key_check(key, enc.version, &enc.salt, &enc.key_check) {
        sync_crypto::KeyCheckResult::Matched => RemoteEncryptionStatus::Matched,
        sync_crypto::KeyCheckResult::Mismatched => RemoteEncryptionStatus::KeyMismatch,
        sync_crypto::KeyCheckResult::UnsupportedVersion => {
            RemoteEncryptionStatus::UnsupportedVersion(enc.version)
        }
        sync_crypto::KeyCheckResult::MalformedMetadata => RemoteEncryptionStatus::Malformed,
    }
}

/// Guard uploads so a device without the encryption key (or with a mismatched key)
/// cannot silently overwrite an encrypted remote snapshot.
///
/// - Mismatched keys and unsupported/malformed encryption metadata are always refused.
/// - Downgrading an encrypted remote back to plaintext (`MissingKey`) is only allowed
///   when `allow_plaintext_overwrite` is explicitly `true` (never in auto-sync).
pub(crate) fn validate_upload_against_remote_encryption(
    remote_manifest: Option<&SyncManifest>,
    local_key: &str,
    allow_plaintext_overwrite: bool,
) -> Result<(), AppError> {
    match inspect_remote_encryption(remote_manifest, local_key) {
        RemoteEncryptionStatus::Unencrypted | RemoteEncryptionStatus::Matched => Ok(()),
        RemoteEncryptionStatus::MissingKey => {
            if allow_plaintext_overwrite {
                Ok(())
            } else {
                Err(localized(
                    "sync.encryption.remote_encrypted_missing_key",
                    "远端同步数据已加密，但当前设备未配置加密密钥，已阻止明文覆盖。请填写与其他设备一致的云数据加密密钥后再上传。",
                    "Remote sync data is encrypted, but this device has no encryption key configured. Enter the same Cloud Data Encryption Key used on your other devices before uploading.",
                ))
            }
        }
        RemoteEncryptionStatus::KeyMismatch => Err(localized(
            "sync.encryption.key_mismatch",
            "当前设备的云数据加密密钥与远端不匹配，已阻止上传。请填写与其他设备一致的云数据加密密钥。",
            "This device's Cloud Data Encryption Key does not match the encrypted remote snapshot. Enter the same key used on your other devices before uploading.",
        )),
        RemoteEncryptionStatus::UnsupportedVersion(version) => Err(localized(
            "sync.encryption.unsupported_version",
            format!("远端同步数据使用了不受支持的加密格式 (v{version})，请升级 LuchiKey 后重试。"),
            format!("Remote sync data uses an unsupported encryption format (v{version}). Upgrade LuchiKey and try again."),
        )),
        RemoteEncryptionStatus::Malformed => Err(localized(
            "sync.encryption.invalid_metadata",
            "远端 manifest 中的加密校验信息无效，已阻止上传。",
            "Remote manifest contains invalid encryption metadata; upload refused.",
        )),
    }
}

/// Fail-fast check on download before fetching potentially large artifacts.
///
/// Rejects silent plaintext downgrade when the local device has configured an
/// encryption key but the remote manifest omits `encryption`.
pub(crate) fn validate_download_against_remote_encryption(
    remote_manifest: &SyncManifest,
    local_key: &str,
) -> Result<(), AppError> {
    match inspect_remote_encryption(Some(remote_manifest), local_key) {
        RemoteEncryptionStatus::Matched => Ok(()),
        RemoteEncryptionStatus::Unencrypted => {
            if local_key.trim().is_empty() {
                Ok(())
            } else {
                Err(localized(
                    "sync.encryption.remote_unencrypted_with_local_key",
                    "当前设备已配置云数据加密密钥，但远端快照未加密，已阻止下载以防明文降级。如确需恢复明文快照，请先清空本地加密密钥。",
                    "This device has a Cloud Data Encryption Key configured, but the remote snapshot is unencrypted. Download refused to prevent silent plaintext downgrade. Clear the local encryption key first if you intentionally want to restore an unencrypted snapshot.",
                ))
            }
        }
        RemoteEncryptionStatus::MissingKey => Err(localized(
            "sync.encryption.missing_key",
            "远端同步数据已加密，但当前设备未配置加密密钥。请在同步设置中填写云数据加密密钥。",
            "Remote sync data is encrypted, but no encryption key is configured. Set the Cloud Data Encryption Key in sync settings.",
        )),
        RemoteEncryptionStatus::KeyMismatch => Err(localized(
            "sync.encryption.download_key_mismatch",
            "当前设备的云数据加密密钥与远端不匹配，无法解密。请检查密钥是否与其他设备一致。",
            "This device's Cloud Data Encryption Key does not match the remote snapshot. Check that it matches your other devices.",
        )),
        RemoteEncryptionStatus::UnsupportedVersion(version) => Err(localized(
            "sync.encryption.unsupported_version",
            format!("远端同步数据使用了不受支持的加密格式 (v{version})，请升级 LuchiKey 后重试。"),
            format!("Remote sync data uses an unsupported encryption format (v{version}). Upgrade LuchiKey and try again."),
        )),
        RemoteEncryptionStatus::Malformed => Err(localized(
            "sync.encryption.invalid_metadata",
            "远端 manifest 中的加密校验信息无效，无法解密。",
            "Remote manifest contains invalid encryption metadata.",
        )),
    }
}

/// Async off-worker wrapper for [`inspect_remote_encryption`] (avoids running 600k-iteration
/// PBKDF2 on Tokio async worker threads).
pub(crate) async fn inspect_remote_encryption_async(
    remote_manifest: Option<SyncManifest>,
    local_key: String,
) -> Result<RemoteEncryptionStatus, AppError> {
    if remote_manifest
        .as_ref()
        .and_then(|m| m.encryption.as_ref())
        .is_none()
        || local_key.trim().is_empty()
    {
        return Ok(inspect_remote_encryption(
            remote_manifest.as_ref(),
            &local_key,
        ));
    }
    tokio::task::spawn_blocking(move || {
        inspect_remote_encryption(remote_manifest.as_ref(), &local_key)
    })
    .await
    .map_err(|e| AppError::Config(format!("Sync encryption check task failed: {e}")))
}

/// Async off-worker wrapper for [`validate_upload_against_remote_encryption`].
pub(crate) async fn validate_upload_against_remote_encryption_async(
    remote_manifest: Option<SyncManifest>,
    local_key: String,
    allow_plaintext_overwrite: bool,
) -> Result<(), AppError> {
    if remote_manifest
        .as_ref()
        .and_then(|m| m.encryption.as_ref())
        .is_none()
        || local_key.trim().is_empty()
    {
        return validate_upload_against_remote_encryption(
            remote_manifest.as_ref(),
            &local_key,
            allow_plaintext_overwrite,
        );
    }
    tokio::task::spawn_blocking(move || {
        validate_upload_against_remote_encryption(
            remote_manifest.as_ref(),
            &local_key,
            allow_plaintext_overwrite,
        )
    })
    .await
    .map_err(|e| AppError::Config(format!("Sync upload encryption check task failed: {e}")))?
}

/// Async off-worker wrapper for [`validate_download_against_remote_encryption`].
pub(crate) async fn validate_download_against_remote_encryption_async(
    remote_manifest: SyncManifest,
    local_key: String,
) -> Result<(), AppError> {
    if remote_manifest.encryption.is_none() || local_key.trim().is_empty() {
        return validate_download_against_remote_encryption(&remote_manifest, &local_key);
    }
    tokio::task::spawn_blocking(move || {
        validate_download_against_remote_encryption(&remote_manifest, &local_key)
    })
    .await
    .map_err(|e| AppError::Config(format!("Sync download encryption check task failed: {e}")))?
}

// ─── Types ───────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncEncryptionMeta {
    pub version: u32,
    pub salt: String,
    pub key_check: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncManifest {
    pub format: String,
    pub version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub db_compat_version: Option<u32>,
    pub device_name: String,
    pub created_at: String,
    pub artifacts: BTreeMap<String, ArtifactMeta>,
    pub snapshot_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub encryption: Option<SyncEncryptionMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct ArtifactMeta {
    pub sha256: String,
    pub size: u64,
    /// 版本化快照的相对路径（如 `snapshots/<version>/db.sql`）；旧版无版本备份无此字段。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

pub(crate) struct LocalSnapshot {
    pub version_id: String,
    pub db_remote_path: String,
    pub skills_remote_path: String,
    pub db_sql: Vec<u8>,
    pub skills_zip: Vec<u8>,
    pub manifest_bytes: Vec<u8>,
    pub manifest_hash: String,
}

pub(crate) struct PreparedUploadSnapshot {
    pub version_id: String,
    pub db_remote_path: String,
    pub skills_remote_path: String,
    pub db_bytes: Vec<u8>,
    pub db_mime: &'static str,
    pub skills_bytes: Vec<u8>,
    pub skills_mime: &'static str,
    pub manifest_bytes: Vec<u8>,
    pub manifest_hash: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RemoteLayout {
    Current,
    Legacy,
}

impl RemoteLayout {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Current => "current",
            Self::Legacy => "legacy",
        }
    }
}

// ─── Snapshot building ───────────────────────────────────────

pub(crate) fn build_local_snapshot(
    db: &crate::database::Database,
    encryption_key: &str,
) -> Result<LocalSnapshot, AppError> {
    // Keep the DB's skill rows and the filesystem SSOT at one logical point in
    // time. Skill writers take the matching write guard around both mutations.
    let _skill_state_guard = skill_state_read_guard();

    // Export database to SQL string
    let sql_string = db.export_sql_string_for_sync()?;
    let db_sql = sql_string.into_bytes();

    // Pack skills into deterministic ZIP
    let tmp = tempdir().map_err(|e| {
        io_context_localized(
            "sync.snapshot_tmpdir_failed",
            "创建快照临时目录失败",
            "Failed to create temporary directory for snapshot",
            e,
        )
    })?;
    let skills_zip_path = tmp.path().join(REMOTE_SKILLS_ZIP);
    zip_skills_ssot(&skills_zip_path)?;
    let skills_zip = fs::read(&skills_zip_path).map_err(|e| AppError::io(&skills_zip_path, e))?;

    // 上传前采用与恢复相同的 512 MiB 单文件大小上限，避免上传成功却无法恢复
    validate_artifact_size_limit(REMOTE_DB_SQL, db_sql.len() as u64)?;
    validate_artifact_size_limit(REMOTE_SKILLS_ZIP, skills_zip.len() as u64)?;

    // Build artifact map and compute hashes
    let mut artifacts = BTreeMap::new();
    artifacts.insert(
        REMOTE_DB_SQL.to_string(),
        ArtifactMeta {
            sha256: sha256_hex(&db_sql),
            size: db_sql.len() as u64,
            path: None,
        },
    );
    artifacts.insert(
        REMOTE_SKILLS_ZIP.to_string(),
        ArtifactMeta {
            sha256: sha256_hex(&skills_zip),
            size: skills_zip.len() as u64,
            path: None,
        },
    );

    let snapshot_id = compute_snapshot_id(&artifacts);
    let version_id = new_snapshot_version_id(&snapshot_id);
    let db_remote_path = format!("{REMOTE_SNAPSHOTS_DIR}/{version_id}/{REMOTE_DB_SQL}");
    let skills_remote_path = format!("{REMOTE_SNAPSHOTS_DIR}/{version_id}/{REMOTE_SKILLS_ZIP}");
    if let Some(meta) = artifacts.get_mut(REMOTE_DB_SQL) {
        meta.path = Some(db_remote_path.clone());
    }
    if let Some(meta) = artifacts.get_mut(REMOTE_SKILLS_ZIP) {
        meta.path = Some(skills_remote_path.clone());
    }

    let encryption_key = encryption_key.trim();
    let encryption = if encryption_key.is_empty() {
        None
    } else {
        let (salt, key_check) = sync_crypto::compute_key_check(encryption_key).map_err(|e| {
            AppError::Config(format!("Failed to compute encryption key check: {e}"))
        })?;
        Some(SyncEncryptionMeta {
            version: sync_crypto::FORMAT_VERSION,
            salt,
            key_check,
        })
    };

    let manifest = SyncManifest {
        format: PROTOCOL_FORMAT.to_string(),
        version: PROTOCOL_VERSION,
        db_compat_version: Some(DB_COMPAT_VERSION),
        device_name: detect_system_device_name().unwrap_or_else(|| "Unknown Device".to_string()),
        created_at: Utc::now().to_rfc3339(),
        artifacts,
        snapshot_id,
        encryption,
    };
    let manifest_bytes =
        serde_json::to_vec_pretty(&manifest).map_err(|e| AppError::JsonSerialize { source: e })?;
    let manifest_hash = sha256_hex(&manifest_bytes);

    Ok(LocalSnapshot {
        version_id,
        db_remote_path,
        skills_remote_path,
        db_sql,
        skills_zip,
        manifest_bytes,
        manifest_hash,
    })
}

/// Build the local SQLite + Skills ZIP snapshot and seal both artifacts on a blocking worker,
/// keeping heavy PBKDF2, ZIP packing, and SQLite export off Tokio async workers.
pub(crate) async fn prepare_upload_artifacts_async(
    db: crate::database::Database,
    encryption_key: String,
) -> Result<PreparedUploadSnapshot, AppError> {
    tokio::task::spawn_blocking(move || {
        let enc_key = encryption_key.trim();
        let snapshot = build_local_snapshot(&db, enc_key)?;
        let (db_bytes, db_mime) =
            encrypt_artifact_for_upload(snapshot.db_sql, "application/sql", enc_key)?;
        let (skills_bytes, skills_mime) =
            encrypt_artifact_for_upload(snapshot.skills_zip, "application/zip", enc_key)?;
        Ok(PreparedUploadSnapshot {
            version_id: snapshot.version_id,
            db_remote_path: snapshot.db_remote_path,
            skills_remote_path: snapshot.skills_remote_path,
            db_bytes,
            db_mime,
            skills_bytes,
            skills_mime,
            manifest_bytes: snapshot.manifest_bytes,
            manifest_hash: snapshot.manifest_hash,
        })
    })
    .await
    .map_err(|e| AppError::Config(format!("Sync snapshot build task failed: {e}")))?
}

/// Decrypt (when required) and verify size/SHA-256 of a downloaded artifact on a blocking worker.
pub(crate) async fn decrypt_and_verify_artifact_async(
    bytes: Vec<u8>,
    key: String,
    artifact_name: &'static str,
    meta: ArtifactMeta,
    expect_encrypted: bool,
) -> Result<Vec<u8>, AppError> {
    tokio::task::spawn_blocking(move || {
        let opened = decrypt_artifact_from_download(bytes, &key, artifact_name, expect_encrypted)?;
        verify_artifact(&opened, artifact_name, &meta)?;
        Ok(opened)
    })
    .await
    .map_err(|e| AppError::Config(format!("Sync artifact verify task failed: {e}")))?
}

/// Apply a downloaded snapshot (Skills ZIP restore + SQLite import) on a blocking worker.
pub(crate) async fn apply_snapshot_async(
    db: crate::database::Database,
    db_sql: Vec<u8>,
    skills_zip: Vec<u8>,
) -> Result<(), AppError> {
    tokio::task::spawn_blocking(move || apply_snapshot(&db, &db_sql, &skills_zip))
        .await
        .map_err(|e| AppError::Config(format!("Sync snapshot apply task failed: {e}")))?
}

fn new_snapshot_version_id(snapshot_id: &str) -> String {
    let prefix = snapshot_id.get(..12).unwrap_or(snapshot_id);
    let nonce = uuid::Uuid::new_v4().simple();
    format!("{prefix}-{nonce}")
}

/// 解析 artifact 在远端的相对路径：
/// - 新版版本化快照携带 `meta.path`（例如 `snapshots/<version>/db.sql`），并做严格防穿越校验；
/// - 旧版无版本备份不含 `path`，回退到固定文件名 `artifact_name` 保持向后兼容。
pub(crate) fn resolve_artifact_remote_path<'a>(
    artifact_name: &'a str,
    meta: &'a ArtifactMeta,
) -> Result<&'a str, AppError> {
    let Some(rel) = meta.path.as_deref() else {
        return Ok(artifact_name);
    };
    if rel.is_empty()
        || rel.starts_with('/')
        || rel.ends_with('/')
        || rel.contains('\\')
        || rel.chars().any(char::is_control)
    {
        return Err(localized(
            "sync.artifact_invalid_path",
            format!("manifest 中 artifact {artifact_name} 的远端路径无效"),
            format!("Manifest contains an invalid remote path for artifact {artifact_name}"),
        ));
    }
    for seg in rel.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(localized(
                "sync.artifact_invalid_path",
                format!("manifest 中 artifact {artifact_name} 的远端路径无效"),
                format!("Manifest contains an invalid remote path for artifact {artifact_name}"),
            ));
        }
    }
    Ok(rel)
}

/// Preflight conflict check before background auto-sync overwrites remote state.
///
/// Manual uploads may intentionally overwrite remote snapshots, while automatic
/// uploads refuse to silently clobber a remote snapshot created or modified by
/// another device when its `manifest.json` hash no longer matches the last synced base.
pub(crate) fn ensure_remote_manifest_matches_expected(
    expected_remote_hash: Option<&str>,
    actual_remote_hash: Option<&str>,
) -> Result<(), AppError> {
    match (expected_remote_hash, actual_remote_hash) {
        (_, None) => Ok(()),
        (Some(expected), Some(actual)) if expected == actual => Ok(()),
        (None, Some(_)) | (Some(_), Some(_)) => Err(localized(
            "sync.remote_conflict",
            "远端同步快照已被其他设备更新，自动同步已暂停以避免覆盖；请先下载合并或手动上传覆盖",
            "Remote sync snapshot was updated by another device; automatic sync stopped to avoid overwriting it. Download first or run a manual upload to overwrite.",
        )),
    }
}

// ─── Manifest handling ───────────────────────────────────────

/// Compute a deterministic snapshot identity from artifact hashes.
///
/// BTreeMap iteration order is sorted by key, ensuring stability.
pub(crate) fn compute_snapshot_id(artifacts: &BTreeMap<String, ArtifactMeta>) -> String {
    let parts: Vec<String> = artifacts
        .iter()
        .map(|(name, meta)| format!("{}:{}", name, meta.sha256))
        .collect();
    sha256_hex(parts.join("|").as_bytes())
}

pub(crate) fn effective_db_compat_version(
    manifest: &SyncManifest,
    layout: RemoteLayout,
) -> Option<u32> {
    manifest
        .db_compat_version
        .or_else(|| (layout == RemoteLayout::Legacy).then_some(LEGACY_DB_COMPAT_VERSION))
}

pub(crate) fn validate_manifest_compat(
    manifest: &SyncManifest,
    layout: RemoteLayout,
) -> Result<(), AppError> {
    if manifest.format != PROTOCOL_FORMAT {
        return Err(localized(
            "sync.manifest_format_incompatible",
            format!("远端 manifest 格式不兼容: {}", manifest.format),
            format!(
                "Remote manifest format is incompatible: {}",
                manifest.format
            ),
        ));
    }
    if manifest.version != PROTOCOL_VERSION {
        return Err(localized(
            "sync.manifest_version_incompatible",
            format!(
                "远端 manifest 协议版本不兼容: v{} (本地 v{PROTOCOL_VERSION})",
                manifest.version
            ),
            format!(
                "Remote manifest protocol version is incompatible: v{} (local v{PROTOCOL_VERSION})",
                manifest.version
            ),
        ));
    }
    let Some(db_compat_version) = effective_db_compat_version(manifest, layout) else {
        return Err(localized(
            "sync.manifest_db_version_missing",
            "远端 manifest 缺少数据库兼容版本",
            "Remote manifest is missing the database compatibility version.",
        ));
    };
    match layout {
        RemoteLayout::Current if db_compat_version != DB_COMPAT_VERSION => {
            return Err(localized(
                "sync.manifest_db_version_incompatible",
                format!(
                    "远端数据库快照版本不兼容: db-v{db_compat_version} (本地 db-v{DB_COMPAT_VERSION})"
                ),
                format!(
                    "Remote database snapshot version is incompatible: db-v{db_compat_version} (local db-v{DB_COMPAT_VERSION})"
                ),
            ));
        }
        RemoteLayout::Legacy if db_compat_version > DB_COMPAT_VERSION => {
            return Err(localized(
                "sync.manifest_db_version_incompatible",
                format!(
                    "远端数据库快照版本不兼容: db-v{db_compat_version} (本地最高支持 db-v{DB_COMPAT_VERSION})"
                ),
                format!(
                    "Remote database snapshot version is incompatible: db-v{db_compat_version} (local supports up to db-v{DB_COMPAT_VERSION})"
                ),
            ));
        }
        _ => {}
    }
    Ok(())
}

// ─── Artifact verification ───────────────────────────────────

pub(crate) fn validate_artifact_size_limit(artifact_name: &str, size: u64) -> Result<(), AppError> {
    if size > MAX_SYNC_ARTIFACT_BYTES {
        let max_mb = MAX_SYNC_ARTIFACT_BYTES / 1024 / 1024;
        return Err(localized(
            "sync.artifact_too_large",
            format!("artifact {artifact_name} 超过同步大小上限（{} MB）", max_mb),
            format!(
                "Artifact {artifact_name} exceeds sync size limit ({} MB)",
                max_mb
            ),
        ));
    }
    Ok(())
}

/// Verify that downloaded artifact bytes match the expected size and SHA-256 hash.
pub(crate) fn verify_artifact(
    bytes: &[u8],
    artifact_name: &str,
    meta: &ArtifactMeta,
) -> Result<(), AppError> {
    // Quick size check before expensive hash
    if bytes.len() as u64 != meta.size {
        return Err(localized(
            "sync.artifact_size_mismatch",
            format!(
                "artifact {artifact_name} 大小不匹配 (expected: {}, got: {})",
                meta.size,
                bytes.len(),
            ),
            format!(
                "Artifact {artifact_name} size mismatch (expected: {}, got: {})",
                meta.size,
                bytes.len(),
            ),
        ));
    }

    let actual_hash = sha256_hex(bytes);
    if actual_hash != meta.sha256 {
        return Err(localized(
            "sync.artifact_hash_mismatch",
            format!(
                "artifact {artifact_name} SHA256 校验失败 (expected: {}..., got: {}...)",
                meta.sha256.get(..8).unwrap_or(&meta.sha256),
                actual_hash.get(..8).unwrap_or(&actual_hash),
            ),
            format!(
                "Artifact {artifact_name} SHA256 verification failed (expected: {}..., got: {}...)",
                meta.sha256.get(..8).unwrap_or(&meta.sha256),
                actual_hash.get(..8).unwrap_or(&actual_hash),
            ),
        ));
    }
    Ok(())
}

// ─── Snapshot application ────────────────────────────────────

pub(crate) fn apply_snapshot(
    db: &crate::database::Database,
    db_sql: &[u8],
    skills_zip: &[u8],
) -> Result<(), AppError> {
    let sql_str = std::str::from_utf8(db_sql).map_err(|e| {
        localized(
            "sync.sql_not_utf8",
            format!("SQL 非 UTF-8: {e}"),
            format!("SQL is not valid UTF-8: {e}"),
        )
    })?;
    // Exclude installs, uninstalls, updates, and local projection while Skills
    // are backed up/replaced and the corresponding database snapshot is applied.
    let _skill_state_guard = skill_state_write_guard();
    let skills_backup = backup_current_skills()?;

    // Replace skills first, then import database; roll back skills on DB failure.
    restore_skills_zip(skills_zip)?;

    if let Err(db_err) = db.import_sql_string_for_sync(sql_str) {
        return Err(skills_backup.rollback_after_import_error(db_err));
    }

    Ok(())
}

// ─── Utilities ───────────────────────────────────────────────

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

pub(crate) fn detect_system_device_name() -> Option<String> {
    let env_name = ["CC_SWITCH_DEVICE_NAME", "COMPUTERNAME", "HOSTNAME"]
        .iter()
        .filter_map(|key| std::env::var(key).ok())
        .find_map(|value| normalize_device_name(&value));

    if env_name.is_some() {
        return env_name;
    }

    let mut command = Command::new("hostname");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let hostname = String::from_utf8(output.stdout).ok()?;
    normalize_device_name(&hostname)
}

pub(crate) fn normalize_device_name(raw: &str) -> Option<String> {
    let compact = raw
        .chars()
        .fold(String::with_capacity(raw.len()), |mut acc, ch| {
            if ch.is_whitespace() {
                acc.push(' ');
            } else if !ch.is_control() {
                acc.push(ch);
            }
            acc
        });
    let normalized = compact.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return None;
    }

    let limited = trimmed
        .chars()
        .take(MAX_DEVICE_NAME_LEN)
        .collect::<String>();
    if limited.is_empty() {
        None
    } else {
        Some(limited)
    }
}

// ─── Remote snapshot GC selection & XML/timestamp helpers ───

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RemoteSnapshotEntry {
    pub version_id: String,
    pub last_modified: Option<i64>,
}

/// Select superseded remote snapshot `version_id`s eligible for pruning.
///
/// Invariants:
/// - `active_version_id` is NEVER returned (even if its timestamp is missing or oldest).
/// - Snapshots with unknown `last_modified` (`None`) fail closed: they are NEVER pruned and
///   NEVER displace timestamped snapshots out of the retention window.
/// - At most `retain_count` timestamped snapshots (including `active_version_id`) are kept when
///   all candidates are older than `min_age_secs`, preferring the newest by `last_modified`.
/// - Any snapshot whose `last_modified` is within `min_age_secs` of `now_ts` (or in the
///   future due to clock skew) is preserved to guard against racing readers.
pub(crate) fn select_snapshots_to_prune(
    entries: &[RemoteSnapshotEntry],
    active_version_id: &str,
    retain_count: usize,
    now_ts: i64,
    min_age_secs: i64,
) -> Vec<String> {
    let mut dedup: BTreeMap<&str, Option<i64>> = BTreeMap::new();
    for entry in entries {
        let id = entry.version_id.trim();
        if id.is_empty()
            || id == "."
            || id == ".."
            || id.contains('/')
            || id.contains('\\')
            || id.chars().any(char::is_control)
        {
            continue;
        }
        dedup
            .entry(id)
            .and_modify(|ts| match (*ts, entry.last_modified) {
                (Some(prev), Some(next)) if next > prev => *ts = Some(next),
                (None, Some(next)) => *ts = Some(next),
                _ => {}
            })
            .or_insert(entry.last_modified);
    }

    // Fail closed on missing timestamps: unknown-age snapshots are never pruned
    // and never displace timestamped snapshots out of the retention window.
    let mut non_active: Vec<(&str, i64)> = dedup
        .into_iter()
        .filter(|(id, _)| *id != active_version_id)
        .filter_map(|(id, last_modified)| last_modified.map(|ts| (id, ts)))
        .collect();

    // Newest first; tie-break deterministically by version_id desc.
    non_active.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.0.cmp(a.0)));

    let keep_others = retain_count.saturating_sub(1);
    non_active
        .into_iter()
        .skip(keep_others)
        .filter(|(_, ts)| now_ts.saturating_sub(*ts) >= min_age_secs)
        .map(|(id, _)| id.to_string())
        .collect()
}

/// Anchor the GC reference clock `now_ts` against `active_version_id`'s server-reported
/// `last_modified` timestamp when available (`local_now.min(server_ts)`). If the local clock
/// runs ahead of the S3/WebDAV server, anchoring prevents brand-new concurrent peer snapshots
/// from appearing artificially older than `SNAPSHOT_GC_MIN_AGE_SECS`.
pub(crate) fn anchor_snapshot_gc_now_ts(
    entries: &[RemoteSnapshotEntry],
    active_version_id: &str,
    local_now: i64,
) -> i64 {
    let active_server_ts = entries
        .iter()
        .filter(|entry| entry.version_id.trim() == active_version_id)
        .filter_map(|entry| entry.last_modified)
        .max();
    active_server_ts.map_or(local_now, |server_ts| local_now.min(server_ts))
}

/// Parse RFC 3339 (ISO 8601, used by S3 `<LastModified>`) or RFC 2822 / HTTP-date
/// (used by WebDAV `<getlastmodified>`) into Unix seconds.
pub(crate) fn parse_http_or_iso_timestamp(raw: &str) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.timestamp());
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc2822(trimmed) {
        return Some(dt.timestamp());
    }
    for fmt in [
        "%a, %d %b %Y %H:%M:%S GMT",
        "%a, %d %b %Y %H:%M:%S UTC",
        "%Y-%m-%dT%H:%M:%SZ",
        "%Y-%m-%dT%H:%M:%S%.fZ",
    ] {
        if let Ok(naive) = chrono::NaiveDateTime::parse_from_str(trimmed, fmt) {
            return Some(naive.and_utc().timestamp());
        }
    }
    None
}

/// Unescape standard XML character & numeric entities in element text.
pub(crate) fn unescape_xml_entities(raw: &str) -> String {
    if !raw.contains('&') {
        return raw.to_string();
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after_amp = &rest[amp + 1..];
        let Some(semi) = after_amp.find(';') else {
            out.push('&');
            rest = after_amp;
            continue;
        };
        let entity = &after_amp[..semi];
        match entity {
            "amp" => out.push('&'),
            "lt" => out.push('<'),
            "gt" => out.push('>'),
            "quot" => out.push('"'),
            "apos" => out.push('\''),
            _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                if let Some(ch) = u32::from_str_radix(&entity[2..], 16)
                    .ok()
                    .and_then(char::from_u32)
                {
                    out.push(ch);
                } else {
                    out.push('&');
                    out.push_str(entity);
                    out.push(';');
                }
            }
            _ if entity.starts_with('#') => {
                if let Some(ch) = entity[1..].parse::<u32>().ok().and_then(char::from_u32) {
                    out.push(ch);
                } else {
                    out.push('&');
                    out.push_str(entity);
                    out.push(';');
                }
            }
            _ => {
                out.push('&');
                out.push_str(entity);
                out.push(';');
            }
        }
        rest = &after_amp[semi + 1..];
    }
    out.push_str(rest);
    out
}

/// Extract inner XML slices for every non-self-closing element whose local name matches
/// `local_name` (ignoring optional namespace prefixes like `D:` / `d:` / `lp1:`).
pub(crate) fn extract_xml_elements<'a>(xml: &'a str, local_name: &str) -> Vec<&'a str> {
    let mut results = Vec::new();
    let mut cursor = 0usize;
    while cursor < xml.len() {
        let Some(rel_open) = xml[cursor..].find('<') else {
            break;
        };
        let open_pos = cursor + rel_open;
        let Some(rel_close) = xml[open_pos..].find('>') else {
            break;
        };
        let tag_end = open_pos + rel_close;
        let tag_body = xml[open_pos + 1..tag_end].trim();
        cursor = tag_end + 1;

        if tag_body.is_empty()
            || tag_body.starts_with('/')
            || tag_body.starts_with('?')
            || tag_body.starts_with('!')
            || tag_body.ends_with('/')
        {
            continue;
        }

        let raw_name = tag_body
            .split(|c: char| c.is_whitespace() || c == '/')
            .next()
            .unwrap_or("");
        let found_local = raw_name.rsplit_once(':').map_or(raw_name, |(_, l)| l);
        if !found_local.eq_ignore_ascii_case(local_name) {
            continue;
        }

        // Locate matching closing tag `</raw_name>` (or any namespace-equivalent closing tag).
        let content_start = cursor;
        let mut search = content_start;
        let mut found_end = None;
        while search < xml.len() {
            let Some(rel_end) = xml[search..].find("</") else {
                break;
            };
            let close_start = search + rel_end;
            let Some(rel_gt) = xml[close_start..].find('>') else {
                break;
            };
            let close_end = close_start + rel_gt;
            let close_raw = xml[close_start + 2..close_end].trim();
            let close_local = close_raw.rsplit_once(':').map_or(close_raw, |(_, l)| l);
            if close_local.eq_ignore_ascii_case(local_name) {
                found_end = Some((close_start, close_end + 1));
                break;
            }
            search = close_end + 1;
        }
        if let Some((content_end, next_cursor)) = found_end {
            results.push(&xml[content_start..content_end]);
            cursor = next_cursor;
        }
    }
    results
}

// ─── Sync status persistence ─────────────────────────────────

pub(crate) fn persist_sync_success_best_effort<S, F>(
    settings: &mut S,
    manifest_hash: String,
    etag: Option<String>,
    persist_fn: F,
) -> bool
where
    F: FnOnce(&mut S, String, Option<String>) -> Result<(), AppError>,
{
    match persist_fn(settings, manifest_hash, etag) {
        Ok(()) => true,
        Err(err) => {
            log::warn!("[Sync] Persist sync status failed, keep operation success: {err}");
            false
        }
    }
}

// ─── Tests ───────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn transport_failure_reason_reports_send_failure_with_cause() {
        // #9559: a server dropping the connection mid-PUT is a send failure, not a
        // request build failure, and the cause must survive into the message.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            if let Ok((socket, _)) = listener.accept().await {
                drop(socket);
            }
        });

        let err = reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .put(format!(
                "http://127.0.0.1:{port}/dav/db.sql?token=secret-token"
            ))
            .body(vec![0u8; 64 * 1024])
            .send()
            .await
            .expect_err("connection is dropped before a response");
        assert!(err.is_request() && !err.is_connect() && !err.is_builder());

        let (zh, en) = transport_failure_reason(err);
        assert!(zh.starts_with("发送失败: error sending request"), "{zh}");
        assert!(
            en.starts_with("failed to send: error sending request: "),
            "{en}"
        );
        assert!(!en.contains("secret-token"), "{en}");
    }

    #[test]
    fn transfer_timeout_grows_with_payload_size() {
        assert_eq!(transfer_timeout(0), Duration::from_secs(300));
        // #8428: a ~90 MiB skills.zip took ~927 s at ~99 KiB/s; the budget must
        // cover it with room to spare instead of cutting off at 300 s.
        let skills_zip = transfer_timeout(94_218_061);
        assert!(skills_zip > Duration::from_secs(927 * 2), "{skills_zip:?}");
        assert!(transfer_timeout(MAX_SYNC_ARTIFACT_BYTES) > transfer_timeout(94_218_061));
    }

    #[tokio::test]
    async fn webdav_and_s3_operations_share_one_sync_mutex() {
        let webdav_lock = crate::services::webdav_sync::sync_mutex();
        let s3_lock = crate::services::s3_sync::sync_mutex();
        assert!(
            std::ptr::eq(webdav_lock, s3_lock),
            "every transport must expose the same global sync lock"
        );

        let guard = webdav_lock.lock().await;
        assert!(s3_lock.try_lock().is_err());
        drop(guard);
        assert!(s3_lock.try_lock().is_ok());
    }

    fn artifact(sha256: &str, size: u64) -> ArtifactMeta {
        ArtifactMeta {
            sha256: sha256.to_string(),
            size,
            path: None,
        }
    }

    #[test]
    fn auto_sync_table_filter_covers_shared_configuration() {
        for table in [
            "providers",
            "provider_endpoints",
            "mcp_servers",
            "prompts",
            "skills",
            "skill_repos",
            "profiles",
            "settings",
            "proxy_config",
        ] {
            assert!(
                should_trigger_auto_sync_for_table(table),
                "{table} should trigger an automatic snapshot upload"
            );
        }

        assert!(should_trigger_auto_sync_for_table("  PROFILES  "));
        for table in [
            "proxy_request_logs",
            "provider_health",
            "session_log_sync",
            "model_pricing",
        ] {
            assert!(
                !should_trigger_auto_sync_for_table(table),
                "{table} should not trigger automatic snapshot upload"
            );
        }
    }

    #[test]
    fn snapshot_id_is_stable() {
        let mut artifacts = BTreeMap::new();
        artifacts.insert("db.sql".to_string(), artifact("abc123", 100));
        artifacts.insert("skills.zip".to_string(), artifact("def456", 200));

        let id1 = compute_snapshot_id(&artifacts);
        let id2 = compute_snapshot_id(&artifacts);
        assert_eq!(id1, id2);
    }

    #[test]
    fn snapshot_id_changes_with_artifacts() {
        let mut a1 = BTreeMap::new();
        a1.insert("db.sql".to_string(), artifact("hash-a", 1));

        let mut a2 = BTreeMap::new();
        a2.insert("db.sql".to_string(), artifact("hash-b", 1));

        assert_ne!(compute_snapshot_id(&a1), compute_snapshot_id(&a2));
    }

    #[test]
    fn sha256_hex_is_correct() {
        let hash = sha256_hex(b"hello");
        assert_eq!(
            hash,
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
        );
    }

    #[test]
    fn persist_best_effort_returns_true_on_success() {
        let mut dummy = ();
        let ok = persist_sync_success_best_effort(
            &mut dummy,
            "hash".to_string(),
            Some("etag".to_string()),
            |_settings, _hash, _etag| Ok(()),
        );
        assert!(ok);
    }

    #[test]
    fn persist_best_effort_returns_false_on_error() {
        let mut dummy = ();
        let ok = persist_sync_success_best_effort(
            &mut dummy,
            "hash".to_string(),
            None,
            |_settings, _hash, _etag| Err(AppError::Config("boom".to_string())),
        );
        assert!(!ok);
    }

    fn manifest_with(format: &str, version: u32, db_compat_version: Option<u32>) -> SyncManifest {
        let mut artifacts = BTreeMap::new();
        artifacts.insert("db.sql".to_string(), artifact("abc", 1));
        artifacts.insert("skills.zip".to_string(), artifact("def", 2));
        SyncManifest {
            format: format.to_string(),
            version,
            db_compat_version,
            device_name: "My MacBook".to_string(),
            created_at: "2026-02-12T00:00:00Z".to_string(),
            artifacts,
            snapshot_id: "snap-1".to_string(),
            encryption: None,
        }
    }

    #[test]
    fn validate_manifest_compat_accepts_supported_manifest() {
        let manifest = manifest_with(PROTOCOL_FORMAT, PROTOCOL_VERSION, Some(DB_COMPAT_VERSION));
        assert!(validate_manifest_compat(&manifest, RemoteLayout::Current).is_ok());
    }

    #[test]
    fn validate_manifest_compat_rejects_wrong_format() {
        let manifest = manifest_with("other-format", PROTOCOL_VERSION, Some(DB_COMPAT_VERSION));
        assert!(validate_manifest_compat(&manifest, RemoteLayout::Current).is_err());
    }

    #[test]
    fn validate_manifest_compat_rejects_wrong_version() {
        let manifest = manifest_with(
            PROTOCOL_FORMAT,
            PROTOCOL_VERSION + 1,
            Some(DB_COMPAT_VERSION),
        );
        assert!(validate_manifest_compat(&manifest, RemoteLayout::Current).is_err());
    }

    #[test]
    fn validate_manifest_compat_accepts_legacy_manifest_without_db_compat() {
        let manifest = manifest_with(PROTOCOL_FORMAT, PROTOCOL_VERSION, None);
        assert!(validate_manifest_compat(&manifest, RemoteLayout::Legacy).is_ok());
    }

    #[test]
    fn validate_manifest_compat_rejects_current_manifest_with_wrong_db_compat() {
        let manifest = manifest_with(
            PROTOCOL_FORMAT,
            PROTOCOL_VERSION,
            Some(LEGACY_DB_COMPAT_VERSION),
        );
        assert!(validate_manifest_compat(&manifest, RemoteLayout::Current).is_err());
    }

    #[test]
    fn validate_manifest_compat_rejects_legacy_manifest_from_newer_db_generation() {
        let manifest = manifest_with(
            PROTOCOL_FORMAT,
            PROTOCOL_VERSION,
            Some(DB_COMPAT_VERSION + 1),
        );
        assert!(validate_manifest_compat(&manifest, RemoteLayout::Legacy).is_err());
    }

    #[test]
    fn effective_db_compat_version_defaults_legacy_layout_to_v5() {
        let manifest = manifest_with(PROTOCOL_FORMAT, PROTOCOL_VERSION, None);
        assert_eq!(
            effective_db_compat_version(&manifest, RemoteLayout::Legacy),
            Some(LEGACY_DB_COMPAT_VERSION)
        );
        assert_eq!(
            effective_db_compat_version(&manifest, RemoteLayout::Current),
            None
        );
    }

    #[test]
    fn normalize_device_name_returns_none_for_blank_input() {
        assert_eq!(normalize_device_name("   \n\t  "), None);
    }

    #[test]
    fn normalize_device_name_collapses_whitespace_and_drops_control_chars() {
        assert_eq!(
            normalize_device_name("  Mac\tBook \n Pro\u{0007} "),
            Some("Mac Book Pro".to_string())
        );
    }

    #[test]
    fn normalize_device_name_truncates_to_max_len() {
        let long = "a".repeat(80);
        assert_eq!(normalize_device_name(&long).map(|s| s.len()), Some(64));
    }

    #[test]
    fn manifest_serialization_uses_device_name_only() {
        let manifest = manifest_with(PROTOCOL_FORMAT, PROTOCOL_VERSION, Some(DB_COMPAT_VERSION));
        let value = serde_json::to_value(&manifest).expect("serialize manifest");
        assert!(
            value.get("deviceName").is_some(),
            "manifest should contain deviceName"
        );
        assert_eq!(
            value.get("dbCompatVersion").and_then(|v| v.as_u64()),
            Some(DB_COMPAT_VERSION as u64)
        );
        assert!(
            value.get("deviceId").is_none(),
            "manifest should not contain deviceId"
        );
    }

    #[test]
    fn validate_artifact_size_limit_rejects_oversized_artifacts() {
        let err = validate_artifact_size_limit("skills.zip", MAX_SYNC_ARTIFACT_BYTES + 1)
            .expect_err("artifact larger than limit should be rejected");
        assert!(
            err.to_string().contains("too large") || err.to_string().contains("超过"),
            "unexpected error: {err}"
        );
    }

    #[test]
    fn validate_artifact_size_limit_accepts_limit_boundary() {
        assert!(validate_artifact_size_limit("skills.zip", MAX_SYNC_ARTIFACT_BYTES).is_ok());
    }

    #[test]
    fn verify_artifact_rejects_size_mismatch() {
        let meta = artifact("abc123", 100);
        let bytes = vec![0u8; 50];
        let err = verify_artifact(&bytes, "test.bin", &meta)
            .expect_err("size mismatch should be rejected");
        assert!(
            err.to_string().contains("mismatch") || err.to_string().contains("不匹配"),
            "unexpected error: {err}"
        );
    }

    #[test]
    fn verify_artifact_rejects_hash_mismatch() {
        let meta = ArtifactMeta {
            sha256: "0000000000000000000000000000000000000000000000000000000000000000".to_string(),
            size: 5,
            path: None,
        };
        let bytes = b"hello";
        let err = verify_artifact(bytes, "test.bin", &meta)
            .expect_err("hash mismatch should be rejected");
        assert!(
            err.to_string().contains("verification failed") || err.to_string().contains("校验失败"),
            "unexpected error: {err}"
        );
    }

    #[test]
    fn verify_artifact_accepts_matching_data() {
        let data = b"hello";
        let meta = ArtifactMeta {
            sha256: sha256_hex(data),
            size: data.len() as u64,
            path: None,
        };
        assert!(verify_artifact(data, "test.bin", &meta).is_ok());
    }

    #[test]
    fn resolve_artifact_remote_path_handles_legacy_versioned_and_rejects_traversal() {
        let legacy = artifact("abc", 10);
        assert_eq!(
            resolve_artifact_remote_path(REMOTE_DB_SQL, &legacy).unwrap(),
            REMOTE_DB_SQL
        );

        let versioned = ArtifactMeta {
            sha256: "abc".to_string(),
            size: 10,
            path: Some("snapshots/abc123-nonce/db.sql".to_string()),
        };
        assert_eq!(
            resolve_artifact_remote_path(REMOTE_DB_SQL, &versioned).unwrap(),
            "snapshots/abc123-nonce/db.sql"
        );

        for bad in [
            "",
            "/snapshots/a/db.sql",
            "snapshots/a/db.sql/",
            "snapshots/../db.sql",
            "snapshots/./db.sql",
            "snapshots//db.sql",
            "snapshots\\a\\db.sql",
            "snapshots/a\nb/db.sql",
        ] {
            let meta = ArtifactMeta {
                sha256: "abc".to_string(),
                size: 10,
                path: Some(bad.to_string()),
            };
            assert!(
                resolve_artifact_remote_path(REMOTE_DB_SQL, &meta).is_err(),
                "path `{bad}` must be rejected"
            );
        }
    }

    #[test]
    fn validate_artifact_size_limit_enforces_512_mib_cap() {
        assert!(validate_artifact_size_limit(REMOTE_DB_SQL, MAX_SYNC_ARTIFACT_BYTES).is_ok());
        assert!(validate_artifact_size_limit(REMOTE_DB_SQL, MAX_SYNC_ARTIFACT_BYTES + 1).is_err());
    }

    #[test]
    fn ensure_remote_manifest_matches_expected_detects_conflicts() {
        assert!(ensure_remote_manifest_matches_expected(None, None).is_ok());
        assert!(ensure_remote_manifest_matches_expected(Some("abc"), None).is_ok());
        assert!(ensure_remote_manifest_matches_expected(Some("abc"), Some("abc")).is_ok());

        let err_unsynced = ensure_remote_manifest_matches_expected(None, Some("remote-1"))
            .expect_err("uninitialized local must not overwrite existing remote");
        assert!(
            err_unsynced.to_string().contains("其他设备")
                || err_unsynced.to_string().contains("another device")
        );

        let err_diverged =
            ensure_remote_manifest_matches_expected(Some("local-old"), Some("remote-2"))
                .expect_err("stale local base must not overwrite diverged remote");
        assert!(
            err_diverged.to_string().contains("其他设备")
                || err_diverged.to_string().contains("another device")
        );
    }

    #[test]
    fn encrypt_artifact_passthrough_when_key_blank() {
        let (bytes, mime) =
            encrypt_artifact_for_upload(b"plain sql".to_vec(), "application/sql", "   ").unwrap();
        assert_eq!(bytes, b"plain sql");
        assert_eq!(mime, "application/sql");
        let opened = decrypt_artifact_from_download(bytes, "", "db.sql", false).unwrap();
        assert_eq!(opened, b"plain sql");
    }

    #[test]
    fn encrypt_and_decrypt_artifact_roundtrip() {
        let (bytes, mime) =
            encrypt_artifact_for_upload(b"secret sql".to_vec(), "application/sql", " my-key ")
                .unwrap();
        assert_eq!(mime, "application/octet-stream");
        assert!(sync_crypto::is_encrypted(&bytes));
        assert_ne!(bytes, b"secret sql");

        let opened = decrypt_artifact_from_download(bytes, "my-key", "db.sql", true).unwrap();
        assert_eq!(opened, b"secret sql");
    }

    #[test]
    fn decrypt_artifact_requires_key_when_encrypted() {
        let (bytes, _) =
            encrypt_artifact_for_upload(b"secret sql".to_vec(), "application/sql", "my-key")
                .unwrap();
        let err = decrypt_artifact_from_download(bytes.clone(), "", "db.sql", true).unwrap_err();
        assert!(
            err.to_string().contains("encryption key") || err.to_string().contains("加密密钥"),
            "unexpected error: {err}"
        );
        // Even if manifest omitted encryption, an encrypted envelope without a key still fails closed.
        assert!(decrypt_artifact_from_download(bytes, "", "db.sql", false).is_err());
    }

    #[test]
    fn decrypt_artifact_rejects_wrong_key() {
        let (bytes, _) =
            encrypt_artifact_for_upload(b"secret sql".to_vec(), "application/sql", "right-key")
                .unwrap();
        assert!(decrypt_artifact_from_download(bytes, "wrong-key", "db.sql", true).is_err());
    }

    #[test]
    fn decrypt_artifact_rejects_plaintext_injection_when_encryption_expected() {
        // Adversarial case 1: manifest.encryption is Some(...) (expect_encrypted = true),
        // attacker substitutes plaintext db.sql / skills.zip to bypass AEAD authentication.
        let err = decrypt_artifact_from_download(
            b"-- injected plaintext sql".to_vec(),
            "shared-key",
            "db.sql",
            true,
        )
        .unwrap_err();
        assert!(
            err.to_string().contains("unencrypted") || err.to_string().contains("明文"),
            "unexpected error: {err}"
        );

        // Adversarial case 2: local key configured, even if caller passes expect_encrypted = false,
        // plaintext artifact must be refused (defense-in-depth against downgrade).
        let err = decrypt_artifact_from_download(
            b"PK\x03\x04injected-zip".to_vec(),
            "shared-key",
            "skills.zip",
            false,
        )
        .unwrap_err();
        assert!(
            err.to_string().contains("downgrade") || err.to_string().contains("明文降级"),
            "unexpected error: {err}"
        );
    }

    fn encrypted_manifest(passphrase: &str) -> SyncManifest {
        let (salt, key_check) = sync_crypto::compute_key_check(passphrase).unwrap();
        let mut manifest =
            manifest_with(PROTOCOL_FORMAT, PROTOCOL_VERSION, Some(DB_COMPAT_VERSION));
        manifest.encryption = Some(SyncEncryptionMeta {
            version: sync_crypto::FORMAT_VERSION,
            salt,
            key_check,
        });
        manifest
    }

    #[test]
    fn manifest_omits_encryption_field_when_unencrypted() {
        let plain = manifest_with(PROTOCOL_FORMAT, PROTOCOL_VERSION, Some(DB_COMPAT_VERSION));
        let val = serde_json::to_value(&plain).unwrap();
        assert!(val.get("encryption").is_none());

        let enc = encrypted_manifest("my-key");
        let enc_val = serde_json::to_value(&enc).unwrap();
        assert_eq!(
            enc_val
                .pointer("/encryption/version")
                .and_then(|v| v.as_u64()),
            Some(sync_crypto::FORMAT_VERSION as u64)
        );
        assert!(enc_val.pointer("/encryption/salt").is_some());
        assert!(enc_val.pointer("/encryption/keyCheck").is_some());
    }

    #[test]
    fn upload_guard_allows_unencrypted_or_empty_remote() {
        assert!(validate_upload_against_remote_encryption(None, "", false).is_ok());
        assert!(validate_upload_against_remote_encryption(None, "new-key", false).is_ok());

        let plain = manifest_with(PROTOCOL_FORMAT, PROTOCOL_VERSION, Some(DB_COMPAT_VERSION));
        assert!(validate_upload_against_remote_encryption(Some(&plain), "", false).is_ok());
        assert!(validate_upload_against_remote_encryption(Some(&plain), "new-key", false).is_ok());
    }

    #[test]
    fn upload_guard_blocks_plaintext_overwrite_unless_explicitly_confirmed() {
        let remote = encrypted_manifest("shared-key");

        // Auto-sync / unconfirmed upload without key is refused
        assert!(validate_upload_against_remote_encryption(Some(&remote), "", false).is_err());
        assert!(validate_upload_against_remote_encryption(Some(&remote), "   ", false).is_err());

        // Explicit manual confirmation allows going back to plaintext
        assert!(validate_upload_against_remote_encryption(Some(&remote), "", true).is_ok());
    }

    #[test]
    fn upload_guard_always_refuses_mismatched_key_even_when_flag_set() {
        let remote = encrypted_manifest("device-a-key");

        // Matching key passes
        assert!(
            validate_upload_against_remote_encryption(Some(&remote), "device-a-key", false).is_ok()
        );
        // Mismatched key is ALWAYS refused
        assert!(
            validate_upload_against_remote_encryption(Some(&remote), "device-b-key", false)
                .is_err()
        );
        assert!(
            validate_upload_against_remote_encryption(Some(&remote), "device-b-key", true).is_err()
        );
    }

    #[test]
    fn upload_guard_refuses_unsupported_encryption_version() {
        let mut remote = encrypted_manifest("shared-key");
        remote.encryption.as_mut().unwrap().version = sync_crypto::FORMAT_VERSION + 1;

        assert!(
            validate_upload_against_remote_encryption(Some(&remote), "shared-key", false).is_err()
        );
        assert!(validate_upload_against_remote_encryption(Some(&remote), "", true).is_err());
    }

    #[test]
    fn download_guard_validates_key_before_fetching_artifacts() {
        let remote = encrypted_manifest("shared-key");
        assert!(validate_download_against_remote_encryption(&remote, "shared-key").is_ok());
        assert!(validate_download_against_remote_encryption(&remote, "").is_err());
        assert!(validate_download_against_remote_encryption(&remote, "wrong-key").is_err());

        // Plaintext remote is allowed ONLY when local encryption key is empty;
        // configuring a local encryption key must block silent MITM plaintext downgrade.
        let plain = manifest_with(PROTOCOL_FORMAT, PROTOCOL_VERSION, Some(DB_COMPAT_VERSION));
        assert!(validate_download_against_remote_encryption(&plain, "").is_ok());
        assert!(validate_download_against_remote_encryption(&plain, "   ").is_ok());
        let downgrade_err =
            validate_download_against_remote_encryption(&plain, "shared-key").unwrap_err();
        assert!(
            downgrade_err.to_string().contains("downgrade")
                || downgrade_err.to_string().contains("明文降级"),
            "unexpected downgrade error: {downgrade_err}"
        );
    }

    #[tokio::test(flavor = "current_thread")]
    #[serial_test::serial]
    async fn encrypted_snapshot_preparation_runs_off_tokio_async_worker() {
        let _home = crate::test_support::TempUserHome::new();
        let db = crate::database::Database::memory().unwrap();

        // On a single-threaded Tokio runtime, if PBKDF2/ZIP/SQLite ran inline on the async worker,
        // a concurrent heartbeat task would be starved for the entire PBKDF2 duration (~1-2s).
        let ticks = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let ticks_bg = std::sync::Arc::clone(&ticks);
        let heartbeat = tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(10));
            loop {
                interval.tick().await;
                ticks_bg.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            }
        });

        let prepared = prepare_upload_artifacts_async(db, "nonblocking-worker-key".to_string())
            .await
            .expect("prepare encrypted snapshot on blocking pool");
        heartbeat.abort();

        assert!(sync_crypto::is_encrypted(&prepared.db_bytes));
        assert!(sync_crypto::is_encrypted(&prepared.skills_bytes));
        assert!(
            ticks.load(std::sync::atomic::Ordering::Relaxed) >= 2,
            "async heartbeat task should keep ticking while PBKDF2/ZIP runs on spawn_blocking"
        );
    }

    #[test]
    fn select_snapshots_to_prune_keeps_active_latest_n_and_recent_entries() {
        let now = 1_700_000_000i64;
        let mut entries: Vec<RemoteSnapshotEntry> = (0..20)
            .map(|i| RemoteSnapshotEntry {
                version_id: format!("snap-{i:02}"),
                last_modified: Some(now - 3600 - (i as i64) * 60),
            })
            .collect();
        // Active snapshot has the oldest timestamp (clock skew) — must STILL never be pruned.
        entries.push(RemoteSnapshotEntry {
            version_id: "active-snap".to_string(),
            last_modified: Some(now - 999_999),
        });
        // Recent snapshot created 60s ago — must be preserved by min_age_secs even if beyond retain_count.
        entries.push(RemoteSnapshotEntry {
            version_id: "recent-racing".to_string(),
            last_modified: Some(now - 60),
        });

        let to_prune = select_snapshots_to_prune(
            &entries,
            "active-snap",
            MAX_RETAINED_REMOTE_SNAPSHOTS,
            now,
            SNAPSHOT_GC_MIN_AGE_SECS,
        );

        assert!(!to_prune.contains(&"active-snap".to_string()));
        assert!(!to_prune.contains(&"recent-racing".to_string()));
        // Keep active + recent-racing + 13 newest old snaps (snap-00..=snap-12) = 15 total;
        // older 7 snaps (snap-13..=snap-19) are pruned.
        assert_eq!(to_prune.len(), 7);
        for i in 0..13 {
            assert!(
                !to_prune.contains(&format!("snap-{i:02}")),
                "snap-{i:02} should be retained"
            );
        }
        for i in 13..20 {
            assert!(
                to_prune.contains(&format!("snap-{i:02}")),
                "snap-{i:02} should be pruned"
            );
        }
    }

    #[test]
    fn select_snapshots_to_prune_preserves_all_entries_younger_than_min_age() {
        let now = 1_700_000_000i64;
        let entries: Vec<RemoteSnapshotEntry> = (0..20)
            .map(|i| RemoteSnapshotEntry {
                version_id: format!("fresh-{i:02}"),
                last_modified: Some(now - (i as i64) * 10),
            })
            .collect();
        let to_prune = select_snapshots_to_prune(&entries, "fresh-00", 15, now, 300);
        assert!(
            to_prune.is_empty(),
            "all snapshots within 5m grace window must be preserved: {to_prune:?}"
        );
    }

    #[test]
    fn select_snapshots_to_prune_fails_closed_on_unknown_timestamps_without_displacing_known() {
        let now = 1_700_000_000i64;
        let mut entries: Vec<RemoteSnapshotEntry> = (0..18)
            .map(|i| RemoteSnapshotEntry {
                version_id: format!("known-{i:02}"),
                last_modified: Some(now - 3600 - (i as i64) * 60),
            })
            .collect();
        entries.push(RemoteSnapshotEntry {
            version_id: "active-snap".to_string(),
            last_modified: Some(now),
        });
        // Unknown-age entries (e.g. WebDAV collections omitting getlastmodified) must NEVER be
        // pruned AND must not displace known-age entries out of the retain window.
        for i in 0..5 {
            entries.push(RemoteSnapshotEntry {
                version_id: format!("unknown-{i:02}"),
                last_modified: None,
            });
        }

        let to_prune = select_snapshots_to_prune(&entries, "active-snap", 15, now, 300);
        for i in 0..5 {
            assert!(
                !to_prune.contains(&format!("unknown-{i:02}")),
                "unknown-{i:02} with None last_modified must NEVER be pruned"
            );
        }
        // Keep active + 14 newest known snapshots (known-00..=known-13); prune known-14..=known-17.
        assert_eq!(to_prune.len(), 4, "unexpected prune list: {to_prune:?}");
        for i in 0..14 {
            assert!(
                !to_prune.contains(&format!("known-{i:02}")),
                "known-{i:02} must not be displaced out of retention window by None entries"
            );
        }
        for i in 14..18 {
            assert!(to_prune.contains(&format!("known-{i:02}")));
        }
    }

    #[test]
    fn anchor_snapshot_gc_now_ts_clamps_fast_local_clock_to_active_server_timestamp() {
        let server_now = 1_700_000_000i64;
        let fast_local_now = server_now + 3600; // Local clock 1h ahead of server
        let slow_local_now = server_now - 3600; // Local clock 1h behind server

        let entries = vec![
            RemoteSnapshotEntry {
                version_id: "active-snap".to_string(),
                last_modified: Some(server_now),
            },
            RemoteSnapshotEntry {
                version_id: "concurrent-peer".to_string(),
                last_modified: Some(server_now - 60),
            },
        ];

        assert_eq!(
            anchor_snapshot_gc_now_ts(&entries, "active-snap", fast_local_now),
            server_now,
            "fast local clock must be clamped down to active snapshot server timestamp"
        );
        assert_eq!(
            anchor_snapshot_gc_now_ts(&entries, "active-snap", slow_local_now),
            slow_local_now,
            "slow local clock stays conservative (local_now.min(server_ts))"
        );
        assert_eq!(
            anchor_snapshot_gc_now_ts(&entries, "missing-active", fast_local_now),
            fast_local_now,
            "missing active timestamp falls back to local_now"
        );
    }

    #[test]
    fn parse_http_or_iso_timestamp_and_xml_unescape_handle_webdav_and_s3_formats() {
        assert_eq!(
            parse_http_or_iso_timestamp("2026-01-15T12:30:45.000Z"),
            Some(1_768_480_245)
        );
        assert_eq!(
            parse_http_or_iso_timestamp("Thu, 15 Jan 2026 12:30:45 GMT"),
            Some(1_768_480_245)
        );
        assert_eq!(
            unescape_xml_entities("a&amp;b &lt;c&gt; &quot;d&quot; &apos;e&apos; &#x20;&#43;"),
            "a&b <c> \"d\" 'e'  +"
        );
    }
}
