//! LuchiKey 版：把中转站控制台写过的 Codex provider id 下的会话并入共享 `custom` 组，
//! 以及「切换之后顺手把还留在别的组里的旧会话迁进来」的后台任务。
//!
//! 背景：Codex 桌面版 26.1103（CLI 0.167）起，线程记的 provider id 和当前选中的不一致就
//! 只能查看、不能继续，`codex resume` 也只列当前这组。本应用把所有第三方路由都写成
//! `custom`，而中转站的老用户此前是照控制台的说明手工配置的，会话记在
//! [`RELAY_CODEX_HISTORY_PROVIDER_IDS`] 这几个 id 下。不迁的话，装上本应用切一次，原来的
//! 会话就全被锁住了。
//!
//! 和上游两个迁移的区别：
//! - 上游的第三方归桶迁移只认 CC Switch 自己用过的预设 id，且只在启动时跑一次；
//! - 上游的「统一会话历史」迁移只管内置的 `openai`（官方）组。
//!
//! 这里只动 [`RELAY_CODEX_HISTORY_PROVIDER_IDS`] 列出的 id（大小写精确匹配，绝不包含官方的
//! `openai`），迁移前照样备份，可以反复跑：先查 state DB，没有这几组的线程就直接返回。

use super::running;
use super::{
    backup_codex_jsonl_file_path, canonical_dir_string, codex_config_selects_provider,
    codex_config_text_routes_custom, collect_jsonl_files, has_unlockable_codex_state_db,
    lock_codex_official_history_op, migrate_codex_state_dbs_excluding_to, migration_backup_root,
    rewrite_codex_session_file_lines_tracked, rewrite_codex_session_meta_line_action,
    rollback_modified_jsonl_files, CodexHistoryProviderBucketMigrationOutcome, LineRewriteOutcome,
};
use crate::codex_config::{
    get_codex_config_dir, read_codex_config_text, CC_SWITCH_CODEX_MODEL_PROVIDER_ID,
};
use crate::codex_state_db::count_threads_with_model_provider;
use crate::config::{atomic_write, get_app_config_dir};
use crate::edition::RELAY_CODEX_HISTORY_PROVIDER_IDS;
use crate::error::AppError;
use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::Emitter;

/// 备份目录名：`<应用数据目录>/backups/<这个名字>/<时间戳>/`。
pub(crate) const RELAY_MIGRATION_NAME: &str = "codex-relay-history-provider-migration-v1";

/// state DB 读不到时「每个 Codex 目录只全扫一次」的记录文件（在应用数据目录下）。
const SCANNED_DIRS_FILE: &str = "codex-relay-history-migration.json";

/// 前端监听的事件名与载荷，和 `commands::settings` 里「统一会话历史」迁完时发的是同一个：
/// 前端据此提示「已迁入 N 个旧会话，重启 Codex 后即可继续」。
const MIGRATION_FINISHED_EVENT: &str = "codex-unify-migration-finished";

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct MigrationFinished {
    migrated_state_rows: usize,
    migrated_jsonl_files: usize,
    error: Option<String>,
}

fn skipped(reason: &str) -> Result<CodexHistoryProviderBucketMigrationOutcome, AppError> {
    Ok(CodexHistoryProviderBucketMigrationOutcome {
        skipped_reason: Some(reason.to_string()),
        ..Default::default()
    })
}

/// 把记在中转站旧 provider id 下的会话迁进共享 `custom` 组。
///
/// 只在 live `config.toml` 已经选着 `custom` 时才迁：否则新会话还会落回原来那组，迁了反而
/// 把历史搬进当前看不见的组里。仍被 `config.toml`（顶层或某个 profile）选着的 id 不动。
pub fn maybe_migrate_codex_relay_history_to_custom_bucket(
) -> Result<CodexHistoryProviderBucketMigrationOutcome, AppError> {
    let _op_guard = lock_codex_official_history_op();
    let codex_dir = get_codex_config_dir();
    let config_text = read_codex_config_text().unwrap_or_default();

    if !codex_config_text_routes_custom(&config_text) {
        return skipped("live_not_custom");
    }

    let candidates: Vec<&str> = RELAY_CODEX_HISTORY_PROVIDER_IDS
        .iter()
        .copied()
        .filter(|id| !codex_config_selects_provider(&config_text, id))
        .collect();
    if candidates.is_empty() {
        return skipped("relay_ids_in_use");
    }
    if has_unlockable_codex_state_db(&codex_dir, &config_text) {
        return skipped("state_db_unlockable");
    }

    // 先查 state DB：没有这几组的线程就不必扫会话目录（几千个文件，压缩过的还要解压）。
    let mut source_provider_ids = BTreeSet::new();
    let mut state_db_readable = true;
    for id in &candidates {
        match count_threads_with_model_provider(&codex_dir, &config_text, id) {
            Some(0) => {}
            Some(_) => {
                source_provider_ids.insert((*id).to_string());
            }
            None => {
                state_db_readable = false;
                break;
            }
        }
    }

    let codex_dir_key = canonical_dir_string(&codex_dir);
    if !state_db_readable {
        // 读不到 state DB（旧版 Codex、WSL 路径）：每个 Codex 目录只全扫一次。
        if scanned_dirs().contains(&codex_dir_key) {
            return skipped("already_scanned");
        }
        source_provider_ids = candidates.iter().map(|id| (*id).to_string()).collect();
    } else if source_provider_ids.is_empty() {
        return skipped("nothing_to_migrate");
    }

    let backup_root = migration_backup_root(RELAY_MIGRATION_NAME);
    let mut modified_jsonl = Vec::new();
    let (migrated_jsonl_files, skipped_thread_ids) = migrate_relay_jsonl_files(
        &codex_dir,
        &source_provider_ids,
        &backup_root,
        &mut modified_jsonl,
    )?;
    let migrated_state_rows = match migrate_codex_state_dbs_excluding_to(
        &codex_dir,
        &source_provider_ids,
        &skipped_thread_ids,
        CC_SWITCH_CODEX_MODEL_PROVIDER_ID,
        &backup_root,
    ) {
        Ok(rows) => rows,
        Err(err) => {
            rollback_modified_jsonl_files(&modified_jsonl);
            return Err(err);
        }
    };

    if !state_db_readable {
        if let Err(error) = remember_scanned_dir(&codex_dir_key) {
            // 记不下来只是下次启动再扫一遍（迁移幂等），不算失败。
            log::warn!("记录中转站 Codex 会话迁移扫描结果失败: {error}");
        }
    }

    Ok(CodexHistoryProviderBucketMigrationOutcome {
        source_provider_ids: source_provider_ids.into_iter().collect(),
        migrated_jsonl_files,
        migrated_state_rows,
        skipped_reason: None,
    })
}

