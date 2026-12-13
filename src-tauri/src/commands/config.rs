use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::app_config::AppType;
use crate::codex_config;
use crate::config::{self, ConfigStatus};
use crate::store::AppState;

use std::str::FromStr;

#[tauri::command]
pub async fn get_config_status(
    state: State<'_, AppState>,
    app: String,
) -> Result<ConfigStatus, String> {
    match AppType::from_str(&app)? {
        AppType::Claude => Ok(config::get_claude_config_status()),
        AppType::ClaudeDesktop => {
            let status = crate::claude_desktop_config::get_status(
                state.db.as_ref(),
                state.proxy_service.is_running().await,
            )?;
            Ok(ConfigStatus {
                exists: status.configured,
                path: status.config_library_path.unwrap_or_default(),
            })
        }
        AppType::Codex => {
            let auth_path = codex_config::get_codex_auth_path();
            let config_text = codex_config::read_codex_config_text().unwrap_or_default();
            let exists = auth_path.exists() || !config_text.trim().is_empty();
            let path = codex_config::get_codex_config_dir()
                .to_string_lossy()
                .to_string();

            Ok(ConfigStatus { exists, path })
        }
        AppType::Gemini => {
            let env_path = crate::gemini_config::get_gemini_env_path();
            let exists = env_path.exists();
            let path = crate::gemini_config::get_gemini_dir()
                .to_string_lossy()
                .to_string();

            Ok(ConfigStatus { exists, path })
        }
        AppType::GrokBuild => {
            let config_path = crate::grok_config::get_grok_config_path();
            let exists = config_path.exists();
            let path = crate::grok_config::get_grok_config_dir()
                .to_string_lossy()
                .to_string();

            Ok(ConfigStatus { exists, path })
        }
        AppType::OpenCode => {
            let config_path = crate::opencode_config::get_opencode_config_path()?;
            let exists = config_path.try_exists().map_err(|e| e.to_string())?;
            let path = crate::opencode_config::get_opencode_dir()
                .to_string_lossy()
                .to_string();

            Ok(ConfigStatus { exists, path })
        }
        AppType::OpenClaw => {
            let config_path = crate::openclaw_config::get_openclaw_config_path();
            let exists = config_path.exists();
            let path = crate::openclaw_config::get_openclaw_dir()
                .to_string_lossy()
                .to_string();

            Ok(ConfigStatus { exists, path })
        }
        AppType::Hermes => {
            let config_path = crate::hermes_config::get_hermes_config_path();
            let exists = config_path.exists();
            let path = crate::hermes_config::get_hermes_dir()
                .to_string_lossy()
                .to_string();

            Ok(ConfigStatus { exists, path })
        }
        AppType::Dsh => {
            let file = crate::dsh_config::config_path();
            Ok(ConfigStatus {
                exists: file.exists(),
                path: file.to_string_lossy().to_string(),
            })
        }
        AppType::Kimi => {
            let file = crate::kimi_config::config_path();
            Ok(ConfigStatus {
                exists: file.exists(),
                path: file.to_string_lossy().to_string(),
            })
        }
        AppType::Mcode => {
            let file = crate::mcode_config::config_path();
            Ok(ConfigStatus {
                exists: file.exists(),
                path: file.parent().unwrap().to_string_lossy().into_owned(),
            })
        }
        AppType::Pi => {
            let config_path = crate::pi_config::get_pi_models_path()?;
            let path = crate::pi_config::get_pi_agent_dir()?
                .to_string_lossy()
                .to_string();
            Ok(ConfigStatus {
                exists: config_path.exists(),
                path,
            })
        }
        AppType::Agy => Ok(crate::agy_config::config_status()),
        AppType::Omp => {
            let config_path = crate::omp_config::get_omp_models_path()?;
            let path = crate::omp_config::get_omp_agent_dir()?
                .to_string_lossy()
                .to_string();
            Ok(ConfigStatus {
                exists: config_path.exists(),
                path,
            })
        }
        AppType::Copilot => {
            let dir = crate::copilot_config::copilot_dir();
            Ok(ConfigStatus {
                exists: dir.exists(),
                path: dir.to_string_lossy().into_owned(),
            })
        }
        AppType::WorkBuddy => {
            let directory = crate::workbuddy_config::data_dir();
            Ok(ConfigStatus {
                exists: directory.join("models.json").exists()
                    || crate::workbuddy_config::dir_has_workbuddy_data(&directory),
                path: directory.to_string_lossy().into_owned(),
            })
        }
        AppType::Codebuddy => Ok(ConfigStatus {
            exists: crate::codebuddy_config::config_path().exists()
                || crate::codebuddy_config::settings_path().exists(),
            path: crate::codebuddy_config::data_dir()
                .to_string_lossy()
                .into_owned(),
        }),
        AppType::Qoder => {
            let directory = crate::qoder_config::data_dir(crate::qoder_config::current_edition());
            Ok(ConfigStatus {
                exists: directory.join("settings.json").exists(),
                path: directory.to_string_lossy().into_owned(),
            })
        }
        AppType::ZCode => {
            let provider_config = crate::zcode_config::get_zcode_provider_config_path();
            Ok(ConfigStatus {
                exists: provider_config.exists(),
                path: crate::zcode_config::get_zcode_dir()
                    .to_string_lossy()
                    .into_owned(),
            })
        }
    }
}

