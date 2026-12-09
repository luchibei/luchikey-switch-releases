import { invoke } from "@tauri-apps/api/core";

/** 复制的秘密多久后清掉（剪贴板里还是它时） */
export const SECRET_CLIPBOARD_CLEAR_AFTER_SECONDS = 60;

export type SecretCopyProtection = "protected" | "fallback";

export interface SecretCopyResult {
  /**
   * - `"protected"`：原生受保护剪贴板写入成功（尽量不进剪贴板历史，到期自动清除）
   * - `"fallback"`：原生写入不可用/失败或平台缺少受保护标记，已降级（提示用户手动清理）
   */
  protection: SecretCopyProtection;
  /** 实际安排的自动清除秒数；未安排自动清除或降级到 Web 剪贴板时为 `null` */
  clearAfterSecs: number | null;
  historyExcluded?: boolean;
  cloudExcluded?: boolean;
  monitoringExcluded?: boolean;
  autoClearScheduled?: boolean;
}

interface NativeSecretClipboardResult {
  protection?: unknown;
  protected?: unknown;
  historyExcluded?: unknown;
  cloudExcluded?: unknown;
  monitoringExcluded?: unknown;
  autoClearScheduled?: unknown;
  clearAfterSecs?: unknown;
}

function parseNativeSecretCopyResult(raw: unknown): SecretCopyResult {
  // 兼容旧版 Tauri 命令或既有单测返回 void / boolean 的情况
  if (raw === undefined || raw === true) {
    return {
      protection: "protected",
      clearAfterSecs: SECRET_CLIPBOARD_CLEAR_AFTER_SECONDS,
    };
  }
  if (raw === false || typeof raw !== "object" || raw === null) {
    return {
      protection: "fallback",
      clearAfterSecs: null,
    };
  }

  const res = raw as NativeSecretClipboardResult;
  const autoClearScheduled =
    typeof res.autoClearScheduled === "boolean"
      ? res.autoClearScheduled
      : true;
  const isProtected =
    res.protection === "protected" &&
    res.protected !== false &&
    autoClearScheduled;
  const clearAfterSecs =
    autoClearScheduled &&
    typeof res.clearAfterSecs === "number" &&
    Number.isFinite(res.clearAfterSecs) &&
    res.clearAfterSecs > 0
      ? res.clearAfterSecs
      : null;

  return {
    protection: isProtected ? "protected" : "fallback",
    clearAfterSecs,
    ...(typeof res.historyExcluded === "boolean"
      ? { historyExcluded: res.historyExcluded }
      : {}),
    ...(typeof res.cloudExcluded === "boolean"
      ? { cloudExcluded: res.cloudExcluded }
      : {}),
    ...(typeof res.monitoringExcluded === "boolean"
      ? { monitoringExcluded: res.monitoringExcluded }
      : {}),
    ...(typeof res.autoClearScheduled === "boolean"
      ? { autoClearScheduled: res.autoClearScheduled }
      : {}),
  };
}

/**
 * LuchiKey 版：复制秘密（两步验证的密钥、恢复码）。Windows / macOS / Linux X11 上由后端尽量
 * 标记不进剪贴板历史，60 秒后剪贴板里还是它就清掉（`src-tauri/src/commands/secret_clipboard.rs`）。
 * 纯 Wayland 或后端写不进去时退回 WebView 的剪贴板（没有这些标记，也不会自动清），并返回
 * 结构化 `SecretCopyResult` 供界面如实提示用户。
 */
export async function copySecret(text: string): Promise<SecretCopyResult> {
  try {
    const raw = await invoke<unknown>("copy_secret_to_clipboard", {
      text,
      clearAfterSecs: SECRET_CLIPBOARD_CLEAR_AFTER_SECONDS,
    });
    return parseNativeSecretCopyResult(raw);
  } catch {
    await navigator.clipboard.writeText(text);
    return {
      protection: "fallback",
      clearAfterSecs: null,
    };
  }
}
