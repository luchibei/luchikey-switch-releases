//! 用宿主的 xdg-open 打开链接与目录。
//!
//! AppImage 的 AppRun 会把挂载点（`$APPDIR`，如 `/tmp/.mount_CC-SwiXXXXX`）
//! 垫到 `PATH` 与 `LD_LIBRARY_PATH` 前面，注入一批指向挂载点的
//! `PYTHONHOME` / `QT_PLUGIN_PATH` / `XDG_DATA_DIRS`，还会强制
//! `GDK_BACKEND=x11`、`GTK_THEME`（为 AppImage 自己的 WebKit 打的补丁）。
//! `tauri-plugin-opener` 带着这些环境起 `xdg-open`，于是：
//!
//! - 命中的是 AppImage 自带的那份 xdg-open 1.1.3。它的 `open_kde` 只认
//!   `KDE_SESSION_VERSION` 4 / 5，Plasma 6（值为 6）匹配不到任何分支，什么也
//!   不做就 `exit_success`——用户看到的是「点了没反应」，日志里连错误都没有；
//! - 即使换成系统的 xdg-open，宿主 `kde-open` 也会继承 `LD_LIBRARY_PATH`，载到
//!   挂载点里的 `libssl.so.3`，报 `OPENSSL_3.5.0 not found`（Arch 已是 3.5，
//!   AppImage 里是 3.0）。
//!
//! 所以 AppImage 内自己起宿主 xdg-open，清理后的环境只交给子进程，主进程照旧
//! 用挂载点里的库。deb / rpm、macOS、Windows 没有这层污染，仍然交给插件。

use std::path::Path;

use tauri::AppHandle;
#[cfg(target_os = "linux")]
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

/// 校验外链格式与字符安全性：仅允许非空的 http / https（带 host）或 mailto，拒绝控制字符。
fn parse_clean_url(url: &str) -> Result<(String, url::Url), String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
        return Err("链接包含非法控制字符或为空".to_string());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| "链接格式无效".to_string())?;
    Ok((trimmed.to_string(), parsed))
}

fn validate_web_or_mailto(trimmed: &str, parsed: &url::Url) -> Result<String, String> {
    if matches!(parsed.scheme(), "http" | "https") {
        let rest = trimmed
            .split_once(':')
            .map(|(_, after_colon)| after_colon)
            .unwrap_or("");
        if !rest.starts_with("//") || rest.starts_with("///") {
            return Err("链接格式无效".to_string());
        }
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return Err("链接不能包含用户名或密码".to_string());
        }
    }
    match parsed.scheme() {
        "http" | "https" if parsed.host_str().is_some_and(|h| !h.is_empty()) => {
            Ok(parsed.as_str().to_string())
        }
        "mailto" if !parsed.path().trim().is_empty() => Ok(parsed.as_str().to_string()),
        "http" | "https" | "mailto" => Err("链接格式无效".to_string()),
        _ => Err("只能打开 http、https 或 mailto 链接".to_string()),
    }
}

pub(crate) fn validate_open_url(url: &str) -> Result<String, String> {
    let (trimmed, parsed) = parse_clean_url(url)?;
    validate_web_or_mailto(&trimmed, &parsed)
}

pub(crate) fn validate_open_url_allowing_bare_host(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
        return Err("链接包含非法控制字符或为空".to_string());
    }
    match url::Url::parse(trimmed) {
        Ok(parsed) => validate_web_or_mailto(trimmed, &parsed),
        Err(url::ParseError::RelativeUrlWithoutBase) => {
            let with_scheme = format!("https://{trimmed}");
            let parsed = url::Url::parse(&with_scheme).map_err(|_| "链接格式无效".to_string())?;
            validate_web_or_mailto(&with_scheme, &parsed)
        }
        Err(_) => Err("链接格式无效".to_string()),
    }
}

/// 校验控制台向外跳转的链接：允许 `http` / `https` / `mailto` 以及已登记的 `cherrystudio://` 客户端导入协议。
pub(crate) fn validate_external_app_url(url: &str) -> Result<String, String> {
    let (trimmed, parsed) = parse_clean_url(url)?;
    if parsed.scheme() == "cherrystudio" {
        let rest = trimmed
            .split_once(':')
            .map(|(_, after_colon)| after_colon)
            .unwrap_or("");
        if !rest.starts_with("//") || rest.starts_with("///") {
            return Err("链接格式无效".to_string());
        }
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return Err("链接不能包含用户名或密码".to_string());
        }
        let has_target = parsed.host_str().is_some_and(|h| !h.is_empty())
            || !parsed.path().trim_matches('/').is_empty();
        if has_target {
            return Ok(parsed.as_str().to_string());
        }
        return Err("链接格式无效".to_string());
    }
    validate_web_or_mailto(&trimmed, &parsed)
}

fn open_validated_url(app: &AppHandle, safe_url: &str) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if let Some(root) = appimage::mount_root() {
        return appimage::open_with_host_launcher(std::ffi::OsStr::new(safe_url), &root);
    }

    app.opener()
        .open_url(safe_url, None::<String>)
        .map_err(|e| e.to_string())
}

/// 用系统浏览器打开 `http:` / `https:` / `mailto:` 链接。
pub fn open_url(app: &AppHandle, url: &str) -> Result<(), String> {
    let safe_url = validate_open_url(url)?;
    open_validated_url(app, &safe_url)
}

