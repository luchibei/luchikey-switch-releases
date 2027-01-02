//! 数据库备份和恢复
//!
//! 提供 SQL 导出/导入和二进制快照备份功能。

use super::{lock_conn, Database};
use crate::config::get_app_config_dir;
use crate::error::AppError;
use chrono::{Local, Utc};
use rusqlite::backup::{Backup, StepResult};
use rusqlite::types::ValueRef;
use rusqlite::Connection;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tempfile::{Builder, NamedTempFile};

const CC_SWITCH_SQL_EXPORT_HEADER: &str = "-- CC Switch SQLite 导出";

/// SQL 导入允许的最大体积（与云同步产物上限保持一致，防止超大文件触发 OOM）。
const MAX_SQL_IMPORT_BYTES: u64 = crate::services::sync_protocol::MAX_SYNC_ARTIFACT_BYTES;

/// 外部 SQL 批量执行的超时上限，防止恶意 `WITH RECURSIVE` 等语句永久挂死并占住锁。
const SQL_IMPORT_EXECUTION_TIMEOUT: Duration = Duration::from_secs(30);

/// SQLite progress_handler 回调间隔（每 N 条虚拟机指令检查一次截止时间）。
const SQL_IMPORT_PROGRESS_OPCODES: i32 = 10_000;

/// Bound combined INSERT batches while still amortizing statement parsing.
/// A row larger than this cap is emitted alone because it cannot be split.
const INSERT_BATCH_MAX_ROWS: usize = 200;
const INSERT_BATCH_MAX_BYTES: usize = 1024 * 1024;

/// 分批执行 `sqlite3_backup_step`，并在遇到瞬时 `SQLITE_BUSY` / `SQLITE_LOCKED` 时
/// 做有界指数退避重试，避免并发 WAL 读事务导致备份或恢复直接失败。
const BACKUP_PAGES_PER_STEP: i32 = 100;
const BACKUP_RETRY_INITIAL_DELAY: Duration = Duration::from_millis(10);
const BACKUP_RETRY_MAX_DELAY: Duration = Duration::from_millis(100);
const BACKUP_RETRY_TIMEOUT: Duration = Duration::from_secs(10);

/// Serialize every operation that observes or mutates the database-backup
/// directory. Always acquire this guard before `Database.conn`.
static BACKUP_FILE_OPERATION_LOCK: Mutex<()> = Mutex::new(());
type BackupFileOperationGuard = MutexGuard<'static, ()>;

fn lock_backup_file_operations() -> BackupFileOperationGuard {
    crate::sync_utils::lock_file_operation(&BACKUP_FILE_OPERATION_LOCK)
}

/// Backups are built under this prefix with a `.tmp` suffix, then published
/// as `*.db`. Only a crashed backup leaves such a file behind.
const BACKUP_TEMP_PREFIX: &str = ".cc-switch-backup-";
/// Temporary staging prefix inside `<app_config_dir>/.db-staging/` (kept out of `backups/`).
const STAGING_TEMP_PREFIX: &str = ".cc-switch-staging-";
/// A backup temp file is written continuously while its backup runs, so one
/// that has not changed for this long belongs to no running backup.
const ORPHAN_BACKUP_TEMP_MIN_AGE: std::time::Duration = std::time::Duration::from_secs(24 * 3600);
/// SQLite files that belong to a database file of the same name.
const SQLITE_SIDECAR_SUFFIXES: &[&str] = &["-journal", "-wal", "-shm"];

struct StagingTempDb {
    file: Option<NamedTempFile>,
    path: PathBuf,
}

