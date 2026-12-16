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
        if candidate.is_absolute() {
            return candidate;
        }
    }
    exe_path.to_path_buf()
}

/// 初始化 AutoLaunch 实例
fn build_auto_launch(_macos_launch_agent: bool) -> Result<AutoLaunch, AppError> {
    let app_name = "LuchiKey Switch";
    let exe_path =
        std::env::current_exe().map_err(|e| AppError::Message(format!("无法获取应用路径: {e}")))?;

    // macOS LaunchAgent 直接写入 ProgramArguments 执行，必须指向 .app/Contents/MacOS/<bin>；
    // 旧版 AppleScript Login Item 清理路径（_macos_launch_agent == false）才需要 `.app` bundle 目录。
    #[cfg(target_os = "macos")]
    let app_path = resolve_auto_launch_path(&exe_path, _macos_launch_agent);

    #[cfg(target_os = "linux")]
    let app_path =
        resolve_linux_auto_launch_path(&exe_path, std::env::var_os("APPIMAGE").as_deref());

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let app_path = exe_path;

    // macOS 使用 LaunchAgent（支持传递 `--autostart` 参数）；Windows/Linux 使用注册表 / XDG autostart。
    let mut builder = AutoLaunchBuilder::new();
    builder
        .set_app_name(app_name)
        .set_app_path(&app_path.to_string_lossy());
    #[cfg(target_os = "macos")]
    builder.set_use_launch_agent(_macos_launch_agent);
    builder.set_args(&["--autostart"]);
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
    if let Ok(legacy) = build_auto_launch(false) {
        let _ = legacy.disable();
    }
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
    if let Ok(legacy) = build_auto_launch(false) {
        let _ = legacy.disable();
    }
    log::info!("已禁用开机自启");
    Ok(())
}

/// 若已开启开机自启，启动时刷新自启入口里的可执行文件路径与 `--autostart` 参数
pub fn sync_auto_launch_path_if_enabled() {
    if !crate::settings::get_settings().launch_on_startup {
        return;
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
}
