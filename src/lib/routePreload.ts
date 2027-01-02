import { LUCHIKEY_SHELL_ENABLED } from "@/config/edition";
import type { View } from "@/lib/navigation";

export const loadSettingsPage = () =>
  import("@/components/settings/SettingsPage");
export const loadAuthCenterPanel = () =>
  import("@/components/settings/AuthCenterPanel");
export const loadAppsPage = () => import("@/components/apps/AppsPage");
export const loadUsagePage = () => import("@/components/usage/UsagePage");
export const loadUsageSection = () =>
  import("@/components/luchikey/usage/UsageSection");
export const loadHomePage = () => import("@/components/luchikey/home/HomePage");
export const loadKeysPage = () => import("@/components/luchikey/keys/KeysPage");
export const loadPricesPage = () =>
  import("@/components/luchikey/prices/PricesPage");
export const loadStatusPage = () =>
  import("@/components/luchikey/status/StatusPage");
export const loadWalletPage = () =>
  import("@/components/luchikey/wallet/WalletPage");
export const loadAccountPage = () =>
  import("@/components/luchikey/accountPage/AccountPage");
export const loadAllFeaturesPage = () =>
  import("@/components/luchikey/hub/AllFeaturesPage");
export const loadLotteryPage = () =>
  import("@/components/luchikey/lottery/LotteryPage");
export const loadPelicanPage = () =>
  import("@/components/luchikey/pelican/PelicanPage");
export const loadInvoicesPage = () =>
  import("@/components/luchikey/invoices/InvoicesPage");
export const loadSessionManagerPage = () =>
  import("@/components/sessions/SessionManagerPage");
export const loadUnifiedMcpPanel = () =>
  import("@/components/mcp/UnifiedMcpPanel");
export const loadPromptPanel = () => import("@/components/prompts/PromptPanel");
export const loadUnifiedSkillsPanel = () =>
  import("@/components/skills/UnifiedSkillsPanel");
export const loadPluginsPage = () => import("@/components/plugins/PluginsPage");
export const loadWorkspaceFilesPanel = () =>
  import("@/components/workspace/WorkspaceFilesPanel");
export const loadEnvPanel = () => import("@/components/openclaw/EnvPanel");
export const loadHermesMemoryPanel = () =>
  import("@/components/hermes/HermesMemoryPanel");
export const loadProvidersWorkspace = () =>
  import("@/components/providers/ProvidersWorkspace");

const ROUTE_LOADERS: Partial<Record<View, () => Promise<unknown>>> = {
  settings: loadSettingsPage,
  auth: loadAuthCenterPanel,
  apps: loadAppsPage,
  usage: LUCHIKEY_SHELL_ENABLED ? loadUsageSection : loadUsagePage,
  lkHome: loadHomePage,
  lkKeys: loadKeysPage,
  lkWallet: loadWalletPage,
  lkPrices: loadPricesPage,
  lkStatus: loadStatusPage,
  lkAll: loadAllFeaturesPage,
  lkLottery: loadLotteryPage,
  lkPelican: loadPelicanPage,
  lkInvoices: loadInvoicesPage,
  luchikeyAccount: loadAccountPage,
  sessions: loadSessionManagerPage,
  mcp: loadUnifiedMcpPanel,
  prompts: loadPromptPanel,
  skills: loadUnifiedSkillsPanel,
  plugins: loadPluginsPage,
  workspace: loadWorkspaceFilesPanel,
  openclawConfig: loadEnvPanel,
  hermesMemory: loadHermesMemoryPanel,
  providers: loadProvidersWorkspace,
};

const preloadedRoutes = new Set<View>();

/**
 * 导航项悬停 / 聚焦时提前触发对应路由 chunk 加载，消除首次切页白屏或骨架抖动。
 * 同一路由在进程内仅预加载一次；加载失败时释放标记以便下次点击重试。
 */
export function preloadRoute(view: View): void {
  if (preloadedRoutes.has(view)) return;
  const loader = ROUTE_LOADERS[view];
  if (!loader) return;
  preloadedRoutes.add(view);
  void loader().catch(() => {
    preloadedRoutes.delete(view);
  });
}

export function resetPreloadedRoutesForTest(): void {
  preloadedRoutes.clear();
}