impl StagingTempDb {
    fn new(context: &str) -> Result<Self, AppError> {
        let staging_dir = get_app_config_dir().join(".db-staging");
        fs::create_dir_all(&staging_dir).map_err(|e| AppError::IoContext {
            context: context.to_string(),
            source: e,
        })?;
        let file = Builder::new()
            .prefix(STAGING_TEMP_PREFIX)
            .suffix(".db")
            .tempfile_in(&staging_dir)
            .map_err(|e| AppError::IoContext {
                context: context.to_string(),
                source: e,
            })?;
        let path = file.path().to_path_buf();
        Ok(Self {
            file: Some(file),
            path,
        })
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for StagingTempDb {
    fn drop(&mut self) {
        self.file.take();
        for suffix in SQLITE_SIDECAR_SUFFIXES {
            let mut sidecar = self.path.as_os_str().to_owned();
            sidecar.push(suffix);
            let _ = fs::remove_file(PathBuf::from(sidecar));
        }
    }
}

fn is_windows_reserved_stem(stem: &str) -> bool {
    let base = stem.split('.').next().unwrap_or(stem);
    matches!(
        base.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn validate_backup_stem(stem: &str, err_msg: &str, reject_colon: bool) -> Result<(), AppError> {
    if stem.is_empty()
        || stem.len() > 100
        || stem.trim() != stem
        || stem.contains("..")
        || stem.contains('/')
        || stem.contains('\\')
        || (reject_colon && stem.contains(':'))
        || stem.contains('\0')
        || stem.chars().any(|c| c.is_control())
        || is_windows_reserved_stem(stem)
    {
        return Err(AppError::InvalidInput(err_msg.to_string()));
    }
    Ok(())
}

fn validate_backup_filename(filename: &str) -> Result<(), AppError> {
    if !filename.ends_with(".db") {
        return Err(AppError::InvalidInput(
            "Invalid backup filename".to_string(),
        ));
    }
    let Some(stem) = filename.strip_suffix(".db") else {
        return Err(AppError::InvalidInput(
            "Invalid backup filename".to_string(),
        ));
    };
    validate_backup_stem(stem, "Invalid backup filename", cfg!(windows))
}

/// `dump_sql` 会写出的 PRAGMA。其余 PRAGMA 一律拒绝——`temp_store_directory`
/// 能把临时文件重定向到任意目录，`writable_schema` 能绕过 schema 完整性检查。
const IMPORT_ALLOWED_PRAGMAS: &[&str] = &["foreign_keys", "user_version"];

/// 执行外部 SQL 期间的 authorizer：拒绝一切能**离开临时数据库文件**的动作。
///
/// 头部校验（`validate_cc_switch_sql_export`）只比较一个注释前缀，任何人都能在
/// 合法前缀后面接着写别的语句。`ATTACH DATABASE '/path/x.db'` 的副作用发生在
/// 暂存库的 schema 校验之前，导入即使最终失败，文件也已经被创建；而 `settings`
/// 表不在 `SYNC_SKIP_TABLES` / `SYNC_PRESERVE_TABLES` 之列，WebDAV/S3 同步会走
/// 同一条 `import_sql_string_inner`，所以这条路径的输入不可信。
///
/// 为什么是 authorizer 而不是「扫描 ATTACH 关键字」：字符串扫描会被 `/*x*/ATTACH`、
/// 大小写、换行绕过，还漏掉 `VACUUM INTO`。authorizer 在 prepare 阶段按**解析结果**
/// 回调，绕不过语法层。
///
/// 为什么是「拒绝越界动作」而不是「只放行 dump_sql 的语句」：这段 SQL 跑在
/// `NamedTempFile` 建的一次性库上，而那个库的全部内容本来就由这份 SQL 决定。
/// 因此 `DELETE` / `DROP` / `UPDATE` 给不了攻击者任何新东西——**唯一有意义的边界
/// 是那个临时文件本身**。按 dump_sql 的产物做严格白名单只会带来误伤风险（用户
/// 库里出现一种没预料到的对象就恢复不了备份），却不多挡任何攻击。
///
/// 越界动作是实测出来的，不是推断的：
/// - `ATTACH DATABASE 'x'`、`VACUUM INTO 'x'`、裸 `VACUUM` **三者都**报
///   `AuthAction::Attach`，所以拒 `Attach` 一条即可覆盖
/// - 文件后端的虚拟表模块（`csvfile`、`zipfile` 等）能读写任意路径 → 拒 vtable
/// - CC Switch 生产库 schema 不包含任何 trigger / view；放行 `CREATE TRIGGER` / `CREATE VIEW`
///   会让恶意备份或云同步包在暂存库植入持久化触发器并被整库复制到主库，在用户后续写入供应商时静默篡改数据 → 拒 trigger / view
/// - `Unknown` 是 rusqlite 对未识别动作码的兜底 → 未知即拒，将来 SQLite 新增的
///   跨文件语句会默认落进这里，不依赖有人记得回来补名单
fn import_authorizer(context: rusqlite::hooks::AuthContext<'_>) -> rusqlite::hooks::Authorization {
    use rusqlite::hooks::{AuthAction, Authorization};

    let disallowed = match context.action {
        AuthAction::Attach { .. } | AuthAction::Detach { .. } => true,
        AuthAction::CreateVtable { .. } | AuthAction::DropVtable { .. } => true,
        AuthAction::CreateTrigger { .. }
        | AuthAction::CreateTempTrigger { .. }
        | AuthAction::DropTrigger { .. }
        | AuthAction::DropTempTrigger { .. }
        | AuthAction::CreateView { .. }
        | AuthAction::CreateTempView { .. }
        | AuthAction::DropView { .. }
        | AuthAction::DropTempView { .. } => true,
        AuthAction::Unknown { .. } => true,
        AuthAction::Pragma { pragma_name, .. } => !IMPORT_ALLOWED_PRAGMAS
            .iter()
            .any(|allowed| pragma_name.eq_ignore_ascii_case(allowed)),
        _ => false,
    };

    if disallowed {
        // SQLite 只会回一句 "not authorized"，不记日志就无从知道是哪条语句被拦。
        log::warn!("SQL 导入拒绝了不允许的语句: {:?}", context.action);
        Authorization::Deny
    } else {
        Authorization::Allow
    }
}

fn validate_sql_import_size(size_bytes: u64, max_bytes: u64) -> Result<(), AppError> {
    if size_bytes > max_bytes {
        let max_mb = max_bytes / 1024 / 1024;
        return Err(AppError::localized(
            "backup.sql.too_large",
            format!("SQL 文件过大，超过 {max_mb} MB 上限"),
            format!("SQL import exceeds the {max_mb} MB size limit"),
        ));
    }
    Ok(())
}

fn read_sql_file_bounded(source_path: &Path, max_bytes: u64) -> Result<String, AppError> {
    let metadata = fs::metadata(source_path).map_err(|e| AppError::io(source_path, e))?;
    validate_sql_import_size(metadata.len(), max_bytes)?;

    let file = fs::File::open(source_path).map_err(|e| AppError::io(source_path, e))?;
    let mut buf = Vec::new();
    file.take(max_bytes.saturating_add(1))
        .read_to_end(&mut buf)
        .map_err(|e| AppError::io(source_path, e))?;
    validate_sql_import_size(buf.len() as u64, max_bytes)?;

    String::from_utf8(buf).map_err(|e| {
        AppError::InvalidInput(format!(
            "SQL 文件不是有效的 UTF-8 编码 ({}): {e}",
            source_path.display()
        ))
    })
}

/// Tables whose data rows are skipped when exporting for WebDAV sync.
const SYNC_SKIP_TABLES: &[&str] = &[
    "proxy_request_logs",
    "stream_check_logs",
    "provider_health",
    "proxy_live_backup",
    "usage_daily_rollups",
    "usage_hourly_rollups",
    "session_log_sync",
    "session_usage_dedup",
    "agent_activity_daily",
    "agent_activity_seen",
    "agent_activity_sync",
];

/// Tables whose local data is preserved from the live database during WebDAV import.
/// Excludes ephemeral tables like provider_health that can safely rebuild at runtime.
const SYNC_PRESERVE_TABLES: &[&str] = &[
    "proxy_request_logs",
    "stream_check_logs",
    "proxy_live_backup",
    "usage_daily_rollups",
    "usage_hourly_rollups",
    "session_log_sync",
    "session_usage_dedup",
    "agent_activity_daily",
    "agent_activity_seen",
    "agent_activity_sync",
];

const LOCAL_MODEL_PRICING_FILE_DIGEST_KEY: &str = "local_model_pricing_file_digest";

/// Device-local `settings` keys omitted when exporting cloud sync snapshots.
const SYNC_EXPORT_SKIP_SETTINGS_KEYS: &[&str] = &[
    "global_proxy_url",
    super::schema::MODEL_PRICING_SEED_DIGEST_KEY,
    LOCAL_MODEL_PRICING_FILE_DIGEST_KEY,
];

/// Device-local `settings` keys preserved from the current live DB across cloud sync import.
///
/// Pricing digest keys (`model_pricing_seed_digest`, `local_model_pricing_file_digest`) are
/// intentionally NOT preserved here: `model_pricing` is replaced by the imported snapshot, so
/// preserving stale pre-sync digests would cause post-import / next-startup self-heal to skip
/// re-seeding and re-applying local `model-pricing.json` overrides.
const SYNC_PRESERVE_SETTINGS_KEYS: &[&str] = &["global_proxy_url"];

/// A database backup entry for the UI
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    pub filename: String,
    pub size_bytes: u64,
    pub created_at: String, // ISO 8601
}

impl Database {
    fn finalize_staged_schema_and_sanitize(conn: &Connection) -> Result<(), AppError> {
        Self::create_tables_on_conn(conn)?;
        Self::apply_schema_migrations_on_conn(conn)?;
        // 导入、同步与二进制备份恢复均不经过保存表单校验：统一清除非法自定义图标，
        // 并补齐默认模型定价种子，避免不同恢复路径状态漂移。
        crate::services::provider::icon::strip_invalid_custom_icons(conn)?;
        Self::ensure_model_pricing_seeded_on_conn(conn)?;
        // 清理导入/恢复快照中的本地定价摘要缓存，确保 post-import 或下次启动自愈必会
        // 重新校验内置定价种子与本地 model-pricing.json 覆盖/墓碑。
        conn.execute(
            "DELETE FROM settings WHERE key IN (?1, ?2)",
            rusqlite::params![
                super::schema::MODEL_PRICING_SEED_DIGEST_KEY,
                LOCAL_MODEL_PRICING_FILE_DIGEST_KEY,
            ],
        )
        .map_err(|e| AppError::Database(format!("清理导入库模型定价摘要失败: {e}")))?;
        Ok(())
    }

    fn replace_from_staging(
        &self,
        source: &Connection,
        destination: &mut Connection,
        context: &str,
    ) -> Result<(), AppError> {
        let page_size: i64 = destination.query_row("PRAGMA page_size", [], |row| row.get(0))?;
        let source_page_size: i64 = source.query_row("PRAGMA page_size", [], |row| row.get(0))?;
        if source_page_size != page_size {
            // Rebuild the disposable staging DB, never disable WAL on the live DB.
            source.execute_batch(&format!(
                "PRAGMA journal_mode = DELETE; PRAGMA page_size = {page_size}; VACUUM;"
            ))?;
        }
        // 锁序：BACKUP_FILE_OPERATION_LOCK -> self.conn -> self.read_conn -> read_cache.failover_reader。
        // 替换及随后的 WAL 模式恢复期间全程持有只读连接与 failover 连接锁，防止并发只读查询在
        // DELETE 日志模式窗口持读锁导致 `PRAGMA journal_mode = WAL` 触发 SQLITE_BUSY；
        // 完成后清空 failover 队列缓存、递增全部 route_revisions 并推进 usage_revision。
        let read_conn_guard = self
            .read_conn
            .as_deref()
            .map(super::lock_recovering)
            .transpose()?;
        let mut failover_reader = self
            .read_cache
            .failover_reader
            .as_ref()
            .map(super::lock_recovering)
            .transpose()?;
        let result = {
            let backup =
                Backup::new(source, destination).map_err(|e| AppError::Database(e.to_string()))?;
            Self::complete_backup(&backup, context)
        };
        let config_result = if result.is_ok() {
            Self::configure_connection(destination)
        } else {
            Ok(())
        };
        if let Some(reader) = failover_reader.as_mut() {
            if let Err(err) = super::RecoverPoisoned::recover_poisoned(&mut **reader) {
                log::warn!("替换主库后清理 failover 只读连接缓存失败: {err}");
            }
        }
        self.read_cache.invalidate_all();
        self.advance_all_route_revisions();
        crate::services::usage_stats::bump_usage_revision();
        crate::commands::official_cards_sync::mark_all_official_cards_dirty();
        drop(failover_reader);
        drop(read_conn_guard);
        result?;
        config_result
    }

    /// 导出为 SQLite 兼容的 SQL 文本（内存字符串，完整导出）
    pub fn export_sql_string(&self) -> Result<String, AppError> {
        let snapshot = self.snapshot_to_memory()?;
        Self::dump_sql(&snapshot, &[])
    }

    /// Export SQL for sync (WebDAV), skipping local-only tables' data
    pub fn export_sql_string_for_sync(&self) -> Result<String, AppError> {
        let snapshot = self.snapshot_to_memory()?;
        Self::dump_sql_with_settings_filter(
            &snapshot,
            SYNC_SKIP_TABLES,
            SYNC_EXPORT_SKIP_SETTINGS_KEYS,
        )
    }

    /// 导出为 SQLite 兼容的 SQL 文本
    pub fn export_sql(&self, target_path: &Path) -> Result<(), AppError> {
        let dump = self.export_sql_string()?;

        if let Some(parent) = target_path.parent() {
            fs::create_dir_all(parent).map_err(|e| AppError::io(parent, e))?;
        }

        crate::config::atomic_write_private(target_path, dump.as_bytes())
    }

    /// 从 SQL 文件导入，返回生成的备份 ID（若无备份则为空字符串）
    pub fn import_sql(&self, source_path: &Path) -> Result<String, AppError> {
        if !source_path.exists() {
            return Err(AppError::InvalidInput(format!(
                "SQL 文件不存在: {}",
                source_path.display()
            )));
        }

        let sql_raw = read_sql_file_bounded(source_path, MAX_SQL_IMPORT_BYTES)?;
        let sql_content = sql_raw.trim_start_matches('\u{feff}');
        self.import_sql_string(sql_content)
    }

    /// 从 SQL 字符串导入，返回生成的备份 ID（若无备份则为空字符串）
    pub fn import_sql_string(&self, sql_raw: &str) -> Result<String, AppError> {
        self.import_sql_string_inner(sql_raw, &[])
    }

    /// Import SQL generated for sync, then restore local-only tables from the
    /// current live database before replacing it.
    pub(crate) fn import_sql_string_for_sync(&self, sql_raw: &str) -> Result<String, AppError> {
        self.import_sql_string_inner_with_options(
            sql_raw,
            SYNC_PRESERVE_TABLES,
            SYNC_PRESERVE_SETTINGS_KEYS,
            SQL_IMPORT_EXECUTION_TIMEOUT,
            || Ok(()),
        )
    }

    fn import_sql_string_inner(
        &self,
        sql_raw: &str,
        preserve_tables: &[&str],
    ) -> Result<String, AppError> {
        self.import_sql_string_inner_with_hook(sql_raw, preserve_tables, || Ok(()))
    }

    fn import_sql_string_inner_with_hook<F>(
        &self,
        sql_raw: &str,
        preserve_tables: &[&str],
        on_staging_ready: F,
    ) -> Result<String, AppError>
    where
        F: FnOnce() -> Result<(), AppError>,
    {
        self.import_sql_string_inner_with_options(
            sql_raw,
            preserve_tables,
            &[],
            SQL_IMPORT_EXECUTION_TIMEOUT,
            on_staging_ready,
        )
    }

    fn import_sql_string_inner_with_options<F>(
        &self,
        sql_raw: &str,
        preserve_tables: &[&str],
        preserve_settings_keys: &[&str],
        execution_timeout: Duration,
        on_staging_ready: F,
    ) -> Result<String, AppError>
    where
        F: FnOnce() -> Result<(), AppError>,
    {
        validate_sql_import_size(sql_raw.len() as u64, MAX_SQL_IMPORT_BYTES)?;
        let sql_content = sql_raw.trim_start_matches('\u{feff}');
        Self::validate_cc_switch_sql_export(sql_content)?;

        // 在临时数据库执行导入，确保失败不会污染主库
        let temp_file = StagingTempDb::new("创建临时数据库文件失败")?;
        let temp_conn =
            Connection::open(temp_file.path()).map_err(|e| AppError::Database(e.to_string()))?;
        // SQLite Backup copies the source database header into the destination.
        // Configure the empty staging database before creating any tables so a
        // SQL import cannot downgrade the main DB from incremental vacuum to NONE.
        temp_conn
            .execute("PRAGMA auto_vacuum = INCREMENTAL;", [])
            .map_err(|e| AppError::Database(format!("设置暂存库 auto_vacuum 失败: {e}")))?;

        // authorizer 与 progress_handler 只覆盖外部 SQL，执行完立刻摘掉：紧随其后的
        // `create_tables_on_conn` / `apply_schema_migrations_on_conn` 是本程序自己的
        // schema 维护语句，不属于需要设防的输入，没必要让它们也过一遍守卫。
        let deadline = Instant::now().checked_add(execution_timeout);
        temp_conn.authorizer(Some(import_authorizer));
        if let Some(deadline) = deadline {
            temp_conn.progress_handler(
                SQL_IMPORT_PROGRESS_OPCODES,
                Some(move || Instant::now() > deadline),
            );
        }
        let batch_result = temp_conn.execute_batch(sql_content);
        temp_conn.progress_handler(0, None::<fn() -> bool>);
        temp_conn.authorizer(
            None::<fn(rusqlite::hooks::AuthContext<'_>) -> rusqlite::hooks::Authorization>,
        );
        batch_result.map_err(|e| {
            if matches!(
                e,
                rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error {
                        code: rusqlite::ErrorCode::OperationInterrupted,
                        ..
                    },
                    _
                )
            ) {
                AppError::localized(
                    "backup.sql.execution_timeout",
                    "SQL 导入执行超时，文件可能包含异常循环语句",
                    "SQL import timed out; the file may contain an abusive query",
                )
            } else {
                AppError::Database(format!("执行 SQL 导入失败: {e}"))
            }
        })?;
        if !temp_conn.is_autocommit() {
            let _ = temp_conn.execute_batch("ROLLBACK;");
            return Err(AppError::localized(
                "backup.sql.incomplete_transaction",
                "SQL 备份事务未完成，文件可能已截断。",
                "The SQL backup transaction is incomplete; the file may be truncated.",
            ));
        }

        // Validate the schema produced by the input itself before migrations
        // can create missing tables and accidentally make a truncated file look valid.
        Self::validate_imported_schema(&temp_conn)?;

        // 补齐缺失表/索引、执行迁移、清理非法自定义图标并确保模型定价种子存在
        Self::finalize_staged_schema_and_sanitize(&temp_conn)?;
        on_staging_ready()?;

        let backup_file_guard = lock_backup_file_operations();
        // 先只持 `self.conn` 完成快照并立即释放锁，再执行 `PRAGMA quick_check`、原子发布与清理；
        // 随后单次持锁复原设备本地表/设置键并替换主库，确保保留行与最终替换一致。
        let backup_path =
            self.backup_database_file_locked_with_protected(&backup_file_guard, &[])?;
        {
            let mut main_conn = lock_conn!(self.conn);
            if !preserve_tables.is_empty() {
                Self::restore_tables(&main_conn, &temp_conn, preserve_tables)?;
            }
            if !preserve_settings_keys.is_empty() {
                Self::restore_settings_keys(&main_conn, &temp_conn, preserve_settings_keys)?;
            }
            self.replace_from_staging(&temp_conn, &mut main_conn, "替换主数据库")?;
            *lock_conn!(self.log_count_cache) = None;
        }
        drop(temp_conn);
        drop(temp_file);

        let backup_id = backup_path
            .and_then(|p| p.file_stem().map(|s| s.to_string_lossy().to_string()))
            .unwrap_or_default();

        Ok(backup_id)
    }

    /// 创建内存快照以避免长时间持有数据库锁
    pub(crate) fn snapshot_to_memory(&self) -> Result<Connection, AppError> {
        let conn = lock_conn!(self.conn);
        let mut snapshot =
            Connection::open_in_memory().map_err(|e| AppError::Database(e.to_string()))?;

        {
            let backup =
                Backup::new(&conn, &mut snapshot).map_err(|e| AppError::Database(e.to_string()))?;
            Self::complete_backup(&backup, "创建内存数据库快照")?;
        }

        Ok(snapshot)
    }

    fn complete_backup(backup: &Backup<'_, '_>, context: &str) -> Result<(), AppError> {
        Self::complete_backup_with_timeout(backup, context, BACKUP_RETRY_TIMEOUT)
    }

    fn complete_backup_with_timeout(
        backup: &Backup<'_, '_>,
        context: &str,
        timeout: Duration,
    ) -> Result<(), AppError> {
        let deadline = Instant::now().checked_add(timeout);
        let mut backoff = BACKUP_RETRY_INITIAL_DELAY;
        loop {
            let result = backup
                .step(BACKUP_PAGES_PER_STEP)
                .map_err(|e| AppError::Database(format!("{context}失败: {e}")))?;
            match result {
                StepResult::Done => return Ok(()),
                StepResult::More => {
                    backoff = BACKUP_RETRY_INITIAL_DELAY;
                }
                StepResult::Busy | StepResult::Locked => {
                    if let Some(deadline) = deadline {
                        let now = Instant::now();
                        if now >= deadline {
                            return Err(AppError::Database(format!(
                                "{context}未完成: SQLite Backup 在 {}ms 内持续返回 {result:?}",
                                timeout.as_millis()
                            )));
                        }
                        let sleep_for = backoff.min(deadline.saturating_duration_since(now));
                        std::thread::sleep(sleep_for);
                    } else {
                        std::thread::sleep(backoff);
                    }
                    backoff = backoff.saturating_mul(2).min(BACKUP_RETRY_MAX_DELAY);
                }
                _ => {
                    return Err(AppError::Database(format!(
                        "{context}未完成: SQLite Backup 返回未知状态"
                    )));
                }
            }
        }
    }

    fn validate_cc_switch_sql_export(sql: &str) -> Result<(), AppError> {
        let trimmed = sql.trim_start();
        if trimmed.starts_with(CC_SWITCH_SQL_EXPORT_HEADER) {
            return Ok(());
        }

        Err(AppError::localized(
            "backup.sql.invalid_format",
            "仅支持导入由 LuchiKey 导出的 SQL 备份文件。",
            "Only SQL backups exported by LuchiKey are supported.",
        ))
    }

    fn restore_tables(
        source_conn: &Connection,
        target_conn: &Connection,
        tables: &[&str],
    ) -> Result<(), AppError> {
        // 整批复原放进一个事务：旧实现每行一条隐式自动提交的 INSERT，
        // 目标是磁盘上的暂存库，等于每行一次 fsync——2.6 万行实测 119 秒。
        // 合并成单事务后只剩最后一次提交；中途失败整体回滚，
        // 也不会留下“半张表”的中间状态。
        let tx = target_conn
            .unchecked_transaction()
            .map_err(|e| AppError::Database(format!("开启恢复事务失败: {e}")))?;

        for table in tables {
            if !Self::table_exists(source_conn, table)? || !Self::table_exists(&tx, table)? {
                continue;
            }

            let columns = Self::get_table_columns(source_conn, table)?;
            if columns.is_empty() {
                continue;
            }

            let quoted_table = Self::quote_identifier(table);
            let quoted_columns = columns
                .iter()
                .map(|column| Self::quote_identifier(column))
                .collect::<Vec<_>>()
                .join(", ");

            tx.execute(&format!("DELETE FROM {quoted_table}"), [])
                .map_err(|e| AppError::Database(format!("清空表 {table} 失败: {e}")))?;

            let placeholders = (1..=columns.len())
                .map(|idx| format!("?{idx}"))
                .collect::<Vec<_>>()
                .join(", ");
            let insert_sql =
                format!("INSERT INTO {quoted_table} ({quoted_columns}) VALUES ({placeholders})");

            // INSERT 语句每表只 prepare 一次，不再逐行重复解析。
            let mut insert_stmt = tx
                .prepare(&insert_sql)
                .map_err(|e| AppError::Database(format!("准备表 {table} 插入语句失败: {e}")))?;

            let mut stmt = source_conn
                .prepare(&format!("SELECT {quoted_columns} FROM {quoted_table}"))
                .map_err(|e| AppError::Database(format!("读取表 {table} 失败: {e}")))?;
            let mut rows = stmt
                .query([])
                .map_err(|e| AppError::Database(format!("查询表 {table} 数据失败: {e}")))?;

            while let Some(row) = rows.next().map_err(|e| AppError::Database(e.to_string()))? {
                let mut values = Vec::with_capacity(columns.len());
                for idx in 0..columns.len() {
                    values.push(
                        row.get::<_, rusqlite::types::Value>(idx)
                            .map_err(|e| AppError::Database(e.to_string()))?,
                    );
                }

                insert_stmt
                    .execute(rusqlite::params_from_iter(values.iter()))
                    .map_err(|e| AppError::Database(format!("恢复表 {table} 数据失败: {e}")))?;
            }
        }

        Self::restore_sqlite_sequences(source_conn, &tx, tables)?;

        tx.commit()
            .map_err(|e| AppError::Database(format!("提交恢复事务失败: {e}")))?;
        Ok(())
    }

    fn restore_settings_keys(
        source_conn: &Connection,
        target_conn: &Connection,
        keys: &[&str],
    ) -> Result<(), AppError> {
        if !Self::table_exists(source_conn, "settings")?
            || !Self::table_exists(target_conn, "settings")?
        {
            return Ok(());
        }

        let tx = target_conn
            .unchecked_transaction()
            .map_err(|e| AppError::Database(format!("开启设置键恢复事务失败: {e}")))?;
        let mut select_stmt = source_conn
            .prepare("SELECT value FROM settings WHERE key = ?1")
            .map_err(|e| AppError::Database(format!("准备读取本机设置键失败: {e}")))?;
        let mut delete_stmt = tx
            .prepare("DELETE FROM settings WHERE key = ?1")
            .map_err(|e| AppError::Database(format!("准备清理暂存设置键失败: {e}")))?;
        let mut insert_stmt = tx
            .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)")
            .map_err(|e| AppError::Database(format!("准备写入本机设置键失败: {e}")))?;

        for key in keys {
            delete_stmt
                .execute([*key])
                .map_err(|e| AppError::Database(format!("清理设置键 {key} 失败: {e}")))?;
            let mut rows = select_stmt
                .query([*key])
                .map_err(|e| AppError::Database(format!("读取本机设置键 {key} 失败: {e}")))?;
            if let Some(row) = rows.next().map_err(|e| AppError::Database(e.to_string()))? {
                let value = row
                    .get::<_, rusqlite::types::Value>(0)
                    .map_err(|e| AppError::Database(format!("解析本机设置键 {key} 失败: {e}")))?;
                insert_stmt
                    .execute(rusqlite::params![*key, value])
                    .map_err(|e| AppError::Database(format!("恢复本机设置键 {key} 失败: {e}")))?;
            }
        }

        drop(delete_stmt);
        drop(insert_stmt);
        tx.commit()
            .map_err(|e| AppError::Database(format!("提交设置键恢复事务失败: {e}")))?;
        Ok(())
    }

    fn restore_sqlite_sequences(
        source_conn: &Connection,
        target_conn: &Connection,
        tables: &[&str],
    ) -> Result<(), AppError> {
        if !Self::table_exists(source_conn, "sqlite_sequence")?
            || !Self::table_exists(target_conn, "sqlite_sequence")?
        {
            return Ok(());
        }

        let mut source_stmt = source_conn
            .prepare(
                "SELECT seq FROM sqlite_sequence
                 WHERE name = ?1 ORDER BY rowid DESC LIMIT 1",
            )
            .map_err(|e| AppError::Database(format!("读取 AUTOINCREMENT 序列失败: {e}")))?;
        for table in tables {
            target_conn
                .execute("DELETE FROM sqlite_sequence WHERE name = ?1", [*table])
                .map_err(|e| {
                    AppError::Database(format!("清理表 {table} 的 AUTOINCREMENT 序列失败: {e}"))
                })?;

            let mut rows = source_stmt
                .query([*table])
                .map_err(|e| AppError::Database(format!("查询表 {table} 序列失败: {e}")))?;
            if let Some(row) = rows.next().map_err(|e| AppError::Database(e.to_string()))? {
                let sequence = row
                    .get::<_, rusqlite::types::Value>(0)
                    .map_err(|e| AppError::Database(format!("解析表 {table} 序列失败: {e}")))?;
                target_conn
                    .execute(
                        "INSERT INTO sqlite_sequence (name, seq) VALUES (?1, ?2)",
                        rusqlite::params![table, sequence],
                    )
                    .map_err(|e| {
                        AppError::Database(format!("恢复表 {table} 的 AUTOINCREMENT 序列失败: {e}"))
                    })?;
            }
        }
        Ok(())
    }

    /// Create a backup if the latest one is older than the configured interval.
    fn backup_if_needed(&self) -> Result<(), AppError> {
        let interval_hours = crate::settings::effective_backup_interval_hours();
        if interval_hours > 0 {
            let backup_file_guard = lock_backup_file_operations();
            let backup_dir = get_app_config_dir().join("backups");
            if !backup_dir.exists() {
                self.backup_database_file_locked(&backup_file_guard)?;
            } else {
                let latest = fs::read_dir(&backup_dir).ok().and_then(|entries| {
                    entries
                        .filter_map(|e| e.ok())
                        .filter(|e| e.path().extension().map(|ext| ext == "db").unwrap_or(false))
                        .filter_map(|e| e.metadata().ok().and_then(|m| m.modified().ok()))
                        .max()
                });

                let interval_secs = u64::from(interval_hours) * 3600;
                let needs_backup = match latest {
                    None => true,
                    Some(last_modified) => {
                        last_modified.elapsed().unwrap_or_default()
                            > std::time::Duration::from_secs(interval_secs)
                    }
                };

                if needs_backup {
                    log::info!(
                        "Periodic backup: latest backup is older than {interval_hours} hours, creating new backup"
                    );
                    self.backup_database_file_locked(&backup_file_guard)?;
                }
            }
        }

        Ok(())
    }

    /// Startup/daily maintenance. Cleanup also runs when backup is disabled or
    /// fails, so a broken backup destination cannot prevent log retention.
    pub(crate) fn periodic_backup_if_needed(&self) -> Result<(), AppError> {
        let backup_result = self.backup_if_needed();
        // Retention otherwise only runs when a new backup is published. Run it
        // here too, so a size limit the user just picked and temp files left
        // by a crashed backup don't wait for the next backup.
        if let Err(e) = Self::tidy_backup_dir() {
            log::warn!("Periodic backup retention failed: {e}");
        }
        if let Err(e) = self.cleanup_old_stream_check_logs(7) {
            log::warn!("Periodic stream_check_logs cleanup failed: {e}");
        }
        if let Err(e) = self.rollup_and_prune(30) {
            log::warn!("Periodic rollup_and_prune failed: {e}");
        }
        // Also reclaim pages left by deletions before the last shutdown.
        if let Err(e) = Self::incremental_vacuum_in_batches(&self.conn, || {
            // Give queued foreground work a chance to acquire the connection.
            std::thread::sleep(Duration::from_millis(1));
        }) {
            log::warn!("Periodic incremental vacuum failed: {e}");
        }
        self.shrink_memory();

        backup_result
    }

    /// 生成一致性快照备份，返回备份文件路径（不存在主库时返回 None）
    pub(crate) fn backup_database_file(&self) -> Result<Option<PathBuf>, AppError> {
        let backup_file_guard = lock_backup_file_operations();
        self.backup_database_file_locked(&backup_file_guard)
    }

    fn backup_database_file_locked(
        &self,
        backup_file_guard: &BackupFileOperationGuard,
    ) -> Result<Option<PathBuf>, AppError> {
        self.backup_database_file_locked_with_protected(backup_file_guard, &[])
    }

    fn backup_database_file_locked_with_protected(
        &self,
        backup_file_guard: &BackupFileOperationGuard,
        protected_paths: &[&Path],
    ) -> Result<Option<PathBuf>, AppError> {
        let Some((backup_dir, temp_path, dest_conn)) = ({
            let conn = lock_conn!(self.conn);
            Self::prepare_backup_image(&conn)?
        }) else {
            return Ok(None);
        };
        // `self.conn` 锁已在 `drop(backup)` 与作用域结束时释放；后续完整性校验、关闭、原子发布与清理不再持有数据库锁。
        let path = Self::finalize_backup_image(
            backup_file_guard,
            &backup_dir,
            temp_path,
            dest_conn,
            protected_paths,
            |_, _| Ok(()),
        )?;
        Ok(Some(path))
    }

    #[cfg(test)]
    fn backup_database_file_from_conn_with_hook<F>(
        backup_file_guard: &BackupFileOperationGuard,
        source_conn: &Connection,
        protected_paths: &[&Path],
        before_publish: F,
    ) -> Result<Option<PathBuf>, AppError>
    where
        F: FnOnce(&Path, &Path) -> Result<(), AppError>,
    {
        let Some((backup_dir, temp_path, dest_conn)) = Self::prepare_backup_image(source_conn)?
        else {
            return Ok(None);
        };
        let path = Self::finalize_backup_image(
            backup_file_guard,
            &backup_dir,
            temp_path,
            dest_conn,
            protected_paths,
            before_publish,
        )?;
        Ok(Some(path))
    }

    fn prepare_backup_image(
        source_conn: &Connection,
    ) -> Result<Option<(PathBuf, tempfile::TempPath, Connection)>, AppError> {
        let db_path = get_app_config_dir().join("cc-switch.db");
        if !db_path.exists() {
            return Ok(None);
        }

        let backup_dir = db_path
            .parent()
            .ok_or_else(|| AppError::Config("无效的数据库路径".to_string()))?
            .join("backups");

        fs::create_dir_all(&backup_dir).map_err(|e| AppError::io(&backup_dir, e))?;

        // Build and validate the backup under a non-.db temporary name. Backup
        // discovery and retention only see the final path after the complete
        // SQLite image has been atomically published.
        let temp_path = Builder::new()
            .prefix(BACKUP_TEMP_PREFIX)
            .suffix(".tmp")
            .tempfile_in(&backup_dir)
            .map_err(|e| AppError::io(&backup_dir, e))?
            .into_temp_path();
        let temp_db_path: &Path = temp_path.as_ref();
        let mut dest_conn =
            Connection::open(temp_db_path).map_err(|e| AppError::Database(e.to_string()))?;
        let backup = Backup::new(source_conn, &mut dest_conn)
            .map_err(|e| AppError::Database(e.to_string()))?;
        Self::complete_backup(&backup, "创建数据库安全备份")?;
        drop(backup);
        Ok(Some((backup_dir, temp_path, dest_conn)))
    }

    fn finalize_backup_image<F>(
        backup_file_guard: &BackupFileOperationGuard,
        backup_dir: &Path,
        mut temp_path: tempfile::TempPath,
        dest_conn: Connection,
        protected_paths: &[&Path],
        before_publish: F,
    ) -> Result<PathBuf, AppError>
    where
        F: FnOnce(&Path, &Path) -> Result<(), AppError>,
    {
        let base_id = format!("db_backup_{}", Local::now().format("%Y%m%d_%H%M%S"));
        let mut next_suffix = 0;
        let mut backup_path =
            Self::next_available_backup_path(backup_dir, &base_id, &mut next_suffix);

        Self::validate_sqlite_integrity(&dest_conn)?;
        dest_conn
            .close()
            .map_err(|(_, e)| AppError::Database(format!("关闭数据库安全备份失败: {e}")))?;
        before_publish(temp_path.as_ref(), &backup_path)?;

        loop {
            match temp_path.persist_noclobber(&backup_path) {
                Ok(()) => break,
                Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                    temp_path = error.path;
                    backup_path =
                        Self::next_available_backup_path(backup_dir, &base_id, &mut next_suffix);
                }
                Err(error) => return Err(AppError::io(&backup_path, error.error)),
            }
        }
        #[cfg(unix)]
        super::restrict_file_permissions_0600(&backup_path);

        // The newly created safety backup must never be the cleanup victim.
        // During restore, the selected source is protected as well. If the
        // configured retention is too small to keep both, temporarily exceed
        // it instead of deleting either side of the recovery operation.
        let mut cleanup_protected = Vec::with_capacity(protected_paths.len() + 1);
        cleanup_protected.push(backup_path.as_path());
        cleanup_protected.extend_from_slice(protected_paths);
        Self::cleanup_db_backups(backup_file_guard, backup_dir, &cleanup_protected)?;
        Ok(backup_path)
    }

    fn next_available_backup_path(
        backup_dir: &Path,
        base_id: &str,
        next_suffix: &mut usize,
    ) -> PathBuf {
        loop {
            let backup_id = if *next_suffix == 0 {
                base_id.to_string()
            } else {
                format!("{base_id}_{}", *next_suffix)
            };
            *next_suffix += 1;
            let backup_path = backup_dir.join(format!("{backup_id}.db"));
            if !backup_path.exists() {
                return backup_path;
            }
        }
    }

    fn same_existing_backup_path(left: &Path, right: &Path) -> bool {
        match (fs::canonicalize(left), fs::canonicalize(right)) {
            (Ok(left), Ok(right)) => left == right,
            _ => left == right,
        }
    }

    /// 清理旧的数据库备份：保留最新的 N 个；用户设置了总大小上限时，再从最旧的
    /// 开始删除，直到备份目录不超过上限。
    ///
    /// 最新的一份备份和 `protected_paths`（刚创建的安全备份、本次恢复源）永远
    /// 不删：宁可暂时超出数量或大小上限，也要留下可用的恢复点。
    fn cleanup_db_backups(
        backup_file_guard: &BackupFileOperationGuard,
        dir: &Path,
        protected_paths: &[&Path],
    ) -> Result<(), AppError> {
        let retain = crate::settings::effective_backup_retain_count();
        let max_total_bytes = crate::settings::effective_backup_max_total_bytes();
        let mut backups = match fs::read_dir(dir) {
            Ok(iter) => iter
                .filter_map(|entry| entry.ok())
                .filter(|entry| {
                    entry
                        .path()
                        .extension()
                        .map(|ext| ext == "db")
                        .unwrap_or(false)
                })
                .map(|entry| {
                    let metadata = entry.metadata().ok();
                    let modified = metadata.as_ref().and_then(|m| m.modified().ok());
                    let len = metadata.map(|m| m.len()).unwrap_or(0);
                    (entry.path(), modified, len)
                })
                .collect::<Vec<_>>(),
            Err(_) => return Ok(()),
        };

        // 最旧的排在前面
        backups.sort_by_key(|(_, modified, _)| *modified);
        let newest = backups.last().map(|(path, _, _)| path.clone());
        let mut kept_count = backups.len();
        let mut kept_bytes: u64 = backups.iter().map(|(_, _, len)| len).sum();

        for (path, _, len) in &backups {
            let over_count = kept_count > retain;
            let over_size = max_total_bytes.is_some_and(|max| kept_bytes > max);
            if !over_count && !over_size {
                break;
            }
            if newest.as_ref() == Some(path)
                || protected_paths
                    .iter()
                    .any(|protected| Self::same_existing_backup_path(path, protected))
            {
                continue;
            }

            match Self::remove_backup_file(backup_file_guard, path) {
                Ok(()) => {
                    kept_count -= 1;
                    kept_bytes = kept_bytes.saturating_sub(*len);
                }
                Err(err) => log::warn!("删除旧数据库备份失败 {}: {}", path.display(), err),
            }
        }
        Ok(())
    }

    /// 删除一份备份，以及 SQLite 留在它旁边的 `-journal`/`-wal`/`-shm` 文件。
    /// 这些文件只属于同名的 `.db`；调用方持有备份文件操作锁，没有进行中的备份
    /// 或恢复会用到它们。`.db` 本身删除失败时（例如正被其他程序打开），旁路
    /// 文件原样保留。
    fn remove_backup_file(
        _backup_file_guard: &BackupFileOperationGuard,
        path: &Path,
    ) -> std::io::Result<()> {
        fs::remove_file(path)?;
        for suffix in SQLITE_SIDECAR_SUFFIXES {
            let mut sidecar = path.as_os_str().to_owned();
            sidecar.push(suffix);
            let sidecar = PathBuf::from(sidecar);
            match fs::remove_file(&sidecar) {
                Ok(()) => {}
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => {
                    log::warn!("删除数据库备份旁路文件失败 {}: {}", sidecar.display(), err)
                }
            }
        }
        Ok(())
    }

    /// 不创建新备份时的备份目录整理：清掉崩溃遗留的临时文件；用户设置了总大小
    /// 上限时再执行一次保留策略。未设置上限时不按数量清理，保持升级前的行为。
    fn tidy_backup_dir() -> Result<(), AppError> {
        let backup_file_guard = lock_backup_file_operations();
        let backup_dir = get_app_config_dir().join("backups");
        if !backup_dir.exists() {
            return Ok(());
        }
        Self::remove_orphan_backup_temp_files(&backup_file_guard, &backup_dir);
        if crate::settings::effective_backup_max_total_bytes().is_some() {
            Self::cleanup_db_backups(&backup_file_guard, &backup_dir, &[])?;
        }
        Ok(())
    }

    /// 删除崩溃遗留的备份临时文件（`.cc-switch-backup-*.tmp` 及其旁路文件），
    /// 并清理 `backups/.staging/` 内过期的暂存库文件。
    /// 进行中的备份持有备份文件操作锁并持续写入临时文件，所以持锁时只有超过
    /// `ORPHAN_BACKUP_TEMP_MIN_AGE` 未修改的临时文件才会被删除。
    fn remove_orphan_backup_temp_files(_backup_file_guard: &BackupFileOperationGuard, dir: &Path) {
        let cleanup_dir = |scan_dir: &Path, prefix: &str, base_suffix: &str| {
            let Ok(entries) = fs::read_dir(scan_dir) else {
                return;
            };
            for entry in entries.filter_map(|entry| entry.ok()) {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                let is_temp = name.starts_with(prefix)
                    && (name.ends_with(base_suffix)
                        || SQLITE_SIDECAR_SUFFIXES
                            .iter()
                            .any(|suffix| name.ends_with(&format!("{base_suffix}{suffix}"))));
                if !is_temp {
                    continue;
                }
                let stale = entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|modified| modified.elapsed().ok())
                    .is_some_and(|age| age >= ORPHAN_BACKUP_TEMP_MIN_AGE);
                if !stale {
                    continue;
                }
                let path = entry.path();
                match fs::remove_file(&path) {
                    Ok(()) => log::info!("Removed orphaned backup temp file: {}", path.display()),
                    Err(err) => {
                        log::warn!("删除遗留的备份临时文件失败 {}: {}", path.display(), err)
                    }
                }
            }
        };

        cleanup_dir(dir, BACKUP_TEMP_PREFIX, ".tmp");
        if let Some(staging_dir) = dir.parent().map(|p| p.join(".db-staging")) {
            if staging_dir.is_dir() {
                cleanup_dir(&staging_dir, STAGING_TEMP_PREFIX, ".db");
            }
        }
    }