/// 打开控制台外跳链接（除网页与邮箱外，兼容已允许的桌面客户端导入链接）。
pub fn open_external_app_url(app: &AppHandle, url: &str) -> Result<(), String> {
    let safe_url = validate_external_app_url(url)?;
    open_validated_url(app, &safe_url)
}

/// 用系统文件管理器打开目录（调用方负责保证目录已存在）。
pub fn open_path(app: &AppHandle, path: &Path) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if let Some(root) = appimage::mount_root() {
        return appimage::open_with_host_launcher(path.as_os_str(), &root);
    }

    app.opener()
        .open_path(path.to_string_lossy().to_string(), None::<String>)
        .map_err(|e| e.to_string())
}

/// 在文件管理器中显示一个已存在的文件或目录。
///
/// 文件：打开所在目录并选中它。目录：Windows / Linux 直接进入目录本身
/// （#10290；`reveal_item_in_dir` 对目录会停在上一级），macOS 仍在 Finder
/// 里选中它——`.app` 等包本身也是目录，交给 `open` 会直接启动应用。
/// AppImage 下改由清洁环境的宿主 `xdg-open` 打开所在目录，避免污染宿主 D-Bus。
pub fn reveal_path(app: &AppHandle, path: &Path) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if let Some(root) = appimage::mount_root() {
        let dir = if path.is_dir() {
            path
        } else {
            path.parent().unwrap_or(path)
        };
        return appimage::open_with_host_launcher(dir.as_os_str(), &root);
    }
    #[cfg(not(target_os = "macos"))]
    if path.is_dir() {
        // canonicalize 在 Windows 上给的是 `\\?\C:\...`，还原成普通路径再交给资源管理器
        return open_path(app, dunce::simplified(path));
    }
    #[cfg(target_os = "macos")]
    let _ = app;

    tauri_plugin_opener::reveal_item_in_dir(path).map_err(|e| e.to_string())
}

/// 生成 Linux FreeDesktop `.desktop` 深链接处理器内容。
///
/// 与 `tauri-plugin-deep-link` 的 `template.desktop` 保持一致，但由我们在 AppImage 下直接写入，
/// 从而避免通过 `std::env::set_var` 修改进程全局环境触发多线程数据竞争（UB）。
#[cfg(any(target_os = "linux", test))]
pub(crate) fn render_linux_deeplink_desktop_entry(
    name: &str,
    exec_path: &str,
    schemes: &[&str],
) -> Result<String, String> {
    let trimmed_name = name.trim();
    if trimmed_name.is_empty() || trimmed_name.chars().any(char::is_control) {
        return Err("无效的 .desktop 应用名".to_string());
    }
    if exec_path.is_empty() || exec_path.chars().any(char::is_control) {
        return Err("无效的 .desktop Exec 路径".to_string());
    }
    if schemes.is_empty() {
        return Err("深链接协议列表不能为空".to_string());
    }

    let mut mime_types = String::new();
    for scheme in schemes {
        if scheme.is_empty()
            || !scheme
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
        {
            return Err(format!("无效的深链接协议名: {scheme}"));
        }
        mime_types.push_str("x-scheme-handler/");
        mime_types.push_str(scheme);
        mime_types.push(';');
    }

    // FreeDesktop Desktop Entry 解析器（g_key_file / KDesktopFile）会先做 string 值反转义
    // （`\\` -> `\`），再做 Exec 双引号分词；因此双引号内字面量 `\` 需写成 `\\\\`，
    // `"` / `` ` `` / `$` 需写成 `\\"` / `` \\` `` / `\\$`，字面量 `%` 仍转义为 `%%`
    // 以免被桌面启动器展开为字段码（如 `%u`、`%20`）。
    let mut escaped_exec = String::with_capacity(exec_path.len());
    for ch in exec_path.chars() {
        match ch {
            '%' => escaped_exec.push_str("%%"),
            '\\' => escaped_exec.push_str(r"\\\\"),
            '"' | '`' | '$' => {
                escaped_exec.push_str(r"\\");
                escaped_exec.push(ch);
            }
            _ => escaped_exec.push(ch),
        }
    }

    Ok(format!(
        "[Desktop Entry]\nType=Application\nName={trimmed_name}\nExec=\"{escaped_exec}\" %u\nTerminal=false\nMimeType={mime_types}\nNoDisplay=true\n"
    ))
}

/// Linux AppImage 下注册深链接处理器：直接写入 `.desktop` 文件，并用逐子进程清洁环境运行
/// 宿主 `update-desktop-database` 与 `xdg-mime`，完全不修改父进程环境变量。
///
/// 非 AppImage 环境返回 `None`，由调用方回退到 `tauri-plugin-deep-link` 的默认注册流程。
#[cfg(target_os = "linux")]
pub(crate) fn register_linux_appimage_deeplinks(
    app: &AppHandle,
    schemes: &[&str],
) -> Option<Result<(), String>> {
    let root = appimage::mount_root()?;
    Some(register_linux_appimage_deeplinks_in_mount(
        app, schemes, &root,
    ))
}

#[cfg(any(target_os = "linux", test))]
fn finish_host_tool_outcome(
    tool: &str,
    required: bool,
    outcome: Result<(), String>,
) -> Result<(), String> {
    match outcome {
        Ok(()) => Ok(()),
        Err(msg) if !required => {
            log::warn!("{msg}（非必需工具 {tool}，已忽略并继续后续注册）");
            Ok(())
        }
        Err(msg) => Err(msg),
    }
}

