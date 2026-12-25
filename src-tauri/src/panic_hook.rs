//! Panic Hook 模块
//!
//! 在应用崩溃时捕获 panic 信息并记录到 `<app_config_dir>/crash.log` 文件中（默认 `~/.cc-switch/crash.log`）。
//! 便于用户和开发者诊断闪退问题。

use crate::sync_utils::MutexExt;
use regex::Regex;
use std::fs::{self, OpenOptions};
use std::io::Write;
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
use std::panic;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

/// 应用版本号（从 Cargo.toml 读取）
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const CRASH_LOG_MAX_SIZE: u64 = 5 * 1024 * 1024;
const CRASH_LOG_ARCHIVES_TO_KEEP: usize = 2;

static APP_CONFIG_DIR: OnceLock<PathBuf> = OnceLock::new();
static CRASH_LOG_LOCK: Mutex<()> = Mutex::new(());
static EMERGENCY_DETACH_SPAWNED: AtomicBool = AtomicBool::new(false);

fn should_spawn_emergency_detach(already_spawned: bool, is_test: bool, args: &[String]) -> bool {
    if already_spawned || is_test {
        return false;
    }
    !args
        .iter()
        .skip(1)
        .any(|arg| arg == crate::DETACH_PROXY_ARG)
}

/// 崩溃落盘后 best-effort 拉起独立子进程 `--detach-proxy`，将仍指向 `127.0.0.1:15721` 的
/// 客户端 live 配置恢复直连，避免在已崩溃进程内竞争锁死锁或遗留死代理。
fn spawn_emergency_detach_proxy_if_needed() {
    let args: Vec<String> = std::env::args().collect();
    if !should_spawn_emergency_detach(
        EMERGENCY_DETACH_SPAWNED.load(Ordering::SeqCst),
        cfg!(test),
        &args,
    ) {
        return;
    }
    if EMERGENCY_DETACH_SPAWNED.swap(true, Ordering::SeqCst) {
        return;
    }
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let mut cmd = std::process::Command::new(exe);
    cmd.arg(crate::DETACH_PROXY_ARG)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let _ = cmd.spawn();
}

pub fn init_app_config_dir(dir: PathBuf) {
    let _ = APP_CONFIG_DIR.set(dir);
}

/// 获取默认应用配置目录（不会 panic）
fn default_app_config_dir() -> PathBuf {
    crate::config::get_home_dir().join(".luchikey-switch")
}

/// 获取应用配置目录（优先使用初始化时写入的值；不会 panic）
fn get_app_config_dir() -> PathBuf {
    APP_CONFIG_DIR
        .get()
        .cloned()
        .unwrap_or_else(default_app_config_dir)
}

