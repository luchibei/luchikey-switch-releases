use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::app_config::AppType;
use crate::codex_config;
use crate::config::{self, ConfigStatus};
use crate::store::AppState;

use serde::{Deserialize, Serialize};
use std::str::FromStr;
use std::time::{Duration, Instant};

#[tauri::command]
pub async fn get_config_status(
    state: State<'_, AppState>,
    desktop_apps: State<'_, crate::services::desktop_app::DesktopApps>,
    app: String,
    workbuddy_edition: Option<crate::workbuddy_config::WorkBuddyEdition>,
) -> Result<ConfigStatus, String> {
    let app_type = AppType::from_str(&app)?;
    let proxy_running = if app_type == AppType::ClaudeDesktop {
        state.proxy_service.is_running().await
    } else {
        false
    };
    let db = state.db.clone();
    let desktop_apps = desktop_apps.inner().clone();
    tokio::task::spawn_blocking(move || -> Result<ConfigStatus, String> {
        match app_type {
            AppType::Claude => Ok(config::get_claude_config_status()),
            AppType::ClaudeDesktop => {
                let status = crate::claude_desktop_config::get_status_with_desktop_apps(
                    db.as_ref(),
                    proxy_running,
                    Some(&desktop_apps),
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
            AppType::GrokBuild => Ok(crate::grok_config::config_status()),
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
                let directory = workbuddy_edition
                    .map(crate::workbuddy_config::data_dir_for)
                    .unwrap_or_else(crate::workbuddy_config::data_dir);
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
                let directory =
                    crate::qoder_config::data_dir(crate::qoder_config::current_edition());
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
            AppType::StepCode => {
                let config_path = crate::stepcode_config::get_stepcode_models_path()?;
                let path = crate::stepcode_config::get_stepcode_config_root()?
                    .to_string_lossy()
                    .to_string();
                Ok(ConfigStatus {
                    exists: config_path.exists(),
                    path,
                })
            }
        }
    })
    .await
    .map_err(|e| format!("获取配置状态失败: {e}"))?
}

/// 本机有没有装这个桌面应用（只查应用本体，不看配置文件）。
#[tauri::command]
pub async fn is_desktop_app_installed(
    app: String,
    workbuddy_edition: Option<crate::workbuddy_config::WorkBuddyEdition>,
) -> Result<bool, String> {
    match AppType::from_str(&app)? {
        AppType::WorkBuddy => {
            let edition =
                workbuddy_edition.unwrap_or_else(crate::workbuddy_config::current_edition);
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
pub async fn get_agy_desktop_status() -> Result<crate::desktop_app::DesktopAppStatus, String> {
    tokio::task::spawn_blocking(crate::agy_config::desktop_status)
        .await
        .map_err(|e| format!("检测 Antigravity 桌面应用失败: {e}"))
}

#[tauri::command]
pub async fn get_grokbuild_desktop_status(
) -> Result<crate::grok_desktop::GrokBuildDesktopStatus, String> {
    tokio::task::spawn_blocking(crate::grok_desktop::desktop_status)
        .await
        .map_err(|e| format!("检测 Grok Build 桌面应用失败: {e}"))
}

#[tauri::command]
pub async fn get_dsh_desktop_status() -> Result<crate::desktop_app::DesktopAppStatus, String> {
    tokio::task::spawn_blocking(crate::dsh_config::desktop_status)
        .await
        .map_err(|e| format!("检测 DeepSeek Harness 桌面应用失败: {e}"))
}

#[tauri::command]
pub async fn get_opencode_desktop_status() -> Result<crate::desktop_app::DesktopAppStatus, String> {
    tokio::task::spawn_blocking(crate::opencode_config::desktop_status)
        .await
        .map_err(|e| format!("检测 OpenCode 桌面应用失败: {e}"))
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
        AppType::StepCode => crate::stepcode_config::get_stepcode_config_root()?,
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

        crate::host_open::reveal_path(&app, &target).map_err(|e| format!("打开文件夹失败: {e}"))?;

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

#[cfg(test)]
pub(crate) fn write_diagnostic_bundle_to_path(
    target_path: &std::path::Path,
) -> Result<usize, String> {
    write_diagnostic_bundle_to_path_with_network(target_path, None)
}

pub(crate) fn write_diagnostic_bundle_to_path_with_network(
    target_path: &std::path::Path,
    network_self_check: Option<&NetworkSelfCheckReport>,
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

    if let Some(report) = network_self_check {
        let json_body = serde_json::to_string_pretty(report)
            .map_err(|e| format!("序列化网络自检报告失败: {e}"))?;
        let sanitized_body = crate::panic_hook::sanitize_diagnostic_text(&json_body);
        writer
            .start_file("network-self-check.json", options)
            .map_err(|e| format!("写入网络自检报告失败: {e}"))?;
        writer
            .write_all(sanitized_body.as_bytes())
            .map_err(|e| format!("写入网络自检报告内容失败: {e}"))?;
        included_files.push("network-self-check.json".to_string());
    }

    let configured_proxy_sanitized = crate::proxy::http_client::get_current_proxy_url()
        .map(|raw| crate::redact_url_for_log(&raw));

    let summary = serde_json::json!({
        "appVersion": env!("CARGO_PKG_VERSION"),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "portableMode": crate::app_update::is_portable(),
        "selfInstallSupported": crate::app_update::auto_install_supported(),
        "selfInstallBlockReason": crate::app_update::self_install_block_reason(),
        "lastUpdateDownloadTelemetry": crate::app_update::last_download_telemetry(),
        "requestCompression": crate::proxy::request_compression::compression_diagnostics_snapshot(),
        "modelsDiscovery": crate::proxy::codex_models_passthrough::models_discovery_diagnostics_snapshot(),
        "configuredProxy": configured_proxy_sanitized,
        "networkSelfCheck": network_self_check,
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
    let summary_json =
        serde_json::to_string_pretty(&summary).map_err(|e| format!("序列化诊断信息失败: {e}"))?;
    let sanitized_summary = crate::panic_hook::sanitize_diagnostic_text(&summary_json);
    writer
        .write_all(sanitized_summary.as_bytes())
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

const NETWORK_SELF_CHECK_PROBE_TIMEOUT: Duration = Duration::from_secs(4);
const NETWORK_SELF_CHECK_LOOPBACK_TIMEOUT: Duration = Duration::from_secs(3);
const NETWORK_SELF_CHECK_CN_IP_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NetworkSelfCheckOriginResult {
    pub origin: String,
    pub ok: bool,
    pub status_code: Option<u16>,
    pub latency_ms: Option<u64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NetworkSelfCheckReport {
    pub checked_at: String,
    pub proxy_running: bool,
    pub proxy_port: u16,
    pub loopback_reachable: bool,
    pub loopback_conflict: Option<String>,
    pub system_proxy_detected: Option<String>,
    pub preferred_origin: Option<String>,
    #[serde(default)]
    pub fastest_origin: Option<String>,
    pub ws_probe_ok: Option<bool>,
    pub ws_probe_latency_ms: Option<u64>,
    pub ws_probe_error: Option<String>,
    pub origins: Vec<NetworkSelfCheckOriginResult>,
    pub summary: String,
}

async fn probe_single_origin(
    client: &reqwest::Client,
    origin: &str,
) -> NetworkSelfCheckOriginResult {
    let url = format!("{}/health", origin.trim_end_matches('/'));
    let start = Instant::now();
    match tokio::time::timeout(NETWORK_SELF_CHECK_PROBE_TIMEOUT, client.head(&url).send()).await {
        Ok(Ok(resp)) => {
            let status = resp.status().as_u16();
            let ok = resp.status().is_success() || status == 405;
            NetworkSelfCheckOriginResult {
                origin: origin.to_string(),
                ok,
                status_code: Some(status),
                latency_ms: Some(start.elapsed().as_millis() as u64),
                error: (!ok).then(|| format!("HTTP {status}")),
            }
        }
        Ok(Err(err)) => NetworkSelfCheckOriginResult {
            origin: origin.to_string(),
            ok: false,
            status_code: None,
            latency_ms: Some(start.elapsed().as_millis() as u64),
            error: Some(crate::panic_hook::sanitize_diagnostic_text(
                &crate::proxy::error::describe_reqwest_error(err),
            )),
        },
        Err(_) => NetworkSelfCheckOriginResult {
            origin: origin.to_string(),
            ok: false,
            status_code: None,
            latency_ms: Some(start.elapsed().as_millis() as u64),
            error: Some("请求超时".to_string()),
        },
    }
}

async fn probe_ws_endpoint(ws_url: &str) -> (Option<bool>, Option<u64>, Option<String>) {
    crate::proxy::ws::probe_ws_connectivity(ws_url, NETWORK_SELF_CHECK_PROBE_TIMEOUT).await
}

fn ws_probe_url_for_origin(origin: &str) -> Option<String> {
    let mut parsed = url::Url::parse(origin).ok()?;
    match parsed.scheme() {
        "https" => parsed.set_scheme("wss").ok()?,
        "http" => parsed.set_scheme("ws").ok()?,
        "wss" | "ws" => {}
        _ => return None,
    }
    parsed.set_path("/v1/responses");
    parsed.set_query(None);
    parsed.set_fragment(None);
    Some(parsed.to_string())
}

#[allow(clippy::too_many_arguments)]
fn build_network_self_check_summary(
    origins: &[NetworkSelfCheckOriginResult],
    preferred_origin: Option<&str>,
    proxy_running: bool,
    proxy_port: u16,
    loopback_reachable: bool,
    loopback_conflict: Option<&str>,
    ws_probe_ok: Option<bool>,
    ws_probe_error: Option<&str>,
    cn_ip_reachable: Option<bool>,
) -> String {
    let ok_count = origins.iter().filter(|o| o.ok).count();
    let total_count = origins.len();
    let mut parts = Vec::new();
    if let Some(pref) = preferred_origin {
        parts.push(format!(
            "镜像域 {ok_count}/{total_count} 可达（推荐 {pref}）"
        ));
    } else {
        parts.push(format!("镜像域 {ok_count}/{total_count} 可达"));
    }
    if proxy_running {
        if loopback_reachable && loopback_conflict.is_none() {
            parts.push(format!("本地代理 :{proxy_port} 正常"));
        } else if let Some(conflict) = loopback_conflict {
            parts.push(format!("本地代理 :{proxy_port} 环回异常（{conflict}）"));
        } else {
            parts.push(format!("本地代理 :{proxy_port} 不可达"));
        }
    } else if let Some(conflict) = loopback_conflict {
        parts.push(format!("本地代理未运行（{conflict}）"));
    } else {
        parts.push(format!("本地代理 :{proxy_port} 未运行"));
    }
    match ws_probe_ok {
        Some(true) => parts.push("WS 握手正常".to_string()),
        Some(false) => {
            if let Some(err) = ws_probe_error {
                parts.push(format!("WS 握手异常（{err}）"));
            } else {
                parts.push("WS 握手异常".to_string());
            }
        }
        None => {}
    }
    if cn_ip_reachable == Some(true) {
        parts.push("国内出口探测可达".to_string());
    }
    parts.join("；")
}

async fn execute_network_self_check(app: &AppHandle, state: &AppState) -> NetworkSelfCheckReport {
    let checked_at = chrono::Utc::now().to_rfc3339();
    let system_proxy_detected = crate::proxy::http_client::get_current_proxy_url()
        .or_else(|| {
            crate::proxy::http_client::detected_system_proxy_label(crate::edition::HOME_URL)
        })
        .map(|raw| crate::redact_url_for_log(&raw));

    let relay_origin = app
        .try_state::<crate::commands::RelayAccountState>()
        .and_then(|s| s.effective_origin_opt());

    let probe_client = crate::proxy::http_client::no_redirect_with_proxy(
        crate::proxy::http_client::get_current_proxy_url().as_deref(),
        NETWORK_SELF_CHECK_PROBE_TIMEOUT,
    )
    .unwrap_or_else(|_| {
        reqwest::Client::builder()
            .use_rustls_tls()
            .timeout(NETWORK_SELF_CHECK_PROBE_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap_or_default()
    });

    let ws_target_origin = relay_origin.as_deref().unwrap_or(crate::edition::HOME_URL);
    let ws_url = ws_probe_url_for_origin(ws_target_origin);

    let cn_ip_probe = async {
        let client = &probe_client;
        let futs: Vec<_> = crate::services::ip_diagnostics::CN_REACHABLE_IP_SOURCES
            .iter()
            .map(|&(_, url)| async move {
                tokio::time::timeout(NETWORK_SELF_CHECK_CN_IP_TIMEOUT, client.get(url).send())
                    .await
                    .is_ok_and(|res| res.is_ok_and(|resp| resp.status().is_success()))
            })
            .collect();
        let results = futures::future::join_all(futs).await;
        results.into_iter().any(|ok| ok)
    };

    let origin_futs = crate::edition::HOME_URLS
        .iter()
        .map(|origin| probe_single_origin(&probe_client, origin));
    let origins_fut = futures::future::join_all(origin_futs);

    let loopback_fut = async {
        match tokio::time::timeout(
            NETWORK_SELF_CHECK_LOOPBACK_TIMEOUT,
            crate::mode::controller::probe_loopback_status(state),
        )
        .await
        {
            Ok(snapshot) => snapshot,
            Err(_) => crate::mode::controller::LoopbackProbeSnapshot {
                proxy_running: state.proxy_service.is_running().await,
                proxy_port: 15721,
                loopback_reachable: false,
                loopback_conflict: Some("本地环回自检超时（3s）".to_string()),
            },
        }
    };

    let ws_fut = async {
        match ws_url.as_deref() {
            Some(url) => probe_ws_endpoint(url).await,
            None => (None, None, None),
        }
    };

    // 每个子探针各自持有 3~4s 上界并完全并发执行：总耗时封顶 ~4s，且单项超时不会覆盖其他已完成镜像结果。
    let (origins, loopback, (ws_probe_ok, ws_probe_latency_ms, ws_probe_error), cn_ip_ok) =
        tokio::join!(origins_fut, loopback_fut, ws_fut, cn_ip_probe);

    let fastest_ok = origins
        .iter()
        .filter(|o| o.ok)
        .min_by_key(|o| o.latency_ms.unwrap_or(u64::MAX))
        .map(|o| o.origin.clone());
    let preferred_origin = relay_origin
        .filter(|orig| origins.iter().any(|o| o.origin == *orig && o.ok))
        .or_else(|| fastest_ok.clone());

    let summary = build_network_self_check_summary(
        &origins,
        preferred_origin.as_deref(),
        loopback.proxy_running,
        loopback.proxy_port,
        loopback.loopback_reachable,
        loopback.loopback_conflict.as_deref(),
        ws_probe_ok,
        ws_probe_error.as_deref(),
        Some(cn_ip_ok),
    );

    NetworkSelfCheckReport {
        checked_at,
        proxy_running: loopback.proxy_running,
        proxy_port: loopback.proxy_port,
        loopback_reachable: loopback.loopback_reachable,
        loopback_conflict: loopback.loopback_conflict,
        system_proxy_detected,
        preferred_origin,
        fastest_origin: fastest_ok,
        ws_probe_ok,
        ws_probe_latency_ms,
        ws_probe_error,
        origins,
        summary,
    }
}

/// 一键网络/代理冲突自检：5s 内并发探测全镜像域、本地 15721、`loopback_probe`、WS 握手与国内出口探测源。
#[tauri::command]
pub async fn run_network_self_check(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<NetworkSelfCheckReport, String> {
    Ok(execute_network_self_check(&app, state.inner()).await)
}

/// 导出脱敏后的诊断压缩包（系统摘要 + 网络自检快照 + 脱敏运行日志与崩溃日志，不含数据库或凭据）
#[tauri::command]
pub async fn export_diagnostic_bundle(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let default_name = format!(
        "luchikey-diagnostics-{}.zip",
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    );
    let app_for_dialog = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app_for_dialog
            .dialog()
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

    let network_report = execute_network_self_check(&app, state.inner()).await;
    tauri::async_runtime::spawn_blocking(move || {
        write_diagnostic_bundle_to_path_with_network(&target_path, Some(&network_report))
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
            let name = entry.name().unwrap().to_string();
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
            let name = entry.name().unwrap().to_string();
            let mut content = String::new();
            std::io::Read::read_to_string(&mut entry, &mut content).unwrap();
            assert!(!content.contains("SHOULD-NOT-LEAK-VIA-SYMLINK"), "{name}");
            assert!(!content.contains("rotated-secret-1"), "{name}");
            names.push(name);
        }
        assert!(names.contains(&"logs/cc-switch_2026-12-01_10-00-00.log".to_string()));
        assert!(!names.contains(&"logs/cc-switch.log".to_string()));
    }

    #[test]
    #[serial]
    fn diagnostic_bundle_includes_sanitized_network_self_check_report() {
        let _home = TestHome::new();
        let config_dir = crate::config::get_app_config_dir();
        let report = super::NetworkSelfCheckReport {
            checked_at: "2026-12-16T05:00:00Z".to_string(),
            proxy_running: true,
            proxy_port: 15721,
            loopback_reachable: true,
            loopback_conflict: None,
            system_proxy_detected: Some("http://127.0.0.1:7890".to_string()),
            preferred_origin: Some("https://sub2api.luchi.cc".to_string()),
            fastest_origin: Some("https://sub2api.luchi.cc".to_string()),
            ws_probe_ok: Some(true),
            ws_probe_latency_ms: Some(42),
            ws_probe_error: None,
            origins: vec![super::NetworkSelfCheckOriginResult {
                origin: "https://sub2api.luchi.cc".to_string(),
                ok: true,
                status_code: Some(200),
                latency_ms: Some(35),
                error: None,
            }],
            summary: "镜像域 1/1 可达（推荐 https://sub2api.luchi.cc）；本地代理 :15721 正常"
                .to_string(),
        };

        // 验证 JSON 契约字段名与前端 100% 对齐
        let val = serde_json::to_value(&report).unwrap();
        for key in [
            "checkedAt",
            "proxyRunning",
            "proxyPort",
            "loopbackReachable",
            "loopbackConflict",
            "systemProxyDetected",
            "preferredOrigin",
            "fastestOrigin",
            "wsProbeOk",
            "wsProbeLatencyMs",
            "wsProbeError",
            "origins",
            "summary",
        ] {
            assert!(
                val.get(key).is_some(),
                "missing camelCase field {key}: {val}"
            );
        }
        assert_eq!(val["origins"][0]["statusCode"], 200);
        assert_eq!(val["origins"][0]["latencyMs"], 35);

        let out_zip = config_dir.join("diag-net.zip");
        let count =
            super::write_diagnostic_bundle_to_path_with_network(&out_zip, Some(&report)).unwrap();
        assert_eq!(count, 2);

        let reader = std::fs::File::open(&out_zip).unwrap();
        let mut archive = zip::ZipArchive::new(reader).unwrap();
        let mut net_entry = archive.by_name("network-self-check.json").unwrap();
        let mut net_text = String::new();
        std::io::Read::read_to_string(&mut net_entry, &mut net_text).unwrap();
        assert!(net_text.contains("\"proxyPort\": 15721"));
        assert!(net_text.contains("\"loopbackReachable\": true"));
    }

    #[tokio::test]
    async fn ws_probe_url_and_origin_probe_work_against_local_mock() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        assert_eq!(
            super::ws_probe_url_for_origin("https://sub2api.luchi.cc").as_deref(),
            Some("wss://sub2api.luchi.cc/v1/responses")
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = [0u8; 1024];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let resp = if req.starts_with("HEAD /health") {
                    "HTTP/1.1 200 OK\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
                } else {
                    "HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
                };
                let _ = socket.write_all(resp.as_bytes()).await;
            }
        });

        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let origin_res = super::probe_single_origin(&client, &format!("http://{addr}")).await;
        assert!(origin_res.ok, "{origin_res:?}");
        assert_eq!(origin_res.status_code, Some(200));

        let (ws_ok, ws_lat, ws_err) =
            super::probe_ws_endpoint(&format!("ws://{addr}/v1/responses")).await;
        assert_eq!(ws_ok, Some(true), "ws_err={ws_err:?}");
        assert!(ws_lat.is_some());
        assert!(ws_err.is_none());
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

    #[test]
    fn ws_probe_status_excludes_404_and_5xx() {
        for status in [400u16, 401, 403, 426] {
            assert!(
                crate::proxy::ws::is_ws_probe_reachable_http_status(status),
                "HTTP {status} should be treated as reachable WS gateway"
            );
        }
        for status in [404u16, 405, 500, 502, 503, 504] {
            assert!(
                !crate::proxy::ws::is_ws_probe_reachable_http_status(status),
                "HTTP {status} must not be misclassified as reachable WS gateway"
            );
        }
    }
}
