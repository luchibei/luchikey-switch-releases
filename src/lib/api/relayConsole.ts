import { invoke } from "@tauri-apps/api/core";

/**
 * LuchiKey 版：应用里的中转站控制台窗口（后端见 `src-tauri/src/relay_console`）。
 * 页面路径和打开失败时的处理见 `src/lib/luchikey/console.ts`。
 */
export const relayConsoleApi = {
  /** 打开控制台窗口（已经开着就切过去）；`path` 是站内路径，如 `/keys`。 */
  open: (path?: string, title?: string): Promise<void> =>
    invoke("open_relay_console", { path: path ?? null, title: title ?? null }),

  /** 清除控制台窗口的登录状态和缓存（不把窗口弹出来；开着的话页面回到登录页）。 */
  clearData: (title?: string): Promise<void> =>
    invoke("clear_relay_console_data", { title: title ?? null }),
};
