import { invoke } from "@tauri-apps/api/core";

/** 复制的秘密多久后清掉（剪贴板里还是它时） */
const CLEAR_AFTER_SECONDS = 60;

/**
 * LuchiKey 版：复制秘密（两步验证的密钥、恢复码）。Windows / macOS / Linux X11 上由后端尽量
 * 标记不进剪贴板历史，60 秒后剪贴板里还是它就清掉（`src-tauri/src/commands/secret_clipboard.rs`）。
 * 纯 Wayland 或后端写不进去时退回 WebView 的剪贴板（没有这些标记，也不会自动清）。
 */
export async function copySecret(text: string): Promise<void> {
  try {
    await invoke("copy_secret_to_clipboard", {
      text,
      clearAfterSecs: CLEAR_AFTER_SECONDS,
    });
  } catch {
    await navigator.clipboard.writeText(text);
  }
}