/// 本机有没有装这个桌面应用（只查应用本体，不看配置文件）。
#[tauri::command]
pub async fn is_desktop_app_installed(app: String) -> Result<bool, String> {
    match AppType::from_str(&app)? {
        AppType::WorkBuddy => {
            let edition = crate::workbuddy_config::current_edition();
            tokio::task::spawn_blocking(move || crate::workbuddy_config::is_app_installed(edition))
                .await
                .map_err(|e| format!("检测 {} 失败: {e}", edition.display_name()))
        }
        AppType::ZCode => tokio::task::spawn_blocking(|| crate::desktop_app::is_installed("ZCode"))
            .await
            .map_err(|e| format!("检测 ZCode 失败: {e}")),
        other => Err(format!("{} 不支持桌面应用检测", other.as_str())),
    }
}

#[tauri::command]
pub async fn get_agy_desktop_status() -> Result<crate::agy_config::AgyDesktopStatus, String> {
    tokio::task::spawn_blocking(crate::agy_config::desktop_status)
        .await
        .map_err(|e| format!("检测 Antigravity 桌面应用失败: {e}"))
}

/// 开着网关、会压过 CC Switch 设置的 Antigravity 系统级配置的路径；没有则为 `None`。
/// 只返回路径，文件里的地址和 Key 不出后端。
#[tauri::command]
pub async fn get_agy_admin_gateway_path() -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(|| {
        crate::agy_config::admin_gateway_path().map(|path| path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| format!("检测 Antigravity 系统级配置失败: {e}"))
}

#[tauri::command]
pub async fn get_config_dir(
    app: String,
    qoder_edition: Option<crate::qoder_config::QoderEdition>,
    workbuddy_edition: Option<crate::workbuddy_config::WorkBuddyEdition>,
) -> Result<String, String> {
    if app == "qoder" {
        if let Some(edition) = qoder_edition {
            return Ok(crate::qoder_config::data_dir(edition)
                .to_string_lossy()
                .into_owned());
        }
    }
    if app == "workbuddy" {
        if let Some(edition) = workbuddy_edition {
            return Ok(crate::workbuddy_config::data_dir_for(edition)
                .to_string_lossy()
                .into_owned());
        }
    }
    Ok(app_config_dir(&app)?.to_string_lossy().to_string())
}

/// 每个应用的配置目录（设置页显示的默认/生效路径）。
fn app_config_dir(app: &str) -> Result<std::path::PathBuf, String> {
    let dir = match AppType::from_str(app)? {
        AppType::Claude => config::get_claude_config_dir(),
        AppType::ClaudeDesktop => crate::claude_desktop_config::get_config_library_path()?,
        AppType::Codex => codex_config::get_codex_config_dir(),
        AppType::Gemini => crate::gemini_config::get_gemini_dir(),
        AppType::GrokBuild => crate::grok_config::get_grok_config_dir(),
        AppType::OpenCode => crate::opencode_config::get_opencode_dir(),
        AppType::OpenClaw => crate::openclaw_config::get_openclaw_dir(),
        AppType::Hermes => crate::hermes_config::get_hermes_dir(),
        AppType::Pi => crate::pi_config::get_pi_agent_dir()?,
        AppType::Dsh => crate::dsh_config::data_dir(),
        AppType::Kimi => crate::kimi_config::data_dir(),
        AppType::Omp => crate::omp_config::get_omp_agent_dir()?,
        AppType::Mcode => crate::mcode_config::config_path()
            .parent()
            .unwrap()
            .to_path_buf(),
        AppType::Agy => crate::agy_config::effective_config_dir(),
        AppType::Copilot => crate::copilot_config::copilot_dir(),
        AppType::WorkBuddy => crate::workbuddy_config::data_dir(),
        AppType::Codebuddy => crate::codebuddy_config::data_dir(),
        AppType::ZCode => crate::zcode_config::get_zcode_dir(),
        AppType::Qoder => crate::qoder_config::data_dir(crate::qoder_config::current_edition()),
    };

    Ok(dir)
}

#[tauri::command]
pub async fn pick_directory(
    app: AppHandle,
    #[allow(non_snake_case)] defaultPath: Option<String>,
) -> Result<Option<String>, String> {
    let initial = defaultPath
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty());

    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut builder = app.dialog().file();
        if let Some(path) = initial {
            builder = builder.set_directory(path);
        }
        builder.blocking_pick_folder()
    })
    .await
    .map_err(|e| format!("弹出目录选择器失败: {e}"))?;

    match result {
        Some(file_path) => {
            let resolved = file_path
                .simplified()
                .into_path()
                .map_err(|e| format!("解析选择的目录失败: {e}"))?;
            Ok(Some(resolved.to_string_lossy().to_string()))
        }
        None => Ok(None),
    }
}