#[cfg(any(target_os = "linux", test))]
fn run_linux_deeplink_registration_tools<F>(
    applications_dir: &std::ffi::OsStr,
    desktop_file_name: &str,
    schemes: &[&str],
    mut run_tool: F,
) -> Result<(), String>
where
    F: FnMut(&str, &[&std::ffi::OsStr], bool) -> Result<(), String>,
{
    use std::ffi::OsStr;

    // 先刷新 desktop database（宿主未安装或返回非零退出码时仅记警告，不阻断 xdg-mime）。
    finish_host_tool_outcome(
        "update-desktop-database",
        false,
        run_tool("update-desktop-database", &[applications_dir], false),
    )?;

    for scheme in schemes {
        let mime = format!("x-scheme-handler/{scheme}");
        finish_host_tool_outcome(
            "xdg-mime",
            true,
            run_tool(
                "xdg-mime",
                &[
                    OsStr::new("default"),
                    OsStr::new(desktop_file_name),
                    OsStr::new(&mime),
                ],
                true,
            ),
        )?;
    }

    Ok(())
}

#[cfg(target_os = "linux")]
fn register_linux_appimage_deeplinks_in_mount(
    app: &AppHandle,
    schemes: &[&str],
    root: &Path,
) -> Result<(), String> {
    let current_exe =
        std::env::current_exe().map_err(|e| format!("获取当前可执行文件路径失败: {e}"))?;
    let bin_name = current_exe
        .file_name()
        .ok_or_else(|| "无法解析当前可执行文件名".to_string())?
        .to_string_lossy()
        .into_owned();
    let file_name = format!("{bin_name}-handler.desktop");

    let exec_path = std::env::var_os("APPIMAGE")
        .filter(|v| !v.is_empty())
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or(current_exe);
    let exec_str = exec_path.to_string_lossy();
    let display_name = app
        .config()
        .product_name
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&app.package_info().name);

    let content = render_linux_deeplink_desktop_entry(display_name, exec_str.as_ref(), schemes)?;

    let applications_dir = app
        .path()
        .data_dir()
        .map_err(|e| format!("获取 XDG data_dir 失败: {e}"))?
        .join("applications");
    std::fs::create_dir_all(&applications_dir)
        .map_err(|e| format!("创建 applications 目录失败: {e}"))?;
    let desktop_path = applications_dir.join(&file_name);
    crate::config::atomic_write(&desktop_path, content.as_bytes())
        .map_err(|e| format!("写入深链接桌面文件失败: {e}"))?;

    run_linux_deeplink_registration_tools(
        applications_dir.as_os_str(),
        &file_name,
        schemes,
        |tool, args, required| appimage::run_host_tool(tool, args, root, required),
    )
}

#[cfg(target_os = "linux")]
pub(crate) fn is_executable(path: &Path) -> bool {
    appimage::is_executable(path)
}

#[cfg(target_os = "linux")]
pub(crate) fn spawn_host_executable(executable: &Path, label: &str) -> Result<(), String> {
    appimage::spawn_host_executable(executable, label)
}

