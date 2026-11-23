//! LuchiKey 版：应用里的中转站控制台窗口。

/// 控制台窗口的标签。这个窗口显示远程网页，不给任何 capability，应用命令也不许它调用
/// （见 `ipc_guard`）。
pub const CONSOLE_LABEL: &str = "luchikey-console";
