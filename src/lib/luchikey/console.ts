/**
 * LuchiKey 版：打开中转站控制台。
 *
 * 控制台在应用自己的窗口里打开：用户在那里登录中转站账号，充值、新建 Key、看用量……和
 * 网页版一样；控制台里点「导入」生成的链接直接交给本应用导入。窗口打不开时（极少见，比如
 * 系统的 WebView 组件出错）退回到系统浏览器。
 */
import { relayConsoleApi, settingsApi } from "@/lib/api";
import { reportFrontendError } from "@/lib/frontendLogger";
import {
  EDITION,
  mapEditionUrlForHost,
  RELAY_CONSOLE_PAGES,
  type RelayConsolePage,
} from "@/config/edition";

/** 打开的结果：应用窗口、系统浏览器（应用窗口打不开时），或者都没打开。 */
export type RelayConsoleOpenResult = "app" | "browser" | "failed";

/** 控制台某一页的完整地址；不给页面时是控制台首页。 */
export function relayConsoleUrl(
  page?: RelayConsolePage,
  relayHostOrUrl?: string | null,
): string {
  return new URL(
    page ? RELAY_CONSOLE_PAGES[page] : "/",
    mapEditionUrlForHost(EDITION.consoleUrl, relayHostOrUrl),
  ).toString();
}

function isSafeConsolePath(path: string, consoleUrl: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//") || /[\r\n\\]/.test(path)) {
    return false;
  }
  try {
    const base = new URL(consoleUrl);
    return new URL(path, base).origin === base.origin;
  } catch {
    return false;
  }
}

let pendingClear: Promise<void> = Promise.resolve();

/** 在应用的控制台窗口里打开站内路径（支持带 query 参数）；打不开时退到系统浏览器。 */
export async function openRelayConsolePath(
  path: string | undefined,
  title: string,
  relayHostOrUrl?: string | null,
): Promise<RelayConsoleOpenResult> {
  const consoleOrigin = mapEditionUrlForHost(
    EDITION.consoleUrl,
    relayHostOrUrl,
  );
  if (path !== undefined && !isSafeConsolePath(path, consoleOrigin)) {
    reportFrontendError(
      "[luchikey] Refusing unsafe console path",
      new Error("Unsafe console path"),
    );
    return "failed";
  }
  await pendingClear;
  try {
    await relayConsoleApi.open(path, title);
    return "app";
  } catch (error) {
    reportFrontendError("[luchikey] Failed to open the console window", error);
  }
  try {
    const url = new URL(path ?? "/", consoleOrigin).toString();
    await settingsApi.openExternal(url);
    return "browser";
  } catch (error) {
    reportFrontendError(
      "[luchikey] Failed to open the console in a browser",
      error,
    );
    return "failed";
  }
}

/** 在应用的控制台窗口里打开某一页；打不开时改用系统浏览器。不抛错，结果由返回值说明。 */
export async function openRelayConsole(
  page: RelayConsolePage | undefined,
  title: string,
  relayHostOrUrl?: string | null,
): Promise<RelayConsoleOpenResult> {
  return openRelayConsolePath(
    page ? RELAY_CONSOLE_PAGES[page] : undefined,
    title,
    relayHostOrUrl,
  );
}

/** 清除控制台窗口的登录状态（退出登录）。失败时把错误交给调用方提示，并串行化避免与并发打开竞争。 */
export async function clearRelayConsoleLogin(title: string): Promise<void> {
  const run = pendingClear.then(() => relayConsoleApi.clearData(title));
  pendingClear = run.catch(() => undefined);
  await run;
}