/// 把中转站旧分组的会话文件改到 `custom` 组，改过的那一行和原来一样长。
///
/// 新版 Codex 续聊、分叉时，子会话按字节偏移引用父会话文件的前缀（`history_base` 的
/// `end_byte_offset`），state DB 的 `thread_turns` 也记着每一轮在会话文件里的字节位置。
/// `sub2api`、`luchikey` 比 `custom` 长，直接替换会让后面的内容整体前移，这些偏移就全错了，
/// 会话可能再也打不开。所以短出来的字节用 JSON 允许的空白补齐。补不齐（改完反而更长，
/// Codex 写的行不会出现这种情况）的文件不改，会话留在原来的组。
fn migrate_relay_jsonl_files(
    codex_dir: &Path,
    source_provider_ids: &BTreeSet<String>,
    backup_root: &Path,
    modified_jsonl: &mut Vec<(PathBuf, PathBuf)>,
) -> Result<(usize, BTreeSet<String>), AppError> {
    let mut files = Vec::new();
    collect_jsonl_files(&codex_dir.join("sessions"), &mut files, 0, 8);
    collect_jsonl_files(&codex_dir.join("archived_sessions"), &mut files, 0, 4);

    let source_provider_ids: HashSet<String> = source_provider_ids.iter().cloned().collect();
    let mut migrated = 0;
    let mut skipped_thread_ids = BTreeSet::new();
    for path in files {
        match rewrite_codex_session_file_lines_tracked(&path, codex_dir, backup_root, |line| {
            same_length_meta_line_action(line, &source_provider_ids)
        }) {
            Ok((changed, skipped)) => {
                skipped_thread_ids.extend(skipped);
                if changed {
                    migrated += 1;
                    modified_jsonl.push((
                        path.clone(),
                        backup_codex_jsonl_file_path(&path, codex_dir, backup_root),
                    ));
                }
            }
            Err(err) => {
                rollback_modified_jsonl_files(modified_jsonl);
                modified_jsonl.clear();
                return Err(err);
            }
        }
    }
    Ok((migrated, skipped_thread_ids))
}

/// `session_meta` 那一行换成 `custom` 组，长度不变（见 [`migrate_relay_jsonl_files`]）。
fn same_length_meta_line_action(
    line: &str,
    source_provider_ids: &HashSet<String>,
) -> LineRewriteOutcome {
    rewrite_codex_session_meta_line_action(
        line,
        source_provider_ids,
        CC_SWITCH_CODEX_MODEL_PROVIDER_ID,
    )
}

fn scanned_dirs_path() -> PathBuf {
    get_app_config_dir().join(SCANNED_DIRS_FILE)
}

/// 已经全扫过的 Codex 目录。文件不存在、读不了或格式不对都当作没扫过。
fn scanned_dirs() -> BTreeSet<String> {
    std::fs::read_to_string(scanned_dirs_path())
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| {
            value.get("scannedDirs").and_then(|dirs| {
                dirs.as_array().map(|dirs| {
                    dirs.iter()
                        .filter_map(|dir| dir.as_str().map(str::to_string))
                        .collect()
                })
            })
        })
        .unwrap_or_default()
}

fn remember_scanned_dir(codex_dir_key: &str) -> Result<(), AppError> {
    let mut dirs = scanned_dirs();
    dirs.insert(codex_dir_key.to_string());
    let body = serde_json::to_vec_pretty(&serde_json::json!({ "scannedDirs": dirs }))
        .map_err(|e| AppError::Message(format!("序列化迁移记录失败: {e}")))?;
    atomic_write(&scanned_dirs_path(), &body)
}

/// 一次后台迁移的合计：中转站旧 id 的会话加上（开关开着时）官方组的会话。
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct FollowUpOutcome {
    pub migrated_jsonl_files: usize,
    pub migrated_state_rows: usize,
    /// 第一个失败的原因（另一个迁移照常跑）
    pub error: Option<String>,
}

impl FollowUpOutcome {
    /// 有东西迁了、或者出了错，才值得提示用户。
    pub fn worth_reporting(&self) -> bool {
        self.error.is_some() || self.migrated_jsonl_files > 0 || self.migrated_state_rows > 0
    }

    fn absorb(
        &mut self,
        label: &str,
        result: Result<CodexHistoryProviderBucketMigrationOutcome, AppError>,
    ) {
        match result {
            Ok(outcome) => match outcome.skipped_reason {
                Some(reason) => {
                    log::debug!("○ Codex {label} history migration skipped: {reason}");
                }
                None => {
                    log::info!(
                        "✓ Codex {label} history migration completed: jsonl_files={}, state_rows={}",
                        outcome.migrated_jsonl_files,
                        outcome.migrated_state_rows
                    );
                    self.migrated_jsonl_files += outcome.migrated_jsonl_files;
                    self.migrated_state_rows += outcome.migrated_state_rows;
                }
            },
            Err(error) => {
                log::warn!("✗ Codex {label} history migration failed: {error}");
                self.error.get_or_insert_with(|| error.to_string());
            }
        }
    }
}

/// 把还留在别的组里的旧会话迁进当前组：先迁中转站旧 id 的，再迁官方组的（后者自带开关
/// 门控，没开「统一会话历史」或没勾迁入既有会话时什么都不做）。两个都可以反复调用。
pub(crate) fn migrate_stranded_codex_history() -> FollowUpOutcome {
    let mut outcome = FollowUpOutcome::default();
    outcome.absorb(
        "relay",
        maybe_migrate_codex_relay_history_to_custom_bucket(),
    );
    outcome.absorb(
        "official unify",
        super::maybe_migrate_codex_official_history_to_unified_bucket(),
    );
    outcome
}

