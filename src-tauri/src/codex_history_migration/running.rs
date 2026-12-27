//! LuchiKey 版：判断 Codex 有没有在运行。
//!
//! 运行中的 Codex 一直开着当前会话的文件往后追加。迁移会话分组要替换会话文件（写临时文件
//! 再改名），替换以后 Codex 手里的句柄指向的是被换掉的旧文件，之后追加的内容就丢了。
//! 所以只在 Codex 没有运行时迁移（见 `relay::schedule_codex_history_migration`）。

/// Codex 进程运行状态：显式区分「明确在运行」「明确未运行」与「进程列表不可读（未知）」。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CodexProcessState {
    Running,
    NotRunning,
    Unknown,
}

/// 探测 Codex 进程运行状态：命令行、桌面版和编辑器插件的 app-server 都算。
/// 读不了进程列表时返回 [`CodexProcessState::Unknown`]，由调用方按保守策略处理并记录专门告警。
pub(crate) fn codex_process_state() -> CodexProcessState {
    codex_process_state_from(running_process_names())
}

/// 兼容旧调用方（`Option<bool>`）：未知状态保守折算为 `Some(true)`，避免盲迁破坏 rollout。
pub(crate) fn codex_process_running() -> Option<bool> {
    match codex_process_state() {
        CodexProcessState::Running | CodexProcessState::Unknown => Some(true),
        CodexProcessState::NotRunning => Some(false),
    }
}

fn codex_process_state_from(names: Option<Vec<String>>) -> CodexProcessState {
    match names {
        Some(names) if names.iter().any(|name| is_codex_process_name(name)) => {
            CodexProcessState::Running
        }
        Some(_) => CodexProcessState::NotRunning,
        None => CodexProcessState::Unknown,
    }
}

/// 会写会话文件的 Codex 程序（去掉 `.exe`、转成小写以后的名字）。命令行、桌面版和编辑器插件
/// 的 app-server 都叫 `codex`，其余几个是从源码装时单独出的程序。
const CODEX_PROGRAMS: [&str; 5] = [
    "codex",
    "codex-exec",
    "codex-tui",
    "codex-mcp-server",
    "codex-app-server",
];

/// npm 包里的 Codex 带平台后缀（`codex-x86_64-pc-windows-msvc.exe` 这类），后缀以 CPU 架构开头。
const NPM_TARGET_ARCHES: [&str; 5] = ["x86_64-", "aarch64-", "arm64-", "i686-", "armv7-"];

/// Linux 的 `ps -o comm=` 只给进程名的前 15 个字符。
const LINUX_COMM_LEN: usize = 15;

/// 进程名是不是会写会话文件的 Codex。
///
/// `codex-` 开头的不全算：应用商店版 Codex 装的 `codex-windows-sandbox-service.exe` 是开机
/// 自启的 Windows 服务，Codex 关了它也一直在跑；`codex-code-mode-host`、
/// `codex-computer-use-swift` 这些辅助程序也不写会话。把它们算进来，迁移就永远等不到 Codex
/// 退出。`CodexBar` 之类名字里带 codex 的别家工具也不算。
pub(crate) fn is_codex_process_name(name: &str) -> bool {
    let base = name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(name)
        .trim()
        .to_ascii_lowercase();
    let stem = base.strip_suffix(".exe").unwrap_or(&base);
    let known_program = CODEX_PROGRAMS.iter().any(|program| {
        *program == stem || (stem.len() == LINUX_COMM_LEN && program.starts_with(stem))
    });
    known_program
        || stem.strip_prefix("codex-").is_some_and(|target| {
            NPM_TARGET_ARCHES
                .iter()
                .any(|arch| target.starts_with(arch))
        })
}