#[tauri::command]
pub async fn open_app_config_folder(handle: AppHandle) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        let config_dir = config::get_app_config_dir();

        if !config_dir.exists() {
            std::fs::create_dir_all(&config_dir).map_err(|e| format!("创建目录失败: {e}"))?;
        }

        crate::host_open::open_path(&handle, &config_dir)
            .map_err(|e| format!("打开文件夹失败: {e}"))?;

        Ok(true)
    })
    .await
    .map_err(|e| format!("打开文件夹任务失败: {e}"))?
}

/// 在文件管理器中定位应用诊断日志 cc-switch.log；文件还没生成时打开日志目录
#[tauri::command]
pub async fn reveal_app_log_file(app: tauri::AppHandle) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        let log_dir = crate::panic_hook::get_log_dir();
        let log_file = log_dir.join("cc-switch.log");

        let target = if log_file.exists() {
            log_file
        } else {
            std::fs::create_dir_all(&log_dir).map_err(|e| format!("创建目录失败: {e}"))?;
            log_dir
        };

        crate::host_open::reveal_path(&app, &target)
            .map_err(|e| format!("打开文件夹失败: {e}"))?;

        Ok(true)
    })
    .await
    .map_err(|e| format!("定位日志任务失败: {e}"))?
}

const DIAGNOSTIC_LOG_FILE_MAX_BYTES: usize = 2 * 1024 * 1024;
const DIAGNOSTIC_TOTAL_TEXT_MAX_BYTES: usize = 16 * 1024 * 1024;
const DIAGNOSTIC_ROTATED_LOG_MAX_FILES: usize = 4;
const DIAGNOSTIC_LOG_FILES: &[&str] = &[
    "cc-switch.log",
    "cc-switch.log.1",
    "cc-switch.log.2",
    "cc-switch.log.3",
    "cc-switch.log.4",
];
const DIAGNOSTIC_CRASH_FILES: &[&str] = &["crash.log", "crash.log.1", "crash.log.2"];

