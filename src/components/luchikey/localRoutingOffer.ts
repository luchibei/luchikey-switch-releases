import { RELAY_ORIGINS } from "@/config/relayOrigins";
import { proxyApi } from "@/lib/api/proxy";
import { isRelayProvider, providerBaseUrl } from "@/lib/luchikey/relay";
import type { Provider, Settings } from "@/types";
import type { AppModeView } from "@/types/proxy";
import { extractErrorMessage } from "@/utils/errorUtils";

const PROXY_PORT_MIN = 15721;
const PROXY_PORT_MAX = 15799;
const MAX_PORT_PROBE_ATTEMPTS = 16;

const PORT_BIND_ERROR_PATTERN =
  /BindFailed|address already in use|(?:端口|連接埠)[^\n]*(?:占用|用不了|被系统保留|被系統保留)|被别的程序独占|被系统保留|被系統保留|reserved by the system|port\s*\d*\s*(?:is\s*)?(?:already\s*)?in\s*use|PermissionDenied|10013|10048|EACCES|EADDRINUSE/i;

/** 判断错误文案是否属于本地代理端口被占用（`BindFailed`）。 */
export function isPortBindError(message: string | null | undefined): boolean {
  return Boolean(message && PORT_BIND_ERROR_PATTERN.test(message));
}

/**
 * 端口冲突时自动在 `15721..=15799` 中探测空闲端口并启动本地代理：
 * 若全部候选都失败或遇到非端口占用错误，恢复原代理配置后再抛出。
 */
export async function switchToFreeProxyPortAndStart(
  conflictPort?: number,
): Promise<{ port: number }> {
  const original = await proxyApi.getGlobalProxyConfig();
  const excluded = conflictPort ?? original.listenPort;
  const span = PROXY_PORT_MAX - PROXY_PORT_MIN + 1;
  const startOffset =
    excluded >= PROXY_PORT_MIN && excluded <= PROXY_PORT_MAX
      ? (excluded - PROXY_PORT_MIN + 1) % span
      : 0;

  let lastError: unknown;
  let attempts = 0;
  for (let i = 0; i < span && attempts < MAX_PORT_PROBE_ATTEMPTS; i += 1) {
    const candidate = PROXY_PORT_MIN + ((startOffset + i) % span);
    if (candidate === excluded) continue;
    attempts += 1;
    try {
      await proxyApi.updateGlobalProxyConfig({
        ...original,
        listenPort: candidate,
      });
      await proxyApi.startProxyServer();
      return { port: candidate };
    } catch (error) {
      lastError = error;
      const detail = extractErrorMessage(error) || String(error);
      if (!isPortBindError(detail)) {
        await proxyApi.updateGlobalProxyConfig(original).catch(() => {});
        throw error;
      }
    }
  }
  await proxyApi.updateGlobalProxyConfig(original).catch(() => {});
  throw lastError ?? new Error("No available local proxy port in 15721-15799");
}

/**
 * 与后端 `src-tauri/src/proxy/request_compression.rs` 中 LuchiKey 网关域名保持一致：
 * 从 `RELAY_ORIGINS` 自动派生全部 5 镜像域（含 `luchikeyai.com` 与 `app.luchikey.org`），
 * 并包含历史 `api.*` 别名，只有指向这些域名的请求才会被本机路由做请求体压缩。
 */
export const CODEX_COMPRESSION_HOSTS: ReadonlySet<string> = new Set([
  ...RELAY_ORIGINS.map((origin) => new URL(origin).hostname.toLowerCase()),
  "www.luchikeyai.com",
  "api.luchi.cc",
  "api.luchikey.com",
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
