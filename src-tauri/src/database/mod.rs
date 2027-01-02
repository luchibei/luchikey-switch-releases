//! 数据库模块 - SQLite 数据持久化
//!
//! 此模块提供应用的核心数据存储功能，包括：
//! - 供应商配置管理
//! - MCP 服务器配置
//! - 提示词管理
//! - Skills 管理
//! - 通用设置存储
//!
//! ## 架构设计
//!
//! ```text
//! database/
//! ├── mod.rs        - Database 结构体 + 初始化
//! ├── schema.rs     - 表结构定义 + Schema 迁移
//! ├── backup.rs     - SQL 导入导出 + 快照备份入口（子模块位于 backup/）
//! ├── migration.rs  - JSON → SQLite 数据迁移
//! ├── read_cache.rs - 只读查询缓存
//! ├── tests.rs      - 数据库单元测试
//! └── dao/          - 数据访问对象
//!     ├── custom_icons.rs
//!     ├── failover.rs
//!     ├── mcp.rs
//!     ├── profiles.rs
//!     ├── prompts.rs
//!     ├── providers.rs
//!     ├── providers_seed.rs
//!     ├── proxy.rs
//!     ├── settings.rs
//!     ├── skills.rs
//!     ├── stream_check.rs
//!     ├── universal_providers.rs
//!     └── usage_rollup.rs
//! ```

pub(crate) mod backup;
mod dao;
mod migration;
mod read_cache;
mod schema;

#[cfg(test)]
mod tests;

#[cfg(test)]
pub(crate) use dao::providers_seed::is_official_account_card_id;

// DAO 类型导出供外部使用
pub use dao::custom_icons::{CustomIconEntry, CUSTOM_ICONS_KEY};
pub(crate) use dao::providers_seed::{
    is_official_seed_id, official_seed_for_app, CLAUDE_DESKTOP_OFFICIAL_PROVIDER_ID,
    CODEX_OFFICIAL_PROVIDER_ID, GROKBUILD_OFFICIAL_PROVIDER_ID, OFFICIAL_ACCOUNT_CARD_INFIX,
};
pub(crate) use dao::proxy::{PRICING_SOURCE_REQUEST, PRICING_SOURCE_RESPONSE};
pub use dao::FailoverQueueItem;
pub use dao::Profile;
pub use dao::UnreadableEntry;

use crate::app_config::AppType;
use crate::config::get_app_config_dir;
use crate::error::AppError;
use rusqlite::{hooks::Action, Connection, OpenFlags};
use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

// DAO 方法通过 impl Database 提供，无需额外导出

/// 当前 Schema 版本号
/// 每次修改表结构时递增，并在 schema.rs 中添加相应的迁移逻辑
pub(crate) const SCHEMA_VERSION: i32 = 33;

// 默认 4 KiB 页大小下，每批最多回收 2 MiB。
const VACUUM_BATCH_PAGES: u32 = 512;

/// 迁移前自动备份失败的诊断记录，供日志排查与健康自检使用。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreMigrationBackupFailure {
    pub from_version: i32,
    pub to_version: i32,
    pub error: String,
}

fn pre_migration_backup_failures() -> &'static Mutex<Vec<PreMigrationBackupFailure>> {
    static FAILURES: OnceLock<Mutex<Vec<PreMigrationBackupFailure>>> = OnceLock::new();
    FAILURES.get_or_init(|| Mutex::new(Vec::new()))
}

/// 读取最近记录的迁移前数据库备份失败诊断快照（不清空）。
#[allow(dead_code)]
pub fn pre_migration_backup_failures_snapshot() -> Vec<PreMigrationBackupFailure> {
    pre_migration_backup_failures()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

#[cfg(unix)]
pub(crate) fn restrict_file_permissions_0600(path: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    match std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => {
            log::warn!("Failed to restrict permissions on {}: {e}", path.display());
        }
    }
}

#[cfg(unix)]
fn restrict_db_sidecars_and_backups_0600(db_path: &std::path::Path) {
    restrict_file_permissions_0600(db_path);
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut sidecar = db_path.as_os_str().to_owned();
        sidecar.push(suffix);
        restrict_file_permissions_0600(std::path::Path::new(&sidecar));
    }
    if let Some(backup_dir) = db_path.parent().map(|p| p.join("backups")) {
        if let Ok(entries) = std::fs::read_dir(&backup_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|ext| ext.to_str()) == Some("db") {
                    restrict_file_permissions_0600(&path);
                }
            }
        }
    }
}

/// 数据库初始化结果：在单次打开连接内区分「可用」与「磁盘数据库版本过新」。
pub enum DatabaseInitOutcome {
    Ready(Database),
    VersionTooNew { version: i32, supported: i32 },
}

/// 安全地序列化 JSON，避免 unwrap panic
pub(crate) fn to_json_string<T: Serialize>(value: &T) -> Result<String, AppError> {
    serde_json::to_string(value)
        .map_err(|e| AppError::Config(format!("JSON serialization failed: {e}")))
}

/// 获取数据库的锁，锁中毒时清理后继续使用，见 [`lock_recovering`]。
macro_rules! lock_conn {
    ($mutex:expr) => {
        $crate::database::lock_recovering(&$mutex)?
    };
}

// 导出宏供子模块使用
pub(crate) use lock_conn;

