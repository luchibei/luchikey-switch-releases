#[cfg(not(target_os = "windows"))]
use super::env_checker::allowed_shell_config_paths;
use super::env_checker::{is_valid_conflict_var_name, EnvConflict};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[cfg(target_os = "windows")]
use winreg::enums::*;
#[cfg(target_os = "windows")]
use winreg::RegKey;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub backup_path: String,
    pub timestamp: String,
    pub conflicts: Vec<EnvConflict>,
}

#[cfg(target_os = "windows")]
#[link(name = "user32")]
unsafe extern "system" {
    fn SendMessageTimeoutW(
        hwnd: isize,
        msg: u32,
        wparam: usize,
        lparam: isize,
        flags: u32,
        timeout: u32,
        lpdw_result: *mut usize,
    ) -> isize;
}

#[cfg(target_os = "windows")]
fn broadcast_env_change() {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    const HWND_BROADCAST: isize = -1;
    const WM_SETTINGCHANGE: u32 = 0x001A;
    const SMTO_ABORTIFHUNG: u32 = 0x0002;

    let wide: Vec<u16> = OsStr::new("Environment")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut result: usize = 0;
    unsafe {
        let _ = SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            0,
            wide.as_ptr() as isize,
            SMTO_ABORTIFHUNG,
            5000,
            &mut result,
        );
    }
}

#[cfg(not(target_os = "windows"))]
fn is_allowed_shell_config_path_strict(path: &Path) -> Result<PathBuf, String> {
    let meta = fs::symlink_metadata(path)
        .map_err(|e| format!("无法访问配置文件 {}: {e}", path.display()))?;
    if meta.file_type().is_symlink() || !meta.file_type().is_file() {
        return Err(format!("拒绝修改符号链接或非常规文件: {}", path.display()));
    }
    let canonical = path
        .canonicalize()
        .map_err(|e| format!("无法解析配置文件路径 {}: {e}", path.display()))?;
    let allowed = allowed_shell_config_paths();
    let matched = allowed.iter().any(|candidate| {
        Path::new(candidate)
            .canonicalize()
            .is_ok_and(|c| c == canonical)
    });
    if !matched {
        return Err(format!("拒绝修改非白名单配置文件: {}", path.display()));
    }
    Ok(canonical)
}

/// Delete environment variables with automatic backup
pub fn delete_env_vars(conflicts: Vec<EnvConflict>) -> Result<BackupInfo, String> {
    for conflict in &conflicts {
        if !is_valid_conflict_var_name(&conflict.var_name) {
            return Err(format!(
                "不允许删除受保护或无关的环境变量: {}",
                conflict.var_name
            ));
        }
        #[cfg(not(target_os = "windows"))]
        if conflict.source_type == "file" {
            let file_path = parse_file_source_path(&conflict.source_path)?;
            let _ = is_allowed_shell_config_path_strict(Path::new(file_path))?;
        }
    }

    // Step 1: Create backup
    let backup_info = create_backup(&conflicts)?;

    // Step 2: Delete variables
    #[cfg(target_os = "windows")]
    let mut deleted_system_var = false;
    for conflict in &conflicts {
        match delete_single_env(conflict) {
            Ok(_) =>
            {
                #[cfg(target_os = "windows")]
                if conflict.source_type == "system" {
                    deleted_system_var = true;
                }
            }
            Err(e) => {
                #[cfg(target_os = "windows")]
                if deleted_system_var {
                    broadcast_env_change();
                }
                // If deletion fails, we keep the backup but return error
                return Err(format!(
                    "删除环境变量失败: {}. 备份已保存到: {}",
                    e, backup_info.backup_path
                ));
            }
        }
    }
    #[cfg(target_os = "windows")]
    if deleted_system_var {
        broadcast_env_change();
    }

    Ok(backup_info)
}

/// Create backup file before deletion
fn create_backup(conflicts: &[EnvConflict]) -> Result<BackupInfo, String> {
    // Get backup directory
    let backup_dir = backup_dir()?;
    fs::create_dir_all(&backup_dir).map_err(|e| format!("创建备份目录失败: {e}"))?;

    // Generate backup file name with timestamp
    let timestamp = Utc::now().format("%Y%m%d_%H%M%S").to_string();
    let backup_file = backup_dir.join(format!("env-backup-{timestamp}.json"));

    // Create backup data
    let backup_info = BackupInfo {
        backup_path: backup_file.to_string_lossy().to_string(),
        timestamp: timestamp.clone(),
        conflicts: conflicts.to_vec(),
    };

    // Write backup file with private permissions (0600 on Unix)
    let json = serde_json::to_string_pretty(&backup_info)
        .map_err(|e| format!("序列化备份数据失败: {e}"))?;

    crate::config::atomic_write_private(&backup_file, json.as_bytes())
        .map_err(|e| format!("写入备份文件失败: {e}"))?;

    Ok(backup_info)
}

/// Get backup directory path
pub(crate) fn backup_dir() -> Result<PathBuf, String> {
    Ok(crate::config::get_home_dir()
        .join(".luchikey-switch")
        .join("backups"))
}