fn is_regular_non_symlink_file(path: &std::path::Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|meta| meta.file_type().is_file())
        .unwrap_or(false)
}

fn collect_diagnostic_log_files(log_dir: &std::path::Path) -> Vec<(String, std::path::PathBuf)> {
    let mut entries = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for name in DIAGNOSTIC_LOG_FILES {
        let path = log_dir.join(name);
        if is_regular_non_symlink_file(&path) && seen.insert((*name).to_string()) {
            entries.push(((*name).to_string(), path));
        }
    }

    // tauri-plugin-log RotationStrategy::KeepSome(4) writes timestamped files like
    // `cc-switch_YYYY-MM-DD_HH-MM-SS.log`.
    if let Ok(read_dir) = std::fs::read_dir(log_dir) {
        let mut rotated: Vec<(std::time::SystemTime, String, std::path::PathBuf)> = Vec::new();
        for entry in read_dir.flatten() {
            let path = entry.path();
            if !is_regular_non_symlink_file(&path) {
                continue;
            }
            let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            if name.starts_with("cc-switch_") && name.ends_with(".log") && !seen.contains(&name) {
                let modified = entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                rotated.push((modified, name, path));
            }
        }
        rotated.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
        for (_, name, path) in rotated.into_iter().take(DIAGNOSTIC_ROTATED_LOG_MAX_FILES) {
            if seen.insert(name.clone()) {
                entries.push((name, path));
            }
        }
    }

    entries
}

fn read_sanitized_log_tail(path: &std::path::Path, max_bytes: usize) -> std::io::Result<String> {
    use std::io::{Read, Seek, SeekFrom};

    if max_bytes == 0 {
        return Ok(String::new());
    }

    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    let truncated = len > max_bytes as u64;
    if truncated {
        file.seek(SeekFrom::End(-(max_bytes as i64)))?;
    }
    let mut bytes = Vec::new();
    (&file).take(max_bytes as u64).read_to_end(&mut bytes)?;

    // If seek landed mid-line, drop the partial leading fragment before sanitization
    // so keys whose label prefix was cut off cannot leak unredacted.
    let slice = if truncated {
        match bytes.iter().position(|&b| b == b'\n') {
            Some(pos) => &bytes[pos + 1..],
            None => &[][..],
        }
    } else {
        &bytes[..]
    };

    let raw = String::from_utf8_lossy(slice);
    let sanitized = crate::panic_hook::sanitize_diagnostic_text(&raw);
    if truncated {
        Ok(format!(
            "[... truncated to last {max_bytes} bytes of {len} bytes ...]\n{sanitized}"
        ))
    } else {
        Ok(sanitized)
    }
}

