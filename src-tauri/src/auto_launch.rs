use crate::error::AppError;
use auto_launch::{AutoLaunch, AutoLaunchBuilder};

/// 获取 macOS 上的 .app bundle 路径
/// 将 `/path/to/CC Switch.app/Contents/MacOS/CC Switch` 转换为 `/path/to/CC Switch.app`
#[cfg(any(target_os = "macos", test))]
fn get_macos_app_bundle_path(exe_path: &std::path::Path) -> Option<std::path::PathBuf> {
    let path_str = exe_path.to_string_lossy();
    // 查找 .app/Contents/MacOS/ 模式
    if let Some(app_pos) = path_str.find(".app/Contents/MacOS/") {
        let app_bundle_end = app_pos + 4; // ".app" 的结束位置
        Some(std::path::PathBuf::from(&path_str[..app_bundle_end]))
    } else {
        None
    }
}

#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn resolve_auto_launch_path(
    exe_path: &std::path::Path,
    macos_launch_agent: bool,
) -> std::path::PathBuf {
    #[cfg(any(target_os = "macos", test))]
    if !macos_launch_agent {
        if let Some(bundle_path) = get_macos_app_bundle_path(exe_path) {
            return bundle_path;
        }
    }
    #[cfg(not(any(target_os = "macos", test)))]
    let _ = macos_launch_agent;
    exe_path.to_path_buf()
}

#[cfg(any(target_os = "linux", test))]
fn resolve_linux_auto_launch_path(
    exe_path: &std::path::Path,
    appimage_env: Option<&std::ffi::OsStr>,
) -> std::path::PathBuf {
    if let Some(raw) = appimage_env.filter(|v| !v.is_empty()) {
        let candidate = std::path::PathBuf::from(raw);
        let is_abs = if cfg!(target_os = "linux") {
            candidate.is_absolute()
        } else {
            candidate.is_absolute() || raw.to_string_lossy().starts_with('/')
        };
        if is_abs {
            return candidate;
        }
    }
    exe_path.to_path_buf()
}

const AUTO_LAUNCH_APP_NAME: &str = "LuchiKey Switch";
const AUTO_LAUNCH_ARG: &str = "--autostart";

/// Windows `HKCU\...\Run` 中含空格路径必须加双引号，避免 `auto-launch` 拼出未加引号命令。
#[cfg(any(target_os = "windows", test))]
fn format_windows_auto_launch_path(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2 {
        return trimmed.to_string();
    }
    if trimmed.chars().any(char::is_whitespace) {
        format!("\"{trimmed}\"")
    } else {
        trimmed.to_string()
    }
}

/// Linux XDG `.desktop` `Exec=` 字段：路径含空格或特殊字符时按 Desktop Entry 规范加双引号并转义。
#[cfg(any(target_os = "linux", test))]
fn format_linux_auto_launch_path(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2 {
        return trimmed.to_string();
    }
    if trimmed
        .chars()
        .any(|c| c.is_whitespace() || matches!(c, '"' | '\\' | '$' | '`'))
    {
        let escaped = trimmed
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('$', "\\$")
            .replace('`', "\\`");
        format!("\"{escaped}\"")
    } else {
        trimmed.to_string()
    }
}