/// Delete a single environment variable
#[cfg(target_os = "windows")]
fn delete_single_env(conflict: &EnvConflict) -> Result<(), String> {
    if !is_valid_conflict_var_name(&conflict.var_name) {
        return Err(format!(
            "不允许删除受保护或无关的环境变量: {}",
            conflict.var_name
        ));
    }
    match conflict.source_type.as_str() {
        "system" => {
            if conflict.source_path.contains("HKEY_CURRENT_USER") {
                let hkcu = RegKey::predef(HKEY_CURRENT_USER)
                    .open_subkey_with_flags("Environment", KEY_ALL_ACCESS)
                    .map_err(|e| format!("打开注册表失败: {}", e))?;

                hkcu.delete_value(&conflict.var_name)
                    .map_err(|e| format!("删除注册表项失败: {}", e))?;
            } else if conflict.source_path.contains("HKEY_LOCAL_MACHINE") {
                let hklm = RegKey::predef(HKEY_LOCAL_MACHINE)
                    .open_subkey_with_flags(
                        "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
                        KEY_ALL_ACCESS,
                    )
                    .map_err(|e| format!("打开系统注册表失败 (需要管理员权限): {}", e))?;

                hklm.delete_value(&conflict.var_name)
                    .map_err(|e| format!("删除系统注册表项失败: {}", e))?;
            }
            Ok(())
        }
        "file" => Err("Windows 系统不应该有文件类型的环境变量".to_string()),
        _ => Err(format!("未知的环境变量来源类型: {}", conflict.source_type)),
    }
}

#[cfg(not(target_os = "windows"))]
fn parse_file_source_path(source_path: &str) -> Result<&str, String> {
    let (file_path, line_num) = source_path
        .rsplit_once(':')
        .ok_or_else(|| "无效的文件路径格式".to_string())?;

    if file_path.is_empty() {
        return Err("无效的文件路径格式".to_string());
    }

    line_num
        .parse::<usize>()
        .map_err(|_| "无效的文件路径格式".to_string())?;

    Ok(file_path)
}

#[cfg(not(target_os = "windows"))]
fn is_known_shell_config_filename(path: &Path) -> bool {
    matches!(
        path.file_name().and_then(|name| name.to_str()),
        Some(
            ".bashrc"
                | ".bash_profile"
                | ".zshrc"
                | ".zprofile"
                | ".profile"
                | "profile"
                | "bashrc"
        )
    )
}

#[cfg(not(target_os = "windows"))]
fn delete_single_env(conflict: &EnvConflict) -> Result<(), String> {
    if !is_valid_conflict_var_name(&conflict.var_name) {
        return Err(format!(
            "不允许删除受保护或无关的环境变量: {}",
            conflict.var_name
        ));
    }
    match conflict.source_type.as_str() {
        "file" => {
            // Parse file path and line number from source_path (format: "path:line")
            let file_path = parse_file_source_path(&conflict.source_path)?;
            let path = Path::new(file_path);
            let meta =
                fs::symlink_metadata(path).map_err(|e| format!("无法访问文件 {file_path}: {e}"))?;
            if meta.file_type().is_symlink() || !meta.file_type().is_file() {
                return Err(format!("拒绝修改符号链接或非常规文件: {file_path}"));
            }
            if !is_known_shell_config_filename(path) {
                return Err(format!("拒绝修改非 shell 配置文件: {file_path}"));
            }

            // Read file content
            let content = fs::read_to_string(file_path)
                .map_err(|e| format!("读取文件失败 {file_path}: {e}"))?;
            let had_trailing_newline = content.ends_with('\n');

            // Filter out lines defining the conflicting environment variable
            let new_content: Vec<String> = content
                .lines()
                .filter(|line| {
                    let trimmed = line.trim();
                    let export_line = trimmed.strip_prefix("export ").unwrap_or(trimmed);

                    // Check if this line sets the target variable
                    if let Some(eq_pos) = export_line.find('=') {
                        let var_name = export_line[..eq_pos].trim();
                        var_name != conflict.var_name
                    } else {
                        true
                    }
                })
                .map(|s| s.to_string())
                .collect();

            let mut updated = new_content.join("\n");
            if had_trailing_newline && !updated.is_empty() {
                updated.push('\n');
            }

            // Atomically write back to file (preserving trailing newline)
            crate::config::atomic_write(path, updated.as_bytes())
                .map_err(|e| format!("写入文件失败 {file_path}: {e}"))?;

            Ok(())
        }
        "system" => {
            // On Unix, we can't directly delete process environment variables
            Ok(())
        }
        _ => Err(format!("未知的环境变量来源类型: {}", conflict.source_type)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(target_os = "windows"))]
    use tempfile::tempdir;

    #[test]
    fn test_backup_dir_creation() {
        let backup_dir = backup_dir();
        assert!(backup_dir.is_ok());
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn file_source_path_parser_preserves_colons_in_path() {
        assert_eq!(
            parse_file_source_path("/tmp/cc:test/.zshrc:8"),
            Ok("/tmp/cc:test/.zshrc")
        );
        assert!(parse_file_source_path("/tmp/.zshrc:not-a-line").is_err());
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn delete_file_env_with_colon_in_path() {
        let temp = tempdir().expect("create temp directory");
        let colon_dir = temp.path().join("foo:bar");
        fs::create_dir(&colon_dir).expect("create colon directory");
        let file_path = colon_dir.join(".zshrc");
        fs::write(&file_path, "export OPENAI_API_KEY=original\n").expect("write shell config");

        let conflict = EnvConflict {
            var_name: "OPENAI_API_KEY".to_string(),
            var_value: "original".to_string(),
            source_type: "file".to_string(),
            source_path: format!("{}:1", file_path.display()),
        };

        delete_single_env(&conflict).expect("delete variable from shell config");
        let deleted = fs::read_to_string(&file_path).expect("read updated shell config");
        assert!(!deleted.contains("OPENAI_API_KEY"));
    }
}
