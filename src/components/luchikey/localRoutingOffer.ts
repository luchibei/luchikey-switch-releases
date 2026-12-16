import { isRelayProvider, providerBaseUrl } from "@/lib/luchikey/relay";
import type { Provider, Settings } from "@/types";
import type { AppModeView } from "@/types/proxy";

/**
 * 与后端 `src-tauri/src/proxy/request_compression.rs` 中 `ALLOWED_HOSTS` 保持一致：
 * 只有指向这些 LuchiKey 中转站域名的请求才会被本机路由做 gzip 请求体压缩。
 */
export const CODEX_COMPRESSION_HOSTS: ReadonlySet<string> = new Set([
  "sub2api.luchi.cc",
  "api.luchi.cc",
  "app.luchikey.org",
  "sub2api.luchikey.com",
  "api.luchikey.com",
  "sub2api.luchikey.cn",
  "api.luchikey.cn",
]);

/**
 * 当前 Codex 供应商是否会受益于本机路由的请求压缩：
 * - 官方账号（category === "official"）排除：Codex CLI 直连官方时自带原生 Zstd 压缩，
 *   经本地代理反而无法走官方直连压缩，且后端不压缩非 LuchiKey 域名。
 * - 仅对指向 LuchiKey 中转站域名（含 `sub2api.*` 与 `api.*`）或无自定义地址的一键中转卡返回 true。
 */
export function isCodexCompressionEligibleProvider(
  provider: Pick<Provider, "id" | "category" | "settingsConfig"> | undefined,
): boolean {
  if (!provider || provider.category === "official") return false;
  const baseUrl = providerBaseUrl("codex", provider);
  if (typeof baseUrl === "string" && baseUrl.trim()) {
    try {
      const parsed = new URL(baseUrl.trim());
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        return false;
      }
      const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
      return CODEX_COMPRESSION_HOSTS.has(host);
    } catch {
      return false;
    }
  }
  return isRelayProvider("codex", provider);
}

/**
 * Codex 本地路由引导决策：
 * - `"wait"`: 设置、模式或供应商列表尚在加载，先不动作。
 * - `"skip"`: 尚未通过首次欢迎弹窗、已经处理完、Codex 暂无直连供应商、或当前供应商不是 LuchiKey 中转站。
 * - `"mark"`: Codex 已经在本地路由（route / stack）里，静默把标记写成已处理。
 * - `"auto"`: 全新安装用户首次激活 LuchiKey Codex 中转站，直接自动开启本地路由（不弹窗）。
 * - `"ask"`: 从旧版升级上来的老用户当前在直连 LuchiKey Codex，弹出一次性开启邀请。
 */
export type LocalRoutingOffer = "wait" | "skip" | "mark" | "auto" | "ask";

export function decideLocalRoutingOffer(
  settings: Settings | undefined,
  mode: AppModeView | undefined,
  isCodexRelayActive: boolean | undefined,
): LocalRoutingOffer {
  if (settings == null) return "wait";
  if (settings.firstRunNoticeConfirmed !== true) return "skip";

  const autoPending = settings.codexAutoLocalRoutingPending === true;
  const noticeConfirmed = settings.localRoutingNoticeConfirmed === true;
  if (!autoPending && noticeConfirmed) return "skip";

  if (mode == null) return "wait";
  if (mode.mode !== "direct") return "mark";
  if (!mode.directProviderId) return "skip";
  if (isCodexRelayActive === undefined) return "wait";
  if (!isCodexRelayActive) return "skip";

  return autoPending ? "auto" : "ask";
}