#[cfg(any(target_os = "macos", test))]
fn unescape_plist_xml(raw: &str) -> String {
    raw.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

/// 校验 macOS LaunchAgent `.plist` 的 `ProgramArguments` 是否已精确匹配目标可执行路径与参数。
#[cfg(any(target_os = "macos", test))]
fn macos_launch_agent_plist_matches(
    plist_content: &str,
    expected_exe: &str,
    expected_arg: &str,
) -> bool {
    let Some(key_pos) = plist_content.find("<key>ProgramArguments</key>") else {
        return false;
    };
    let after_key = &plist_content[key_pos + "<key>ProgramArguments</key>".len()..];
    let Some(array_start) = after_key.find("<array>") else {
        return false;
    };
    let rest_after_start = &after_key[array_start + "<array>".len()..];
    let Some(array_end) = rest_after_start.find("</array>") else {
        return false;
    };
    let body = &rest_after_start[..array_end];
    let mut args = Vec::new();
    let mut cursor = body;
    while let Some(open) = cursor.find("<string>") {
        let content_start = open + "<string>".len();
        let Some(close) = cursor[content_start..].find("</string>") else {
            return false;
        };
        args.push(unescape_plist_xml(
            cursor[content_start..content_start + close].trim(),
        ));
        cursor = &cursor[content_start + close + "</string>".len()..];
    }
    args.len() == 2 && args[0] == expected_exe && args[1] == expected_arg
}

#[cfg(target_os = "macos")]
fn macos_launch_agent_plist_path() -> Option<std::path::PathBuf> {
    dirs::home_dir().map(|home| {
        home.join("Library")
            .join("LaunchAgents")
            .join(format!("{AUTO_LAUNCH_APP_NAME}.plist"))
    })
}

#[cfg(target_os = "macos")]
fn cleanup_macos_legacy_login_item_once() {
    if crate::settings::get_settings()
        .local_migrations
        .as_ref()
        .and_then(|m| m.macos_legacy_login_item_cleaned_v1)
        == Some(true)
    {
        return;
    }
    if let Ok(legacy) = build_auto_launch(false) {
        let _ = legacy.disable();
    }
    if let Err(e) = crate::settings::mutate_settings(|settings| {
        settings
            .local_migrations
            .get_or_insert_with(Default::default)
            .macos_legacy_login_item_cleaned_v1 = Some(true);
    }) {
        log::warn!("保存 macOS 旧版 Login Item 清理迁移标记失败: {e}");
    }
}

#[cfg(target_os = "linux")]
fn ensure_linux_autostart_dir() -> Result<(), AppError> {
    if let Some(dir) = dirs::config_dir().map(|d| d.join("autostart")) {
        std::fs::create_dir_all(&dir)
            .map_err(|e| AppError::Message(format!("创建 Linux 自启目录失败: {e}")))?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn ensure_macos_launch_agents_dir() -> Result<(), AppError> {
    if let Some(dir) = dirs::home_dir().map(|d| d.join("Library").join("LaunchAgents")) {
        std::fs::create_dir_all(&dir)
            .map_err(|e| AppError::Message(format!("创建 LaunchAgents 目录失败: {e}")))?;
    }
    Ok(())
}

/// 初始化 AutoLaunch 实例
fn build_auto_launch(_macos_launch_agent: bool) -> Result<AutoLaunch, AppError> {
    let exe_path =
        std::env::current_exe().map_err(|e| AppError::Message(format!("无法获取应用路径: {e}")))?;

    // macOS LaunchAgent 直接写入 ProgramArguments 执行，必须指向 .app/Contents/MacOS/<bin>；
    // 旧版 AppleScript Login Item 清理路径（_macos_launch_agent == false）才需要 `.app` bundle 目录。
    #[cfg(target_os = "macos")]
    let app_path_str = resolve_auto_launch_path(&exe_path, _macos_launch_agent)
        .to_string_lossy()
        .into_owned();

    #[cfg(target_os = "linux")]
    let app_path_str = {
        let resolved =
            resolve_linux_auto_launch_path(&exe_path, std::env::var_os("APPIMAGE").as_deref());
        format_linux_auto_launch_path(&resolved.to_string_lossy())
    };

    #[cfg(target_os = "windows")]
    let app_path_str = format_windows_auto_launch_path(&exe_path.to_string_lossy());

    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    let app_path_str = exe_path.to_string_lossy().into_owned();

    // macOS 使用 LaunchAgent（支持传递 `--autostart` 参数）；Windows/Linux 使用注册表 / XDG autostart。
    let mut builder = AutoLaunchBuilder::new();
    builder
        .set_app_name(AUTO_LAUNCH_APP_NAME)
        .set_app_path(&app_path_str);
    #[cfg(target_os = "macos")]
    builder.set_use_launch_agent(_macos_launch_agent);
    builder.set_args(&[AUTO_LAUNCH_ARG]);
    let auto_launch = builder
        .build()
        .map_err(|e| AppError::Message(format!("创建 AutoLaunch 失败: {e}")))?;

    Ok(auto_launch)
}

fn get_auto_launch() -> Result<AutoLaunch, AppError> {
    build_auto_launch(true)
}

/// 启用开机自启
pub fn enable_auto_launch() -> Result<(), AppError> {
    #[cfg(target_os = "macos")]
    {
        cleanup_macos_legacy_login_item_once();
        ensure_macos_launch_agents_dir()?;
    }
    #[cfg(target_os = "linux")]
    ensure_linux_autostart_dir()?;

    let auto_launch = get_auto_launch()?;
    auto_launch
        .enable()
        .map_err(|e| AppError::Message(format!("启用开机自启失败: {e}")))?;
    log::info!("已启用开机自启");
    Ok(())
}

/// 禁用开机自启
pub fn disable_auto_launch() -> Result<(), AppError> {
    let auto_launch = get_auto_launch()?;
    auto_launch
        .disable()
        .map_err(|e| AppError::Message(format!("禁用开机自启失败: {e}")))?;
    #[cfg(target_os = "macos")]
    cleanup_macos_legacy_login_item_once();
    log::info!("已禁用开机自启");
    Ok(())
}

/// 若已开启开机自启，启动时刷新自启入口里的可执行文件路径与 `--autostart` 参数。
/// macOS 上仅在 LaunchAgent `.plist` 缺失或路径变化时才重写，避免反复触发 `osascript` TCC 弹窗。
pub fn sync_auto_launch_path_if_enabled() {
    if !crate::settings::get_settings().launch_on_startup {
        return;
    }
    #[cfg(target_os = "macos")]
    {
        if let (Ok(exe_path), Some(plist_path)) =
            (std::env::current_exe(), macos_launch_agent_plist_path())
        {
            let expected = resolve_auto_launch_path(&exe_path, true);
            if let Ok(content) = std::fs::read_to_string(&plist_path) {
                if macos_launch_agent_plist_matches(
                    &content,
                    &expected.to_string_lossy(),
                    AUTO_LAUNCH_ARG,
                ) {
                    return;
                }
            }
        }
    }
    if let Err(e) = enable_auto_launch() {
        log::warn!("同步开机自启路径失败: {e}");
    }
}

#[cfg(test)]
mod tests {
    #[allow(unused_imports)]
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn test_get_macos_app_bundle_path_valid() {
        let exe_path = std::path::Path::new(
            "/Applications/LuchiKey Switch.app/Contents/MacOS/LuchiKey Switch",
        );
        let result = get_macos_app_bundle_path(exe_path);
        assert_eq!(
            result,
            Some(std::path::PathBuf::from(
                "/Applications/LuchiKey Switch.app"
            ))
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn test_get_macos_app_bundle_path_with_spaces() {
        let exe_path = std::path::Path::new(
            "/Users/test/My Apps/LuchiKey Switch.app/Contents/MacOS/LuchiKey Switch",
        );
        let result = get_macos_app_bundle_path(exe_path);
        assert_eq!(
            result,
            Some(std::path::PathBuf::from(
                "/Users/test/My Apps/LuchiKey Switch.app"
            ))
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn test_get_macos_app_bundle_path_not_in_bundle() {
        let exe_path = std::path::Path::new("/usr/local/bin/cc-switch");
        let result = get_macos_app_bundle_path(exe_path);
        assert_eq!(result, None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn test_get_macos_app_bundle_path_dev_build() {
        // 开发环境下的路径通常不在 .app bundle 内
        let exe_path = std::path::Path::new("/Users/dev/project/target/debug/cc-switch");
        let result = get_macos_app_bundle_path(exe_path);
        assert_eq!(result, None);
    }

    #[test]
    fn resolve_auto_launch_path_uses_binary_for_launch_agent_and_bundle_for_legacy() {
        let exe_path = std::path::Path::new(
            "/Applications/LuchiKey Switch.app/Contents/MacOS/luchikey-switch",
        );
        assert_eq!(
            resolve_auto_launch_path(exe_path, true),
            std::path::PathBuf::from(
                "/Applications/LuchiKey Switch.app/Contents/MacOS/luchikey-switch"
            )
        );
        assert_eq!(
            resolve_auto_launch_path(exe_path, false),
            std::path::PathBuf::from("/Applications/LuchiKey Switch.app")
        );
    }

    #[test]
    fn resolve_linux_auto_launch_path_prefers_absolute_appimage_env() {
        let exe = std::path::Path::new("/tmp/.mount_LuchiKey123/usr/bin/luchikey-switch");
        assert_eq!(
            resolve_linux_auto_launch_path(
                exe,
                Some(std::ffi::OsStr::new("/home/u/LuchiKey.AppImage"))
            ),
            std::path::PathBuf::from("/home/u/LuchiKey.AppImage")
        );
        assert_eq!(
            resolve_linux_auto_launch_path(exe, Some(std::ffi::OsStr::new(""))),
            exe
        );
        assert_eq!(
            resolve_linux_auto_launch_path(exe, Some(std::ffi::OsStr::new("relative/AppImage"))),
            exe
        );
        assert_eq!(resolve_linux_auto_launch_path(exe, None), exe);
    }

    #[test]
    fn format_auto_launch_paths_quotes_spaces_for_windows_and_linux() {
        assert_eq!(
            format_windows_auto_launch_path(
                r"C:\Users\Alice\AppData\Local\Programs\LuchiKey Switch\luchikey-switch.exe"
            ),
            r#""C:\Users\Alice\AppData\Local\Programs\LuchiKey Switch\luchikey-switch.exe""#
        );
        assert_eq!(
            format_windows_auto_launch_path(r"C:\Tools\luchikey-switch.exe"),
            r"C:\Tools\luchikey-switch.exe"
        );
        assert_eq!(
            format_linux_auto_launch_path("/home/alice/My Apps/LuchiKey.AppImage"),
            r#""/home/alice/My Apps/LuchiKey.AppImage""#
        );
        assert_eq!(
            format_linux_auto_launch_path("/home/alice/.local/bin/luchikey-switch"),
            "/home/alice/.local/bin/luchikey-switch"
        );
    }

    #[test]
    fn macos_launch_agent_plist_matches_exact_binary_and_arg() {
        let plist = r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>LuchiKey Switch</string>
    <key>ProgramArguments</key>
    <array><string>/Applications/LuchiKey Switch.app/Contents/MacOS/luchikey-switch</string><string>--autostart</string></array>
    <key>RunAtLoad</key>
    <true/>
  </dict>
</plist>"#;
        assert!(macos_launch_agent_plist_matches(
            plist,
            "/Applications/LuchiKey Switch.app/Contents/MacOS/luchikey-switch",
            "--autostart"
        ));
        assert!(!macos_launch_agent_plist_matches(
            plist,
            "/Users/alice/Applications/LuchiKey Switch.app/Contents/MacOS/luchikey-switch",
            "--autostart"
        ));
    }

    #[test]
    fn unescape_plist_xml_does_not_double_unescape_amp_entities() {
        assert_eq!(unescape_plist_xml("a&amp;lt;b"), "a&lt;b");
        assert_eq!(unescape_plist_xml("a&amp;amp;b"), "a&amp;b");
        assert_eq!(
            unescape_plist_xml("&lt;tag&gt;&quot;&apos;&amp;"),
            "<tag>\"'&"
        );
    }
}