    fn validate_sqlite_integrity(conn: &Connection) -> Result<(), AppError> {
        let mut stmt = conn
            .prepare("PRAGMA quick_check;")
            .map_err(|e| AppError::Database(format!("检查数据库完整性失败: {e}")))?;
        let results = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| AppError::Database(format!("检查数据库完整性失败: {e}")))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Database(format!("检查数据库完整性失败: {e}")))?;

        if results.len() == 1 && results[0].eq_ignore_ascii_case("ok") {
            return Ok(());
        }

        Err(AppError::localized(
            "backup.db.integrity_failed",
            format!("数据库备份完整性检查失败: {}", results.join("; ")),
            format!(
                "Database backup integrity check failed: {}",
                results.join("; ")
            ),
        ))
    }

    /// Validate that the external SQL created a recognizable CC Switch schema.
    ///
    /// These tables all existed in the oldest supported SQL-export schema
    /// (v3.8.x). Checking before migrations keeps header-only/truncated files
    /// from being completed by `create_tables_on_conn`, while allowing a valid
    /// backup whose user-owned configuration tables happen to contain no rows.
    fn validate_imported_schema(conn: &Connection) -> Result<(), AppError> {
        const REQUIRED_TABLES: &[&str] = &[
            "providers",
            "provider_endpoints",
            "mcp_servers",
            "prompts",
            "skills",
            "skill_repos",
            "settings",
        ];

        let mut missing = Vec::new();
        for table in REQUIRED_TABLES {
            if !Self::table_exists(conn, table)? {
                missing.push(*table);
            }
        }
        if !missing.is_empty() {
            let names = missing.join(", ");
            return Err(AppError::localized(
                "backup.sql.invalid_schema",
                format!("导入的 SQL 缺少 LuchiKey 必需表：{names}"),
                format!("The imported SQL is missing required LuchiKey tables: {names}"),
            ));
        }

        // 纵深防御：CC Switch 生产 schema 不含 trigger/view，即便 authorizer 被绕过也不允许落盘
        let disallowed_objects: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type IN ('trigger', 'view')",
                [],
                |row| row.get(0),
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
        if disallowed_objects > 0 {
            return Err(AppError::localized(
                "backup.sql.disallowed_schema_objects",
                "导入的 SQL 包含不允许的触发器或视图对象",
                "The imported SQL contains disallowed trigger or view objects",
            ));
        }
        Ok(())
    }

    /// 导出数据库为 SQL 文本
    fn dump_sql(conn: &Connection, skip_tables: &[&str]) -> Result<String, AppError> {
        Self::dump_sql_with_settings_filter(conn, skip_tables, &[])
    }

    fn dump_sql_with_settings_filter(
        conn: &Connection,
        skip_tables: &[&str],
        skip_settings_keys: &[&str],
    ) -> Result<String, AppError> {
        let mut output = String::new();
        let timestamp = Utc::now().format("%Y-%m-%d %H:%M:%S").to_string();
        let user_version: i64 = conn
            .query_row("PRAGMA user_version;", [], |row| row.get(0))
            .unwrap_or(0);

        output.push_str(&format!(
            "-- CC Switch SQLite 导出\n-- 生成时间: {timestamp}\n-- user_version: {user_version}\n"
        ));
        output.push_str("PRAGMA foreign_keys=OFF;\n");
        output.push_str(&format!("PRAGMA user_version={user_version};\n"));
        output.push_str("BEGIN TRANSACTION;\n");

        // 导出 schema
        let mut stmt = conn
            .prepare(
                "SELECT type, name, tbl_name, sql
                 FROM sqlite_master
                 WHERE sql NOT NULL AND type IN ('table','index','trigger','view')
                 ORDER BY type='table' DESC, name",
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        let mut tables = Vec::new();
        let mut triggers = Vec::new();
        let mut rows = stmt
            .query([])
            .map_err(|e| AppError::Database(e.to_string()))?;
        while let Some(row) = rows.next().map_err(|e| AppError::Database(e.to_string()))? {
            let obj_type: String = row.get(0).map_err(|e| AppError::Database(e.to_string()))?;
            let name: String = row.get(1).map_err(|e| AppError::Database(e.to_string()))?;
            let sql: String = row.get(3).map_err(|e| AppError::Database(e.to_string()))?;

            // 跳过 SQLite 内部对象（如 sqlite_sequence）
            if name.starts_with("sqlite_") {
                continue;
            }

            if obj_type == "trigger" {
                triggers.push(sql);
                continue;
            }

            output.push_str(&sql);
            output.push_str(";\n");
            if obj_type == "table" {
                tables.push(name);
            }
        }

        // 导出数据
        for table in tables {
            if skip_tables.iter().any(|t| *t == table) {
                continue;
            }
            let columns = Self::get_table_columns(conn, &table)?;
            if columns.is_empty() {
                continue;
            }
            let settings_key_idx = if table == "settings" && !skip_settings_keys.is_empty() {
                columns.iter().position(|column| column == "key")
            } else {
                None
            };

            // 每行一条 INSERT 是导入慢的根源：恢复侧要为每条语句单独
            // 解析/准备/收尾，2 万行实测 21 秒（内存库上一样慢，说明是
            // 纯 CPU 而非 I/O）。合并成多行 VALUES 后同样数据 <100ms。
            // SQLite 从 3.7.11（2012）起支持多行 VALUES，且导入侧是通用
            // execute_batch，新旧两种格式都能读——向后兼容无忧。
            let quoted_table = Self::quote_identifier(&table);
            let quoted_columns = columns
                .iter()
                .map(|column| Self::quote_identifier(column))
                .collect::<Vec<_>>()
                .join(", ");
            let insert_prefix = format!("INSERT INTO {quoted_table} ({quoted_columns}) VALUES ");

            let mut stmt = conn
                .prepare(&format!("SELECT {quoted_columns} FROM {quoted_table}"))
                .map_err(|e| AppError::Database(e.to_string()))?;
            let mut rows = stmt
                .query([])
                .map_err(|e| AppError::Database(e.to_string()))?;

            let mut pending_rows = 0usize;
            let mut batch = String::new();
            while let Some(row) = rows.next().map_err(|e| AppError::Database(e.to_string()))? {
                if let Some(key_idx) = settings_key_idx {
                    if let ValueRef::Text(raw_key) = row
                        .get_ref(key_idx)
                        .map_err(|e| AppError::Database(e.to_string()))?
                    {
                        if let Ok(key) = std::str::from_utf8(raw_key) {
                            if skip_settings_keys.contains(&key) {
                                continue;
                            }
                        }
                    }
                }
                let mut values = Vec::with_capacity(columns.len());
                for idx in 0..columns.len() {
                    let value = row
                        .get_ref(idx)
                        .map_err(|e| AppError::Database(e.to_string()))?;
                    values.push(Self::format_sql_value(value)?);
                }

                let row_sql = format!("({})", values.join(", "));
                let separator_bytes = usize::from(pending_rows > 0);
                if pending_rows > 0
                    && batch.len() + separator_bytes + row_sql.len() + 2 > INSERT_BATCH_MAX_BYTES
                {
                    batch.push_str(";\n");
                    output.push_str(&batch);
                    pending_rows = 0;
                }

                if pending_rows == 0 {
                    batch.clear();
                    batch.push_str(&insert_prefix);
                } else {
                    batch.push(',');
                }
                batch.push_str(&row_sql);
                pending_rows += 1;

                if pending_rows >= INSERT_BATCH_MAX_ROWS {
                    batch.push_str(";\n");
                    output.push_str(&batch);
                    pending_rows = 0;
                }
            }
            if pending_rows > 0 {
                batch.push_str(";\n");
                output.push_str(&batch);
            }
        }

        Self::dump_sqlite_sequences(conn, skip_tables, &mut output)?;

        // Triggers must be created after loading table data so they cannot
        // change dump rows or abandon the remainder of a multi-row INSERT.
        for sql in triggers {
            output.push_str(&sql);
            output.push_str(";\n");
        }

        output.push_str("COMMIT;\nPRAGMA foreign_keys=ON;\n");
        Ok(output)
    }

    fn dump_sqlite_sequences(
        conn: &Connection,
        skip_tables: &[&str],
        output: &mut String,
    ) -> Result<(), AppError> {
        if !Self::table_exists(conn, "sqlite_sequence")? {
            return Ok(());
        }

        let mut stmt = conn
            .prepare("SELECT name, seq FROM sqlite_sequence ORDER BY name")
            .map_err(|e| AppError::Database(format!("读取 AUTOINCREMENT 序列失败: {e}")))?;
        let mut rows = stmt
            .query([])
            .map_err(|e| AppError::Database(format!("查询 AUTOINCREMENT 序列失败: {e}")))?;
        let mut values = Vec::new();
        while let Some(row) = rows.next().map_err(|e| AppError::Database(e.to_string()))? {
            let table: String = row
                .get(0)
                .map_err(|e| AppError::Database(format!("解析 AUTOINCREMENT 表名失败: {e}")))?;
            if skip_tables.iter().any(|skipped| *skipped == table) {
                continue;
            }
            let sequence = row
                .get_ref(1)
                .map_err(|e| AppError::Database(format!("解析表 {table} 序列失败: {e}")))?;
            values.push(format!(
                "({}, {})",
                Self::format_sql_value(ValueRef::Text(table.as_bytes()))?,
                Self::format_sql_value(sequence)?
            ));
        }

        // Data INSERTs update sqlite_sequence to MAX(rowid), which loses a
        // deleted high-water mark. Replace those derived values with the exact
        // source metadata after all user-table rows have been loaded.
        output.push_str("DELETE FROM sqlite_sequence;\n");
        if !values.is_empty() {
            output.push_str("INSERT INTO sqlite_sequence (name, seq) VALUES ");
            output.push_str(&values.join(","));
            output.push_str(";\n");
        }
        Ok(())
    }

    fn quote_identifier(identifier: &str) -> String {
        format!("\"{}\"", identifier.replace('"', "\"\""))
    }

    /// 获取表的列名列表
    fn get_table_columns(conn: &Connection, table: &str) -> Result<Vec<String>, AppError> {
        let quoted_table = Self::quote_identifier(table);
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info({quoted_table})"))
            .map_err(|e| AppError::Database(e.to_string()))?;
        let iter = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| AppError::Database(e.to_string()))?;

        let mut columns = Vec::new();
        for col in iter {
            columns.push(col.map_err(|e| AppError::Database(e.to_string()))?);
        }
        Ok(columns)
    }

    /// 格式化 SQL 值
    fn format_sql_value(value: ValueRef<'_>) -> Result<String, AppError> {
        match value {
            ValueRef::Null => Ok("NULL".to_string()),
            ValueRef::Integer(i) => Ok(i.to_string()),
            ValueRef::Real(f) => Ok(Self::format_sql_real(f)),
            ValueRef::Text(t) => match std::str::from_utf8(t) {
                // SQLite's SQL parser treats NUL as the end of the statement.
                // Keep readable literals for normal UTF-8, and use a hex cast
                // whenever a TEXT value cannot safely appear in SQL source.
                Ok(text) if !text.contains('\0') => {
                    let escaped = text.replace('\'', "''");
                    Ok(format!("'{escaped}'"))
                }
                _ => Ok(format!("CAST({} AS TEXT)", Self::format_sql_blob(t))),
            },
            ValueRef::Blob(bytes) => Ok(Self::format_sql_blob(bytes)),
        }
    }

    fn format_sql_real(value: f64) -> String {
        if value.is_nan() {
            // SQLite normalizes bound NaN values to NULL as well.
            return "NULL".to_string();
        }
        if value.is_infinite() {
            return if value.is_sign_negative() {
                "-9.0e999".to_string()
            } else {
                "9.0e999".to_string()
            };
        }
        if value == 0.0 && value.is_sign_negative() {
            return "-0.0".to_string();
        }

        let mut literal = value.to_string();
        if !literal.contains(['.', 'e', 'E']) {
            // Without a decimal point/exponent SQLite stores integer-valued
            // REALs as INTEGER in columns without REAL affinity (e.g. STRICT ANY).
            literal.push_str(".0");
        }
        literal
    }

    fn format_sql_blob(bytes: &[u8]) -> String {
        let mut s = String::from("X'");
        for b in bytes {
            use std::fmt::Write;
            let _ = write!(&mut s, "{b:02X}");
        }
        s.push('\'');
        s
    }

    /// List all database backup files, sorted by creation time (newest first)
    pub fn list_backups() -> Result<Vec<BackupEntry>, AppError> {
        let _backup_file_guard = lock_backup_file_operations();
        let backup_dir = get_app_config_dir().join("backups");
        if !backup_dir.exists() {
            return Ok(vec![]);
        }

        let mut entries: Vec<BackupEntry> = fs::read_dir(&backup_dir)
            .map_err(|e| AppError::io(&backup_dir, e))?
            .filter_map(|e| e.ok())
            .filter(|e| e.path().extension().map(|ext| ext == "db").unwrap_or(false))
            .filter_map(|e| {
                let metadata = e.metadata().ok()?;
                let filename = e.file_name().to_string_lossy().to_string();
                let size_bytes = metadata.len();
                let created_at = metadata
                    .modified()
                    .ok()
                    .map(|t| {
                        let dt: chrono::DateTime<Utc> = t.into();
                        dt.to_rfc3339()
                    })
                    .unwrap_or_default();
                Some(BackupEntry {
                    filename,
                    size_bytes,
                    created_at,
                })
            })
            .collect();

        // Sort by created_at descending (newest first)
        entries.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(entries)
    }

    /// Restore database from a backup file. Returns the safety backup ID.
    pub fn restore_from_backup(&self, filename: &str) -> Result<String, AppError> {
        self.restore_from_backup_with_hook(filename, |_| Ok(()))
    }

    /// Validate that a backup filename is a single normal `.db` filename with no path
    /// separators, traversal segments, NULs, or (on Windows) drive prefixes / NTFS stream colons.
    fn validate_backup_filename(filename: &str) -> Result<(), AppError> {
        validate_backup_filename(filename)
    }

    fn restore_from_backup_with_hook<F>(
        &self,
        filename: &str,
        before_replace: F,
    ) -> Result<String, AppError>
    where
        F: FnOnce(Option<&Path>) -> Result<(), AppError>,
    {
        // Security: validate filename to prevent path traversal and drive-relative paths
        Self::validate_backup_filename(filename)?;

        let backup_file_guard = lock_backup_file_operations();
        let backup_dir = get_app_config_dir().join("backups");
        let backup_path = backup_dir.join(filename);

        if !backup_path.exists() {
            return Err(AppError::InvalidInput(format!(
                "Backup file not found: {filename}"
            )));
        }

        // Open read-only before creating the safety backup. `Connection::open`
        // would recreate a source removed by retention cleanup as an empty DB.
        let source_conn = Connection::open_with_flags(
            &backup_path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| AppError::Database(e.to_string()))?;

        // Stage and fully validate the selected file before touching the live
        // connection. A corrupt/future-schema backup or failed migration must
        // leave the current database unchanged.
        let temp_file = StagingTempDb::new("创建数据库恢复暂存文件失败")?;
        let mut staging_conn =
            Connection::open(temp_file.path()).map_err(|e| AppError::Database(e.to_string()))?;
        {
            let backup = Backup::new(&source_conn, &mut staging_conn)
                .map_err(|e| AppError::Database(e.to_string()))?;
            Self::complete_backup(&backup, "读取数据库备份")?;
        }
        drop(source_conn);

        Self::validate_sqlite_integrity(&staging_conn)?;
        Self::validate_imported_schema(&staging_conn)?;
        Self::ensure_incremental_auto_vacuum_on_conn(&staging_conn)?;
        Self::finalize_staged_schema_and_sanitize(&staging_conn)?;
        Self::validate_sqlite_integrity(&staging_conn)?;

        // 先持 `self.conn` 完成快照并释放数据库锁，再执行 `PRAGMA quick_check`、原子发布与清理；
        // `backup_file_guard` 仍跨整个恢复流程持有，保证恢复源与安全备份不被并发删除。
        let safety_backup = self.backup_database_file_locked_with_protected(
            &backup_file_guard,
            &[backup_path.as_path()],
        )?;
        before_replace(safety_backup.as_deref())?;
        {
            let mut main_conn = lock_conn!(self.conn);
            self.replace_from_staging(&staging_conn, &mut main_conn, "恢复主数据库")?;
            *lock_conn!(self.log_count_cache) = None;
        }
        drop(staging_conn);
        drop(temp_file);
        let safety_id = safety_backup
            .and_then(|p| p.file_stem().map(|s| s.to_string_lossy().to_string()))
            .unwrap_or_default();

        log::info!("Database restored from backup: {filename}, safety backup: {safety_id}");
        Ok(safety_id)
    }

    /// 初始化报的错是不是「库文件本身损坏」。比对的是 SQLite 的固定英文错误文本：
    /// `AppError::Database` 只留下了文本，没有错误码。
    pub(crate) fn is_damaged_file_error(error: &str) -> bool {
        [
            "database disk image is malformed",
            "malformed database schema",
            "file is not a database",
        ]
        .iter()
        .any(|text| error.contains(text))
    }

    /// 最新的一份能用的备份：文件完整、有必需的表、版本不高于本应用。
    pub(crate) fn latest_usable_backup() -> Option<BackupEntry> {
        let backups = Self::list_backups()
            .map_err(|e| log::warn!("读取数据库备份列表失败: {e}"))
            .ok()?;
        let _backup_file_guard = lock_backup_file_operations();
        let backup_dir = get_app_config_dir().join("backups");
        backups.into_iter().find(|entry| {
            Self::validate_backup_filename(&entry.filename)
                .and_then(|()| Self::open_usable_backup(&backup_dir.join(&entry.filename)))
                .map_err(|e| log::warn!("跳过不能用的数据库备份 {}: {e}", entry.filename))
                .is_ok()
        })
    }

    fn open_usable_backup(path: &Path) -> Result<Connection, AppError> {
        let conn = Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| AppError::Database(e.to_string()))?;
        Self::validate_sqlite_integrity(&conn)?;
        Self::validate_imported_schema(&conn)?;
        let version = Self::get_user_version(&conn)?;
        if version > super::SCHEMA_VERSION {
            return Err(AppError::Database(format!("数据库版本过新（{version}）")));
        }
        Ok(conn)
    }

    /// 启动时主库损坏、打不开，用一份备份换掉它。[`Self::restore_from_backup`] 要先有
    /// 打开的主库，这时用不了。损坏的库连同 `-wal` 等旁路文件换个名字留在原目录，返回
    /// 它的新路径；中途失败则恢复原样。调用时不能有打开着主库的连接。
    pub(crate) fn replace_damaged_db_with_backup(filename: &str) -> Result<PathBuf, AppError> {
        Self::validate_backup_filename(filename)?;
        let _backup_file_guard = lock_backup_file_operations();
        let config_dir = get_app_config_dir();
        let db_path = config_dir.join("cc-switch.db");

        let source_conn = Self::open_usable_backup(&config_dir.join("backups").join(filename))?;
        let staged = Builder::new()
            .prefix(".cc-switch-restore-")
            .suffix(".tmp")
            .tempfile_in(&config_dir)
            .map_err(|e| AppError::io(&config_dir, e))?
            .into_temp_path();
        let mut staged_conn =
            Connection::open(&staged).map_err(|e| AppError::Database(e.to_string()))?;
        {
            let backup = Backup::new(&source_conn, &mut staged_conn)
                .map_err(|e| AppError::Database(e.to_string()))?;
            Self::complete_backup(&backup, "读取数据库备份")?;
        }
        Self::validate_sqlite_integrity(&staged_conn)?;
        staged_conn
            .close()
            .map_err(|(_, e)| AppError::Database(format!("关闭数据库恢复暂存文件失败: {e}")))?;

        let base_id = format!("cc-switch.damaged-{}", Local::now().format("%Y%m%d_%H%M%S"));
        let damaged_path = Self::next_available_backup_path(&config_dir, &base_id, &mut 0);
        // 主库留到最后一步才被原子替换，中途退出也不会缺主库、被下次启动当成新安装。
        fs::hard_link(&db_path, &damaged_path)
            .or_else(|_| fs::copy(&db_path, &damaged_path).map(|_| ()))
            .map_err(|e| {
                let _ = fs::remove_file(&damaged_path);
                AppError::io(&damaged_path, e)
            })?;
        let with_suffix = |path: &Path, suffix: &str| {
            let mut name = path.as_os_str().to_owned();
            name.push(suffix);
            PathBuf::from(name)
        };
        // 旧的 -wal 必须先移走，留下来会被 SQLite 当成新库的日志。
        let mut moved = Vec::new();
        let replace = || -> Result<(), AppError> {
            for suffix in SQLITE_SIDECAR_SUFFIXES {
                let from = with_suffix(&db_path, suffix);
                let to = with_suffix(&damaged_path, suffix);
                match fs::rename(&from, &to) {
                    Ok(()) => moved.push((from, to)),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(AppError::io(&from, e)),
                }
            }
            staged
                .persist(&db_path)
                .map_err(|e| AppError::io(&db_path, e.error))
        };
        if let Err(e) = replace() {
            for (from, to) in &moved {
                if let Err(undo) = fs::rename(to, from) {
                    log::error!("把 {} 改回原名失败: {undo}", to.display());
                }
            }
            let _ = fs::remove_file(&damaged_path);
            return Err(e);
        }
        log::info!(
            "已用备份 {filename} 换掉损坏的数据库，原文件保留为 {}",
            damaged_path.display()
        );
        Ok(damaged_path)
    }

    /// Rename a backup file. Returns the new filename.
    pub fn rename_backup(old_filename: &str, new_name: &str) -> Result<String, AppError> {
        // Validate old filename (path traversal, drive prefix, + .db suffix)
        Self::validate_backup_filename(old_filename)?;

        // Clean new name
        let trimmed = new_name.trim();
        if trimmed.is_empty() {
            return Err(AppError::InvalidInput(
                "New name cannot be empty".to_string(),
            ));
        }

        // Length limit (without .db suffix)
        let name_part = trimmed.strip_suffix(".db").unwrap_or(trimmed);
        if name_part.is_empty() {
            return Err(AppError::InvalidInput(
                "New name cannot be empty".to_string(),
            ));
        }
        if name_part.len() > 100 {
            return Err(AppError::InvalidInput(
                "Name too long (max 100 characters)".to_string(),
            ));
        }

        // Prevent path traversal and OS-illegal characters (e.g. ':' ADS on Windows) in new name
        validate_backup_stem(name_part, "Invalid characters in new name", true)?;

        let new_filename = format!("{name_part}.db");
        Self::validate_backup_filename(&new_filename)?;

        let _backup_file_guard = lock_backup_file_operations();
        let backup_dir = get_app_config_dir().join("backups");
        let old_path = backup_dir.join(old_filename);
        let new_path = backup_dir.join(&new_filename);

        if !old_path.exists() {
            return Err(AppError::InvalidInput(format!(
                "Backup file not found: {old_filename}"
            )));
        }

        if new_path.exists() {
            return Err(AppError::InvalidInput(format!(
                "A backup named '{new_filename}' already exists"
            )));
        }

        fs::rename(&old_path, &new_path).map_err(|e| AppError::io(&old_path, e))?;
        log::info!("Renamed backup: {old_filename} -> {new_filename}");
        Ok(new_filename)
    }

    /// Delete a backup file permanently.
    pub fn delete_backup(filename: &str) -> Result<(), AppError> {
        // Validate filename (path traversal, drive prefix, + .db suffix)
        Self::validate_backup_filename(filename)?;

        let backup_file_guard = lock_backup_file_operations();
        let backup_path = get_app_config_dir().join("backups").join(filename);
        if !backup_path.exists() {
            return Err(AppError::InvalidInput(format!(
                "Backup file not found: {filename}"
            )));
        }

        Self::remove_backup_file(&backup_file_guard, &backup_path)
            .map_err(|e| AppError::io(&backup_path, e))?;
        log::info!("Deleted backup: {filename}");
        Ok(())
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod reliability_tests {
    use super::*;
    use crate::app_config::AppType;
    use serial_test::serial;

    struct IsolatedHome {
        _dir: tempfile::TempDir,
        prev: Option<std::ffi::OsString>,
    }

    impl IsolatedHome {
        fn new() -> Self {
            let dir = tempfile::tempdir().expect("tempdir");
            let prev = std::env::var_os("CC_SWITCH_TEST_HOME");
            std::env::set_var("CC_SWITCH_TEST_HOME", dir.path());
            Self { _dir: dir, prev }
        }
    }

    impl Drop for IsolatedHome {
        fn drop(&mut self) {
            match &self.prev {
                Some(v) => std::env::set_var("CC_SWITCH_TEST_HOME", v),
                None => std::env::remove_var("CC_SWITCH_TEST_HOME"),
            }
        }
    }

    #[test]
    fn complete_backup_retries_on_busy_destination_and_times_out_when_stuck() {
        let dir = tempfile::tempdir().expect("tempdir");
        let src_path = dir.path().join("src.db");
        let dst_path = dir.path().join("dst.db");

        let src = Connection::open(&src_path).expect("open src");
        src.execute_batch(
            "CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT);
             INSERT INTO items (id, val) VALUES (1, 'hello');",
        )
        .expect("seed src");

        // Initialize dst schema so both connections see a valid database file.
        let blocker = Connection::open(&dst_path).expect("open blocker");
        blocker
            .execute_batch("CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT);")
            .expect("init dst");
        blocker
            .execute_batch("BEGIN IMMEDIATE;")
            .expect("hold write lock on dst");

        let mut dst = Connection::open(&dst_path).expect("open dst");
        dst.busy_timeout(Duration::ZERO).expect("zero busy timeout");

        // 1. Stuck lock exceeds short timeout and returns a Busy error.
        {
            let backup = Backup::new(&src, &mut dst).expect("init backup");
            let err = Database::complete_backup_with_timeout(
                &backup,
                "busy-timeout-test",
                Duration::from_millis(60),
            )
            .expect_err("stuck lock must time out");
            assert!(
                err.to_string().contains("Busy"),
                "expected Busy timeout error, got: {err}"
            );
        }

        // 2. Transient lock released after 60ms succeeds via retry loop.
        let releaser = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(60));
            let _ = blocker.execute_batch("COMMIT;");
            drop(blocker);
        });
        {
            let backup = Backup::new(&src, &mut dst).expect("init retry backup");
            Database::complete_backup_with_timeout(
                &backup,
                "busy-retry-test",
                Duration::from_secs(3),
            )
            .expect("backup must succeed once transient lock releases");
        }
        releaser.join().expect("join releaser");

        let val: String = dst
            .query_row("SELECT val FROM items WHERE id = 1", [], |r| r.get(0))
            .expect("query restored row");
        assert_eq!(val, "hello");
    }

    #[test]
    #[serial]
    fn replace_from_staging_invalidates_failover_reader_and_advances_route_revisions(
    ) -> Result<(), AppError> {
        let _home = IsolatedHome::new();
        let db = Database::init()?;

        {
            let conn = lock_conn!(db.conn);
            conn.execute("DELETE FROM providers", [])?;
            conn.execute(
                "INSERT INTO providers (id, app_type, name, settings_config, meta, in_failover_queue)
                 VALUES ('p1', 'claude', 'Provider 1', '{}', '{}', 1)",
                [],
            )?;
        }
        let sql_p1 = db.export_sql_string()?;
        let initial_queue = db.get_failover_providers(&AppType::Claude)?;
        assert_eq!(initial_queue.len(), 1);
        assert_eq!(initial_queue[0].id, "p1");

        // Switch live DB to p2 and warm the separate FailoverReader cache.
        {
            let conn = lock_conn!(db.conn);
            conn.execute("DELETE FROM providers", [])?;
            conn.execute(
                "INSERT INTO providers (id, app_type, name, settings_config, meta, in_failover_queue)
                 VALUES ('p2', 'claude', 'Provider 2', '{}', '{}', 1)",
                [],
            )?;
        }
        let before_import = db.get_failover_providers(&AppType::Claude)?;
        assert_eq!(before_import.len(), 1);
        assert_eq!(before_import[0].id, "p2");

        let claude_rev_before = db.route_revision(&AppType::Claude);
        let codex_rev_before = db.route_revision(&AppType::Codex);

        db.import_sql_string(&sql_p1)?;

        assert!(
            db.route_revision(&AppType::Claude) > claude_rev_before,
            "Claude route_revision must advance after live DB replacement"
        );
        assert!(
            db.route_revision(&AppType::Codex) > codex_rev_before,
            "All route_revisions must advance after live DB replacement"
        );

        let after_import = db.get_failover_providers(&AppType::Claude)?;
        assert_eq!(after_import.len(), 1);
        assert_eq!(
            after_import[0].id, "p1",
            "FailoverReader cache must be cleared after live DB replacement"
        );
        Ok(())
    }

    #[test]
    #[serial]
    fn import_and_restore_staging_parity_strips_invalid_icons_and_seeds_pricing(
    ) -> Result<(), AppError> {
        let _home = IsolatedHome::new();
        let db = Database::init()?;

        // 1. Restore from binary backup containing an invalid custom icon must strip it.
        {
            let conn = lock_conn!(db.conn);
            conn.execute("DELETE FROM providers", [])?;
            conn.execute(
                "INSERT INTO providers (id, app_type, name, settings_config, meta, icon)
                 VALUES ('bad-icon', 'claude', 'Bad Icon', '{}', '{}', 'data:image/svg+xml;base64,PHN2Zz4=')",
                [],
            )?;
        }
        let backup_path = db
            .backup_database_file()?
            .expect("file-backed db creates backup");
        let backup_filename = backup_path
            .file_name()
            .expect("backup filename")
            .to_string_lossy()
            .into_owned();
        db.restore_from_backup(&backup_filename)?;
        let restored_icon: Option<String> = {
            let conn = lock_conn!(db.conn);
            conn.query_row(
                "SELECT icon FROM providers WHERE id = 'bad-icon'",
                [],
                |row| row.get(0),
            )?
        };
        assert_eq!(
            restored_icon, None,
            "restore_from_backup must strip invalid custom icons"
        );

        // 2. Import SQL with empty model_pricing must re-seed default model pricing.
        {
            let conn = lock_conn!(db.conn);
            conn.execute("DELETE FROM model_pricing", [])?;
        }
        let empty_pricing_sql = db.export_sql_string()?;
        db.import_sql_string(&empty_pricing_sql)?;
        let pricing_count: i64 = {
            let conn = lock_conn!(db.conn);
            conn.query_row("SELECT COUNT(*) FROM model_pricing", [], |row| row.get(0))?
        };
        assert!(
            pricing_count > 0,
            "import_sql_string must ensure default model pricing is seeded"
        );
        Ok(())
    }

    #[test]
    #[serial]
    fn replace_from_staging_restores_wal_under_failover_reader_lock_with_mismatched_page_size(
    ) -> Result<(), AppError> {
        let _home = IsolatedHome::new();
        let db = Database::init()?;

        // Warm the file-backed failover reader before replacing.
        {
            let conn = lock_conn!(db.conn);
            conn.execute("DELETE FROM providers", [])?;
            conn.execute(
                "INSERT INTO providers (id, app_type, name, settings_config, meta, in_failover_queue)
                 VALUES ('p-wal-init', 'claude', 'Initial', '{}', '{}', 1)",
                [],
            )?;
        }
        assert_eq!(db.get_failover_providers(&AppType::Claude)?.len(), 1);

        // Build a staging DB with a different page_size (8192 vs default 4096) so replace_from_staging
        // takes the `PRAGMA journal_mode = DELETE; PRAGMA page_size = ...; VACUUM;` branch.
        let staging_dir = tempfile::tempdir().expect("staging tempdir");
        let staging_path = staging_dir.path().join("staging.db");
        let staging = Connection::open(&staging_path)?;
        staging.execute_batch("PRAGMA page_size = 8192;")?;
        Database::create_tables_on_conn(&staging)?;
        Database::apply_schema_migrations_on_conn(&staging)?;
        staging.execute(
            "INSERT INTO providers (id, app_type, name, settings_config, meta, in_failover_queue)
             VALUES ('p-wal-after', 'claude', 'After', '{}', '{}', 1)",
            [],
        )?;

        let live_page_size: i64 = {
            let conn = lock_conn!(db.conn);
            conn.query_row("PRAGMA page_size", [], |row| row.get(0))?
        };
        let staging_page_size: i64 = staging.query_row("PRAGMA page_size", [], |row| row.get(0))?;
        assert_ne!(
            live_page_size, staging_page_size,
            "test requires mismatched page sizes to exercise DELETE->WAL re-enable path"
        );

        // Concurrently read from failover_reader while replace_from_staging runs; holding
        // failover_reader across configure_connection prevents SQLITE_BUSY during WAL switch.
        let db_arc = std::sync::Arc::new(db);
        let reader_db = std::sync::Arc::clone(&db_arc);
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop_reader = std::sync::Arc::clone(&stop);
        let reader_thread = std::thread::spawn(move || -> Result<usize, AppError> {
            let mut reads = 0usize;
            while !stop_reader.load(std::sync::atomic::Ordering::Acquire) {
                let _ = reader_db.get_failover_providers(&AppType::Claude)?;
                reads += 1;
            }
            Ok(reads)
        });

        {
            let mut dest = lock_conn!(db_arc.conn);
            db_arc.replace_from_staging(&staging, &mut dest, "test page-size WAL replacement")?;
            let journal_mode: String =
                dest.query_row("PRAGMA journal_mode", [], |row| row.get(0))?;
            assert_eq!(
                journal_mode.to_ascii_lowercase(),
                "wal",
                "destination must be back in WAL mode before releasing locks"
            );
        }

        stop.store(true, std::sync::atomic::Ordering::Release);
        let _reads = reader_thread
            .join()
            .expect("reader thread must not panic")?;

        let after = db_arc.get_failover_providers(&AppType::Claude)?;
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].id, "p-wal-after");
        Ok(())
    }

    #[test]
    #[serial]
    fn replace_from_staging_locks_read_conn_keeps_wal_and_bumps_usage_revision(
    ) -> Result<(), AppError> {
        let _home = IsolatedHome::new();
        let db = Database::init()?;
        assert!(
            !std::ptr::eq(db.read_conn(), db.conn.as_ref()),
            "file-backed WAL DB must use dedicated read_conn"
        );

        {
            let conn = lock_conn!(db.conn);
            conn.execute("DELETE FROM providers", [])?;
            conn.execute(
                "INSERT INTO providers (id, app_type, name, settings_config, meta, in_failover_queue)
                 VALUES ('p-ro-init', 'claude', 'Initial', '{}', '{}', 1)",
                [],
            )?;
        }

        // Build a staging DB with mismatched page_size (8192 vs default 4096) to exercise
        // the DELETE -> page_size -> VACUUM -> WAL re-enable path.
        let staging_dir = tempfile::tempdir().expect("staging tempdir");
        let staging_path = staging_dir.path().join("staging_ro.db");
        let staging = Connection::open(&staging_path)?;
        staging.execute_batch("PRAGMA page_size = 8192;")?;
        Database::create_tables_on_conn(&staging)?;
        Database::apply_schema_migrations_on_conn(&staging)?;
        staging.execute(
            "INSERT INTO providers (id, app_type, name, settings_config, meta, in_failover_queue)
             VALUES ('p-ro-after', 'claude', 'After', '{}', '{}', 1)",
            [],
        )?;

        let live_page_size: i64 = {
            let conn = lock_conn!(db.conn);
            conn.query_row("PRAGMA page_size", [], |row| row.get(0))?
        };
        let staging_page_size: i64 = staging.query_row("PRAGMA page_size", [], |row| row.get(0))?;
        assert_ne!(
            live_page_size, staging_page_size,
            "test requires mismatched page sizes to exercise DELETE->WAL re-enable path"
        );

        let usage_rev_before = crate::services::usage_stats::usage_revision();
        let db_arc = std::sync::Arc::new(db);
        let reader_db = std::sync::Arc::clone(&db_arc);
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop_reader = std::sync::Arc::clone(&stop);
        let (ready_tx, ready_rx) = std::sync::mpsc::channel();
        let reader_thread = std::thread::spawn(move || -> Result<usize, AppError> {
            let mut reads = 0usize;
            while !stop_reader.load(std::sync::atomic::Ordering::Acquire) {
                let ro = crate::database::lock_recovering(reader_db.read_conn())?;
                let _count: i64 =
                    ro.query_row("SELECT COUNT(*) FROM providers", [], |row| row.get(0))?;
                drop(ro);
                reads += 1;
                if reads == 1 {
                    let _ = ready_tx.send(());
                }
            }
            Ok(reads)
        });

        ready_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("reader thread must complete at least one read_conn query");

        {
            let mut dest = lock_conn!(db_arc.conn);
            db_arc.replace_from_staging(&staging, &mut dest, "test read_conn WAL replacement")?;
            let journal_mode: String =
                dest.query_row("PRAGMA journal_mode", [], |row| row.get(0))?;
            assert_eq!(
                journal_mode.to_ascii_lowercase(),
                "wal",
                "destination must remain in WAL mode after replace_from_staging"
            );
        }

        stop.store(true, std::sync::atomic::Ordering::Release);
        let reads = reader_thread
            .join()
            .expect("reader thread must not panic")?;
        assert!(reads > 0);

        let usage_rev_after = crate::services::usage_stats::usage_revision();
        assert!(
            usage_rev_after > usage_rev_before,
            "usage_revision must advance after replace_from_staging (before={usage_rev_before}, after={usage_rev_after})"
        );

        let after_id: String = {
            let ro = crate::database::lock_recovering(db_arc.read_conn())?;
            ro.query_row("SELECT id FROM providers LIMIT 1", [], |row| row.get(0))?
        };
        assert_eq!(after_id, "p-ro-after");
        Ok(())
    }
}