pub(crate) fn write_diagnostic_bundle_to_path(
    target_path: &std::path::Path,
) -> Result<usize, String> {
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    if let Some(parent) = target_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建诊断导出目录失败: {e}"))?;
        }
    }

    let parent_dir = target_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| std::path::Path::new("."));
    let mut temp = tempfile::NamedTempFile::new_in(parent_dir)
        .map_err(|e| format!("创建诊断包临时文件失败: {e}"))?;
    let mut writer = zip::ZipWriter::new(temp.as_file_mut());
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    let config_dir = config::get_app_config_dir();
    let log_dir = crate::panic_hook::get_log_dir();
    let db_path = config_dir.join("cc-switch.db");
    let db_size_bytes = std::fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);
    let schema_version = if db_path.exists() {
        rusqlite::Connection::open_with_flags(
            &db_path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .ok()
        .and_then(|conn| crate::database::Database::get_user_version(&conn).ok())
    } else {
        None
    };

    let mut remaining_budget = DIAGNOSTIC_TOTAL_TEXT_MAX_BYTES;
    let mut included_files = Vec::new();
    for (name, path) in collect_diagnostic_log_files(&log_dir) {
        if remaining_budget == 0 {
            break;
        }
        let max_for_file = DIAGNOSTIC_LOG_FILE_MAX_BYTES.min(remaining_budget);
        let body = read_sanitized_log_tail(&path, max_for_file)
            .map_err(|e| format!("读取日志文件 {name} 失败: {e}"))?;
        remaining_budget = remaining_budget.saturating_sub(body.len());
        let zip_entry = format!("logs/{name}");
        writer
            .start_file(&zip_entry, options)
            .map_err(|e| format!("写入诊断包条目 {zip_entry} 失败: {e}"))?;
        writer
            .write_all(body.as_bytes())
            .map_err(|e| format!("写入诊断包内容 {zip_entry} 失败: {e}"))?;
        included_files.push(zip_entry);
    }

    for name in DIAGNOSTIC_CRASH_FILES {
        if remaining_budget == 0 {
            break;
        }
        let path = config_dir.join(name);
        if !is_regular_non_symlink_file(&path) {
            continue;
        }
        let max_for_file = DIAGNOSTIC_LOG_FILE_MAX_BYTES.min(remaining_budget);
        let body = read_sanitized_log_tail(&path, max_for_file)
            .map_err(|e| format!("读取崩溃日志 {name} 失败: {e}"))?;
        remaining_budget = remaining_budget.saturating_sub(body.len());
        let zip_entry = format!("crash/{name}");
        writer
            .start_file(&zip_entry, options)
            .map_err(|e| format!("写入诊断包条目 {zip_entry} 失败: {e}"))?;
        writer
            .write_all(body.as_bytes())
            .map_err(|e| format!("写入诊断包内容 {zip_entry} 失败: {e}"))?;
        included_files.push(zip_entry);
    }

    let summary = serde_json::json!({
        "appVersion": env!("CARGO_PKG_VERSION"),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "portableMode": crate::app_update::is_portable(),
        "databaseExists": db_path.exists(),
        "databaseSizeBytes": db_size_bytes,
        "schemaVersion": schema_version,
        "exportedAt": chrono::Utc::now().to_rfc3339(),
        "includedEntries": included_files,
        "note": "All logs have been sanitized; database, credentials, tokens, and API keys are intentionally excluded."
    });
    writer
        .start_file("system-info.json", options)
        .map_err(|e| format!("写入诊断信息失败: {e}"))?;
    writer
        .write_all(
            serde_json::to_string_pretty(&summary)
                .map_err(|e| format!("序列化诊断信息失败: {e}"))?
                .as_bytes(),
        )
        .map_err(|e| format!("写入诊断信息内容失败: {e}"))?;

    let count = included_files.len() + 1;
    let _ = writer
        .finish()
        .map_err(|e| format!("封包诊断压缩包失败: {e}"))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(temp.path(), std::fs::Permissions::from_mode(0o600));
    }

    temp.persist(target_path)
        .map_err(|e| format!("保存诊断包失败: {}", e.error))?;
    Ok(count)
}

