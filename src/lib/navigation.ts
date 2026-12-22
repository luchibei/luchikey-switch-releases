import type { AppId } from "@/lib/api";
import { LUCHIKEY_SHELL_ENABLED } from "@/config/edition";

/**
 * 主窗口的导航模型（v7）：侧栏选一个应用或一个全局页；设置单独占一屏。
 *
 * - 应用页：点侧栏应用行进入供应商页；OpenClaw、Hermes 在页头下用下划线页签（PageTabs）切到自己的专属页。
 * - 全局页：用量统计、授权中心、MCP、Skills、插件、提示词、会话、应用（安装与显示），每样只出现一次。
 * - 设置：侧栏换成设置目录，6 个分组。
 */

export type AppPage =
  | "providers"
  | "workspace"
  | "openclawConfig"
  | "hermesMemory";

export type GlobalPage =
  | "usage"
  | "auth"
  | "mcp"
  | "skills"
  | "skillsDiscovery"
  | "plugins"
  | "prompts"
  | "sessions"
  | "apps"
  // LuchiKey 版：LuchiKey 账号页（在应用里打开中转站控制台；旧视图，打开时转到首页）
  | "luchikeyAccount"
  // LuchiKey 版：客户端的首页、API Key、钱包、模型价格、服务状态
  | "lkHome"
  | "lkKeys"
  | "lkWallet"
  | "lkPrices"
  | "lkStatus"
  // LuchiKey 版：账号与安全（资料、密码、登录邮箱、两步验证、通知、通行密钥）
  | "lkAccount"
  // LuchiKey 版：全部功能（网页控制台的每一项在应用里的入口）、抽奖、鹈鹕测智、自助开票
  | "lkAll"
  | "lkLottery"
  | "lkPelican"
  | "lkInvoices";

export type View = AppPage | GlobalPage | "settings";

export type SettingsSection =
  | "general"
  | "appConfig"
  | "routing"
  | "network"
  | "data"
  | "about";

export const SETTINGS_SECTIONS: SettingsSection[] = [
  "general",
  "appConfig",
  "routing",
  "network",
  "data",
  "about",
];

const APP_PAGES: AppPage[] = [
  "providers",
  "workspace",
  "openclawConfig",
  "hermesMemory",
];

const GLOBAL_PAGES: GlobalPage[] = [
  "usage",
  "auth",
  "mcp",
  "skills",
  "skillsDiscovery",
  "plugins",
  "prompts",
  "sessions",
  "apps",
  "luchikeyAccount", // LuchiKey 版
  "lkHome",
  "lkKeys",
  "lkWallet",
  "lkPrices",
  "lkStatus",
  "lkAccount",
  "lkAll",
  "lkLottery",
  "lkPelican",
  "lkInvoices",
];

/** 归属「全部功能」二级视图的页面（供侧栏导航父级高亮与集成 wiring 共用） */
export const HUB_CHILD_VIEWS: readonly View[] = [
  "lkStatus",
  "lkAccount",
  "lkLottery",
  "lkPelican",
  "lkInvoices",
];

export const VIEW_STORAGE_KEY = "cc-switch-last-view";
export const APP_STORAGE_KEY = "cc-switch-last-app";

/** 旧版视图名 → 新视图（OpenClaw 的三个配置页合成了一个）。 */
const LEGACY_VIEWS: Record<string, View> = {
  openclawEnv: "openclawConfig",
  openclawTools: "openclawConfig",
  openclawAgents: "openclawConfig",
  // LuchiKey 版：账号页并进了客户端首页
  luchikeyAccount: "lkHome",
};

/** LuchiKey 版：第一次打开（或存的视图认不出）时进客户端首页；没有客户端外壳时同上游 */
export function defaultView(shell: boolean = LUCHIKEY_SHELL_ENABLED): View {
  return shell ? "lkHome" : "providers";
}

export const DEFAULT_VIEW: View = defaultView();

export function isAppPage(view: View): view is AppPage {
  return (APP_PAGES as string[]).includes(view);
}

export function parseView(value: string | null | undefined): View | null {
  if (!value) return null;
  if (value in LEGACY_VIEWS) return LEGACY_VIEWS[value];
  if (value === "settings") return "settings";
  if ((APP_PAGES as string[]).includes(value)) return value as AppPage;
  if ((GLOBAL_PAGES as string[]).includes(value)) return value as GlobalPage;
  return null;
}

/** 应用专属页只对它所属的应用成立；换了应用就回到供应商页。 */
export function appPageBelongsTo(page: AppPage, app: AppId): boolean {
  switch (page) {
    case "providers":
      return true;
    case "workspace":
    case "openclawConfig":
      return app === "openclaw";
    case "hermesMemory":
      return app === "hermes";
  }
}

export function readStoredView(): View {
  try {
    return parseView(localStorage.getItem(VIEW_STORAGE_KEY)) ?? DEFAULT_VIEW;
  } catch {
    return DEFAULT_VIEW;
  }
}

export function storeView(view: View) {
  try {
    localStorage.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    // 存不了就算了：下次启动回到供应商页
  }
}

/** 提示词、会话页在 Claude Desktop 上看的是 Claude Code 的内容（两者共用）。 */
export function sharedFeatureAppOf(app: AppId): AppId {
  return app === "claude-desktop" ? "claude" : app;
}
