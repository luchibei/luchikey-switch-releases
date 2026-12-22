use crate::config::atomic_write_private;
use crate::error::AppError;
use chrono::Utc;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

const MAX_BACKUPS: usize = 10;
static BACKUP_NONCE: AtomicU64 = AtomicU64::new(0);

/// 配置导入导出相关业务逻辑
pub struct ConfigService;

impl ConfigService {
    /// 为历史遗留的 `config.json` 创建备份，返回备份 ID（若文件不存在则返回空字符串）。
    /// 注：当前版本的主数据已迁移至 SQLite（`luchikey-switch.db`），此方法仅作为兼容/测试辅助保留。
    ///
    /// 使用毫秒时间戳 + 单调递增序号防同秒/同毫秒碰撞，并通过 `atomic_write_private`
    /// 原子落盘（临时文件 + 重命名，Unix 收紧为 0600 私有权限）。
    pub fn create_backup(config_path: &Path) -> Result<String, AppError> {
        if !config_path.exists() {
            return Ok(String::new());
        }

        let backup_dir = config_path
            .parent()
            .ok_or_else(|| AppError::Config("Invalid config path".into()))?
            .join("backups");

        fs::create_dir_all(&backup_dir).map_err(|e| AppError::io(&backup_dir, e))?;

        let timestamp = Utc::now().format("%Y%m%d_%H%M%S_%3f");
        let (backup_id, backup_path) = loop {
            let nonce = BACKUP_NONCE.fetch_add(1, Ordering::Relaxed);
            let candidate_id = format!("backup_{timestamp}_{nonce:04}");
            let candidate_path = backup_dir.join(format!("{candidate_id}.json"));
            if !candidate_path.exists() {
                break (candidate_id, candidate_path);
            }
        };

        let contents = fs::read(config_path).map_err(|e| AppError::io(config_path, e))?;
        atomic_write_private(&backup_path, &contents)?;

        Self::cleanup_old_backups(&backup_dir, MAX_BACKUPS)?;

        Ok(backup_id)
    }

    fn cleanup_old_backups(backup_dir: &Path, retain: usize) -> Result<(), AppError> {
        if retain == 0 {
            return Ok(());
        }

        let entries = match fs::read_dir(backup_dir) {
            Ok(iter) => iter
                .filter_map(|entry| entry.ok())
                .filter(|entry| {
                    entry
                        .path()
                        .extension()
                        .map(|ext| ext == "json")
                        .unwrap_or(false)
                })
                .collect::<Vec<_>>(),
            Err(_) => return Ok(()),
        };

        if entries.len() <= retain {
            return Ok(());
        }

        let remove_count = entries.len().saturating_sub(retain);
        let mut sorted = entries;

        sorted.sort_by(|a, b| {
            let a_time = a.metadata().and_then(|m| m.modified()).ok();
            let b_time = b.metadata().and_then(|m| m.modified()).ok();
            a_time
                .cmp(&b_time)
                .then_with(|| a.file_name().cmp(&b.file_name()))
        });

        for entry in sorted.into_iter().take(remove_count) {
            if let Err(err) = fs::remove_file(entry.path()) {
                log::warn!(
                    "Failed to remove old backup {}: {}",
                    entry.path().display(),
                    err
                );
            }
        }

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_backup_is_atomic_and_avoids_same_second_collisions() {
        let dir = tempfile::tempdir().unwrap();
        let config_path = dir.path().join("config.json");

        fs::write(&config_path, r#"{"version":1}"#).unwrap();
        let id1 = ConfigService::create_backup(&config_path).expect("first backup");

        fs::write(&config_path, r#"{"version":2}"#).unwrap();
        let id2 = ConfigService::create_backup(&config_path).expect("second backup");

        assert_ne!(
            id1, id2,
            "rapid same-second backups must produce distinct IDs"
        );

        let backups_dir = dir.path().join("backups");
        let path1 = backups_dir.join(format!("{id1}.json"));
        let path2 = backups_dir.join(format!("{id2}.json"));
        assert_eq!(fs::read_to_string(&path1).unwrap(), r#"{"version":1}"#);
        assert_eq!(fs::read_to_string(&path2).unwrap(), r#"{"version":2}"#);

        // No temporary staging files left behind in backups/.
        let files: Vec<String> = fs::read_dir(&backups_dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(files.len(), 2);
        assert!(files.iter().all(|name| name.ends_with(".json")));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path2).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "backup must be 0600 on Unix");
        }
    }
}