/// 导出脱敏后的诊断压缩包（系统摘要 + 脱敏运行日志与崩溃日志，不含数据库或凭据）
#[tauri::command]
pub async fn export_diagnostic_bundle(app: AppHandle) -> Result<Option<String>, String> {
    let default_name = format!(
        "luchikey-diagnostics-{}.zip",
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    );
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter("ZIP", &["zip"])
            .set_file_name(&default_name)
            .blocking_save_file()
    })
    .await
    .map_err(|e| format!("打开保存诊断包对话框失败: {e}"))?;

    let Some(file_path) = picked else {
        return Ok(None);
    };
    let target_path = file_path
        .simplified()
        .into_path()
        .map_err(|e| format!("解析保存路径失败: {e}"))?;

    tauri::async_runtime::spawn_blocking(move || {
        write_diagnostic_bundle_to_path(&target_path)
            .map(|_| target_path.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("导出诊断包失败: {e}"))?
    .map(Some)
}

#[cfg(test)]
mod diagnostic_bundle_tests {
    use super::write_diagnostic_bundle_to_path;
    use crate::test_support::TestHome;
    use serial_test::serial;

    #[test]
    #[serial]
    fn diagnostic_bundle_sanitizes_logs_and_excludes_database() {
        let _home = TestHome::new();
        let config_dir = crate::config::get_app_config_dir();
        let log_dir = crate::panic_hook::get_log_dir();
        std::fs::create_dir_all(&log_dir).unwrap();
        std::fs::write(
            log_dir.join("cc-switch.log"),
            "2026-12-01 ERROR failed Bearer secret-bearer-xyz http://u:pass@proxy:8080 sk-ant-secret123",
        )
        .unwrap();
        std::fs::write(
            config_dir.join("crash.log"),
            r#"panic payload {"apiKey":"json-key-999"} ANTHROPIC_AUTH_TOKEN=env-token-888"#,
        )
        .unwrap();
        std::fs::write(config_dir.join("cc-switch.db"), b"DO-NOT-EXPORT-DB").unwrap();

        let out_zip = config_dir.join("diag.zip");
        let count = write_diagnostic_bundle_to_path(&out_zip).unwrap();
        assert_eq!(count, 3);

        let reader = std::fs::File::open(&out_zip).unwrap();
        let mut archive = zip::ZipArchive::new(reader).unwrap();
        let mut names = Vec::new();
        for idx in 0..archive.len() {
            let mut entry = archive.by_index(idx).unwrap();
            let name = entry.name().to_string();
            let mut content = String::new();
            std::io::Read::read_to_string(&mut entry, &mut content).unwrap();
            assert!(!content.contains("secret-bearer-xyz"), "{name}: {content}");
            assert!(!content.contains("u:pass"), "{name}: {content}");
            assert!(!content.contains("sk-ant-secret123"), "{name}: {content}");
            assert!(!content.contains("json-key-999"), "{name}: {content}");
            assert!(!content.contains("env-token-888"), "{name}: {content}");
            names.push(name);
        }
        assert!(names.contains(&"system-info.json".to_string()));
        assert!(names.contains(&"logs/cc-switch.log".to_string()));
        assert!(names.contains(&"crash/crash.log".to_string()));
        assert!(!names.iter().any(|n| n.ends_with(".db")));
    }

    #[test]
    #[serial]
    fn diagnostic_bundle_collects_timestamped_logs_drops_truncated_prefix_and_skips_symlinks() {
        let _home = TestHome::new();
        let config_dir = crate::config::get_app_config_dir();
        let log_dir = crate::panic_hook::get_log_dir();
        std::fs::create_dir_all(&log_dir).unwrap();

        let outside = config_dir.join("outside-secret.txt");
        std::fs::write(&outside, "SHOULD-NOT-LEAK-VIA-SYMLINK").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, log_dir.join("cc-switch.log")).unwrap();
        #[cfg(windows)]
        let _ = std::os::windows::fs::symlink_file(&outside, log_dir.join("cc-switch.log"));

        std::fs::write(
            log_dir.join("cc-switch_2026-12-01_10-00-00.log"),
            "INFO rotated log AWS_SECRET_ACCESS_KEY=rotated-secret-1",
        )
        .unwrap();

        let tail_file = config_dir.join("tail-test.log");
        std::fs::write(
            &tail_file,
            "LONGPREFIX_Bearer partial-line-secret\nOK line after newline\n",
        )
        .unwrap();
        let tail = super::read_sanitized_log_tail(&tail_file, 40).unwrap();
        assert!(!tail.contains("partial-line-secret"), "{tail}");
        assert!(tail.contains("OK line after newline"), "{tail}");

        let out_zip = config_dir.join("diag2.zip");
        write_diagnostic_bundle_to_path(&out_zip).unwrap();
        let reader = std::fs::File::open(&out_zip).unwrap();
        let mut archive = zip::ZipArchive::new(reader).unwrap();
        let mut names = Vec::new();
        for idx in 0..archive.len() {
            let mut entry = archive.by_index(idx).unwrap();
            let name = entry.name().to_string();
            let mut content = String::new();
            std::io::Read::read_to_string(&mut entry, &mut content).unwrap();
            assert!(!content.contains("SHOULD-NOT-LEAK-VIA-SYMLINK"), "{name}");
            assert!(!content.contains("rotated-secret-1"), "{name}");
            names.push(name);
        }
        assert!(names.contains(&"logs/cc-switch_2026-12-01_10-00-00.log".to_string()));
        assert!(!names.contains(&"logs/cc-switch.log".to_string()));
    }
}

