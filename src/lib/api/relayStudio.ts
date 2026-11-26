import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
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
  return StudioOpenResultSchema.parse(raw);
}
