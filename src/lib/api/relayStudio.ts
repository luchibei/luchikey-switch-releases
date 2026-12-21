import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import type { RelayError } from "./relayAccount";
import { optionalStr } from "./relayGateway";

export type StudioTarget = "image" | "chat";

const StudioOpenResultSchema = z.object({
  outcome: z.enum(["signedIn", "plain"]),
  fallbackKind: optionalStr(),
});

export type StudioOpenResult = z.output<typeof StudioOpenResultSchema>;

/** 触发 Rust typed command 打开生图/对话工作台（换票码仅经过系统浏览器，绝不进 WebView）。 */
export async function openRelayStudio(
  target: StudioTarget,
): Promise<StudioOpenResult> {
  const raw = await invoke<unknown>("relay_open_studio", { target });
  const parsed = StudioOpenResultSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const error: RelayError = {
      kind: "unexpectedResponse",
      message: issue
        ? `relay_open_studio: ${issue.path.join(".")} ${issue.message}`
        : "relay_open_studio: invalid response",
    };
    throw error;
  }
  return parsed.data;
}

/**
 * 在系统浏览器中打开带一次性 SSO 换票码的网页控制台指定路径（如 `/profile` 添加 Passkey）。
 * 未登录或发码失败时 Rust 自动降级为普通地址并返回 `outcome: "plain"`；换票码绝不返回前端。
 */
export async function openRelayConsoleExternal(
  path?: string | null,
): Promise<StudioOpenResult> {
  const raw = await invoke<unknown>("relay_open_console_external", {
    path: path ?? null,
  });
  const parsed = StudioOpenResultSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const error: RelayError = {
      kind: "unexpectedResponse",
      message: issue
        ? `relay_open_console_external: ${issue.path.join(".")} ${issue.message}`
        : "relay_open_console_external: invalid response",
    };
    throw error;
  }
  return parsed.data;
}