#[cfg(test)]
mod tests {
    use super::get_config_dir;
    use crate::{qoder_config::QoderEdition, test_support::TestHome};

    #[tokio::test]
    #[serial_test::serial]
    async fn qoder_directory_query_can_target_an_unsaved_edition() {
        let home = TestHome::new();
        let global = home
            .path()
            .join("qoder-global")
            .to_string_lossy()
            .into_owned();
        let cn = home.path().join("qoder-cn").to_string_lossy().into_owned();
        let mut settings = crate::settings::get_settings();
        settings.qoder_edition = Some(QoderEdition::Global);
        settings.qoder_config_dir = Some(global.clone());
        settings.qoder_cn_config_dir = Some(cn.clone());
        crate::settings::update_settings(settings).unwrap();

        for (requested, expected) in [
            (Some(QoderEdition::Cn), &cn),
            (Some(QoderEdition::Global), &global),
            (None, &global),
        ] {
            assert_eq!(
                get_config_dir("qoder".into(), requested, None)
                    .await
                    .unwrap(),
                *expected
            );
        }
        assert_eq!(crate::qoder_config::current_edition(), QoderEdition::Global);

        let mut settings = crate::settings::get_settings();
        settings.qoder_edition = Some(QoderEdition::Cn);
        crate::settings::update_settings(settings).unwrap();
        assert_eq!(
            get_config_dir("qoder".into(), None, None).await.unwrap(),
            cn
        );
        assert_eq!(
            get_config_dir("qoder".into(), Some(QoderEdition::Global), None)
                .await
                .unwrap(),
            global
        );
        assert_eq!(crate::qoder_config::current_edition(), QoderEdition::Cn);
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn workbuddy_directory_query_can_target_an_unsaved_edition() {
        let home = TestHome::new();
        let cn = home
            .path()
            .join("workbuddy-cn")
            .to_string_lossy()
            .into_owned();
        let global = home
            .path()
            .join("workbuddy-ai")
            .to_string_lossy()
            .into_owned();
        let mut settings = crate::settings::get_settings();
        settings.workbuddy_edition = Some(crate::workbuddy_config::WorkBuddyEdition::Cn);
        settings.workbuddy_config_dir = Some(cn.clone());
        settings.workbuddy_ai_config_dir = Some(global.clone());
        crate::settings::update_settings(settings).unwrap();

        for (requested, expected) in [
            (
                Some(crate::workbuddy_config::WorkBuddyEdition::Global),
                &global,
            ),
            (Some(crate::workbuddy_config::WorkBuddyEdition::Cn), &cn),
            (None, &cn),
        ] {
            assert_eq!(
                get_config_dir("workbuddy".into(), None, requested)
                    .await
                    .unwrap(),
                *expected
            );
        }
        assert_eq!(
            crate::workbuddy_config::current_edition(),
            crate::workbuddy_config::WorkBuddyEdition::Cn
        );

        let mut settings = crate::settings::get_settings();
        settings.workbuddy_edition = Some(crate::workbuddy_config::WorkBuddyEdition::Global);
        crate::settings::update_settings(settings).unwrap();
        assert_eq!(
            get_config_dir("workbuddy".into(), None, None)
                .await
                .unwrap(),
            global
        );
        assert_eq!(
            get_config_dir(
                "workbuddy".into(),
                None,
                Some(crate::workbuddy_config::WorkBuddyEdition::Cn),
            )
            .await
            .unwrap(),
            cn
        );
        assert_eq!(
            crate::workbuddy_config::current_edition(),
            crate::workbuddy_config::WorkBuddyEdition::Global
        );
    }
}