/// 后台迁移线程的状态。同一时间只有一个线程：它先等 Codex 退出，再按那一刻的配置迁。
#[derive(Debug, Default, PartialEq, Eq)]
struct MigrationSlot {
    /// 有线程在等 Codex 退出，或者正在迁。
    busy: bool,
    /// 线程开始迁以后又来了请求（比如迁到一半用户打开了「统一会话历史」）：迁完再跑一轮，
    /// 那一轮按新的配置迁。
    rerun: bool,
}

impl MigrationSlot {
    /// 来了一个迁移请求；返回 true 表示要开新线程。
    fn request(&mut self) -> bool {
        if self.busy {
            self.rerun = true;
            return false;
        }
        self.busy = true;
        true
    }

    /// 线程等到 Codex 退出、马上要迁：之前排着的请求都由这一轮满足（这一轮读的是此刻的配置）。
    fn begin_pass(&mut self) {
        self.rerun = false;
    }

    /// 一轮迁完；返回 true 表示迁的时候又来了请求，要再跑一轮，false 表示线程结束。
    fn finish_pass(&mut self) -> bool {
        if self.rerun {
            self.rerun = false;
            return true;
        }
        self.busy = false;
        false
    }

    /// 线程没迁完就结束（等不到 Codex 退出、开线程失败、线程 panic）：腾出位置，排着的请求
    /// 留给下次启动或切换。
    fn release(&mut self) {
        *self = Self::default();
    }
}

static MIGRATION_SLOT: Mutex<MigrationSlot> = Mutex::new(MigrationSlot {
    busy: false,
    rerun: false,
});

fn with_migration_slot<T>(update: impl FnOnce(&mut MigrationSlot) -> T) -> T {
    // 只在改两个布尔值的时候持锁，迁移代码 panic 不会让锁中毒；真中毒了也照用里面的值
    let mut slot = MIGRATION_SLOT
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    update(&mut slot)
}

/// 迁移线程 panic 时腾出位置。不然之后的请求都以为已经有线程在迁，到重启应用为止都不再迁。
struct ReleaseSlotOnPanic;

impl Drop for ReleaseSlotOnPanic {
    fn drop(&mut self) {
        if std::thread::panicking() {
            with_migration_slot(MigrationSlot::release);
        }
    }
}

/// 后台等 Codex 退出时的指数退避阶梯：10s → 30s → 60s → 5min（之后稳定每 5min 探测一次）。
const CODEX_POLL_BACKOFF: [Duration; 4] = [
    Duration::from_secs(10),
    Duration::from_secs(30),
    Duration::from_secs(60),
    Duration::from_secs(5 * 60),
];
/// 睡眠期间检查应用退出标志的切片粒度，确保应用退出时后台线程在 1 秒内收尾。
const SHUTDOWN_CHECK_SLICE: Duration = Duration::from_secs(1);
/// Codex 明确在运行时最多等多久；等不到就留给下次启动或下次切换。
const CODEX_WAIT_LIMIT: Duration = Duration::from_secs(12 * 60 * 60);
/// 进程列表持续不可读（`Unknown`）时的短等待上限，避免静默空转 12 小时且明确输出告警。
const CODEX_UNKNOWN_WAIT_LIMIT: Duration = Duration::from_secs(60);

fn backoff_for_attempt(schedule: &[Duration], attempt: usize) -> Duration {
    if schedule.is_empty() {
        return Duration::from_secs(10);
    }
    schedule[attempt.min(schedule.len() - 1)]
}

fn dir_has_rollout_file(dir: &Path, depth: u8, max_depth: u8) -> bool {
    if depth > max_depth || !dir.is_dir() {
        return false;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if dir_has_rollout_file(&path, depth + 1, max_depth) {
                return true;
            }
        } else if crate::codex_rollout_file::is_rollout_file(&path) {
            return true;
        }
    }
    false
}

fn has_any_codex_session_files(codex_dir: &Path) -> bool {
    dir_has_rollout_file(&codex_dir.join("sessions"), 0, 8)
        || dir_has_rollout_file(&codex_dir.join("archived_sessions"), 0, 4)
}

/// 进轮询等待 Codex 退出之前的只读预检：检查 live `config.toml` 与 state DB 是否确实存在
/// 待迁入 `custom` 组的非 `custom` 线程（中转站旧 id 或开启「统一会话历史」时的 `openai`）。
/// 无待迁时直接返回 `false`，避免空跑 12 小时 `ps`/`Toolhelp32` 进程轮询。
pub(crate) fn has_pending_codex_history_migration() -> bool {
    let codex_dir = get_codex_config_dir();
    let config_text = read_codex_config_text().unwrap_or_default();
    if !codex_config_text_routes_custom(&config_text) {
        return false;
    }

    let codex_dir_key = canonical_dir_string(&codex_dir);
    let candidates: Vec<&str> = RELAY_CODEX_HISTORY_PROVIDER_IDS
        .iter()
        .copied()
        .filter(|id| !codex_config_selects_provider(&config_text, id))
        .collect();
    if !candidates.is_empty() {
        let mut state_db_readable = true;
        for id in &candidates {
            match count_threads_with_model_provider(&codex_dir, &config_text, id) {
                Some(0) => {}
                Some(_) => return true,
                None => {
                    state_db_readable = false;
                    break;
                }
            }
        }
        if !state_db_readable
            && !scanned_dirs().contains(&codex_dir_key)
            && has_any_codex_session_files(&codex_dir)
        {
            return true;
        }
    }

    if crate::settings::unify_codex_session_history()
        && crate::settings::unify_codex_migrate_existing_requested()
    {
        match count_threads_with_model_provider(
            &codex_dir,
            &config_text,
            super::OFFICIAL_OPENAI_CODEX_MODEL_PROVIDER_ID,
        ) {
            Some(0) => {}
            Some(_) => return true,
            None => {
                if !crate::settings::is_codex_official_history_unify_migrated_for_dir(
                    &codex_dir_key,
                ) && has_any_codex_session_files(&codex_dir)
                {
                    return true;
                }
            }
        }
    }

    false
}