/// 脱敏 panic 文本、日志与 backtrace：剥离 TOML 源码行、URL 凭据与查询参数、常见认证头、密钥字样与用户主目录路径。
pub(crate) fn sanitize_diagnostic_text(text: &str) -> String {
    static PATTERNS: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    let patterns = PATTERNS.get_or_init(|| {
        [
            (r"(?i)\b((?:https?|socks5h?)://)[^/@\s]+@", "${1}[REDACTED]@"),
            (r#"([?&][A-Za-z0-9_.~-]+)=([^&#\s"'<>]*)"#, "$1=[REDACTED]"),
            (
                r#"(?i)\b(Bearer|Basic|Token|ApiKey|Digest)\s+[^\s"',}\]]+"#,
                "$1 [REDACTED]",
            ),
            (
                r#"(?i)("(?:[\w-]*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|secret[_-]?access[_-]?key|access[_-]?key[_-]?id|secret[_-]?key|private[_-]?key|encryption[_-]?key|auth[_-]?token|bearer[_-]?token|session[_-]?token|setup[_-]?token|temp[_-]?token|handoff[_-]?code|verify[_-]?code|totp[_-]?code|otp[_-]?code|totp[_-]?secret|experimental_bearer_token|recovery[_-]?codes|password|passwd|secret|cookie|set-cookie|authorization|x-api-key|x-goog-api-key|x[_-]?auth[_-]?token)[\w-]*|token|secretKey|accessKey)"\s*:\s*")[^"\r\n]*(")"#,
                "${1}[REDACTED]${2}",
            ),
            (
                r#"(?i)(\\"(?:[\w-]*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|secret[_-]?access[_-]?key|access[_-]?key[_-]?id|secret[_-]?key|private[_-]?key|encryption[_-]?key|auth[_-]?token|bearer[_-]?token|session[_-]?token|setup[_-]?token|temp[_-]?token|handoff[_-]?code|verify[_-]?code|totp[_-]?code|otp[_-]?code|totp[_-]?secret|experimental_bearer_token|recovery[_-]?codes|password|passwd|secret|cookie|set-cookie|authorization|x-api-key|x-goog-api-key|x[_-]?auth[_-]?token)[\w-]*|token|secretKey|accessKey)\\"\s*:\s*\\")[^"\r\n\\]*(\\")"#,
                "${1}[REDACTED]${2}",
            ),
            (
                r#"(?i)\b(Cookie|Set-Cookie|X-Api-Key|X-Goog-Api-Key|X-Auth-Token|Authorization|Proxy-Authorization)\s*:\s*[^\r\n]+"#,
                "$1: [REDACTED]",
            ),
            (
                r#"(?i)\b([A-Za-z0-9_]*(?:api_key|access_key_id|secret_access_key|secret_key|private_key|encryption[_-]?key|auth_token|access_token|refresh_token|bearer_token|session_token|id_token|setup[_-]?token|temp[_-]?token|x[_-]?auth[_-]?token|handoff[_-]?code|verify[_-]?code|totp[_-]?code|otp[_-]?code|client_secret|totp_secret|recovery_codes|password|passwd|secret|cookie)[A-Za-z0-9_]*)\s*:\s*(?:Some\(\s*"[^"\r\n]*"\s*\)|"[^"\r\n]*")"#,
                "$1: \"[REDACTED]\"",
            ),
            (
                r#"(?i)\b([A-Za-z0-9_]*(?:API[_-]?KEY|SECRET[_-]?ACCESS[_-]?KEY|ACCESS[_-]?KEY[_-]?ID|SECRET[_-]?KEY|PRIVATE[_-]?KEY|ENCRYPTION[_-]?KEY|AUTH[_-]?TOKEN|ACCESS[_-]?TOKEN|REFRESH[_-]?TOKEN|BEARER[_-]?TOKEN|SESSION[_-]?TOKEN|ID[_-]?TOKEN|SETUP[_-]?TOKEN|TEMP[_-]?TOKEN|X[_-]?AUTH[_-]?TOKEN|HANDOFF[_-]?CODE|VERIFY[_-]?CODE|TOTP[_-]?CODE|OTP[_-]?CODE|CLIENT[_-]?SECRET|TOTP[_-]?SECRET|PASSWORD|PASSWD|SECRET|COOKIE)[A-Za-z0-9_]*)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s,;\r\n]+)"#,
                "$1=[REDACTED]",
            ),
            (
                r"(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----",
                "[REDACTED PRIVATE KEY]",
            ),
            (
                r"(?:\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bxai-[A-Za-z0-9_-]{16,}\b|\bhf_[A-Za-z0-9]{16,}\b|sk-[A-Za-z0-9._~+/-]{6,}|AIza[A-Za-z0-9_-]{8,}|rt_[0-9a-f]{32,}|mcp_code_[A-Za-z0-9_-]{20,}|github_pat_[A-Za-z0-9_]{6,}|gh[pousr]_[A-Za-z0-9_]{6,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|otpauth://[^\s'\x22]+)",
                "[REDACTED]",
            ),
            (
                r"\b[A-Za-z0-9_][A-Za-z0-9._%+-]*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b",
                "[REDACTED]",
            ),
        ]
        .into_iter()
        .filter_map(|(pat, rep)| Regex::new(pat).ok().map(|re| (re, rep)))
        .collect()
    });

    let mut sanitized = crate::error_for_log(text);
    for (regex, replacement) in patterns {
        sanitized = regex.replace_all(&sanitized, *replacement).into_owned();
    }

    let home = crate::config::get_home_dir();
    let home_str = home.to_string_lossy();
    let trimmed_home = home_str.trim_end_matches(['/', '\\']);
    if trimmed_home.len() >= 4 {
        let mut variants = vec![trimmed_home.to_string()];
        let slash = trimmed_home.replace('\\', "/");
        if slash != trimmed_home {
            variants.push(slash);
        }
        let escaped = trimmed_home.replace('\\', "\\\\");
        if escaped != trimmed_home {
            variants.push(escaped);
        }
        for variant in variants {
            sanitized = replace_home_literal(&sanitized, &variant);
        }
    }

    sanitized
}

fn replace_home_literal(input: &str, needle: &str) -> String {
    if needle.is_empty() {
        return input.to_string();
    }
    #[cfg(windows)]
    {
        let lower_input = input.to_ascii_lowercase();
        let lower_needle = needle.to_ascii_lowercase();
        if lower_input.len() == input.len() && lower_needle.len() == needle.len() {
            let mut out = String::with_capacity(input.len());
            let mut cursor = 0;
            while let Some(pos) = lower_input[cursor..].find(&lower_needle) {
                let start = cursor + pos;
                out.push_str(&input[cursor..start]);
                out.push('~');
                cursor = start + needle.len();
            }
            if cursor == 0 {
                return input.to_string();
            }
            out.push_str(&input[cursor..]);
            return out;
        }
        if let Ok(re) = Regex::new(&format!("(?i){}", regex::escape(needle))) {
            return re.replace_all(input, "~").into_owned();
        }
        input.to_string()
    }
    #[cfg(not(windows))]
    {
        if input.contains(needle) {
            input.replace(needle, "~")
        } else {
            input.to_string()
        }
    }
}

fn sanitize_panic_text(text: &str) -> String {
    sanitize_diagnostic_text(text)
}

/// 获取崩溃日志文件路径
fn get_crash_log_path() -> PathBuf {
    get_app_config_dir().join("crash.log")
}

fn rotated_crash_log_path(path: &Path, index: usize) -> PathBuf {
    let mut rotated = path.as_os_str().to_os_string();
    rotated.push(format!(".{index}"));
    PathBuf::from(rotated)
}

fn rotate_crash_log_if_needed_with_limit(
    path: &Path,
    max_size: u64,
    archives_to_keep: usize,
) -> std::io::Result<()> {
    let size = match fs::metadata(path) {
        Ok(metadata) => metadata.len(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    if size < max_size || archives_to_keep == 0 {
        return Ok(());
    }

    for index in (1..=archives_to_keep).rev() {
        let source = if index == 1 {
            path.to_path_buf()
        } else {
            rotated_crash_log_path(path, index - 1)
        };
        if !source.exists() {
            continue;
        }

        let destination = rotated_crash_log_path(path, index);
        if destination.exists() {
            fs::remove_file(&destination)?;
        }
        fs::rename(source, destination)?;
    }

    Ok(())
}

fn rotate_crash_log_if_needed(path: &Path) -> std::io::Result<()> {
    rotate_crash_log_if_needed_with_limit(path, CRASH_LOG_MAX_SIZE, CRASH_LOG_ARCHIVES_TO_KEEP)
}

/// 获取日志目录路径
pub fn get_log_dir() -> PathBuf {
    get_app_config_dir().join("logs")
}

/// 安全获取环境信息（不会 panic）
fn get_system_info() -> String {
    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;
    let family = std::env::consts::FAMILY;

    // 安全获取当前工作目录（脱敏用户主目录路径）
    let cwd = std::env::current_dir()
        .map(|p| sanitize_diagnostic_text(&p.display().to_string()))
        .unwrap_or_else(|_| "unknown".to_string());

    // 安全获取当前线程信息
    let thread = std::thread::current();
    let thread_name = thread.name().unwrap_or("unnamed");
    let thread_id = format!("{:?}", thread.id());

    format!(
        "OS: {os} ({family})\n\
         Arch: {arch}\n\
         App Version: {APP_VERSION}\n\
         Working Dir: {cwd}\n\
         Thread: {thread_name} (ID: {thread_id})"
    )
}

/// 设置 panic hook，捕获崩溃信息并写入日志文件
///
/// 在应用启动时调用此函数，确保任何 panic 都会被记录。
/// 日志格式包含：
/// - 时间戳
/// - 应用版本和系统信息
/// - Panic 信息
/// - 发生位置（文件:行号）
/// - Backtrace（完整调用栈）
pub fn setup_panic_hook() {
    // 启用 backtrace（确保 release 模式也能捕获）
    if std::env::var("RUST_BACKTRACE").is_err() {
        std::env::set_var("RUST_BACKTRACE", "1");
    }

    let default_hook = panic::take_hook();

    panic::set_hook(Box::new(move |panic_info| {
        let log_path = get_crash_log_path();

        // 确保目录存在
        if let Some(parent) = log_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        // 构建崩溃信息（使用 catch_unwind 保护时间格式化，避免嵌套 panic）
        let timestamp = std::panic::catch_unwind(|| {
            chrono::Local::now()
                .format("%Y-%m-%d %H:%M:%S%.3f")
                .to_string()
        })
        .unwrap_or_else(|_| {
            // chrono panic 时回退到 unix timestamp
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| format!("unix:{}.{:03}", d.as_secs(), d.subsec_millis()))
                .unwrap_or_else(|_| "unknown".to_string())
        });

        // 获取系统信息
        let system_info = std::panic::catch_unwind(get_system_info)
            .unwrap_or_else(|_| "Failed to get system info".to_string());

        // 获取 panic 消息（尝试多种方式提取）
        let raw_message = if let Some(s) = panic_info.payload().downcast_ref::<&str>() {
            s.to_string()
        } else if let Some(s) = panic_info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            // 尝试使用 Display trait
            format!("{panic_info}")
        };
        let message = std::panic::catch_unwind(|| sanitize_panic_text(&raw_message))
            .unwrap_or_else(|_| "[panic message redaction failed]".to_string());

        // 获取位置信息
        let location = if let Some(loc) = panic_info.location() {
            format!(
                "File: {}\n         Line: {}\n         Column: {}",
                loc.file(),
                loc.line(),
                loc.column()
            )
        } else {
            "Unknown location".to_string()
        };

        // 捕获 backtrace（完整调用栈）
        let backtrace = std::backtrace::Backtrace::force_capture();
        let raw_backtrace = format!("{backtrace}");
        let backtrace_str = std::panic::catch_unwind(|| sanitize_panic_text(&raw_backtrace))
            .unwrap_or_else(|_| "[backtrace redaction failed]".to_string());

        // 格式化日志条目
        let separator = "=".repeat(80);
        let sub_separator = "-".repeat(40);
        let crash_entry = format!(
            r#"
{separator}
[CRASH REPORT] {timestamp}
{separator}

{sub_separator}
System Information
{sub_separator}
{system_info}

{sub_separator}
Error Details
{sub_separator}
Message: {message}

Location: {location}

{sub_separator}
Stack Trace (Backtrace)
{sub_separator}
{backtrace_str}

{separator}
"#
        );

        // 将 size check、轮转和追加合成同一个临界区，避免多线程同时 panic
        // 时两个 hook 竞争 rename 而丢失归档。
        let crash_log_guard = CRASH_LOG_LOCK.lock_recover();
        let _ = rotate_crash_log_if_needed(&log_path);
        let mut open_options = OpenOptions::new();
        open_options.create(true).append(true);
        #[cfg(unix)]
        open_options.mode(0o600);
        let saved = if let Ok(mut file) = open_options.open(&log_path) {
            let _ = file.write_all(crash_entry.as_bytes());
            let _ = file.flush();
            true
        } else {
            false
        };
        drop(crash_log_guard);

        if saved {
            eprintln!(
                "\n[LuchiKey-Switch] Crash log saved to: {}",
                log_path.display()
            );
        }

        // 写完崩溃日志后 best-effort 拉起 `--detach-proxy` 摘除 15721 接管，避免崩溃后 CLI 持续断网。
        let _ = std::panic::catch_unwind(spawn_emergency_detach_proxy_if_needed);

        // 同时输出到 stderr（便于开发调试）
        eprintln!("{crash_entry}");

        // 仅在 debug 构建下调用 default_hook，避免 release stderr 泄露未脱敏 panic 原文
        #[cfg(debug_assertions)]
        default_hook(panic_info);
        #[cfg(not(debug_assertions))]
        let _ = &default_hook;
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_crash_log_path() {
        let path = get_crash_log_path();
        assert!(path.ends_with("crash.log"));
        assert!(path.to_string_lossy().contains(".luchikey-switch"));
    }

    #[test]
    fn test_system_info() {
        let info = get_system_info();
        assert!(info.contains("OS:"));
        assert!(info.contains("Arch:"));
        assert!(info.contains("App Version:"));
    }

    #[test]
    fn crash_log_rotation_keeps_bounded_archives() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("crash.log");

        fs::write(&path, b"first").unwrap();
        rotate_crash_log_if_needed_with_limit(&path, 4, 2).unwrap();
        assert!(!path.exists());
        assert_eq!(
            fs::read(rotated_crash_log_path(&path, 1)).unwrap(),
            b"first"
        );

        fs::write(&path, b"second").unwrap();
        rotate_crash_log_if_needed_with_limit(&path, 4, 2).unwrap();
        assert_eq!(
            fs::read(rotated_crash_log_path(&path, 1)).unwrap(),
            b"second"
        );
        assert_eq!(
            fs::read(rotated_crash_log_path(&path, 2)).unwrap(),
            b"first"
        );

        fs::write(&path, b"third").unwrap();
        rotate_crash_log_if_needed_with_limit(&path, 4, 2).unwrap();
        assert_eq!(
            fs::read(rotated_crash_log_path(&path, 1)).unwrap(),
            b"third"
        );
        assert_eq!(
            fs::read(rotated_crash_log_path(&path, 2)).unwrap(),
            b"second"
        );
        assert!(!rotated_crash_log_path(&path, 3).exists());
    }

    #[test]
    fn sanitize_panic_text_redacts_secrets_and_proxy_credentials() {
        let raw = r#"failed proxy http://alice:supersecret@127.0.0.1:7890 with Bearer jwt-token-123 and sk-ant-api03-secret999 and https://gw.test/cb?code=abc&state=xyz {"apiKey":"json-secret-1","refreshToken":"rt-json-2"} ANTHROPIC_AUTH_TOKEN=env-secret-3 Cookie: session=cookie-secret-4"#;
        let sanitized = sanitize_panic_text(raw);
        assert!(!sanitized.contains("alice:supersecret"), "{sanitized}");
        assert!(!sanitized.contains("jwt-token-123"), "{sanitized}");
        assert!(!sanitized.contains("sk-ant-api03-secret999"), "{sanitized}");
        assert!(!sanitized.contains("=abc"), "{sanitized}");
        assert!(!sanitized.contains("json-secret-1"), "{sanitized}");
        assert!(!sanitized.contains("rt-json-2"), "{sanitized}");
        assert!(!sanitized.contains("env-secret-3"), "{sanitized}");
        assert!(!sanitized.contains("cookie-secret-4"), "{sanitized}");
        assert!(sanitized.contains("[REDACTED]"), "{sanitized}");
    }

    #[test]
    fn sanitize_diagnostic_text_redacts_s3_debug_bare_keys_and_pem() {
        let pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtestsecretbody\n-----END RSA PRIVATE KEY-----";
        let raw = format!(
            "S3Config {{ secret_access_key: \"s3-secret-val\", api_key: Some(\"opt-key-1\") }} \
             {{\"secretAccessKey\":\"json-s3-sec\",\"accessKeyId\":\"AKIA1234567890ABCDEF\"}} \
             \\{{\\\"apiKey\\\":\\\"escaped-sec-1\\\"\\}} \
             AWS_SECRET_ACCESS_KEY=aws-env-sec SESSION_TOKEN=sess-tok-1 \
             xai-1234567890abcdefghij hf_1234567890abcdefghij {pem}"
        );
        let sanitized = sanitize_diagnostic_text(&raw);
        for leak in [
            "s3-secret-val",
            "opt-key-1",
            "json-s3-sec",
            "AKIA1234567890ABCDEF",
            "escaped-sec-1",
            "aws-env-sec",
            "sess-tok-1",
            "xai-1234567890abcdefghij",
            "hf_1234567890abcdefghij",
            "testsecretbody",
        ] {
            assert!(!sanitized.contains(leak), "leaked {leak}: {sanitized}");
        }
    }

    #[test]
    fn sanitize_diagnostic_text_redacts_emails_encryption_key_and_onetime_auth_secrets() {
        let raw = r#"user alice.smith+1@example.co.uk mailto:bob@sub.domain.org
{"encryptionKey":"enc-json-1","encryption_key":"enc-json-2","setupToken":"setup-j1","temp_token":"temp-j2","handoffCode":"ho-j3","verify_code":"vc-j4","totp_code":"tc-j5","otpCode":"oc-j6","x-auth-token":"xat-j7"}
{\"encryptionKey\":\"enc-esc-1\",\"tempToken\":\"temp-esc-2\"}
X-Auth-Token: xat-hdr-8
Sync { encryption_key: "enc-dbg-9", setup_token: Some("setup-dbg-10"), temp_token: "temp-dbg-11", handoff_code: "ho-dbg-12", verify_code: "vc-dbg-13", totp_code: "tc-dbg-14", otp_code: "oc-dbg-15" }
ENCRYPTION_KEY=enc-env-16 setup-token=setup-env-17 temp_token=temp-env-18 handoff-code=ho-env-19 verify_code=vc-env-20 totp-code=tc-env-21 otp_code=oc-env-22 x-auth-token=xat-env-23
proxy http://bob:pw@proxy.example.com:8080 crate@1.2.3"#;
        let sanitized = sanitize_diagnostic_text(raw);
        for leak in [
            "alice.smith+1@example.co.uk",
            "bob@sub.domain.org",
            "enc-json-1",
            "enc-json-2",
            "setup-j1",
            "temp-j2",
            "ho-j3",
            "vc-j4",
            "tc-j5",
            "oc-j6",
            "xat-j7",
            "enc-esc-1",
            "temp-esc-2",
            "xat-hdr-8",
            "enc-dbg-9",
            "setup-dbg-10",
            "temp-dbg-11",
            "ho-dbg-12",
            "vc-dbg-13",
            "tc-dbg-14",
            "oc-dbg-15",
            "enc-env-16",
            "setup-env-17",
            "temp-env-18",
            "ho-env-19",
            "vc-env-20",
            "tc-env-21",
            "oc-env-22",
            "xat-env-23",
            "bob:pw",
        ] {
            assert!(!sanitized.contains(leak), "leaked {leak}: {sanitized}");
        }
        assert!(
            sanitized.contains("http://[REDACTED]@proxy.example.com:8080"),
            "{sanitized}"
        );
        assert!(sanitized.contains("crate@1.2.3"), "{sanitized}");
    }

    #[test]
    fn emergency_detach_guard_prevents_test_and_recursive_spawn() {
        let normal = vec!["luchikey-switch".to_string()];
        let recursive = vec![
            "luchikey-switch".to_string(),
            crate::DETACH_PROXY_ARG.to_string(),
        ];
        assert!(should_spawn_emergency_detach(false, false, &normal));
        assert!(!should_spawn_emergency_detach(true, false, &normal));
        assert!(!should_spawn_emergency_detach(false, true, &normal));
        assert!(!should_spawn_emergency_detach(false, false, &recursive));
    }
}
