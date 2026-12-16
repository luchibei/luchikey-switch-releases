import { invoke } from "@tauri-apps/api/core";
import { settingsApi } from "@/lib/api/settings";
import { safeHttpsUrl } from "@/lib/luchikey/safeUrl";
import { isMailtoHref } from "./contactChannels";

/** 打开客服渠道链接：https 走 settingsApi.openExternal，mailto 直接调用 Rust 的 open_external */
export async function openChannelLink(href: string): Promise<void> {
  const httpsUrl = safeHttpsUrl(href);
  if (httpsUrl) {
    await settingsApi.openExternal(httpsUrl);
    return;
  }
  if (isMailtoHref(href)) {
    await invoke("open_external", { url: href });
    return;
  }
  throw new Error(`Unsupported channel URL: ${href}`);
}