/// 持锁的任务 panic 后 `Mutex` 会中毒，之后每次 `lock()` 都失败。整个应用共用一条
/// 数据库连接，中毒后托盘、供应商切换、退出时写回直连全都失败，只能重启进程。
/// 这里取回锁内的值，清理成功后清除中毒标记照常返回；清理失败则保持中毒并报错。
pub(crate) fn lock_recovering<T: RecoverPoisoned>(
    mutex: &Mutex<T>,
) -> Result<MutexGuard<'_, T>, AppError> {
    mutex.lock().or_else(|poisoned| {
        let mut guard = poisoned.into_inner();
        guard.recover_poisoned()?;
        mutex.clear_poison();
        log::warn!("数据库锁因持锁任务 panic 而中毒，已清理后继续使用");
        Ok(guard)
    })
}

/// 锁中毒后、继续使用锁内的值之前要做的清理。
pub(crate) trait RecoverPoisoned {
    fn recover_poisoned(&mut self) -> Result<(), AppError>;
}

impl RecoverPoisoned for Connection {
    /// rusqlite 的 `Transaction` 在 panic 展开时会自己回滚；这里兜底手写 `BEGIN` 等还停在
    /// 事务里的情况，否则之后的写入都会落进一个永远不会提交的事务。
    fn recover_poisoned(&mut self) -> Result<(), AppError> {
        if !self.is_autocommit() {
            if let Err(e) = self.execute_batch("ROLLBACK") {
                log::error!("数据库锁中毒后回滚未完成的事务失败: {e}");
            }
        }
        if self.is_autocommit() {
            Ok(())
        } else {
            Err(AppError::Database(
                "Mutex lock failed: connection is still in a transaction after poisoning".into(),
            ))
        }
    }
}

impl RecoverPoisoned for Option<crate::services::usage_stats::LogCountCache> {
    /// 只是加速用的缓存，清空后下次查询重新统计。
    fn recover_poisoned(&mut self) -> Result<(), AppError> {
        *self = None;
        Ok(())
    }
}

/// 数据库连接封装
///
/// 使用 Mutex 包装 Connection 以支持在多线程环境（如 Tauri State）中共享。
/// rusqlite::Connection 本身不是 Sync 的，因此需要这层包装。
#[derive(Clone)]
pub struct Database {
    pub(crate) conn: Arc<Mutex<Connection>>,
    pub(crate) read_conn: Option<Arc<Mutex<Connection>>>,
    pub(crate) read_cache: Arc<read_cache::ProxyReadCache>,
    // 不看启用：只是按应用个数定数组长度
    pub(crate) route_revisions: Arc<[AtomicU64; AppType::ALL.len()]>,
    /// 请求日志总数缓存，见 `services::usage_stats::LogCountCache`
    pub(crate) log_count_cache: Arc<Mutex<Option<crate::services::usage_stats::LogCountCache>>>,
}

fn register_db_change_hook(conn: &Connection, cache: Arc<read_cache::ProxyReadCache>) {
    // DELETE without WHERE normally skips row hooks. Disable only that optimization
    // for cached tables, including when a prepared DELETE statement is reused.
    let ddl_cache = cache.clone();
    let mut dropping_table = None;
    conn.authorizer(Some(
        move |context: rusqlite::hooks::AuthContext<'_>| match context.action {
            rusqlite::hooks::AuthAction::DropTable { table_name }
            | rusqlite::hooks::AuthAction::DropTempTable { table_name } => {
                ddl_cache.invalidate_table(table_name);
                if table_name == "proxy_request_logs" {
                    crate::services::usage_stats::bump_usage_revision();
                } else if table_name == "providers" {
                    crate::commands::official_cards_sync::mark_all_official_cards_dirty();
                }
                dropping_table = Some(table_name.to_owned());
                rusqlite::hooks::Authorization::Allow
            }
            // SQLite also authorizes DELETE as part of DROP TABLE. IGNORE there
            // would silently skip the DROP and break table-rebuilding migrations.
            rusqlite::hooks::AuthAction::Delete { table_name }
                if dropping_table.as_deref() == Some(table_name) =>
            {
                dropping_table = None;
                rusqlite::hooks::Authorization::Allow
            }
            rusqlite::hooks::AuthAction::Delete {
                table_name:
                    "settings"
                        | "proxy_config"
                        | "model_pricing"
                        | "providers"
                        | "provider_endpoints",
            } => rusqlite::hooks::Authorization::Ignore,
            _ => rusqlite::hooks::Authorization::Allow,
        },
    ));
    let rollback_cache = cache.clone();
    conn.rollback_hook(Some(move || {
        rollback_cache.invalidate_all();
        crate::services::usage_stats::bump_usage_revision();
        crate::commands::official_cards_sync::mark_all_official_cards_dirty();
    }));
    conn.update_hook(Some(
        move |action: Action, _database: &str, table: &str, _row_id: i64| match action {
            Action::SQLITE_INSERT | Action::SQLITE_UPDATE | Action::SQLITE_DELETE => {
                cache.invalidate_table(table);
                if table == "proxy_request_logs" {
                    crate::services::usage_stats::bump_usage_revision();
                } else if table == "providers" {
                    crate::commands::official_cards_sync::mark_all_official_cards_dirty();
                }
                use crate::services::{auto_sync, s3_auto_sync, webdav_auto_sync};
                auto_sync::notify_db_changed::<webdav_auto_sync::WebDavAutoSync>(table);
                auto_sync::notify_db_changed::<s3_auto_sync::S3AutoSync>(table);
            }
            _ => {}
        },
    ));
}