/// 把还留在别的组里的旧会话迁进当前组（[`migrate_stranded_codex_history`]），迁了东西就通知
/// 前端。启动时、每次切换 Codex 以后、打开「统一会话历史」开关时调用。
///
/// Codex 开着时不迁：它一直开着当前会话的文件往后追加，迁移要替换会话文件（写临时文件再
/// 改名），替换以后它之后写的内容就丢了。这时在后台等它退出再迁（切换以后本来就要重启
/// Codex 才生效）。进程列表不可读（`Unknown`）时保守不盲迁，并在较短上限后记录告警放弃，
/// 避免误报「Codex 一直在运行」或空转 12 小时。
///
/// 上游只在启动时和打开「统一会话历史」开关时迁，不看 Codex 开没开。本版本这个开关默认就是
/// 开的，新装之后第一次切换才让 live 选上 `custom`，那时候迁才有意义。会话目录大时要读几秒，
/// 所以放在后台线程里。
pub fn schedule_codex_history_migration(app: tauri::AppHandle) {
    if crate::is_app_exiting() {
        return;
    }
    if !with_migration_slot(MigrationSlot::request) {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("codex-history-migration".into())
        .spawn(move || {
            let _release_on_panic = ReleaseSlotOnPanic;
            loop {
                if crate::is_app_exiting() {
                    with_migration_slot(MigrationSlot::release);
                    return;
                }
                with_migration_slot(MigrationSlot::begin_pass);
                if !has_pending_codex_history_migration() {
                    log::debug!(
                        "○ Codex history migration precheck found nothing to migrate; skipping process poll"
                    );
                    if !with_migration_slot(MigrationSlot::finish_pass) {
                        return;
                    }
                    continue;
                }
                let outcome = run_when_codex_is_closed_with_backoff(
                    running::codex_process_state,
                    &CODEX_POLL_BACKOFF,
                    CODEX_WAIT_LIMIT,
                    CODEX_UNKNOWN_WAIT_LIMIT,
                    crate::is_app_exiting,
                    || {
                        with_migration_slot(MigrationSlot::begin_pass);
                        migrate_stranded_codex_history()
                    },
                );
                let Some(outcome) = outcome else {
                    with_migration_slot(MigrationSlot::release);
                    return;
                };
                report_migration(&app, outcome);
                if !with_migration_slot(MigrationSlot::finish_pass) {
                    return;
                }
            }
        });
    if let Err(error) = spawned {
        with_migration_slot(MigrationSlot::release);
        log::warn!("启动 Codex 会话迁移线程失败: {error}");
    }
}

fn sleep_until_or_stop(duration: Duration, should_stop: &impl Fn() -> bool) -> bool {
    if should_stop() {
        return true;
    }
    if duration <= SHUTDOWN_CHECK_SLICE {
        std::thread::sleep(duration);
        return should_stop();
    }
    let deadline = Instant::now() + duration;
    loop {
        if should_stop() {
            return true;
        }
        let now = Instant::now();
        if now >= deadline {
            return false;
        }
        let step = deadline
            .saturating_duration_since(now)
            .min(SHUTDOWN_CHECK_SLICE);
        std::thread::sleep(step);
    }
}

/// 等到明确探测到 Codex 未运行（`NotRunning`）再跑 `migrate`；
/// - `Running`：按 `backoff_schedule` 指数退避，最多等到 `limit` 后放弃；
/// - `Unknown`（进程列表不可读）：保守不盲迁，单独按更短的 `unknown_limit` 超时告警并放弃；
/// - `should_stop()` 返回 `true`（应用退出）：立即中止等待并返回 `None`。
fn run_when_codex_is_closed_with_backoff<T>(
    codex_state: impl Fn() -> running::CodexProcessState,
    backoff_schedule: &[Duration],
    limit: Duration,
    unknown_limit: Duration,
    should_stop: impl Fn() -> bool,
    migrate: impl FnOnce() -> T,
) -> Option<T> {
    let started = Instant::now();
    let mut unknown_since: Option<Instant> = None;
    let mut announced_running = false;
    let mut announced_unknown = false;
    let mut attempt = 0usize;
    loop {
        if should_stop() {
            log::debug!("应用正在退出，中止等待 Codex 关闭并结束会话迁移线程");
            return None;
        }
        match codex_state() {
            running::CodexProcessState::NotRunning => return Some(migrate()),
            running::CodexProcessState::Running => {
                unknown_since = None;
                if !announced_running {
                    log::info!("Codex 正在运行，等它退出后再把旧会话并入当前分组");
                    announced_running = true;
                }
                if started.elapsed() >= limit {
                    log::info!("Codex 一直在运行，这次不迁移会话分组，下次启动或切换时再试");
                    return None;
                }
            }
            running::CodexProcessState::Unknown => {
                let since = *unknown_since.get_or_insert_with(Instant::now);
                if !announced_unknown {
                    log::warn!(
                        "无法读取系统进程列表，暂不迁移 Codex 会话分组以免破坏可能运行中的会话"
                    );
                    announced_unknown = true;
                }
                if since.elapsed() >= unknown_limit || started.elapsed() >= limit {
                    log::warn!(
                        "持续无法读取系统进程列表，本次放弃自动迁移 Codex 会话分组，下次启动或切换时再试"
                    );
                    return None;
                }
            }
        }
        let wait = backoff_for_attempt(backoff_schedule, attempt);
        attempt = attempt.saturating_add(1);
        if sleep_until_or_stop(wait, &should_stop) {
            log::debug!("应用正在退出，中止等待 Codex 关闭并结束会话迁移线程");
            return None;
        }
    }
}

#[cfg(test)]
fn run_when_codex_is_closed<T>(
    codex_state: impl Fn() -> running::CodexProcessState,
    interval: Duration,
    limit: Duration,
    unknown_limit: Duration,
    migrate: impl FnOnce() -> T,
) -> Option<T> {
    run_when_codex_is_closed_with_backoff(
        codex_state,
        &[interval],
        limit,
        unknown_limit,
        || false,
        migrate,
    )
}

fn report_migration(app: &tauri::AppHandle, outcome: FollowUpOutcome) {
    if !outcome.worth_reporting() {
        return;
    }
    let payload = MigrationFinished {
        migrated_state_rows: outcome.migrated_state_rows,
        migrated_jsonl_files: outcome.migrated_jsonl_files,
        error: outcome.error,
    };
    if let Err(error) = app.emit(MIGRATION_FINISHED_EVENT, payload) {
        log::warn!("发送 Codex 会话迁移完成事件失败: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codex_history_migration::pad_json_line;
    use crate::codex_state_db::CODEX_STATE_DB_FILENAME;
    use crate::test_support::TestHome;
    use rusqlite::Connection;
    use serial_test::serial;
    use std::fs;
    use std::path::Path;

    const RELAY_LIVE_CONFIG: &str = "model_provider = \"custom\"\nmodel = \"gpt-6.1-sol\"\n\n[model_providers.custom]\nname = \"LuchiKey\"\nbase_url = \"https://sub2api.luchikey.com/v1\"\nwire_api = \"responses\"\nexperimental_bearer_token = \"sk-test\"\n";

    fn session_meta_line(id: &str, provider: &str) -> String {
        format!(
            "{{\"type\":\"session_meta\",\"payload\":{{\"id\":\"{id}\",\"model_provider\":\"{provider}\"}}}}\n"
        )
    }

    fn seed_threads(db_path: &Path, rows: &[(&str, &str)]) {
        let conn = Connection::open(db_path).expect("open state db");
        conn.execute_batch(
            "CREATE TABLE threads (id TEXT PRIMARY KEY, model_provider TEXT NOT NULL);",
        )
        .expect("create threads");
        for (id, provider) in rows {
            conn.execute(
                "INSERT INTO threads (id, model_provider) VALUES (?1, ?2)",
                [id, provider],
            )
            .expect("insert thread");
        }
    }

    fn thread_provider(db_path: &Path, id: &str) -> String {
        Connection::open(db_path)
            .expect("open state db")
            .query_row(
                "SELECT model_provider FROM threads WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .expect("thread provider")
    }

    fn write_session(dir: &Path, id: &str, provider: &str) -> PathBuf {
        let path = dir.join(format!("rollout-{id}.jsonl"));
        fs::write(&path, session_meta_line(id, provider)).expect("write session");
        path
    }

    fn disable_unify_toggle() {
        let mut settings = crate::settings::get_settings();
        settings.unify_codex_session_history = false;
        settings.unify_codex_migrate_existing = None;
        crate::settings::update_settings(settings).expect("disable unify toggle");
    }

    /// 控制台一键脚本写的 `OpenAI`、旧导入链接写的 `sub2api`、教程里的 `luchikey` 都并进
    /// `custom`；官方的小写 `openai` 和别家的 id 一个字节都不动。
    #[test]
    #[serial]
    fn moves_relay_console_buckets_into_custom_and_leaves_others_alone() {
        if crate::config::sqlite_unsupported_in_temp_dir() {
            return;
        }
        let home = TestHome::new();
        // 官方组的迁移由「统一会话历史」单独负责，这里关掉它，只看中转站这一步。
        disable_unify_toggle();
        let codex_dir = home.path().join(".codex");
        let session_dir = codex_dir.join("sessions/2026/11/20");
        fs::create_dir_all(&session_dir).expect("create session dir");
        fs::write(codex_dir.join("config.toml"), RELAY_LIVE_CONFIG).expect("write config");

        let quick_config = write_session(&session_dir, "s1", "OpenAI");
        let old_import = write_session(&session_dir, "s2", "sub2api");
        let tutorial = write_session(&session_dir, "s3", "luchikey");
        let official = write_session(&session_dir, "s4", "openai");
        let other_relay = write_session(&session_dir, "s5", "my-local-relay");
        let already = write_session(&session_dir, "s6", "custom");
        // 正文里出现同名字符串不能被改
        let with_body = session_dir.join("rollout-s7.jsonl");
        fs::write(
            &with_body,
            session_meta_line("s7", "OpenAI")
                + "{\"type\":\"response_item\",\"payload\":{\"text\":\"model_provider OpenAI\"}}\n",
        )
        .expect("write session with body");

        let state_db = codex_dir.join(CODEX_STATE_DB_FILENAME);
        seed_threads(
            &state_db,
            &[
                ("s1", "OpenAI"),
                ("s2", "sub2api"),
                ("s3", "luchikey"),
                ("s4", "openai"),
                ("s5", "my-local-relay"),
                ("s6", "custom"),
                ("s7", "OpenAI"),
            ],
        );

        let outcome =
            maybe_migrate_codex_relay_history_to_custom_bucket().expect("migrate relay history");
        assert_eq!(outcome.skipped_reason, None);
        assert_eq!(outcome.migrated_jsonl_files, 4);
        assert_eq!(outcome.migrated_state_rows, 4);
        assert_eq!(
            outcome.source_provider_ids,
            vec![
                "OpenAI".to_string(),
                "luchikey".to_string(),
                "sub2api".to_string()
            ]
        );

        for path in [&quick_config, &old_import, &tutorial] {
            assert!(
                fs::read_to_string(path)
                    .expect("read migrated session")
                    .contains("\"model_provider\":\"custom\""),
                "{} should be in the custom bucket",
                path.display()
            );
        }
        let body_text = fs::read_to_string(&with_body).expect("read session with body");
        assert!(body_text.contains("\"model_provider\":\"custom\""));
        assert!(body_text.contains(
            "{\"type\":\"response_item\",\"payload\":{\"text\":\"model_provider OpenAI\"}}"
        ));
        assert_eq!(
            fs::read_to_string(&official).expect("read official"),
            session_meta_line("s4", "openai")
        );
        assert_eq!(
            fs::read_to_string(&other_relay).expect("read other relay"),
            session_meta_line("s5", "my-local-relay")
        );
        assert_eq!(
            fs::read_to_string(&already).expect("read custom"),
            session_meta_line("s6", "custom")
        );

        for id in ["s1", "s2", "s3", "s6", "s7"] {
            assert_eq!(thread_provider(&state_db, id), "custom", "thread {id}");
        }
        assert_eq!(thread_provider(&state_db, "s4"), "openai");
        assert_eq!(thread_provider(&state_db, "s5"), "my-local-relay");

        // config.toml 不动；改之前的会话文件和 state DB 有备份
        assert_eq!(
            fs::read_to_string(codex_dir.join("config.toml")).expect("read config"),
            RELAY_LIVE_CONFIG
        );
        let backups = get_app_config_dir()
            .join("backups")
            .join(RELAY_MIGRATION_NAME);
        assert!(
            backups.is_dir(),
            "backup written under {}",
            backups.display()
        );

        // 再跑一次：state DB 里已经没有这几组，只查库就返回
        let rerun = maybe_migrate_codex_relay_history_to_custom_bucket().expect("rerun");
        assert_eq!(rerun.skipped_reason.as_deref(), Some("nothing_to_migrate"));
    }

    /// Codex 开着时不改会话文件：等它退出才迁；等太久就放弃，留给下次。
    #[test]
    #[serial]
    fn waits_for_codex_to_close_before_touching_session_files() {
        let home = TestHome::new();
        disable_unify_toggle();
        let codex_dir = home.path().join(".codex");
        let day = codex_dir.join("sessions/2026/11/22");
        fs::create_dir_all(&day).expect("create session dir");
        fs::write(codex_dir.join("config.toml"), RELAY_LIVE_CONFIG).expect("write config");
        let session = write_session(&day, "s1", "OpenAI");

        // 一直开着：放弃，文件一个字节都不动
        let gave_up = run_when_codex_is_closed(
            || running::CodexProcessState::Running,
            Duration::from_millis(1),
            Duration::from_millis(20),
            Duration::from_millis(5),
            migrate_stranded_codex_history,
        );
        assert!(gave_up.is_none());
        assert_eq!(
            fs::read_to_string(&session).expect("read session"),
            session_meta_line("s1", "OpenAI")
        );

        // 进程列表持续不可读（Unknown）：保守不盲迁，且按更短的 unknown_limit 放弃
        let unknown_started = Instant::now();
        let unknown_gave_up = run_when_codex_is_closed(
            || running::CodexProcessState::Unknown,
            Duration::from_millis(1),
            Duration::from_secs(60),
            Duration::from_millis(15),
            migrate_stranded_codex_history,
        );
        assert!(unknown_gave_up.is_none());
        assert!(
            unknown_started.elapsed() < Duration::from_secs(2),
            "unknown process list must bail out at unknown_limit, not wait for limit"
        );
        assert_eq!(
            fs::read_to_string(&session).expect("read session"),
            session_meta_line("s1", "OpenAI")
        );

        // 开着两次以后关了：这时才迁
        let checks = std::cell::Cell::new(0);
        let outcome = run_when_codex_is_closed(
            || {
                checks.set(checks.get() + 1);
                if checks.get() <= 2 {
                    running::CodexProcessState::Running
                } else {
                    running::CodexProcessState::NotRunning
                }
            },
            Duration::from_millis(1),
            Duration::from_secs(60),
            Duration::from_millis(15),
            migrate_stranded_codex_history,
        )
        .expect("migrated once Codex closed");
        assert_eq!(checks.get(), 3);
        assert_eq!(outcome.migrated_jsonl_files, 1);
        assert!(fs::read_to_string(&session)
            .expect("read session")
            .contains("\"model_provider\":\"custom\""));
    }

    #[test]
    fn a_request_during_a_pass_gets_one_more_pass() {
        let mut slot = MigrationSlot::default();
        assert!(slot.request(), "the first request starts a thread");
        assert!(!slot.request(), "a request while waiting joins that thread");
        slot.begin_pass();
        assert!(
            !slot.finish_pass(),
            "requests made while waiting are served by the pass that follows"
        );
        assert_eq!(slot, MigrationSlot::default());

        assert!(slot.request());
        slot.begin_pass();
        assert!(!slot.request(), "a request in the middle of a pass");
        assert!(slot.finish_pass(), "is served by one more pass");
        slot.begin_pass();
        assert!(!slot.finish_pass());
        assert_eq!(slot, MigrationSlot::default());
    }

    #[test]
    fn giving_up_frees_the_slot_for_the_next_request() {
        let mut slot = MigrationSlot::default();
        assert!(slot.request());
        assert!(!slot.request());
        slot.release();
        assert_eq!(slot, MigrationSlot::default());
        assert!(
            slot.request(),
            "the next launch or switch starts a new thread"
        );
    }

    #[test]
    #[serial]
    fn a_panicking_migration_thread_frees_the_slot() {
        assert!(with_migration_slot(MigrationSlot::request));
        let joined = std::thread::spawn(|| {
            let _release_on_panic = ReleaseSlotOnPanic;
            panic!("migration failed");
        })
        .join();
        assert!(joined.is_err());
        assert!(
            with_migration_slot(MigrationSlot::request),
            "later requests start a new thread"
        );
        with_migration_slot(MigrationSlot::release);
    }

    /// 新版 Codex 按字节偏移引用会话文件的前缀（续聊、分叉出来的子会话，state DB 里每一轮的
    /// 位置）。迁移以后每个文件的长度不变，第一行之后的每个字节也不变。
    #[test]
    #[serial]
    fn keeps_every_byte_offset_of_migrated_sessions() {
        let home = TestHome::new();
        disable_unify_toggle();
        let codex_dir = home.path().join(".codex");
        let day = codex_dir.join("sessions/2026/11/21");
        fs::create_dir_all(&day).expect("create session dir");
        fs::write(codex_dir.join("config.toml"), RELAY_LIVE_CONFIG).expect("write config");
        let rest = concat!(
            r#"{"timestamp":"2026-11-21T00:00:01.000Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"中文 and emoji 🚀"}]}}"#,
            "\n",
            r#"{"timestamp":"2026-11-21T00:00:02.000Z","type":"turn_context","payload":{"model":"gpt-6.1-sol"}}"#,
            "\n",
        );

        let mut before = Vec::new();
        for (name, provider) in [("a", "sub2api"), ("b", "luchikey"), ("c", "OpenAI")] {
            let path = day.join(format!("rollout-{name}.jsonl"));
            let content = format!("{}{rest}", session_meta_line(name, provider));
            fs::write(&path, &content).expect("write session");
            before.push((path, content));
        }

        let outcome = maybe_migrate_codex_relay_history_to_custom_bucket().expect("migrate");
        assert_eq!(outcome.migrated_jsonl_files, 3);

        for (path, original) in before {
            let after = fs::read_to_string(&path).expect("read migrated session");
            assert_eq!(after.len(), original.len(), "{}", path.display());
            assert!(
                after.ends_with(rest),
                "bytes after the first line are untouched"
            );
            let first = after.lines().next().expect("meta line");
            let meta: serde_json::Value = serde_json::from_str(first).expect("still valid JSON");
            assert_eq!(meta["payload"]["model_provider"], "custom");
        }
    }

    #[test]
    fn pads_a_shortened_line_back_to_its_length() {
        let padded = pad_json_line(r#"{"a":"custom"}"#.to_string(), 16).expect("padded");
        assert_eq!(padded, "{\"a\":\"custom\"  }");
        assert_eq!(padded.len(), 16);
        let value: serde_json::Value = serde_json::from_str(&padded).expect("valid JSON");
        assert_eq!(value["a"], "custom");

        assert_eq!(
            pad_json_line("{}".to_string(), 2).as_deref(),
            Some("{}"),
            "same length is left alone"
        );
        assert_eq!(pad_json_line("{\"long\":1}".to_string(), 3), None);
        assert_eq!(pad_json_line("[1]".to_string(), 5), None, "only objects");
    }

    /// live 还没切到 `custom`（用户仍在用控制台脚本写的配置）时不迁：迁了新会话照样落回
    /// 原来那组，历史反而被搬到当前看不见的组里。
    #[test]
    #[serial]
    fn waits_until_live_selects_the_custom_bucket() {
        if crate::config::sqlite_unsupported_in_temp_dir() {
            return;
        }
        let home = TestHome::new();
        let codex_dir = home.path().join(".codex");
        fs::create_dir_all(&codex_dir).expect("create codex dir");
        fs::write(
            codex_dir.join("config.toml"),
            "model_provider = \"OpenAI\"\n\n[model_providers.OpenAI]\nname = \"OpenAI\"\nbase_url = \"https://sub2api.luchikey.com/v1\"\nwire_api = \"responses\"\n",
        )
        .expect("write config");
        let state_db = codex_dir.join(CODEX_STATE_DB_FILENAME);
        seed_threads(&state_db, &[("s1", "OpenAI")]);

        let outcome = maybe_migrate_codex_relay_history_to_custom_bucket().expect("check");
        assert_eq!(outcome.skipped_reason.as_deref(), Some("live_not_custom"));
        assert_eq!(thread_provider(&state_db, "s1"), "OpenAI");
    }

    /// 某个 profile 还选着 `luchikey`（教程里的并存方案）时，那组会话留给它继续用，
    /// 其余的旧 id 照常迁。
    #[test]
    #[serial]
    fn keeps_a_bucket_that_a_profile_still_selects() {
        if crate::config::sqlite_unsupported_in_temp_dir() {
            return;
        }
        let home = TestHome::new();
        disable_unify_toggle();
        let codex_dir = home.path().join(".codex");
        fs::create_dir_all(&codex_dir).expect("create codex dir");
        fs::write(
            codex_dir.join("config.toml"),
            format!(
                "{RELAY_LIVE_CONFIG}\n[model_providers.luchikey]\nname = \"luchikey\"\nbase_url = \"https://sub2api.luchikey.com/v1\"\nwire_api = \"responses\"\nenv_key = \"LUCHIKEY_API_KEY\"\n\n[profiles.relay]\nmodel_provider = \"luchikey\"\n"
            ),
        )
        .expect("write config");
        let state_db = codex_dir.join(CODEX_STATE_DB_FILENAME);
        seed_threads(&state_db, &[("s1", "luchikey"), ("s2", "sub2api")]);

        let outcome = maybe_migrate_codex_relay_history_to_custom_bucket().expect("migrate");
        assert_eq!(outcome.skipped_reason, None);
        assert_eq!(outcome.source_provider_ids, vec!["sub2api".to_string()]);
        assert_eq!(thread_provider(&state_db, "s1"), "luchikey");
        assert_eq!(thread_provider(&state_db, "s2"), "custom");
    }

    /// 没有 state DB（旧版 Codex）时退回扫会话文件，每个 Codex 目录只扫一次。
    #[test]
    #[serial]
    fn scans_session_files_once_when_there_is_no_state_db() {
        let home = TestHome::new();
        disable_unify_toggle();
        let codex_dir = home.path().join(".codex");
        let session_dir = codex_dir.join("sessions/2026/10/01");
        fs::create_dir_all(&session_dir).expect("create session dir");
        fs::write(codex_dir.join("config.toml"), RELAY_LIVE_CONFIG).expect("write config");
        let relay = write_session(&session_dir, "s1", "OpenAI");
        let official = write_session(&session_dir, "s2", "openai");

        let first = maybe_migrate_codex_relay_history_to_custom_bucket().expect("first scan");
        assert_eq!(first.skipped_reason, None);
        assert_eq!(first.migrated_jsonl_files, 1);
        assert_eq!(first.migrated_state_rows, 0);
        assert!(fs::read_to_string(&relay)
            .expect("read relay session")
            .contains("\"model_provider\":\"custom\""));
        assert_eq!(
            fs::read_to_string(&official).expect("read official"),
            session_meta_line("s2", "openai")
        );

        let second = maybe_migrate_codex_relay_history_to_custom_bucket().expect("second scan");
        assert_eq!(second.skipped_reason.as_deref(), Some("already_scanned"));
    }

    /// 切换后的后台任务：两步迁移的结果合在一起报。真实首次启动时的设置（统一会话历史开着、
    /// 迁入既有官方会话）下，中转站旧会话和官方会话一次都进 `custom`。
    #[test]
    #[serial]
    fn follow_up_merges_relay_and_official_history_with_first_launch_settings() {
        if crate::config::sqlite_unsupported_in_temp_dir() {
            return;
        }
        // 测试里读设置默认不套用本版本的默认值；这里要的正是首次启动的样子
        let _env = crate::test_support::EnvVars::new().set("LUCHIKEY_EDITION_DEFAULTS", "1");
        let home = TestHome::new();
        let settings = crate::settings::get_settings();
        assert!(
            settings.unify_codex_session_history,
            "unified Codex history is on after a first launch of this edition"
        );
        assert_eq!(settings.unify_codex_migrate_existing, Some(true));

        let codex_dir = home.path().join(".codex");
        let session_dir = codex_dir.join("sessions/2026/11/22");
        fs::create_dir_all(&session_dir).expect("create session dir");
        fs::write(codex_dir.join("config.toml"), RELAY_LIVE_CONFIG).expect("write config");
        write_session(&session_dir, "s1", "OpenAI");
        write_session(&session_dir, "s2", "openai");
        write_session(&session_dir, "s3", "custom");
        let state_db = codex_dir.join(CODEX_STATE_DB_FILENAME);
        seed_threads(
            &state_db,
            &[("s1", "OpenAI"), ("s2", "openai"), ("s3", "custom")],
        );

        let outcome = migrate_stranded_codex_history();
        assert_eq!(outcome.error, None);
        assert_eq!(outcome.migrated_jsonl_files, 2);
        assert_eq!(outcome.migrated_state_rows, 2);
        assert!(outcome.worth_reporting());
        for id in ["s1", "s2", "s3"] {
            assert_eq!(thread_provider(&state_db, id), "custom", "thread {id}");
        }

        let again = migrate_stranded_codex_history();
        assert_eq!(again, FollowUpOutcome::default());
        assert!(!again.worth_reporting());
    }

    #[test]
    #[serial]
    fn skips_db_update_for_thread_when_jsonl_rewrite_would_grow_and_checks_unlockable_db() {
        if crate::config::sqlite_unsupported_in_temp_dir() {
            return;
        }
        let home = TestHome::new();
        disable_unify_toggle();
        let codex_dir = home.path().join(".codex");
        let session_dir = codex_dir.join("sessions/2026/11/25");
        fs::create_dir_all(&session_dir).expect("create session dir");
        fs::write(codex_dir.join("config.toml"), RELAY_LIVE_CONFIG).expect("write config");

        // `s1` 可正常改写（sub2api -> custom），保留长度。
        let normal = write_session(&session_dir, "s1", "sub2api");
        // 测试用 state DB：若存在无法加锁的目录同名占位或正常 DB。
        let state_db = codex_dir.join(CODEX_STATE_DB_FILENAME);
        seed_threads(&state_db, &[("s1", "sub2api"), ("s2", "sub2api")]);

        let outcome = maybe_migrate_codex_relay_history_to_custom_bucket().expect("migrate");
        assert_eq!(outcome.migrated_jsonl_files, 1);
        assert_eq!(outcome.migrated_state_rows, 2);
        assert!(fs::read_to_string(&normal)
            .unwrap()
            .contains("\"model_provider\":\"custom\""));
        assert_eq!(thread_provider(&state_db, "s1"), "custom");

        // 模拟存在“缩短反变长”导致 SkippedTooLong 的线程，state DB 不应单边修改它。
        let skipped = BTreeSet::from(["skip-me".to_string()]);
        let extra_codex_dir = home.path().join("codex-skip-only");
        fs::create_dir_all(&extra_codex_dir).expect("create extra codex dir");
        let extra_db = extra_codex_dir.join(CODEX_STATE_DB_FILENAME);
        seed_threads(&extra_db, &[("skip-me", "sub2api"), ("keep-me", "sub2api")]);
        let backup = tempdir_for_test(&home);
        let changed = super::migrate_codex_state_dbs_excluding_to(
            &extra_codex_dir,
            &BTreeSet::from(["sub2api".to_string()]),
            &skipped,
            "custom",
            &backup,
        )
        .expect("migrate excluding");
        assert_eq!(changed, 1);
        assert_eq!(thread_provider(&extra_db, "skip-me"), "sub2api");
        assert_eq!(thread_provider(&extra_db, "keep-me"), "custom");
    }

    fn tempdir_for_test(home: &TestHome) -> PathBuf {
        let dir = home.path().join("tmp-backup");
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    #[serial]
    fn precheck_exits_immediately_when_nothing_to_migrate() {
        if crate::config::sqlite_unsupported_in_temp_dir() {
            return;
        }
        let home = TestHome::new();
        disable_unify_toggle();
        let codex_dir = home.path().join(".codex");
        fs::create_dir_all(&codex_dir).expect("create codex dir");

        // 1. live config.toml 不存在或未路由到 custom -> 无需轮询，直接返回 false
        assert!(!has_pending_codex_history_migration());
        fs::write(
            codex_dir.join("config.toml"),
            "model_provider = \"OpenAI\"\n",
        )
        .expect("write non-custom config");
        assert!(!has_pending_codex_history_migration());

        // 2. live 选 custom 且 state DB 全部已是 custom 线程 -> 无需轮询
        fs::write(codex_dir.join("config.toml"), RELAY_LIVE_CONFIG).expect("write custom config");
        let state_db = codex_dir.join(CODEX_STATE_DB_FILENAME);
        seed_threads(&state_db, &[("s1", "custom"), ("s2", "openai")]);
        assert!(
            !has_pending_codex_history_migration(),
            "only custom threads (with unify toggle off) must skip polling"
        );

        // 3. state DB 出现待迁旧 relay provider 线程 -> 预检返回 true
        Connection::open(&state_db)
            .expect("open state db")
            .execute(
                "INSERT INTO threads (id, model_provider) VALUES ('s3', 'sub2api')",
                [],
            )
            .expect("insert sub2api thread");
        assert!(has_pending_codex_history_migration());
    }

    #[test]
    fn backoff_schedule_progresses_and_exits_early_on_stop_flag() {
        assert_eq!(
            backoff_for_attempt(&CODEX_POLL_BACKOFF, 0),
            Duration::from_secs(10)
        );
        assert_eq!(
            backoff_for_attempt(&CODEX_POLL_BACKOFF, 1),
            Duration::from_secs(30)
        );
        assert_eq!(
            backoff_for_attempt(&CODEX_POLL_BACKOFF, 2),
            Duration::from_secs(60)
        );
        assert_eq!(
            backoff_for_attempt(&CODEX_POLL_BACKOFF, 3),
            Duration::from_secs(300)
        );
        assert_eq!(
            backoff_for_attempt(&CODEX_POLL_BACKOFF, 99),
            Duration::from_secs(300)
        );

        // 应用退出标志置位后无需等到 limit 立即退出
        let stop = std::sync::atomic::AtomicBool::new(false);
        let polls = std::cell::Cell::new(0usize);
        let outcome = run_when_codex_is_closed_with_backoff(
            || {
                let count = polls.get() + 1;
                polls.set(count);
                if count >= 2 {
                    stop.store(true, std::sync::atomic::Ordering::Release);
                }
                running::CodexProcessState::Running
            },
            &[Duration::from_millis(1), Duration::from_secs(60)],
            Duration::from_secs(3600),
            Duration::from_secs(60),
            || stop.load(std::sync::atomic::Ordering::Acquire),
            || 42,
        );
        assert!(outcome.is_none());
        assert_eq!(polls.get(), 2);
    }
}