/// 只在 Linux + AppImage 下生效的部分。
#[cfg(target_os = "linux")]
mod appimage {
    use std::ffi::{OsStr, OsString};
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};

    /// 以路径分隔符连接的变量：逐段丢掉挂载点下的段，一段不剩就整条删除。
    const PATH_LIST_VARS: &[&str] = &[
        "PATH",
        "LD_LIBRARY_PATH",
        "PYTHONPATH",
        "PERLLIB",
        "XDG_DATA_DIRS",
        "GI_TYPELIB_PATH",
        "GIO_EXTRA_MODULES",
        "QT_PLUGIN_PATH",
        "GST_PLUGIN_SYSTEM_PATH",
        "GST_PLUGIN_SYSTEM_PATH_1_0",
    ];

    /// AppRun 为自己的 WebKit 强制覆盖的变量：不是用户的选择，宿主程序用不到。
    /// 留给浏览器会把它推到 XWayland（无 XWayland 时直接起不来）并钉住
    /// AppImage 的主题，所以整条删除。
    const FORCED_VARS: &[&str] = &["GDK_BACKEND", "GTK_THEME"];

    /// 单值路径变量：整套都由 AppImage 注入，宿主程序用不到，落在挂载点里就删。
    const SINGLE_PATH_VARS: &[&str] = &[
        "PYTHONHOME",
        "GTK_DATA_PREFIX",
        "GTK_EXE_PREFIX",
        "GTK_PATH",
        "GTK_IM_MODULE_FILE",
        "GSETTINGS_SCHEMA_DIR",
        "GDK_PIXBUF_MODULE_FILE",
    ];

    const LAUNCHER: &str = "xdg-open";

    /// AppImage 挂载根。`APPIMAGE` 与 `APPDIR` 齐备（AppRun 才会同时设置）且
    /// `APPDIR` 是绝对路径时才算 AppImage；否则返回 `None`，走插件。
    pub(super) fn mount_root() -> Option<PathBuf> {
        mount_root_from(std::env::var_os("APPIMAGE"), std::env::var_os("APPDIR"))
    }

    fn mount_root_from(appimage: Option<OsString>, appdir: Option<OsString>) -> Option<PathBuf> {
        let (appimage, appdir) = (appimage?, appdir?);
        if appimage.is_empty() || appdir.is_empty() {
            return None;
        }
        let root = PathBuf::from(appdir);
        root.is_absolute().then_some(root)
    }

    /// 起宿主 `xdg-open` 打开 `target`（URL 或路径）。
    ///
    /// 子进程拿清理过的环境，否则宿主 `kde-open` / `gio` 会加载挂载点里的
    /// `libssl` / `libgio` 而崩掉。退出码不阻塞调用方：`setsid` 后的子进程在后台
    /// 收尸，失败只记日志（浏览器起不来不该让 UI 卡住，也不该静默）。
    pub(super) fn open_with_host_launcher(target: &OsStr, root: &Path) -> Result<(), String> {
        let path_env = std::env::var_os("PATH").unwrap_or_default();
        let launcher = host_launcher(&path_env, root).ok_or_else(|| {
            format!(
                "PATH 里没有 AppImage 挂载点 {} 之外可执行的 {LAUNCHER}",
                root.display()
            )
        })?;
        log::debug!("AppImage: 用 {} 打开目标", launcher.display());

        let mut cmd = host_command(&launcher, target, root, |key| std::env::var_os(key));
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        detach(&mut cmd);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动 {} 失败: {e}", launcher.display()))?;

        std::thread::spawn(move || match child.wait() {
            Ok(status) if !status.success() => {
                log::warn!("{LAUNCHER} 退出码 {status}，目标可能没有打开");
            }
            Ok(_) => {}
            Err(e) => log::warn!("等待 {LAUNCHER} 退出失败: {e}"),
        });

        Ok(())
    }

    pub(super) fn spawn_host_executable(executable: &Path, label: &str) -> Result<(), String> {
        let mut cmd = Command::new(executable);
        if let Some(root) = mount_root() {
            scrub_command_env(&mut cmd, &root, |key| std::env::var_os(key));
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        detach(&mut cmd);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to launch {label}: {e}"))?;
        let label = label.to_owned();
        std::thread::spawn(move || match child.wait() {
            Ok(status) if !status.success() => {
                log::warn!("{label} exited with status {status}");
            }
            Ok(_) => {}
            Err(e) => log::warn!("Failed waiting for {label}: {e}"),
        });
        Ok(())
    }

    fn detach(cmd: &mut Command) {
        use std::os::unix::process::CommandExt;

        // setsid 而非只换进程组：新会话脱离控制终端，从终端启动时 Ctrl-C
        // 不会连带打断已经交出去的浏览器。
        // SAFETY: setsid 是 async-signal-safe；fork 出的子进程继承父进程组、
        // 必不是会话组长，调用不会因 EPERM 失败。
        unsafe {
            cmd.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }

    /// 在 AppImage 环境下用清洗后的子进程环境同步运行宿主工具（如 `xdg-mime` / `update-desktop-database`）。
    /// 父进程环境全程保持只读，避免多线程并发读 `getenv` 触发未定义行为。
    pub(super) fn run_host_tool(
        tool: &str,
        args: &[&OsStr],
        root: &Path,
        required: bool,
    ) -> Result<(), String> {
        let path_env = std::env::var_os("PATH").unwrap_or_default();
        let Some(program) = host_tool(tool, &path_env, root) else {
            let msg = format!(
                "PATH 里没有 AppImage 挂载点 {} 之外可执行的 {tool}",
                root.display()
            );
            if required {
                return Err(msg);
            }
            log::warn!("{msg}");
            return Ok(());
        };
        log::debug!("AppImage: 用宿主工具 {} 执行深链接注册", program.display());

        let mut cmd = host_tool_command(&program, args.iter().copied(), root, |key| {
            std::env::var_os(key)
        });
        cmd.stdin(Stdio::null());
        let output = match cmd.output() {
            Ok(output) => output,
            Err(e) => {
                return super::finish_host_tool_outcome(
                    tool,
                    required,
                    Err(format!("启动 {} 失败: {e}", program.display())),
                );
            }
        };
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let details = stderr.trim();
            let err_msg = if details.is_empty() {
                format!("{tool} 退出码 {}", output.status)
            } else {
                format!("{tool} 失败（{}）: {details}", output.status)
            };
            return super::finish_host_tool_outcome(tool, required, Err(err_msg));
        }
        Ok(())
    }

    /// PATH 里第一个落在挂载点之外、且真的可执行的宿主工具。
    ///
    /// AppImage 自带的那份就在挂载点里，正好被这里跳过。只看绝对路径段：
    /// 相对段是相对子进程的 cwd 解析的，而 AppImage 的 cwd 就在挂载点里。
    fn host_tool(tool: &str, path_env: &OsStr, root: &Path) -> Option<PathBuf> {
        std::env::split_paths(path_env)
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join(tool))
            .find(|candidate| !candidate.starts_with(root) && is_executable(candidate))
    }

    fn host_launcher(path_env: &OsStr, root: &Path) -> Option<PathBuf> {
        host_tool(LAUNCHER, path_env, root)
    }

    pub(super) fn is_executable(path: &Path) -> bool {
        use std::os::unix::fs::PermissionsExt;

        std::fs::metadata(path)
            .map(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }

    /// 组出宿主 launcher 的命令。`env` 是变量名到值的查找函数：生产传
    /// `std::env::var_os`，测试传假环境。
    fn host_command(
        launcher: &Path,
        target: &OsStr,
        root: &Path,
        env: impl Fn(&str) -> Option<OsString>,
    ) -> Command {
        host_tool_command(launcher, [target], root, env)
    }

    /// 组出任意宿主工具的命令，只给子进程注入清理过的环境。
    fn host_tool_command<I, S>(
        program: &Path,
        args: I,
        root: &Path,
        env: impl Fn(&str) -> Option<OsString>,
    ) -> Command
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        let mut cmd = Command::new(program);
        cmd.args(args);
        scrub_command_env(&mut cmd, root, env);
        cmd
    }

    fn scrub_command_env(cmd: &mut Command, root: &Path, env: impl Fn(&str) -> Option<OsString>) {
        let mut apply = |key: &str, scrub: fn(&OsStr, &Path) -> Option<OsString>| {
            let Some(value) = env(key) else { return };
            match scrub(&value, root) {
                Some(kept) => cmd.env(key, kept),
                None => cmd.env_remove(key),
            };
        };
        for key in PATH_LIST_VARS {
            apply(key, scrub_path_list);
        }
        for key in SINGLE_PATH_VARS {
            apply(key, scrub_single_path);
        }
        apply("LD_PRELOAD", scrub_preload);

        for key in FORCED_VARS {
            cmd.env_remove(key);
        }
    }

    // 以下 scrub_* 返回 `Some(值)` 表示照此传给子进程，`None` 表示整条删除。

    /// 逐段丢掉挂载点下的段；一段不剩就是 AppImage 独有的变量，整条删除。
    fn scrub_path_list(value: &OsStr, root: &Path) -> Option<OsString> {
        // 空段要一起丢掉：AppRun 拼出来的 LD_LIBRARY_PATH 以分隔符结尾，
        // 空段在动态链接器眼里等于当前目录。
        let kept: Vec<PathBuf> = std::env::split_paths(value)
            .filter(|segment| !segment.as_os_str().is_empty() && !segment.starts_with(root))
            .collect();
        if kept.is_empty() {
            return None;
        }
        // join 失败说明段里带了分隔符之外的异常字符，宁可不传。
        std::env::join_paths(kept).ok()
    }

    /// `LD_PRELOAD` 同时认冒号与空白分隔，任一段来自挂载点就整条丢弃。
    fn scrub_preload(value: &OsStr, root: &Path) -> Option<OsString> {
        let from_mount = value
            .to_string_lossy()
            .split(|c: char| c == ':' || c.is_whitespace())
            .filter(|token| !token.is_empty())
            .any(|token| Path::new(token).starts_with(root));
        (!from_mount).then(|| value.to_os_string())
    }

    fn scrub_single_path(value: &OsStr, root: &Path) -> Option<OsString> {
        (!Path::new(value).starts_with(root)).then(|| value.to_os_string())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        use std::collections::HashMap;
        use std::os::unix::fs::PermissionsExt;

        const MOUNT: &str = "/tmp/.mount_CC-SwifmjiFo";

        /// `Some(None)` = 被显式删除，`Some(Some(v))` = 被设为 v，`None` = 没碰。
        fn env_of(cmd: &Command, key: &str) -> Option<Option<OsString>> {
            cmd.get_envs()
                .find(|(name, _)| *name == OsStr::new(key))
                .map(|(_, value)| value.map(|v| v.to_os_string()))
        }

        fn scrub(f: fn(&OsStr, &Path) -> Option<OsString>, value: &str) -> Option<OsString> {
            f(OsStr::new(value), Path::new(MOUNT))
        }

        fn write_file(path: &Path, mode: u32) {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"#!/bin/sh\n").unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
        }

        #[test]
        fn mount_root_needs_both_appimage_vars_and_an_absolute_appdir() {
            assert_eq!(
                mount_root_from(Some("/home/u/CC.AppImage".into()), Some(MOUNT.into())),
                Some(PathBuf::from(MOUNT))
            );
            assert_eq!(
                mount_root_from(Some("/home/u/CC.AppImage".into()), None),
                None
            );
            assert_eq!(mount_root_from(None, Some(MOUNT.into())), None);
            assert_eq!(mount_root_from(Some("".into()), Some(MOUNT.into())), None);
            assert_eq!(
                mount_root_from(
                    Some("/home/u/CC.AppImage".into()),
                    Some("squashfs-root".into())
                ),
                None
            );
        }

        #[test]
        fn path_lists_lose_the_mount_segments_and_the_empty_tail() {
            // AppRun 真正写出来的形态：只有挂载点、且以分隔符结尾。
            assert_eq!(
                scrub(scrub_path_list, &format!("{MOUNT}/usr/lib:{MOUNT}/lib64:")),
                None
            );

            // 真实值里的段带尾斜杠，例如 `$APPDIR/usr/bin/`。
            assert_eq!(
                scrub(
                    scrub_path_list,
                    &format!("{MOUNT}/usr/bin/:{MOUNT}/bin/:/usr/local/bin:/usr/bin")
                ),
                Some("/usr/local/bin:/usr/bin".into())
            );
        }

        #[test]
        fn path_lists_match_by_component_not_by_string_prefix() {
            // 长得像挂载点的兄弟目录（/tmp/.mount_X-foo）是用户自己的路径，保留。
            let value = format!("{MOUNT}-other/bin:{MOUNT}2/bin:/usr/bin");
            assert_eq!(scrub(scrub_path_list, &value), Some(value.into()));
        }

        #[test]
        fn single_path_vars_are_dropped_only_inside_the_mount() {
            assert_eq!(scrub(scrub_single_path, &format!("{MOUNT}//usr")), None);
            // hook 里 `GTK_DATA_PREFIX=$APPDIR`，就是挂载根本身。
            assert_eq!(scrub(scrub_single_path, MOUNT), None);
            // 用户自己的 PYTHONHOME 不该被牵连。
            assert_eq!(
                scrub(scrub_single_path, "/opt/python"),
                Some("/opt/python".into())
            );
        }

        #[test]
        fn preload_is_dropped_when_any_token_comes_from_the_mount() {
            // glibc 的 LD_PRELOAD 除了冒号也认空白。
            assert_eq!(
                scrub(
                    scrub_preload,
                    &format!("/usr/lib/host.so {MOUNT}/usr/lib/mount.so")
                ),
                None
            );
            assert_eq!(
                scrub(scrub_preload, "/usr/lib/host.so:/opt/extra.so"),
                Some("/usr/lib/host.so:/opt/extra.so".into())
            );
        }

        #[test]
        fn launcher_skips_the_appimage_copy_the_non_executable_and_the_directory() {
            let tmp = tempfile::tempdir().unwrap();
            let root = tmp.path().join("mount");
            write_file(&root.join("usr/bin").join(LAUNCHER), 0o755);

            let noexec = tmp.path().join("noexec/bin");
            write_file(&noexec.join(LAUNCHER), 0o644);

            // 目录带执行位，但它不是可执行文件。
            std::fs::create_dir_all(tmp.path().join("dir/bin").join(LAUNCHER)).unwrap();

            let host = tmp.path().join("host/bin").join(LAUNCHER);
            write_file(&host, 0o755);

            let path_env = std::env::join_paths([
                root.join("usr/bin"),
                noexec,
                tmp.path().join("dir/bin"),
                host.parent().unwrap().to_path_buf(),
            ])
            .unwrap();

            assert_eq!(host_launcher(&path_env, &root), Some(host));
        }

        #[test]
        fn launcher_is_none_when_only_the_appimage_copy_exists() {
            let tmp = tempfile::tempdir().unwrap();
            let root = tmp.path().join("mount");
            write_file(&root.join("usr/bin").join(LAUNCHER), 0o755);

            let path_env = std::env::join_paths([root.join("usr/bin")]).unwrap();
            assert_eq!(host_launcher(&path_env, &root), None);
        }

        #[test]
        fn command_gets_the_scrubbed_app_run_environment() {
            let mut env: HashMap<&str, OsString> = HashMap::new();
            env.insert(
                "PATH",
                format!("{MOUNT}/usr/bin:{MOUNT}/bin:/usr/local/bin:/usr/bin").into(),
            );
            env.insert(
                "LD_LIBRARY_PATH",
                format!("{MOUNT}/usr/lib:{MOUNT}/lib64:").into(),
            );
            env.insert(
                "XDG_DATA_DIRS",
                format!("{MOUNT}/usr/share/:/usr/share").into(),
            );
            env.insert("PYTHONHOME", format!("{MOUNT}/usr/").into());
            env.insert("PERLLIB", format!("{MOUNT}/usr/share/perl5/:").into());
            env.insert(
                "QT_PLUGIN_PATH",
                format!("{MOUNT}/usr/lib/qt5/plugins/").into(),
            );
            env.insert(
                "LD_PRELOAD",
                format!("{MOUNT}/usr/lib/x86_64-linux-gnu/libx.so").into(),
            );
            // AppRun 为自己的 WebKit 强制覆盖的两个变量。
            env.insert("GDK_BACKEND", "x11".into());
            env.insert("GTK_THEME", "Adwaita:dark".into());

            let cmd = host_command(
                Path::new("/usr/bin/xdg-open"),
                OsStr::new("https://example.com"),
                Path::new(MOUNT),
                |key| env.get(key).cloned(),
            );

            assert_eq!(cmd.get_program(), OsStr::new("/usr/bin/xdg-open"));
            assert_eq!(
                cmd.get_args().collect::<Vec<_>>(),
                vec![OsStr::new("https://example.com")]
            );
            assert_eq!(
                env_of(&cmd, "PATH"),
                Some(Some(OsString::from("/usr/local/bin:/usr/bin")))
            );
            assert_eq!(env_of(&cmd, "LD_LIBRARY_PATH"), Some(None));
            assert_eq!(
                env_of(&cmd, "XDG_DATA_DIRS"),
                Some(Some(OsString::from("/usr/share")))
            );
            assert_eq!(env_of(&cmd, "PYTHONHOME"), Some(None));
            assert_eq!(env_of(&cmd, "PERLLIB"), Some(None));
            assert_eq!(env_of(&cmd, "QT_PLUGIN_PATH"), Some(None));
            assert_eq!(env_of(&cmd, "LD_PRELOAD"), Some(None));
            // 宿主浏览器自己选后端和主题，不继承 AppImage 的 WebKit 补丁。
            assert_eq!(env_of(&cmd, "GDK_BACKEND"), Some(None));
            assert_eq!(env_of(&cmd, "GTK_THEME"), Some(None));
        }

        #[test]
        fn host_tool_command_scrubs_env_for_xdg_mime_without_touching_process_env() {
            let mut env: HashMap<&str, OsString> = HashMap::new();
            env.insert("PATH", format!("{MOUNT}/usr/bin:/usr/bin").into());
            env.insert(
                "LD_LIBRARY_PATH",
                format!("{MOUNT}/usr/lib:/usr/lib").into(),
            );
            env.insert("LD_PRELOAD", format!("{MOUNT}/usr/lib/preload.so").into());

            let cmd = host_tool_command(
                Path::new("/usr/bin/xdg-mime"),
                [
                    "default",
                    "luchikey-switch-handler.desktop",
                    "x-scheme-handler/luchikey",
                ],
                Path::new(MOUNT),
                |key| env.get(key).cloned(),
            );

            assert_eq!(cmd.get_program(), OsStr::new("/usr/bin/xdg-mime"));
            assert_eq!(
                cmd.get_args().collect::<Vec<_>>(),
                vec![
                    OsStr::new("default"),
                    OsStr::new("luchikey-switch-handler.desktop"),
                    OsStr::new("x-scheme-handler/luchikey"),
                ]
            );
            assert_eq!(env_of(&cmd, "PATH"), Some(Some(OsString::from("/usr/bin"))));
            assert_eq!(
                env_of(&cmd, "LD_LIBRARY_PATH"),
                Some(Some(OsString::from("/usr/lib")))
            );
            assert_eq!(env_of(&cmd, "LD_PRELOAD"), Some(None));
        }

        #[test]
        fn run_host_tool_warns_and_continues_on_nonzero_exit_when_optional() {
            let tmp = tempfile::tempdir().unwrap();
            let mount = tmp.path().join("mount");
            let host_bin = tmp.path().join("host/bin");
            let failing_tool = host_bin.join("update-desktop-database");
            std::fs::create_dir_all(&host_bin).unwrap();
            std::fs::write(&failing_tool, b"#!/bin/sh\necho 'warn' >&2\nexit 1\n").unwrap();
            std::fs::set_permissions(&failing_tool, std::fs::Permissions::from_mode(0o755))
                .unwrap();

            let mut cmd = host_tool_command(&failing_tool, ["."], &mount, |_| None);
            let output = cmd.output().expect("execute failing tool");
            assert!(!output.status.success());
            assert!(super::super::finish_host_tool_outcome(
                "update-desktop-database",
                false,
                Err(format!("update-desktop-database 退出码 {}", output.status))
            )
            .is_ok());
            assert!(super::super::finish_host_tool_outcome(
                "xdg-mime",
                true,
                Err(format!("xdg-mime 退出码 {}", output.status))
            )
            .is_err());
        }
    }
}