impl Database {
    /// 获取只读查询连接（文件型 WAL 库走独立 `SQLITE_OPEN_READ_ONLY` 连接，
    /// `:memory:` 或回退场景走主连接 `&self.conn`），避免统计/托盘读与写事务互相阻塞。
    pub(crate) fn read_conn(&self) -> &Mutex<Connection> {
        self.read_conn
            .as_deref()
            .unwrap_or_else(|| self.conn.as_ref())
    }

    fn open_read_connection(db_path: &std::path::Path) -> Option<Arc<Mutex<Connection>>> {
        if !db_path.exists() {
            return None;
        }
        let conn = match Connection::open_with_flags(
            db_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        ) {
            Ok(conn) => conn,
            Err(e) => {
                log::warn!("打开 SQLite 只读连接失败，回退主连接: {e}");
                return None;
            }
        };
        if let Err(e) = conn.execute_batch(
            "PRAGMA busy_timeout = 5000;
            PRAGMA query_only = ON;
            PRAGMA temp_store = MEMORY;
            PRAGMA cache_size = -8000;",
        ) {
            log::warn!("配置 SQLite 只读连接失败，回退主连接: {e}");
            return None;
        }
        Some(Arc::new(Mutex::new(conn)))
    }

    /// Requests capture this before reading routing policy so an overlapping
    /// policy change cannot stamp an old selection with the new revision.
    pub(crate) fn route_revision(&self, app: &AppType) -> u64 {
        self.route_revisions[app.clone() as usize].load(Ordering::Acquire)
    }

    pub(crate) fn advance_route_revision(&self, app: &AppType) {
        self.route_revisions[app.clone() as usize].fetch_add(1, Ordering::AcqRel);
    }

    pub(crate) fn advance_all_route_revisions(&self) {
        for rev in self.route_revisions.iter() {
            rev.fetch_add(1, Ordering::AcqRel);
        }
    }

    fn configure_connection(conn: &Connection) -> Result<(), AppError> {
        conn.execute_batch(
            "PRAGMA busy_timeout = 5000;
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA temp_store = MEMORY;
            PRAGMA cache_size = -16000;",
        )
        .map_err(|e| AppError::Database(format!("Configure SQLite connection: {e}")))
    }