#[cfg(windows)]
fn running_process_names() -> Option<Vec<String>> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    // SAFETY: 参数是常量；返回的句柄只在本函数里用，最后关掉。
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE || snapshot.is_null() {
        log::debug!("读取进程列表失败");
        return None;
    }
    // SAFETY: PROCESSENTRY32W 是纯数据结构，全零是合法值；dwSize 按文档先填好。
    let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
    entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
    let mut names = Vec::new();
    // SAFETY: snapshot 有效，entry.dwSize 已设置。
    let mut more = unsafe { Process32FirstW(snapshot, &mut entry) } != 0;
    while more {
        let len = entry
            .szExeFile
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(entry.szExeFile.len());
        names.push(String::from_utf16_lossy(&entry.szExeFile[..len]));
        // SAFETY: 同上。
        more = unsafe { Process32NextW(snapshot, &mut entry) } != 0;
    }
    // SAFETY: snapshot 是上面打开的有效句柄，只关这一次。
    unsafe { CloseHandle(snapshot) };
    Some(names)
}

#[cfg(unix)]
fn running_process_names() -> Option<Vec<String>> {
    let output = std::process::Command::new("ps")
        .args(["-Ao", "comm="])
        .env("LC_ALL", "C")
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|error| log::debug!("读取进程表失败: {error}"))
        .ok()?;
    output.status.success().then(|| {
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(|line| line.trim().to_string())
            .filter(|line| !line.is_empty())
            .collect()
    })
}

#[cfg(not(any(windows, unix)))]
fn running_process_names() -> Option<Vec<String>> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_codex_processes_only() {
        for name in [
            "codex",
            "codex.exe",
            "Codex.exe",
            "CODEX",
            "codex-x86_64-pc-windows-msvc.exe",
            "codex-aarch64-pc-windows-msvc.exe",
            "codex-aarch64-apple-darwin",
            "/usr/local/bin/codex",
            r"C:\Users\me\AppData\Local\Programs\Codex\Codex.exe",
            "codex-exec",
            "codex-tui.exe",
            "codex-mcp-server",
            "codex-app-server.exe",
        ] {
            assert!(is_codex_process_name(name), "{name} is Codex");
        }
        for name in [
            "CodexBar",
            "codexbar.exe",
            "luchikey-switch.exe",
            "node.exe",
            "code.exe",
            "",
            "codex-",
            "codex-.exe",
        ] {
            assert!(!is_codex_process_name(name), "{name} is not Codex");
        }
    }

    /// 应用商店版 Codex 装的 Windows 服务开机就跑、Codex 关了也不退；它和其他辅助程序都不写
    /// 会话文件。算成 Codex 的话，迁移会一直等下去。
    #[test]
    fn codex_helpers_and_services_do_not_count() {
        for name in [
            "codex-windows-sandbox-service.exe",
            r"C:\Program Files\WindowsApps\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0\app\resources\codex-windows-sandbox-service.exe",
            "codex-code-mode-host.exe",
            "codex-computer-use-swift.exe",
            "codex-linux-sandbox",
            "codex-responses-api-proxy",
        ] {
            assert!(
                !is_codex_process_name(name),
                "{name} does not write sessions"
            );
        }
    }

    /// Linux 的 `ps -o comm=` 只给前 15 个字符。
    #[test]
    fn recognises_names_cut_to_fifteen_characters() {
        for name in [
            "codex-x86_64-un",
            "codex-aarch64-u",
            "codex-mcp-serve",
            "codex-app-serve",
        ] {
            assert!(is_codex_process_name(name), "{name} is Codex");
        }
        for name in ["codex-windows-s", "codex-code-mode", "codex-linux-san"] {
            assert!(!is_codex_process_name(name), "{name} is not Codex");
        }
    }

    #[test]
    fn lists_processes_on_this_platform() {
        let names = running_process_names().expect("process list is readable");
        assert!(!names.is_empty());
        // 能读到进程列表时不会返回 Unknown（测试进程自己就在列表里）
        assert_ne!(codex_process_state(), CodexProcessState::Unknown);
        assert!(codex_process_running().is_some());
    }

    #[test]
    fn unreadable_process_list_returns_unknown_distinct_from_running() {
        assert_eq!(codex_process_state_from(None), CodexProcessState::Unknown);
        assert_eq!(
            codex_process_state_from(Some(vec!["node.exe".to_string()])),
            CodexProcessState::NotRunning
        );
        assert_eq!(
            codex_process_state_from(Some(vec!["codex.exe".to_string()])),
            CodexProcessState::Running
        );
    }
}