#[cfg(test)]
mod url_tests {
    use super::{
        render_linux_deeplink_desktop_entry, validate_external_app_url, validate_open_url,
        validate_open_url_allowing_bare_host,
    };

    #[test]
    fn allows_valid_web_and_mailto_urls() {
        assert_eq!(
            validate_open_url("https://sub2api.luchikey.com/pricing?tab=all").unwrap(),
            "https://sub2api.luchikey.com/pricing?tab=all"
        );
        assert_eq!(
            validate_open_url("  mailto:support@luchikey.com  ").unwrap(),
            "mailto:support@luchikey.com"
        );
    }

    #[test]
    fn rejects_control_chars_credentials_and_dangerous_schemes() {
        for bad in [
            "",
            "   ",
            "https://example.com/\nopen",
            "https://example.com/\0evil",
            "https://user:pass@example.com/login",
            "https://admin@example.com/",
            "javascript:alert(1)",
            "file:///C:/Windows/System32/calc.exe",
            "https:///no-host",
            "mailto:",
            "cherrystudio://providers/api-key?v=1",
        ] {
            assert!(validate_open_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn external_app_url_allows_cherrystudio_and_rejects_arbitrary_schemes() {
        assert_eq!(
            validate_external_app_url("cherrystudio://providers/api-key?v=1&data=abc").unwrap(),
            "cherrystudio://providers/api-key?v=1&data=abc"
        );
        assert_eq!(
            validate_external_app_url("https://sub2api.luchikey.com/docs").unwrap(),
            "https://sub2api.luchikey.com/docs"
        );
        for bad in [
            "ms-msdt:id=PCWDiagnostic",
            "search-ms:query=calc",
            "smb://127.0.0.1/share",
            "file:///C:/Windows/win.ini",
            "cherrystudio://",
            "cherrystudio:providers",
            "cherrystudio://user:pass@providers/api-key",
            "https://user:pass@example.com/",
        ] {
            assert!(validate_external_app_url(bad).is_err(), "{bad}");
        }

        assert_eq!(
            validate_open_url_allowing_bare_host("example.com/docs").unwrap(),
            "https://example.com/docs"
        );
        assert!(validate_open_url_allowing_bare_host("https://example.com/\nopen").is_err());
        assert!(validate_open_url_allowing_bare_host("https://user:pass@example.com/").is_err());
    }

    #[test]
    fn render_linux_deeplink_desktop_entry_formats_schemes_and_rejects_control_chars() {
        let entry = render_linux_deeplink_desktop_entry(
            "LuchiKey",
            "/home/u/LuchiKey.AppImage",
            &["luchikey", "ccswitch"],
        )
        .expect("valid desktop entry");
        assert!(entry.contains("Name=LuchiKey\n"));
        assert!(entry.contains("Exec=\"/home/u/LuchiKey.AppImage\" %u\n"));
        assert!(entry.contains("MimeType=x-scheme-handler/luchikey;x-scheme-handler/ccswitch;\n"));
        assert!(entry.contains("NoDisplay=true\n"));

        // Escapes backslashes, quotes, dollar signs, backticks (two-pass FreeDesktop string + Exec)
        // and percent signs in Exec path.
        let tricky_path = "/tmp/a\"b$c`d\\e/my%20app/%u/100%/app.AppImage";
        let escaped = render_linux_deeplink_desktop_entry("App", tricky_path, &["luchikey"])
            .expect("escaped exec");
        let expected_line = r#"Exec="/tmp/a\\"b\\$c\\`d\\\\e/my%%20app/%%u/100%%/app.AppImage" %u"#;
        assert!(
            escaped.contains(&format!("{expected_line}\n")),
            "unexpected Exec line in:\n{escaped}"
        );

        // Verify FreeDesktop 2-pass unescaping (g_key_file string unescape -> Exec quoted unescape)
        // accepts every escape sequence and round-trips back to the exact executable path.
        let raw_exec_value = expected_line.strip_prefix("Exec=").unwrap();
        let mut after_string_pass = String::new();
        let mut chars = raw_exec_value.chars();
        while let Some(ch) = chars.next() {
            if ch == '\\' {
                match chars.next() {
                    Some('\\') => after_string_pass.push('\\'),
                    Some('s') => after_string_pass.push(' '),
                    Some('n') => after_string_pass.push('\n'),
                    Some('t') => after_string_pass.push('\t'),
                    Some('r') => after_string_pass.push('\r'),
                    other => panic!("invalid FreeDesktop string escape: \\{other:?}"),
                }
            } else {
                after_string_pass.push(ch);
            }
        }
        let quoted_arg = after_string_pass
            .strip_prefix('"')
            .and_then(|s| s.strip_suffix("\" %u"))
            .expect("Exec must stay double-quoted with %u suffix");
        let mut roundtripped = String::new();
        let mut qchars = quoted_arg.chars();
        while let Some(ch) = qchars.next() {
            match ch {
                '\\' => {
                    let next = qchars.next().expect("dangling Exec escape");
                    assert!(matches!(next, '"' | '`' | '$' | '\\'));
                    roundtripped.push(next);
                }
                '%' => {
                    assert_eq!(qchars.next(), Some('%'), "unescaped % field code");
                    roundtripped.push('%');
                }
                other => roundtripped.push(other),
            }
        }
        assert_eq!(roundtripped, tricky_path);

        // Rejects control characters and invalid schemes.
        assert!(
            render_linux_deeplink_desktop_entry("Bad\nName", "/usr/bin/app", &["luchikey"])
                .is_err()
        );
        assert!(render_linux_deeplink_desktop_entry(
            "App",
            "/usr/bin/app\nExec=evil",
            &["luchikey"]
        )
        .is_err());
        assert!(render_linux_deeplink_desktop_entry("App", "/usr/bin/app", &[]).is_err());
        assert!(
            render_linux_deeplink_desktop_entry("App", "/usr/bin/app", &["bad;scheme"]).is_err()
        );
    }

    #[test]
    fn optional_update_desktop_database_failure_does_not_block_xdg_mime() {
        use std::ffi::OsStr;

        let mut recorded: Vec<(String, Vec<String>, bool)> = Vec::new();
        super::run_linux_deeplink_registration_tools(
            OsStr::new("/home/u/.local/share/applications"),
            "luchikey-handler.desktop",
            &["luchikey", "ccswitch"],
            |tool, args, required| {
                recorded.push((
                    tool.to_string(),
                    args.iter()
                        .map(|a| a.to_string_lossy().into_owned())
                        .collect(),
                    required,
                ));
                if tool == "update-desktop-database" {
                    super::finish_host_tool_outcome(
                        tool,
                        required,
                        Err("update-desktop-database 失败（exit status: 1）: warning".to_string()),
                    )
                } else {
                    Ok(())
                }
            },
        )
        .expect("optional update-desktop-database failure must not abort xdg-mime registration");

        assert_eq!(recorded.len(), 3);
        assert_eq!(recorded[0].0, "update-desktop-database");
        assert!(!recorded[0].2);
        assert_eq!(recorded[1].0, "xdg-mime");
        assert!(recorded[1].2);
        assert_eq!(
            recorded[1].1,
            vec![
                "default".to_string(),
                "luchikey-handler.desktop".to_string(),
                "x-scheme-handler/luchikey".to_string(),
            ]
        );
        assert_eq!(recorded[2].0, "xdg-mime");
        assert!(recorded[2].2);
        assert_eq!(
            recorded[2].1,
            vec![
                "default".to_string(),
                "luchikey-handler.desktop".to_string(),
                "x-scheme-handler/ccswitch".to_string(),
            ]
        );

        let err = super::run_linux_deeplink_registration_tools(
            OsStr::new("/home/u/.local/share/applications"),
            "luchikey-handler.desktop",
            &["luchikey"],
            |tool, _args, required| {
                if tool == "xdg-mime" {
                    super::finish_host_tool_outcome(
                        tool,
                        required,
                        Err("xdg-mime 退出码 1".to_string()),
                    )
                } else {
                    Ok(())
                }
            },
        )
        .expect_err("required xdg-mime failure must propagate");
        assert!(err.contains("xdg-mime"));
    }
}