    /// Run synchronous SQLite/file work away from async executor workers.
    pub(crate) async fn run_blocking<T: Send + 'static>(
        &self,
        work: impl FnOnce(&Database) -> Result<T, AppError> + Send + 'static,
    ) -> Result<T, AppError> {
        let db = self.clone();
        // Startup also calls these async DAOs through futures::executor::block_on
        // before entering Tokio. Tauri provides a runtime for that synchronous caller.
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime
                .spawn_blocking(move || work(&db))
                .await
                .map_err(|e| AppError::Database(format!("Database worker failed: {e}")))?
        } else {
            tauri::async_runtime::spawn_blocking(move || work(&db))
                .await
                .map_err(|e| AppError::Database(format!("Database worker failed: {e}")))?
        }
    }

    /// Call after stopping proxy writes, before explicit process exit/restart.
    pub fn checkpoint_wal(&self) -> Result<(), AppError> {
        let conn = lock_conn!(self.conn);
        let busy: i64 = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))?;
        if busy != 0 {
            return Err(AppError::Database("WAL checkpoint is busy".into()));
        }
        Ok(())
    }

    /// 释放 SQLite 页缓存里不再活跃的冷页（如全量扫描、定期维护或进入轻量模式后），
    /// 避免 16 MiB 页缓存常驻物理内存。热路径配置读写已有 `ProxyReadCache` 兜底。
    pub fn shrink_memory(&self) {
        if let Ok(conn) = lock_recovering(&self.conn) {
            if let Err(e) = conn.execute_batch("PRAGMA shrink_memory;") {
                log::debug!("PRAGMA shrink_memory 失败: {e}");
            }
        }
        if let Some(read_conn) = &self.read_conn {
            if let Ok(conn) = lock_recovering(read_conn) {
                if let Err(e) = conn.execute_batch("PRAGMA shrink_memory;") {
                    log::debug!("只读连接 PRAGMA shrink_memory 失败: {e}");
                }
            }
        }
    }

    /// 初始化数据库连接并在单次打开连接内完成版本预检（避免冷启动二次打开 SQLite）。
    ///
    /// 当磁盘上已存在更新版本的数据库（`user_version > SCHEMA_VERSION`）时，在任何 DDL / WAL
    /// 写入前立即返回 [`DatabaseInitOutcome::VersionTooNew`]，不触碰原库文件。
    /// 升级已有库前必须先备份成功，否则返回 [`AppError::PreMigrationBackup`]，库保持原样。
    pub fn init_checked() -> Result<DatabaseInitOutcome, AppError> {
        Self::init_checked_inner(true)
    }

    /// 同 [`Self::init_checked`]，但升级前备份失败时只记日志、继续升级。只在用户明确选择后调用。
    pub(crate) fn init_checked_allowing_failed_backup() -> Result<DatabaseInitOutcome, AppError> {
        Self::init_checked_inner(false)
    }

    fn init_checked_inner(require_backup: bool) -> Result<DatabaseInitOutcome, AppError> {
        let db_path = get_app_config_dir().join("cc-switch.db");
        let db_exists = db_path.exists();

        // 确保父目录存在
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| AppError::io(parent, e))?;
        }

        let conn = Connection::open(&db_path).map_err(|e| AppError::Database(e.to_string()))?;

        // 先设 busy_timeout，避免后续版本预检 / WAL / auto_vacuum / 建表在并发占锁时立即失败
        conn.pragma_update(None, "busy_timeout", 5000)
            .map_err(|e| AppError::Database(e.to_string()))?;

        // 版本预检：先于任何写操作（PRAGMA journal_mode / auto_vacuum / DDL），避免旧应用
        // 写入它读不懂的新版数据库，也消除 lib.rs 启动阶段单独打开一次 SQLite 的冗余开销。
        let stored_version = Self::get_user_version(&conn)?;
        if stored_version > SCHEMA_VERSION {
            return Ok(DatabaseInitOutcome::VersionTooNew {
                version: stored_version,
                supported: SCHEMA_VERSION,
            });
        }

        // 启用外键约束
        conn.execute("PRAGMA foreign_keys = ON;", [])
            .map_err(|e| AppError::Database(e.to_string()))?;
        if !db_exists {
            // For a brand-new database, configure incremental auto-vacuum
            // before creating any tables so no rebuild is needed later.
            conn.execute("PRAGMA auto_vacuum = INCREMENTAL;", [])
                .map_err(|e| AppError::Database(e.to_string()))?;
        }
        Self::configure_connection(&conn)?;
        // 数据库包含供应商 API Key 与账号凭据，在 Unix 上始终在 WAL 初始化后一次性收紧主库、
        // `-wal`/`-shm`/`-journal` 与备份文件为仅属主可读写（0600）。
        #[cfg(unix)]
        restrict_db_sidecars_and_backups_0600(&db_path);
        let read_conn = Self::open_read_connection(&db_path);
        let read_cache = Arc::new(read_cache::ProxyReadCache {
            failover_reader: Some(Mutex::new(dao::failover::FailoverReader::open(&db_path)?)),
            ..Default::default()
        });
        register_db_change_hook(&conn, read_cache.clone());

        let schema_up_to_date =
            db_exists && stored_version == SCHEMA_VERSION && Self::has_core_schema_tables(&conn)?;
        // An existing SQLite file may contain legacy user data even when
        // PRAGMA user_version is 0. Back it up before any schema writes;
        // only genuinely new installs may skip this safety gate.
        let needs_backup = db_exists && stored_version < SCHEMA_VERSION;

        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
            read_conn,
            log_count_cache: Arc::new(Mutex::new(None)),
            read_cache,
            route_revisions: Arc::default(),
        };

        // 在 create_tables/migrate 改动旧库之前生成迁移前备份，
        // 避免新表或 DEFAULT 迁移在备份前已污染原始数据库映像。
        // 备份失败默认 fail-closed 返回 PreMigrationBackup，仅用户显式确认时才放行。
        if needs_backup {
            log::info!(
                "Creating pre-migration database backup (v{stored_version} → v{SCHEMA_VERSION})"
            );
            if let Err(e) = db.backup_database_file() {
                let err_text = e.to_string();
                pre_migration_backup_failures()
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .push(PreMigrationBackupFailure {
                        from_version: stored_version,
                        to_version: SCHEMA_VERSION,
                        error: err_text.clone(),
                    });
                if require_backup {
                    return Err(AppError::PreMigrationBackup(err_text));
                }
                log::warn!(
                    "Pre-migration backup failed (v{stored_version} → v{SCHEMA_VERSION}), continuing at the user's request: {err_text}"
                );
            }
        }

        // 常规冷启动快路径：user_version == SCHEMA_VERSION 且全量核心表、必需索引与最新列齐全时跳过无条件 DDL 与迁移扫描。
        if !schema_up_to_date {
            db.create_tables()?;
            db.apply_schema_migrations()?;
        }
        if let Err(e) = db.ensure_incremental_auto_vacuum() {
            log::warn!("Failed to ensure incremental auto-vacuum: {e}");
        }
        let pricing_seed_ran = db.ensure_model_pricing_seeded_if_changed()?;
        if let Err(e) = crate::services::model_pricing::sync_local_model_pricing_on_startup(
            &db,
            pricing_seed_ran,
        ) {
            log::warn!("Failed to sync local model pricing file: {e}");
        }

        // Log rollup/pruning and vacuum run in periodic_backup_if_needed after
        // startup recovery, on a blocking worker. Doing them here holds up the
        // main window and repeats the same maintenance during startup.

        Ok(DatabaseInitOutcome::Ready(db))
    }

    /// 初始化数据库连接并创建表
    ///
    /// 数据库文件位于 `~/.luchikey-switch/cc-switch.db`。升级已有库前必须先备份成功，
    /// 否则返回 [`AppError::PreMigrationBackup`]，库保持原样。
    pub fn init() -> Result<Self, AppError> {
        Self::unwrap_init_outcome(Self::init_checked()?)
    }

    /// 同 [`Self::init`]，但升级前备份失败时只记日志、继续升级。只在用户明确选择后调用。
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn init_allowing_failed_backup() -> Result<Self, AppError> {
        Self::unwrap_init_outcome(Self::init_checked_allowing_failed_backup()?)
    }

    fn unwrap_init_outcome(outcome: DatabaseInitOutcome) -> Result<Self, AppError> {
        match outcome {
            DatabaseInitOutcome::Ready(db) => Ok(db),
            DatabaseInitOutcome::VersionTooNew { version, supported } => {
                Err(AppError::Database(format!(
                    "数据库版本过新（{version}），当前应用仅支持 {supported}，请升级应用后再尝试。"
                )))
            }
        }
    }

    /// 读取磁盘上数据库的 `user_version`；仅当它比应用支持的 [`SCHEMA_VERSION`]
    /// 更新时返回 `Some(version)`。
    ///
    /// 用于初始化失败后判断是否为「数据库版本过新（应用过旧，需升级应用）」的可恢复
    /// 场景——此时不应反复弹出无效的重试对话框，而应引导用户在应用内升级。
    pub fn stored_user_version_exceeds_supported(
        db_path: &std::path::Path,
    ) -> Result<Option<i32>, AppError> {
        if !db_path.exists() {
            return Ok(None);
        }
        let conn = Connection::open(db_path).map_err(|e| AppError::Database(e.to_string()))?;
        let version = Self::get_user_version(&conn)?;
        Ok((version > SCHEMA_VERSION).then_some(version))
    }

    /// 创建内存数据库（用于测试）
    pub fn memory() -> Result<Self, AppError> {
        let conn = Connection::open_in_memory().map_err(|e| AppError::Database(e.to_string()))?;

        // 启用外键约束
        conn.execute("PRAGMA foreign_keys = ON;", [])
            .map_err(|e| AppError::Database(e.to_string()))?;
        conn.execute("PRAGMA auto_vacuum = INCREMENTAL;", [])
            .map_err(|e| AppError::Database(e.to_string()))?;
        Self::configure_connection(&conn)?;
        let read_cache = Arc::new(read_cache::ProxyReadCache::default());
        register_db_change_hook(&conn, read_cache.clone());

        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
            read_conn: None,
            log_count_cache: Arc::new(Mutex::new(None)),
            read_cache,
            route_revisions: Arc::default(),
        };
        db.create_tables()?;
        db.ensure_model_pricing_seeded()?;

        Ok(db)
    }

    pub(crate) fn get_auto_vacuum_mode(conn: &Connection) -> Result<i32, AppError> {
        conn.query_row("PRAGMA auto_vacuum;", [], |row| row.get(0))
            .map_err(|e| AppError::Database(format!("读取 auto_vacuum 失败: {e}")))
    }

    /// 每批独立提交并释放连接锁，前台查询不必等待整个空闲页列表清空。
    /// 用启动本轮时的空闲页数确定批数上限，避免并发删除让维护一直跑下去。
    /// 如果中途退出，下次启动按剩余空闲页继续。
    pub(crate) fn incremental_vacuum_in_batches(
        connection: &Mutex<Connection>,
        mut between_batches: impl FnMut(),
    ) -> Result<(), AppError> {
        let pages: u32 = lock_recovering(connection)?
            .query_row("PRAGMA freelist_count", [], |row| row.get(0))
            .map_err(|e| AppError::Database(format!("读取 freelist_count 失败: {e}")))?;
        let sql = format!("PRAGMA incremental_vacuum({VACUUM_BATCH_PAGES})");
        for batch in 0..pages.div_ceil(VACUUM_BATCH_PAGES) {
            if batch > 0 {
                between_batches();
            }
            let conn = lock_recovering(connection)?;
            let mut stmt = conn
                .prepare(&sql)
                .map_err(|e| AppError::Database(format!("执行 incremental_vacuum 失败: {e}")))?;
            let mut rows = stmt
                .query([])
                .map_err(|e| AppError::Database(format!("执行 incremental_vacuum 失败: {e}")))?;
            // 每释放一页产出一行；execute_batch 只 step 一次，只能回收 1 页。
            let mut reclaimed = 0;
            while rows
                .next()
                .map_err(|e| AppError::Database(format!("执行 incremental_vacuum 失败: {e}")))?
                .is_some()
            {
                reclaimed += 1;
            }
            if reclaimed < VACUUM_BATCH_PAGES {
                break;
            }
        }
        Ok(())
    }

    fn has_user_tables(conn: &Connection) -> Result<bool, AppError> {
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
                [],
                |row| row.get(0),
            )
            .map_err(|e| AppError::Database(format!("读取表数量失败: {e}")))?;
        Ok(count > 0)
    }

    pub(crate) fn ensure_incremental_auto_vacuum_on_conn(
        conn: &Connection,
    ) -> Result<bool, AppError> {
        let mode = Self::get_auto_vacuum_mode(conn)?;
        if mode == 2 {
            return Ok(false);
        }

        let has_tables = Self::has_user_tables(conn)?;
        conn.execute("PRAGMA auto_vacuum = INCREMENTAL;", [])
            .map_err(|e| AppError::Database(format!("设置 auto_vacuum 失败: {e}")))?;

        if !has_tables {
            return Ok(false);
        }

        conn.execute("VACUUM;", [])
            .map_err(|e| AppError::Database(format!("执行 VACUUM 失败: {e}")))?;
        conn.execute("PRAGMA foreign_keys = ON;", [])
            .map_err(|e| AppError::Database(format!("恢复 foreign_keys 失败: {e}")))?;
        Ok(true)
    }

    pub(crate) fn ensure_incremental_auto_vacuum(&self) -> Result<bool, AppError> {
        let mode = {
            let conn = lock_conn!(self.conn);
            Self::get_auto_vacuum_mode(&conn)?
        };
        if mode == 2 {
            return Ok(false);
        }

        let has_tables = {
            let conn = lock_conn!(self.conn);
            Self::has_user_tables(&conn)?
        };
        if has_tables {
            log::info!(
                "Detected auto_vacuum={mode}, rebuilding database to enable incremental vacuum"
            );
            self.backup_database_file()?;
        }

        let rebuilt = {
            let conn = lock_conn!(self.conn);
            Self::ensure_incremental_auto_vacuum_on_conn(&conn)?
        };

        if rebuilt {
            log::info!("Incremental auto-vacuum enabled after database rebuild");
        } else {
            log::info!("Incremental auto-vacuum configured for new database");
        }

        Ok(rebuilt)
    }

    /// 检查 MCP 服务器表是否为空
    pub fn is_mcp_table_empty(&self) -> Result<bool, AppError> {
        let conn = lock_conn!(self.conn);
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM mcp_servers", [], |row| row.get(0))
            .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(count == 0)
    }

    /// 检查提示词表是否为空
    pub fn is_prompts_table_empty(&self) -> Result<bool, AppError> {
        let conn = lock_conn!(self.conn);
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM prompts", [], |row| row.get(0))
            .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(count == 0)
    }

    /// 扫描 SQLite 中已有实际用户数据的应用集合（用于一次性 DB 感知 `managed_apps` 收口迁移，
    /// 保证绝不隐藏存量老用户的非默认供应商、MCP、提示词、Skills、路由或用量数据）。
    pub(crate) fn apps_with_persisted_data(
        &self,
    ) -> Result<std::collections::HashSet<AppType>, AppError> {
        use std::collections::HashSet;
        use std::str::FromStr;

        let conn = lock_conn!(*self.read_conn());
        let mut apps = HashSet::new();

        // 1. 非内置官方种子的供应商（保留用户自建、默认导入以及已收录的官方账号卡）
        {
            let mut stmt = conn
                .prepare("SELECT DISTINCT app_type, id FROM providers")
                .map_err(|e| AppError::Database(e.to_string()))?;
            let mut rows = stmt
                .query([])
                .map_err(|e| AppError::Database(e.to_string()))?;
            while let Some(row) = rows.next().map_err(|e| AppError::Database(e.to_string()))? {
                let app_str: String = row.get(0).map_err(|e| AppError::Database(e.to_string()))?;
                let id: String = row.get(1).map_err(|e| AppError::Database(e.to_string()))?;
                if !is_official_seed_id(&id) {
                    if let Ok(app) = AppType::from_str(&app_str) {
                        apps.insert(app);
                    }
                }
            }
        }

        // 2. MCP 服务器启用标志
        {
            const MCP_APP_COLUMNS: [AppType; 18] = [
                AppType::Claude,
                AppType::Codex,
                AppType::Gemini,
                AppType::GrokBuild,
                AppType::OpenCode,
                AppType::Hermes,
                AppType::Mcode,
                AppType::Kimi,
                AppType::Dsh,
                AppType::Copilot,
                AppType::WorkBuddy,
                AppType::Pi,
                AppType::Omp,
                AppType::Agy,
                AppType::Codebuddy,
                AppType::ZCode,
                AppType::Qoder,
                AppType::StepCode,
            ];
            let flags: [i64; 18] = conn
                .query_row(
                    "SELECT
                        COALESCE(MAX(enabled_claude), 0),
                        COALESCE(MAX(enabled_codex), 0),
                        COALESCE(MAX(enabled_gemini), 0),
                        COALESCE(MAX(enabled_grokbuild), 0),
                        COALESCE(MAX(enabled_opencode), 0),
                        COALESCE(MAX(enabled_hermes), 0),
                        COALESCE(MAX(enabled_mcode), 0),
                        COALESCE(MAX(enabled_kimi), 0),
                        COALESCE(MAX(enabled_dsh), 0),
                        COALESCE(MAX(enabled_copilot), 0),
                        COALESCE(MAX(enabled_workbuddy), 0),
                        COALESCE(MAX(enabled_pi), 0),
                        COALESCE(MAX(enabled_omp), 0),
                        COALESCE(MAX(enabled_agy), 0),
                        COALESCE(MAX(enabled_codebuddy), 0),
                        COALESCE(MAX(enabled_zcode), 0),
                        COALESCE(MAX(enabled_qoder), 0),
                        COALESCE(MAX(enabled_stepcode), 0)
                     FROM mcp_servers",
                    [],
                    |row| {
                        Ok([
                            row.get(0)?,
                            row.get(1)?,
                            row.get(2)?,
                            row.get(3)?,
                            row.get(4)?,
                            row.get(5)?,
                            row.get(6)?,
                            row.get(7)?,
                            row.get(8)?,
                            row.get(9)?,
                            row.get(10)?,
                            row.get(11)?,
                            row.get(12)?,
                            row.get(13)?,
                            row.get(14)?,
                            row.get(15)?,
                            row.get(16)?,
                            row.get(17)?,
                        ])
                    },
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            for (app, enabled) in MCP_APP_COLUMNS.into_iter().zip(flags) {
                if enabled != 0 {
                    apps.insert(app);
                }
            }
        }

        // 3. 提示词表
        {
            let mut stmt = conn
                .prepare("SELECT DISTINCT app_type FROM prompts")
                .map_err(|e| AppError::Database(e.to_string()))?;
            let mut rows = stmt
                .query([])
                .map_err(|e| AppError::Database(e.to_string()))?;
            while let Some(row) = rows.next().map_err(|e| AppError::Database(e.to_string()))? {
                let app_str: String = row.get(0).map_err(|e| AppError::Database(e.to_string()))?;
                if let Ok(app) = AppType::from_str(&app_str) {
                    apps.insert(app);
                }
            }
        }

        // 4. 用量记录（明细表 + 按日聚合表）
        {
            let mut stmt = conn
                .prepare(
                    "SELECT DISTINCT app_type FROM proxy_request_logs
                     UNION
                     SELECT DISTINCT app_type FROM usage_daily_rollups",
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let mut rows = stmt
                .query([])
                .map_err(|e| AppError::Database(e.to_string()))?;
            while let Some(row) = rows.next().map_err(|e| AppError::Database(e.to_string()))? {
                let app_str: String = row.get(0).map_err(|e| AppError::Database(e.to_string()))?;
                if let Ok(app) = AppType::from_str(&app_str) {
                    apps.insert(app);
                }
            }
        }

        // 5. Skills 启用标志
        {
            const SKILL_APP_COLUMNS: [AppType; 16] = [
                AppType::Claude,
                AppType::Codex,
                AppType::Gemini,
                AppType::GrokBuild,
                AppType::OpenCode,
                AppType::Mcode,
                AppType::Agy,
                AppType::Kimi,
                AppType::Dsh,
                AppType::Copilot,
                AppType::WorkBuddy,
                AppType::Codebuddy,
                AppType::ZCode,
                AppType::Qoder,
                AppType::StepCode,
                AppType::Hermes,
            ];
            let flags: [i64; 16] = conn
                .query_row(
                    "SELECT
                        COALESCE(MAX(enabled_claude), 0),
                        COALESCE(MAX(enabled_codex), 0),
                        COALESCE(MAX(enabled_gemini), 0),
                        COALESCE(MAX(enabled_grokbuild), 0),
                        COALESCE(MAX(enabled_opencode), 0),
                        COALESCE(MAX(enabled_mcode), 0),
                        COALESCE(MAX(enabled_agy), 0),
                        COALESCE(MAX(enabled_kimi), 0),
                        COALESCE(MAX(enabled_dsh), 0),
                        COALESCE(MAX(enabled_copilot), 0),
                        COALESCE(MAX(enabled_workbuddy), 0),
                        COALESCE(MAX(enabled_codebuddy), 0),
                        COALESCE(MAX(enabled_zcode), 0),
                        COALESCE(MAX(enabled_qoder), 0),
                        COALESCE(MAX(enabled_stepcode), 0),
                        COALESCE(MAX(enabled_hermes), 0)
                     FROM skills",
                    [],
                    |row| {
                        Ok([
                            row.get(0)?,
                            row.get(1)?,
                            row.get(2)?,
                            row.get(3)?,
                            row.get(4)?,
                            row.get(5)?,
                            row.get(6)?,
                            row.get(7)?,
                            row.get(8)?,
                            row.get(9)?,
                            row.get(10)?,
                            row.get(11)?,
                            row.get(12)?,
                            row.get(13)?,
                            row.get(14)?,
                            row.get(15)?,
                        ])
                    },
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            for (app, enabled) in SKILL_APP_COLUMNS.into_iter().zip(flags) {
                if enabled != 0 {
                    apps.insert(app);
                }
            }
        }

        // 6. 已启用本地路由的应用
        {
            let mut stmt = conn
                .prepare("SELECT DISTINCT app_type FROM proxy_config WHERE enabled = 1")
                .map_err(|e| AppError::Database(e.to_string()))?;
            let mut rows = stmt
                .query([])
                .map_err(|e| AppError::Database(e.to_string()))?;
            while let Some(row) = rows.next().map_err(|e| AppError::Database(e.to_string()))? {
                let app_str: String = row.get(0).map_err(|e| AppError::Database(e.to_string()))?;
                if let Ok(app) = AppType::from_str(&app_str) {
                    apps.insert(app);
                }
            }
        }

        Ok(apps)
    }
}

#[cfg(test)]
mod init_checked_tests {
    use super::{Database, DatabaseInitOutcome, SCHEMA_VERSION};
    use crate::test_support::TempUserHome;
    use rusqlite::Connection;
    use serial_test::serial;

    #[test]
    #[serial]
    fn init_checked_detects_newer_version_without_modifying_database() {
        let _home = TempUserHome::new();
        let db_path = crate::config::get_app_config_dir().join("cc-switch.db");
        std::fs::create_dir_all(db_path.parent().unwrap()).unwrap();
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute("CREATE TABLE sentinel (id INTEGER PRIMARY KEY)", [])
                .unwrap();
            Database::set_user_version(&conn, SCHEMA_VERSION + 5).unwrap();
        }

        match Database::init_checked().expect("init_checked succeeds with VersionTooNew") {
            DatabaseInitOutcome::VersionTooNew { version, supported } => {
                assert_eq!(version, SCHEMA_VERSION + 5);
                assert_eq!(supported, SCHEMA_VERSION);
            }
            DatabaseInitOutcome::Ready(_) => panic!("expected VersionTooNew outcome"),
        }

        // Verify Database::init() also fails cleanly with version mismatch error.
        let err = Database::init().err().expect("Database::init must error");
        assert!(err.to_string().contains("版本过新"));

        // Verify no extra tables were written into the newer database.
        let conn = Connection::open(&db_path).unwrap();
        assert!(!Database::table_exists(&conn, "providers").unwrap());
    }

    #[test]
    #[serial]
    fn init_checked_warm_reopen_skips_redundant_seeding_and_sync() {
        let _home = TempUserHome::new();
        let first = match Database::init_checked().expect("first init") {
            DatabaseInitOutcome::Ready(db) => db,
            DatabaseInitOutcome::VersionTooNew { .. } => panic!("unexpected VersionTooNew"),
        };
        let digest = first
            .get_setting(super::schema::MODEL_PRICING_SEED_DIGEST_KEY)
            .expect("read digest");
        assert_eq!(
            digest.as_deref(),
            Some(Database::embedded_model_pricing_digest())
        );
        drop(first);

        // Second init hits fast-path: schema matches SCHEMA_VERSION, pricing digest matches,
        // and local model-pricing.json digest matches.
        let second = match Database::init_checked().expect("second init") {
            DatabaseInitOutcome::Ready(db) => db,
            DatabaseInitOutcome::VersionTooNew { .. } => panic!("unexpected VersionTooNew"),
        };
        assert!(!second
            .ensure_model_pricing_seeded_if_changed()
            .expect("digest fast-path should skip"));
    }

    #[test]
    #[serial]
    fn init_checked_repairs_missing_index_and_secondary_table_at_current_schema_version() {
        let _home = TempUserHome::new();
        let db = match Database::init_checked().expect("initial init") {
            DatabaseInitOutcome::Ready(db) => db,
            DatabaseInitOutcome::VersionTooNew { .. } => panic!("unexpected VersionTooNew"),
        };
        drop(db);

        let db_path = crate::config::get_app_config_dir().join("cc-switch.db");
        {
            let conn = Connection::open(&db_path).expect("open db");
            assert_eq!(Database::get_user_version(&conn).unwrap(), SCHEMA_VERSION);
            conn.execute("DROP INDEX idx_request_logs_zero_cost", [])
                .expect("drop zero_cost index");
            conn.execute("DROP INDEX idx_stream_check_logs_tested_at", [])
                .expect("drop tested_at index");
            conn.execute("DROP TABLE profiles", [])
                .expect("drop profiles table");
            assert!(
                !Database::has_core_schema_tables(&conn).unwrap(),
                "tampered DB at SCHEMA_VERSION must fail schema completeness check"
            );
        }

        // Reopening must fall back to DDL and recreate all missing tables and indexes.
        let repaired = match Database::init_checked().expect("reopen init") {
            DatabaseInitOutcome::Ready(db) => db,
            DatabaseInitOutcome::VersionTooNew { .. } => panic!("unexpected VersionTooNew"),
        };
        let conn = repaired.conn.lock().expect("lock db conn");
        assert!(
            Database::has_core_schema_tables(&conn).unwrap(),
            "init_checked must repair missing indexes and secondary tables even at SCHEMA_VERSION"
        );
    }

    #[test]
    #[serial]
    fn read_conn_isolates_concurrent_wal_reads_and_enforces_query_only() {
        let mem = Database::memory().expect("memory db");
        assert!(
            std::ptr::eq(mem.read_conn(), mem.conn.as_ref()),
            ":memory: DB must fall back read_conn() to &self.conn"
        );

        let _home = TempUserHome::new();
        let db = match Database::init_checked().expect("file db init") {
            DatabaseInitOutcome::Ready(db) => db,
            DatabaseInitOutcome::VersionTooNew { .. } => panic!("unexpected VersionTooNew"),
        };
        assert!(
            !std::ptr::eq(db.read_conn(), db.conn.as_ref()),
            "file-backed WAL DB must open a dedicated read_conn"
        );

        // 只读连接强制 query_only = ON，拒绝任何写入
        {
            let ro = db.read_conn().lock().expect("lock read_conn");
            let query_only: i64 = ro
                .query_row("PRAGMA query_only;", [], |row| row.get(0))
                .expect("read query_only");
            assert_eq!(query_only, 1);
            assert!(
                ro.execute(
                    "INSERT INTO settings (key, value) VALUES ('ro_should_fail', '1')",
                    []
                )
                .is_err(),
                "read_conn must reject writes"
            );
        }

        // 写连接持锁期间，另一线程通过 read_conn() 仍可无阻塞并发读取
        let _write_guard = db.conn.lock().expect("hold write lock");
        let db_for_reader = db.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        let reader = std::thread::spawn(move || {
            let ro = db_for_reader.read_conn().lock().expect("lock read_conn");
            let ok: i64 = ro
                .query_row("SELECT 1", [], |row| row.get(0))
                .expect("select 1");
            let _ = tx.send(ok);
        });
        let val = rx
            .recv_timeout(std::time::Duration::from_secs(2))
            .expect("concurrent read via read_conn must not block on held write lock");
        assert_eq!(val, 1);
        reader.join().expect("reader thread join");
    }

    #[test]
    #[serial]
    fn open_read_connection_sets_temp_store_memory() {
        let _home = TempUserHome::new();
        let db = match Database::init_checked().expect("file db init") {
            DatabaseInitOutcome::Ready(db) => db,
            DatabaseInitOutcome::VersionTooNew { .. } => panic!("unexpected VersionTooNew"),
        };
        drop(db);

        let db_path = crate::config::get_app_config_dir().join("cc-switch.db");
        let read_conn =
            Database::open_read_connection(&db_path).expect("open_read_connection must succeed");
        let ro = read_conn.lock().expect("lock read_conn");
        let temp_store: i64 = ro
            .query_row("PRAGMA temp_store;", [], |row| row.get(0))
            .expect("read temp_store");
        assert_eq!(
            temp_store, 2,
            "read_conn must use PRAGMA temp_store = MEMORY (2)"
        );
    }
}

#[cfg(all(test, unix))]
mod permission_tests {
    use super::Database;
    use crate::test_support::TempUserHome;
    use serial_test::serial;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    #[serial]
    fn database_init_restricts_db_file_to_0600_on_unix() {
        let _home = TempUserHome::new();
        let _db = Database::init().expect("Database::init");
        let db_path = crate::config::get_app_config_dir().join("cc-switch.db");
        let mode = std::fs::metadata(&db_path)
            .expect("db metadata")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(
            mode, 0o600,
            "cc-switch.db contains credentials and must be 0600 on Unix, got {mode:o}"
        );
    }
}
