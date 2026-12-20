import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import { openShopSso, type RelayError } from "./relayAccount";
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

/** 触发 Rust typed command 一键免密打开官方代充商店（换票码仅经 Rust 和系统浏览器，绝不进 WebView）。 */
export function openRelayShopSso(
  theme?: string,
  lang?: string,
): Promise<void> {
  return openShopSso(theme, lang);
}
