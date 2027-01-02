import {
  lazy,
  startTransition,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";
import { invoke } from "@tauri-apps/api/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ExternalLink,
  KeyRound,
  MoreHorizontal,
  Plus,
  Search,
} from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Provider, VisibleApps } from "@/types";
import { KNOWN_APP_TYPES, type AppTypeFilter } from "@/types/usage";
import type { UsageTab } from "@/components/luchikey/usage/UsageSection";
import type { EnvConflict } from "@/types/env";
import type { SubscriptionQuota } from "@/types/subscription";
import {
  invalidateAgyLoginCaches,
  invalidateClaudeOfficialLoginCaches,
  invalidateGrokCliLoginCaches,
} from "@/lib/query/subscription";
import {
  CLAUDE_DESKTOP_STATUS_QUERY_KEY,
  providersQueryOptions,
} from "@/lib/query/queries";
import { useSettingsQuery } from "@/lib/query/settings";
import {
  proxyKeys,
  useProxyRunning,
  useProxyTakeoverStatus,
} from "@/lib/query/proxy";
import { managedAuthStatusQueryKey } from "@/lib/query/managedAuth";
import { piApi } from "@/lib/api/pi";
import { providersApi } from "@/lib/api/providers";
import { settingsApi } from "@/lib/api/settings";
import type { AppId, AuthCenterTarget, ProviderSwitchEvent } from "@/lib/api";
import type { ManagedAuthProvider } from "@/lib/api/auth";
import {
  ENV_CHECK_APPS,
  checkAllEnvConflicts,
  checkEnvConflicts,
} from "@/lib/api/env";
import { useProviderActions } from "@/hooks/useProviderActions";
import { planDuplicateSortOrder } from "@/hooks/useDragSort";
import { useCopilotVscodeSyncNotifications } from "@/hooks/useCopilotVscodeSyncStatus";
import { openclawKeys, useOpenClawHealth } from "@/hooks/useOpenClaw";
import { hermesKeys, useOpenHermesWebUI } from "@/hooks/useHermes";
import { zcodeKeys } from "@/hooks/useZcode";
import { hermesApi } from "@/lib/api/hermes";
import type { ProviderEditorSave } from "@/lib/api/providers";
import { useUsageCacheBridge } from "@/hooks/useUsageCacheBridge";
import {
  useTrayAppPageSeen,
  useTrayNavigation,
  type TrayNavigation,
} from "@/hooks/useTrayNavigation";
import { useTauriEvent } from "@/hooks/useTauriEvent";
import {
  showGrokDesktopSyncNotice,
  type GrokDesktopSyncNotice,
} from "@/lib/grokDesktopSync";
import {
  CODEX_UNIFY_MIGRATION_FINISHED_EVENT,
  showCodexUnifyMigrationFinished,
  type CodexUnifyMigrationFinished,
} from "@/utils/codexHistorySplitHint";
import { useLastValidValue } from "@/hooks/useLastValidValue";
import {
  extractErrorMessage,
  translateKimiProviderMutationError,
  translatePiProviderMutationError,
} from "@/utils/errorUtils";
import { isTextEditableTarget } from "@/utils/domUtils";
import { setZoom, stepZoom } from "@/lib/interfacePrefs";
import { deepClone } from "@/utils/deepClone";
import { isOfficialAccount } from "@/utils/providerCapabilities";
import {
  COPILOT_PROVIDER_ID_MAX,
  normalizeCopilotProviderId,
} from "@/config/copilotConfig";
import { isLinux, isMac, isWindows } from "@/lib/platform";
import {
  APP_STORAGE_KEY,
  appPageBelongsTo,
  DEFAULT_VIEW,
  isAppPage,
  readStoredView,
  sharedFeatureAppOf,
  storeView,
  type GlobalPage,
  type SettingsSection,
  type View,
} from "@/lib/navigation";
import { SHELL_HOTKEY_PAGES } from "@/components/luchikey/shell/NavPills";
import { SESSION_APP_IDS } from "@/components/sessions/utils";
import { useUpdate } from "@/contexts/UpdateContext";
import { AutoUpdatePrompt } from "@/components/AutoUpdatePrompt";
import {
  AppPageHeader,
  WindowChromeProvider,
} from "@/components/shell/AppPageHeader";
import { WindowControls } from "@/components/shell/WindowControls";
import { APP_DISPLAY_NAME, AppGlyph } from "@/components/shell/AppGlyph";
import {
  hasOpencodeDefinition,
  isNativeOpencodeConfig,
} from "@/components/providers/forms/helpers/opencodeFormUtils";
import { AppTooltipProvider } from "@/components/ui/hover-tip";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DelayedRouteSkeleton } from "@/components/DelayedRouteSkeleton";
import { PageErrorBoundary } from "@/components/FrontendErrorBoundary";
import { discardUnsavedChanges, hasUnsavedChanges } from "@/lib/unsavedChanges";
import { useToolUpdatesAvailable } from "@/components/apps/toolUpdatesStore";
import { EnvWarningBanner } from "@/components/env/EnvWarningBanner";
import { proxyApi } from "@/lib/api/proxy";
import type { AppMode, StartupAttachFailure } from "@/types/proxy";
import { DeepLinkImportDialog } from "@/components/DeepLinkImportDialog";
import { FirstRunNoticeDialog } from "@/components/FirstRunNoticeDialog";
import type { SetupChoices } from "@/lib/initialSetup";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/hover-tip";
import { HelpTip } from "@/components/ui/help-tip";
import { PageTabs } from "@/components/ui/page-tabs";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  useDisableCurrentOmo,
  useDisableCurrentOmoSlim,
} from "@/lib/query/omo";
import { invalidatePiProviderCaches, usePiCurrentState } from "@/lib/query/pi";
import { refreshAdditiveLiveState } from "@/lib/query/additiveLiveState";
import {
  DEFAULT_VISIBLE_APPS,
  isAppManaged,
  orderAppIds,
  resolveFeatureApp,
  resolveVisibleApps,
} from "@/config/appConfig";
import {
  isFeatureEnabled,
  isSettingsSectionListed,
  isViewAvailable,
  isViewListed,
} from "@/config/features";
import { EDITION, LUCHIKEY_SHELL_ENABLED, RELAY_APPS } from "@/config/edition";
import { getInstalledAppsCacheSnapshot } from "@/lib/installedAppsCache";
import {
  loadAccountPage,
  loadAllFeaturesPage,
  loadAppsPage,
  loadAuthCenterPanel,
  loadEnvPanel,
  loadHermesMemoryPanel,
  loadHomePage,
  loadInvoicesPage,
  loadKeysPage,
  loadLotteryPage,
  loadPelicanPage,
  loadPluginsPage,
  loadPricesPage,
  loadPromptPanel,
  loadProvidersWorkspace,
  loadSessionManagerPage,
  loadSettingsPage,
  loadStatusPage,
  loadUnifiedMcpPanel,
  loadUnifiedSkillsPanel,
  loadUsagePage,
  loadUsageSection,
  loadWalletPage,
  loadWorkspaceFilesPanel,
} from "@/lib/routePreload";
import { AfterLogin } from "@/components/luchikey/account/AfterLogin";
import { McpDeepLinkDialog } from "@/components/luchikey/accountPage/mcp/McpDeepLinkDialog";
import { NoticePopup } from "@/components/luchikey/notices/NoticePopup";
import { LuchiKeyWhatsNewDialog } from "@/components/luchikey/LuchiKeyWhatsNewDialog";
import { LoginOverlay } from "@/components/luchikey/account/LoginOverlay";
import {
  useOptionalRelayAccount,
  useRelayTransientState,
} from "@/components/luchikey/account/RelayAccountProvider";
import { LuchiKeyShell } from "@/components/luchikey/shell/LuchiKeyShell";
import { provideAppNavigation } from "@/components/luchikey/appNavigation";
import { qoderEdition, qoderToolId } from "@/config/qoder";
import { DesktopAppRestartHost } from "@/components/shell/DesktopAppRestartHost";
import { EditProviderHost } from "@/components/providers/EditProviderHost";
import { useCreateEditProviderStore } from "@/components/providers/editProviderStore";
import {
  APP_IDS,
  APP_IDS_WITH,
  type AppIdWith,
  appHas,
} from "@/config/appSpecs";

// Keep the provider page and event listeners ready at startup. Editors, charts
// and secondary pages are loaded when the user first opens them.
const loadAddProviderDialog = () =>
  import("@/components/providers/AddProviderDialog");
const AddProviderDialog = lazy(() =>
  loadAddProviderDialog().then((m) => ({
    default: m.AddProviderDialog,
  })),
);
const SettingsPage = lazy(() =>
  loadSettingsPage().then((m) => ({
    default: m.SettingsPage,
  })),
);
const AuthCenterPanel = lazy(() =>
  loadAuthCenterPanel().then((m) => ({
    default: m.AuthCenterPanel,
  })),
);
const AppsPage = lazy(() =>
  loadAppsPage().then((m) => ({ default: m.AppsPage })),
);
const UsagePage = lazy(() =>
  loadUsagePage().then((m) => ({
    default: m.UsagePage,
  })),
);
// LuchiKey 版：客户端的首页、API Key、钱包、账户用量
const UsageSection = lazy(() =>
  loadUsageSection().then((m) => ({
    default: m.UsageSection,
  })),
);
const HomePage = lazy(() =>
  loadHomePage().then((m) => ({
    default: m.HomePage,
  })),
);
const KeysPage = lazy(() =>
  loadKeysPage().then((m) => ({
    default: m.KeysPage,
  })),
);
const PricesPage = lazy(() =>
  loadPricesPage().then((m) => ({
    default: m.PricesPage,
  })),
);
const StatusPage = lazy(() =>
  loadStatusPage().then((m) => ({
    default: m.StatusPage,
  })),
);
const WalletPage = lazy(() =>
  loadWalletPage().then((m) => ({
    default: m.WalletPage,
  })),
);
const AccountPage = lazy(() =>
  loadAccountPage().then((m) => ({
    default: m.AccountPage,
  })),
);
const AllFeaturesPage = lazy(() =>
  loadAllFeaturesPage().then((m) => ({
    default: m.AllFeaturesPage,
  })),
);
const LotteryPage = lazy(() =>
  loadLotteryPage().then((m) => ({
    default: m.LotteryPage,
  })),
);
const PelicanPage = lazy(() =>
  loadPelicanPage().then((m) => ({
    default: m.PelicanPage,
  })),
);
const InvoicesPage = lazy(() =>
  loadInvoicesPage().then((m) => ({
    default: m.InvoicesPage,
  })),
);
const SessionManagerPage = lazy(() =>
  loadSessionManagerPage().then((m) => ({
    default: m.SessionManagerPage,
  })),
);
const UsageScriptModal = lazy(() => import("@/components/UsageScriptModal"));
const UnifiedMcpPanel = lazy(loadUnifiedMcpPanel);
const PromptPanel = lazy(loadPromptPanel);
const UnifiedSkillsPanel = lazy(loadUnifiedSkillsPanel);
const PluginsPage = lazy(() =>
  loadPluginsPage().then((m) => ({
    default: m.PluginsPage,
  })),
);
const WorkspaceFilesPanel = lazy(loadWorkspaceFilesPanel);
const EnvPanel = lazy(loadEnvPanel);
const ToolsPanel = lazy(() => import("@/components/openclaw/ToolsPanel"));
const AgentsDefaultsPanel = lazy(
  () => import("@/components/openclaw/AgentsDefaultsPanel"),
);
const HermesMemoryPanel = lazy(loadHermesMemoryPanel);
const HermesMemorySaveButton = lazy(() =>
  loadHermesMemoryPanel().then((m) => ({
    default: m.HermesMemorySaveButton,
  })),
);
const ProvidersWorkspace = lazy(() =>
  loadProvidersWorkspace().then((m) => ({
    default: m.ProvidersWorkspace,
  })),
);
const LocalRoutingNotice = LUCHIKEY_SHELL_ENABLED
  ? lazy(() =>
      import("@/components/luchikey/LocalRoutingNotice").then((m) => ({
        default: m.LocalRoutingNotice,
      })),
    )
  : null;
const ProfileSwitcher = lazy(() =>
  import("@/components/profiles/ProfileSwitcher").then((m) => ({
    default: m.ProfileSwitcher,
  })),
);
const OpenClawHealthBanner = lazy(
  () => import("@/components/openclaw/OpenClawHealthBanner"),
);
const OpenTerminalDialog = lazy(() =>
  import("@/components/providers/OpenTerminalDialog").then((m) => ({
    default: m.OpenTerminalDialog,
  })),
);
const AuthHeaderActions = lazy(() =>
  import("@/components/settings/auth/AuthHeaderActions").then((m) => ({
    default: m.AuthHeaderActions,
  })),
);
const Sidebar = !LUCHIKEY_SHELL_ENABLED
  ? lazy(() =>
      import("@/components/shell/Sidebar").then((m) => ({
        default: m.Sidebar,
      })),
    )
  : null;
const NewLayoutDialog = EDITION.showUpstreamNotices
  ? lazy(() =>
      import("@/components/shell/NewLayoutDialog").then((m) => ({
        default: m.NewLayoutDialog,
      })),
    )
  : null;
const WhatsNewNotice = EDITION.showUpstreamNotices
  ? lazy(() =>
      import("@/components/WhatsNewDialog").then((m) => ({
        default: m.WhatsNewNotice,
      })),
    )
  : null;

interface SyncStatusUpdatedPayload {
  source?: string;
  status?: string;
  error?: string;
}

type OpenClawConfigTab = "env" | "tools" | "agents";

const getInitialApp = (): AppId => {
  const saved = localStorage.getItem(APP_STORAGE_KEY) as AppId | null;
  if (saved && APP_IDS.includes(saved)) {
    return saved;
  }
  return "claude";
};

function hasOpenModal(): boolean {
  return (
    document.body.style.overflow === "hidden" ||
    document.querySelector('[role="dialog"], [role="alertdialog"]') !== null
  );
}

function App() {
  const { t, i18n } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const queryClient = useQueryClient();
  const { hasUpdate, isDismissed = false } = useUpdate();
  const relayAccount = useOptionalRelayAccount();
  const relayTransient = useRelayTransientState();
  const authCovering =
    LUCHIKEY_SHELL_ENABLED &&
    Boolean(relayAccount?.loading || relayTransient.loginOpen);
  const authCoveringRef = useRef(authCovering);
  authCoveringRef.current = authCovering;

  const [activeApp, setActiveApp] = useState<AppId>(getInitialApp);
  const sharedFeatureApp = sharedFeatureAppOf(activeApp);
  const [currentView, setCurrentView] = useState<View>(readStoredView);
  const [settingsSection, setSettingsSection] =
    useState<SettingsSection>("general");
  const settingsSectionRef = useRef(settingsSection);
  settingsSectionRef.current = settingsSection;
  const [appConfigScrollTarget, setAppConfigScrollTarget] = useState<AppId>();
  const appConfigScrollTargetRef = useRef(appConfigScrollTarget);
  appConfigScrollTargetRef.current = appConfigScrollTarget;
  // 进设置前停留的页面：设置目录里的「← 返回」回到这里（默认回到各自首页）
  const settingsReturnViewRef = useRef<View>(DEFAULT_VIEW);
  const [openclawConfigTab, setOpenclawConfigTab] =
    useState<OpenClawConfigTab>("env");
  const [promptsApp, setPromptsApp] = useState<AppId>(() =>
    appHas(sharedFeatureApp, "prompts") ? sharedFeatureApp : "claude",
  );
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [hasOpenedAdd, setHasOpenedAdd] = useState(false);
  const [localRoutingOpen, setLocalRoutingOpen] = useState(false);
  const [localRoutingPending, setLocalRoutingPending] = useState<
    boolean | null
  >(null);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const skipNextSettingsOpenRef = useRef(false);
  const [authScrollTarget, setAuthScrollTarget] =
    useState<AuthCenterTarget | null>(null);
  useEffect(() => {
    if (isAddOpen) setHasOpenedAdd(true);
  }, [isAddOpen]);
  useEffect(() => {
    if (currentView !== "auth") {
      setAuthScrollTarget(null);
    }
  }, [currentView]);
  const handleOpenAuthCenter = useCallback((target: AuthCenterTarget) => {
    setAuthScrollTarget(target);
    startTransition(() => {
      setCurrentView("auth");
    });
  }, []);
  // 供应商搜索面板：页头按钮和 ⌘F 都能打开；换应用或离开供应商页就收起
  const [providerSearchOpen, setProviderSearchOpen] = useState(false);
  const [connectionStatusSlot, setConnectionStatusSlot] =
    useState<HTMLDivElement | null>(null);
  const isQoder = activeApp === "qoder";
  useEffect(() => {
    setProviderSearchOpen(false);
  }, [activeApp, currentView]);
  // 供应商页顶部正在看的那格（直连 / 路由 / 聚合），由 SwitchModePanel 报上来。打开新增、
  // 编辑时记下当时那格（新增记在 formModeView，编辑随供应商记进 editProviderStore），
  // 表单按它选布局：在聚合那格打开就是聚合的简化表单。
  const [providerModeView, setProviderModeView] = useState<{
    app: AppId;
    view: AppMode;
  } | null>(null);
  const [formModeView, setFormModeView] = useState<AppMode>();
  const handleProviderModeViewChange = useCallback(
    (app: AppId, view: AppMode) => setProviderModeView({ app, view }),
    [],
  );
  // 托盘里点了直连下需要路由的那家：打开应用页后弹「需要路由」对话框
  const [trayNeedsRoute, setTrayNeedsRoute] = useState<{
    app: AppId;
    providerId: string;
    nonce: number;
  } | null>(null);
  // 首页本地路由提示点击「查看设置」：打开目标工具页并直接切到 route 页签
  const [requestedModeView, setRequestedModeView] = useState<{
    app: AppId;
    view: AppMode;
    nonce: number;
  } | null>(null);
  const [mcpManagementBusy, setMcpManagementBusy] = useState(false);
  const [skillsNavigationBusy, setSkillsNavigationBusy] = useState(false);
  const [promptNavigationBusy, setPromptNavigationBusy] = useState(false);

  useEffect(() => {
    storeView(currentView);
  }, [currentView]);

  const { data: settingsData, isError: isSettingsError } = useSettingsQuery();
  const needsLocalRoutingDecision =
    LUCHIKEY_SHELL_ENABLED &&
    settingsData != null &&
    settingsData.firstRunNoticeConfirmed === true &&
    (settingsData.codexAutoLocalRoutingPending === true ||
      settingsData.localRoutingNoticeConfirmed !== true);
  useEffect(() => {
    if (!needsLocalRoutingDecision) {
      setLocalRoutingOpen(false);
      setLocalRoutingPending(null);
    }
  }, [needsLocalRoutingDecision]);
  const effectiveLocalRoutingPending =
    settingsData == null
      ? !isSettingsError
      : needsLocalRoutingDecision && (localRoutingPending ?? true);
  useCopilotVscodeSyncNotifications(settingsData?.copilotVscode);
  // Windows 一律去掉系统标题栏，用页头里的应用内窗口按钮；Linux 由设置决定
  const useAppWindowControls =
    isWindows() || (isLinux() && (settingsData?.useAppWindowControls ?? false));
  // 启用着、也没从侧栏隐藏的应用；停用的应用界面上哪儿都不出现
  const visibleApps = useMemo<VisibleApps>(
    () =>
      resolveVisibleApps({
        visibleApps: settingsData?.visibleApps,
        managedApps: settingsData?.managedApps,
      }),
    [settingsData?.visibleApps, settingsData?.managedApps],
  );

  // 在教程里勾选时，侧栏先照勾选显示；只影响侧栏，其他地方等保存后按设置来
  const [setupPreview, setSetupPreview] = useState<SetupChoices | null>(null);
  const sidebarApps = useMemo<VisibleApps>(
    () =>
      setupPreview
        ? resolveVisibleApps({
            visibleApps: settingsData?.visibleApps,
            managedApps: setupPreview.apps,
          })
        : visibleApps,
    [setupPreview, settingsData?.visibleApps, visibleApps],
  );

  const getFirstVisibleApp = (): AppId => {
    return (
      orderAppIds(settingsData?.appOrder).find((app) => visibleApps[app]) ??
      "claude"
    );
  };

  useEffect(() => {
    if (!visibleApps[activeApp]) {
      setActiveApp(getFirstVisibleApp());
    }
  }, [visibleApps, activeApp]);

  // 提示词、会话、插件页打开时选哪个应用：侧栏选中的那个（Claude Desktop 用 Claude Code 的），
  // 它没有这项功能就用 Claude Code；这两个都不行（没有这项功能，或者被停用了）就取侧栏里
  // 第一个有这项功能的应用
  const featureAppFor = <T extends AppId>(candidates: readonly T[]): T | null =>
    resolveFeatureApp(settingsData, [sharedFeatureApp, "claude"], candidates);
  const promptsHomeApp = featureAppFor(APP_IDS_WITH.prompts) ?? "claude";
  // 选中的应用被停用了（比如启动时停在提示词页、设置还没读到）就换一个
  useEffect(() => {
    if (!isAppManaged(settingsData, promptsApp)) setPromptsApp(promptsHomeApp);
  }, [settingsData, promptsApp, promptsHomeApp]);
  const sessionsApp = featureAppFor(SESSION_APP_IDS) ?? sharedFeatureApp;

  // 启动后在浏览器空闲时错峰预取高频与已安装应用的供应商列表：避免一次性并发 19×2=38 条 IPC 抢占冷启动数据库锁
  const providersPrefetchedRef = useRef(false);
  useEffect(() => {
    if (!settingsData || providersPrefetchedRef.current) return;
    let cancelled = false;
    let staggerTimer: number | undefined;
    const runPrefetch = () => {
      if (cancelled || providersPrefetchedRef.current) return;
      providersPrefetchedRef.current = true;
      const cachedInstalled = getInstalledAppsCacheSnapshot();
      const candidates: AppId[] = [];
      const seen = new Set<AppId>([activeApp]);
      const pushIfEligible = (app: AppId) => {
        if (seen.has(app) || !visibleApps[app]) return;
        seen.add(app);
        candidates.push(app);
      };
      if (LUCHIKEY_SHELL_ENABLED) {
        for (const app of RELAY_APPS) {
          pushIfEligible(app);
        }
      }
      if (cachedInstalled) {
        for (const app of orderAppIds(settingsData.appOrder)) {
          if (cachedInstalled[app] === true) {
            pushIfEligible(app);
          }
        }
      }
      if (candidates.length === 0) {
        for (const app of orderAppIds(settingsData.appOrder)) {
          pushIfEligible(app);
          if (candidates.length >= 4) break;
        }
      }
      const step = (index: number) => {
        if (cancelled || index >= candidates.length) return;
        const app = candidates[index];
        void queryClient
          .prefetchQuery(providersQueryOptions(app))
          .catch(() => undefined)
          .finally(() => {
            if (cancelled || index + 1 >= candidates.length) return;
            staggerTimer = window.setTimeout(() => step(index + 1), 80);
          });
      };
      step(0);
    };
    const win = window as Window & {
      requestIdleCallback?: (
        cb: () => void,
        options?: { timeout?: number },
      ) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (typeof win.requestIdleCallback === "function") {
      const handle = win.requestIdleCallback(runPrefetch, { timeout: 1500 });
      return () => {
        cancelled = true;
        window.clearTimeout(staggerTimer);
        win.cancelIdleCallback?.(handle);
      };
    }
    const handle = window.setTimeout(runPrefetch, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(staggerTimer);
      window.clearTimeout(handle);
    };
  }, [settingsData, visibleApps, activeApp, queryClient]);

  // 「启动时检查应用更新」（默认关）：打开了才动态加载工具管理模块在后台查一次，查到新版本侧栏「应用」上出现圆点
  const checkToolUpdatesOnStartup =
    settingsData?.checkToolUpdatesOnStartup ?? false;
  const toolUpdatesAvailable = useToolUpdatesAvailable(
    qoderToolId(qoderEdition(settingsData, i18n.language)),
  );
  const startupToolCheckDoneRef = useRef(false);
  useEffect(() => {
    if (!checkToolUpdatesOnStartup || startupToolCheckDoneRef.current) return;
    startupToolCheckDoneRef.current = true;
    void import("@/components/apps/useToolManagement")
      .then((m) => m.checkToolUpdatesInBackground())
      .catch(() => undefined);
  }, [checkToolUpdatesOnStartup]);

  // 启动时没能接上路由 / 聚合、已退回直连的应用：在对应的应用页提示一次并给「重试」
  const [startupFailures, setStartupFailures] = useState<
    StartupAttachFailure[]
  >([]);
  useEffect(() => {
    proxyApi
      .takeStartupAttachFailures()
      .then((failures) => {
        if (failures?.length) setStartupFailures(failures);
      })
      .catch(() => undefined);
  }, []);

  // 应用专属页（工作区、记忆…）只属于它的应用；换了应用就回到供应商页
  useEffect(() => {
    if (isAppPage(currentView) && !appPageBelongsTo(currentView, activeApp)) {
      setCurrentView("providers");
    }
  }, [activeApp, currentView]);

  // 当前页面的功能被关掉了（设置 → 通用的功能开关）：回到供应商页
  useEffect(() => {
    if (!isViewAvailable(settingsData, currentView)) {
      setCurrentView("providers");
    }
  }, [settingsData, currentView]);

  // 正在编辑的供应商不放 App 的 state：开关编辑页时不让整个 App 和列表重渲染
  const editProviderStore = useCreateEditProviderStore();
  const [usageProvider, setUsageProvider] = useState<Provider | null>(null);
  const [usageModalSession, setUsageModalSession] = useState(0);
  const openUsageScriptModal = useCallback((provider: Provider) => {
    setUsageModalSession((n) => n + 1);
    setUsageProvider(provider);
  }, []);
  const [confirmAction, setConfirmAction] = useState<{
    provider: Provider;
    action: "remove" | "delete";
  } | null>(null);
  const [terminalProvider, setTerminalProvider] = useState<Provider | null>(
    null,
  );
  const [terminalEverOpened, setTerminalEverOpened] = useState(false);
  if (terminalProvider && !terminalEverOpened) {
    setTerminalEverOpened(true);
  }
  const [envConflicts, setEnvConflicts] = useState<EnvConflict[]>([]);
  const [showEnvBanner, setShowEnvBanner] = useState(false);

  const effectiveUsageProvider = useLastValidValue(usageProvider);
  const mainScrollRef = useRef<HTMLElement>(null);
  const providerScrollContainerRef = useRef<HTMLDivElement>(null);

  useUsageCacheBridge();

  useLayoutEffect(() => {
    if (currentView !== "providers") return;

    for (const container of [
      mainScrollRef.current,
      providerScrollContainerRef.current,
    ]) {
      if (container) {
        container.scrollTop = 0;
        container.scrollLeft = 0;
      }
    }
  }, [activeApp, currentView]);

  const isProxyRunning = useProxyRunning({ poll: true });
  const { data: takeoverStatus } = useProxyTakeoverStatus(isProxyRunning);
  const modeAppId = appHas(activeApp, "routeMode") ? activeApp : null;
  // 换了应用、新面板还没报上来时为 undefined：表单按应用实际生效的模式
  const currentModeView =
    providerModeView?.app === activeApp ? providerModeView.view : undefined;
  const openAddProvider = useCallback((modeView: AppMode | undefined) => {
    setFormModeView(modeView);
    setIsAddOpen(true);
  }, []);
  const currentAppUsesProxy = modeAppId !== null;
  const isCurrentAppTakeoverActive = modeAppId
    ? takeoverStatus?.[modeAppId] || false
    : false;

  const providersQueryEnabled =
    isAppPage(currentView) || isAddOpen || Boolean(usageProvider);
  const {
    data,
    isLoading,
    isError: isProvidersError,
    error: providersError,
    refetch,
  } = useQuery({
    ...providersQueryOptions(activeApp),
    enabled: providersQueryEnabled,
    refetchInterval:
      currentView === "providers" && currentAppUsesProxy && isProxyRunning
        ? 10000
        : false,
  });
  const { data: piCurrentState } = usePiCurrentState(
    appHas(activeApp, "piFamily"),
    appHas(activeApp, "piFamily") ? activeApp : "pi",
  );
  const providers = useMemo(() => data?.providers ?? {}, [data]);
  const currentProviderId = data?.currentProviderId ?? "";
  const isOpenClawView = activeApp === "openclaw" && isAppPage(currentView);
  const { data: openclawHealthWarnings = [] } =
    useOpenClawHealth(isOpenClawView);
  const {
    addProvider,
    updateProvider,
    switchProvider,
    deleteProvider,
    saveUsageScript,
    setAsDefaultModel,
  } = useProviderActions(
    activeApp,
    isProxyRunning && isCurrentAppTakeoverActive,
  );
  const handleEnablePiProvider = async (
    provider: Provider,
    app: AppIdWith<"piFamily">,
  ) => {
    try {
      await providersApi.switch(provider.id, app);
      await invalidatePiProviderCaches(queryClient, app);
      await providersApi.updateTrayMenu().catch((error) => {
        console.error(
          "Failed to update tray menu after enabling Pi provider",
          error,
        );
      });
      toast.success(
        t(`${app}.provider.enabled`, {
          defaultValue: "已在 Pi 中启用",
        }),
        { closeButton: true },
      );
    } catch (error) {
      const detail = extractErrorMessage(error);
      toast.error(
        t(`${app}.provider.enableFailed`, {
          defaultValue: "无法在 Pi 中启用此供应商",
        }),
        {
          description:
            translatePiProviderMutationError(detail, t) || detail || undefined,
          closeButton: true,
        },
      );
    }
  };

  // Kimi「添加」只写进 config.toml、不改默认模型；「切换」走 switchProvider。
  // Copilot CLI（providers.json）与 Qoder 的自带模型卡同理：「添加」仅写入 live 配置、不改默认模型
  const handleAddNativeProvider = async (
    provider: Provider,
    app: "kimi" | "copilot" | "qoder",
  ) => {
    try {
      await providersApi.addToLiveConfig(provider.id, app);
    } catch (error) {
      toast.error(
        t("notifications.addFailed", {
          error: extractErrorMessage(error) || t("common.unknown"),
        }),
        { closeButton: true },
      );
      return;
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["providers", app] });
    }
    await providersApi.updateTrayMenu().catch((error) => {
      console.error(
        "Failed to update tray menu after adding provider to config",
        error,
      );
    });
    toast.success(
      t("notifications.addToConfigSuccess", { defaultValue: "已添加到配置" }),
      { closeButton: true },
    );
  };

  const disableOmoMutation = useDisableCurrentOmo();
  const handleDisableOmo = () => {
    disableOmoMutation.mutate(undefined, {
      onSuccess: () => {
        toast.success(t("omo.disabled", { defaultValue: "OMO 已停用" }));
      },
      onError: (error: Error) => {
        toast.error(
          t("omo.disableFailed", {
            defaultValue: "停用 OMO 失败: {{error}}",
            error: extractErrorMessage(error),
          }),
        );
      },
    });
  };

  const disableOmoSlimMutation = useDisableCurrentOmoSlim();
  const handleDisableOmoSlim = () => {
    disableOmoSlimMutation.mutate(undefined, {
      onSuccess: () => {
        toast.success(t("omo.disabled", { defaultValue: "OMO 已停用" }));
      },
      onError: (error: Error) => {
        toast.error(
          t("omo.disableFailed", {
            defaultValue: "停用 OMO 失败: {{error}}",
            error: extractErrorMessage(error),
          }),
        );
      },
    });
  };

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    let unsubscribeCards: (() => void) | undefined;
    let active = true;

    const setupListener = async () => {
      try {
        const off = await providersApi.onSwitched(
          async (event: ProviderSwitchEvent) => {
            // 按前缀失效：故障转移只改路由指针，「路由中」标记读的是
            // ["providers", app, "mode"]，只 refetch 列表会让它停在旧那家
            await queryClient.invalidateQueries({
              queryKey: ["providers", event.appType],
            });
            // 托盘里添加累加式应用的供应商时，主界面的「已添加」也要跟上
            await refreshAdditiveLiveState(queryClient, event.appType);
            if (event.appType === "claude-desktop") {
              await queryClient.invalidateQueries({
                queryKey: proxyKeys.status,
              });
              await queryClient.invalidateQueries({
                queryKey: CLAUDE_DESKTOP_STATUS_QUERY_KEY,
              });
            }
            if (event.appType === "claude") {
              // 托盘切卡、应用项目同样可能把默认登录收成新账号
              await invalidateClaudeOfficialLoginCaches(queryClient);
            }
            if (event.appType === "agy") {
              // 托盘切卡同样可能切换 Antigravity 网关或绑定账号；只等快速的登录状态，额度后台异步刷新
              await invalidateAgyLoginCaches(queryClient, {
                awaitQuota: false,
              });
            }
            if (event.appType === "grokbuild") {
              // 托盘切卡同样可能把 Grok CLI 原登录收成新账号、换成绑定的号
              await invalidateGrokCliLoginCaches(queryClient);
            }
            // 切换会顺带刷新托管 ChatGPT 账号的令牌（托盘切换也一样）：
            // 重查停在失败上的账号额度，免得主界面一直显示旧的「登录过期」
            await queryClient.invalidateQueries({
              predicate: (query) =>
                query.queryKey[0] === "codex_oauth" &&
                query.queryKey[1] === "quota" &&
                (query.state.status === "error" ||
                  (query.state.data as SubscriptionQuota | undefined)
                    ?.success === false),
            });
          },
        );
        const offCards = await providersApi.onOfficialCardsUpdated?.(
          async ({ appType }) => {
            await queryClient.invalidateQueries({
              queryKey: ["providers", appType],
              refetchType: "all",
            });
          },
        );
        if (!active) {
          off();
          offCards?.();
          return;
        }
        unsubscribe = off;
        unsubscribeCards = offCards;
      } catch (error) {
        console.error("[App] Failed to subscribe provider switch event", error);
      }
    };

    void setupListener();
    return () => {
      active = false;
      unsubscribe?.();
      unsubscribeCards?.();
    };
  }, [queryClient]);

  useTauriEvent("universal-provider-synced", async () => {
    await queryClient.invalidateQueries({ queryKey: ["providers"] });
    try {
      await providersApi.updateTrayMenu();
    } catch (error) {
      console.error("[App] Failed to update tray menu", error);
    }
  });

  // 开启统一会话历史后的后台迁入跑完了：提示用户现在可以重启 Codex
  useTauriEvent<CodexUnifyMigrationFinished>(
    CODEX_UNIFY_MIGRATION_FINISHED_EVENT,
    (payload) => showCodexUnifyMigrationFinished(payload, t),
  );

  // 应用项目后刷新相关缓存（providers 由既有 provider-switched 监听承接；
  // proxy 状态由后端直接改 DB，不走 mutation，必须显式刷新）
  useTauriEvent("profile-applied", async () => {
    await queryClient.invalidateQueries({ queryKey: ["profiles"] });
    await queryClient.invalidateQueries({ queryKey: ["mcp", "all"] });
    await queryClient.invalidateQueries({ queryKey: ["skills"] });
    await queryClient.invalidateQueries({
      queryKey: proxyKeys.takeoverStatus,
    });
    await queryClient.invalidateQueries({ queryKey: proxyKeys.status });
    await queryClient.invalidateQueries({
      queryKey: ["providers", "claude-desktop"],
    });
    await queryClient.invalidateQueries({
      queryKey: CLAUDE_DESKTOP_STATUS_QUERY_KEY,
    });
  });

  useTauriEvent<SyncStatusUpdatedPayload | null | undefined>(
    "webdav-sync-status-updated",
    async (payload) => {
      const statusPayload = payload ?? {};
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      if (statusPayload.source !== "auto" || statusPayload.status !== "error") {
        return;
      }
      toast.error(
        t("settings.webdavSync.autoSyncFailedToast", {
          error: statusPayload.error || t("common.unknown"),
        }),
      );
    },
  );

  useTauriEvent<SyncStatusUpdatedPayload | null | undefined>(
    "s3-sync-status-updated",
    async (payload) => {
      const statusPayload = payload ?? {};
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      if (statusPayload.source !== "auto" || statusPayload.status !== "error") {
        return;
      }
      toast.error(
        t("settings.s3Sync.autoSyncFailedToast", {
          error: statusPayload.error || t("common.unknown"),
        }),
      );
    },
  );

  useTauriEvent<{ appType: string; providerName: string }>(
    "proxy-official-warning",
    (payload) => {
      toast.warning(
        t("notifications.proxyOfficialWarning", {
          name: payload.providerName,
          defaultValue: `当前供应商 ${payload.providerName} 是官方供应商，建议切换到第三方供应商后再使用代理接管`,
        }),
        { duration: 8000 },
      );
    },
  );

  // 后台查到了 ChatGPT workspace 名称，账号的显示名变了
  useTauriEvent<ManagedAuthProvider>("managed-auth-updated", (provider) => {
    void queryClient.invalidateQueries({
      queryKey: managedAuthStatusQueryKey(provider),
    });
  });

  // 主界面和托盘切换、新增、保存 Grok Build 卡片都走这一个事件
  useTauriEvent<GrokDesktopSyncNotice>("grokbuild-desktop-sync", (notice) => {
    showGrokDesktopSyncNotice(notice, t);
  });

  // Codex / Grok Build 跟随系统代理发请求：发往本地路由的请求被系统代理接走时客户端只看到
  // 空正文 502，CC Switch 这边没有日志（#9221），进入路由时后端自检一次，没回来就提示。
  useTauriEvent<{ appType: AppId; origin: string }>(
    "proxy-loopback-hijacked",
    (payload) => {
      const app = APP_DISPLAY_NAME[payload.appType] ?? payload.appType;
      toast.warning(
        t("notifications.proxyLoopbackHijacked", {
          app,
          origin: payload.origin,
        }),
        { duration: 15000 },
      );
    },
  );

  useEffect(() => {
    // settingsData 未加载时跳过，避免用 fallback false 覆盖 Rust 侧已设好的装饰状态
    if (!settingsData) return;

    const syncWindowDecorations = async () => {
      try {
        await getCurrentWindow().setDecorations(!useAppWindowControls);
      } catch (error) {
        console.error("[App] Failed to update window decorations", error);
      }
    };

    void syncWindowDecorations();
  }, [useAppWindowControls, settingsData]);

  useEffect(() => {
    if (!isLinux() || !useAppWindowControls) return;

    const win = getCurrentWindow();
    let active = true;
    let revision = 0;
    let canResize = false;
    let nativeScale = 1;
    const unlisteners: (() => void)[] = [];
    let cursor:
      | {
          target: HTMLElement | SVGElement;
          value: string;
          priority: string;
          applied: string;
        }
      | undefined;
    const restoreCursor = () => {
      if (
        cursor &&
        cursor.target.style.cursor === cursor.applied &&
        cursor.target.style.getPropertyPriority("cursor") === "important"
      ) {
        cursor.target.style.setProperty(
          "cursor",
          cursor.value,
          cursor.priority,
        );
      }
      cursor = undefined;
    };
    const refresh = async () => {
      const current = ++revision;
      canResize = false;
      restoreCursor();
      try {
        const [maximized, fullscreen, resizable, scale] = await Promise.all([
          win.isMaximized(),
          win.isFullscreen(),
          win.isResizable(),
          win.scaleFactor(),
        ]);
        if (active && current === revision) {
          canResize = resizable && !maximized && !fullscreen;
          nativeScale = scale;
        }
      } catch (error) {
        console.error("[App] Failed to read window resize state", error);
      }
    };
    const edgeCursor = ({ clientX: x, clientY: y }: MouseEvent) => {
      if (
        !canResize ||
        x < 0 ||
        y < 0 ||
        x >= window.innerWidth ||
        y >= window.innerHeight
      ) {
        return "";
      }
      // 与 tauri-runtime-wry 的 GTK 边缘宽度（5 × scale，GDK 坐标）对齐，
      // 再从 GDK 坐标转换为 CSS 像素，兼容显示缩放和 WebView 缩放。
      const inset = (5 * nativeScale * nativeScale) / window.devicePixelRatio;
      const horizontal =
        x < inset ? -1 : x >= window.innerWidth - inset ? 1 : 0;
      const vertical = y < inset ? -1 : y >= window.innerHeight - inset ? 1 : 0;
      if (horizontal && vertical) {
        return horizontal === vertical ? "nwse-resize" : "nesw-resize";
      }
      return horizontal ? "ew-resize" : vertical ? "ns-resize" : "";
    };
    const onMouseMove = (event: MouseEvent) => {
      const value = edgeCursor(event);
      const target = event.target;
      if (
        !value ||
        !(target instanceof HTMLElement || target instanceof SVGElement)
      ) {
        restoreCursor();
        return;
      }
      if (cursor?.target !== target) {
        restoreCursor();
        cursor = {
          target,
          value: target.style.cursor,
          priority: target.style.getPropertyPriority("cursor"),
          applied: "",
        };
      }
      if (cursor.applied !== value) {
        cursor.applied = value;
        target.style.setProperty("cursor", value, "important");
      }
    };
    const onMouseDown = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const drag = event.target.getAttribute("data-tauri-drag-region");
      if (
        event.button === 0 &&
        drag !== null &&
        drag !== "false" &&
        edgeCursor(event)
      ) {
        // 保留 GTK 原生缩放，阻止 Tauri 的 document 冒泡监听再发起窗口移动。
        event.stopPropagation();
      }
    };

    document.addEventListener("mousemove", onMouseMove, true);
    document.addEventListener("mousedown", onMouseDown, true);
    document.documentElement.addEventListener("mouseleave", restoreCursor);
    window.addEventListener("blur", restoreCursor);
    for (const listener of [
      win.onResized(refresh),
      win.onScaleChanged(refresh),
    ]) {
      void listener
        .then((unlisten) => {
          if (active) unlisteners.push(unlisten);
          else unlisten();
        })
        .catch((error) =>
          console.error("[App] Failed to listen for window resize", error),
        );
    }
    void refresh();
    return () => {
      active = false;
      unlisteners.forEach((unlisten) => unlisten());
      document.removeEventListener("mousemove", onMouseMove, true);
      document.removeEventListener("mousedown", onMouseDown, true);
      document.documentElement.removeEventListener("mouseleave", restoreCursor);
      window.removeEventListener("blur", restoreCursor);
      restoreCursor();
    };
  }, [useAppWindowControls]);

  useEffect(() => {
    const checkEnvOnStartup = async () => {
      try {
        const allConflicts = await checkAllEnvConflicts();
        const flatConflicts = Object.values(allConflicts).flat();

        if (flatConflicts.length > 0) {
          setEnvConflicts(flatConflicts);
          const dismissed = sessionStorage.getItem("env_banner_dismissed");
          if (!dismissed) {
            setShowEnvBanner(true);
          }
        }
      } catch (error) {
        console.error(
          "[App] Failed to check environment conflicts on startup:",
          error,
        );
      }
    };

    checkEnvOnStartup();
  }, []);

  useEffect(() => {
    const checkMigration = async () => {
      try {
        const migrated = await invoke<boolean>("get_migration_result");
        if (migrated) {
          toast.success(
            tRef.current("migration.success", { defaultValue: "配置迁移成功" }),
            { closeButton: true },
          );
        }
      } catch (error) {
        console.error("[App] Failed to check migration result:", error);
      }
    };

    checkMigration();
  }, []);

  useEffect(() => {
    const checkSkillsMigration = async () => {
      try {
        const result = await invoke<{ count: number; error?: string } | null>(
          "get_skills_migration_result",
        );
        if (result?.error) {
          toast.error(tRef.current("migration.skillsFailed"), {
            description: tRef.current("migration.skillsFailedDescription"),
            closeButton: true,
          });
          console.error("[App] Skills SSOT migration failed:", result.error);
          return;
        }
        if (result && result.count > 0) {
          toast.success(
            tRef.current("migration.skillsSuccess", { count: result.count }),
            {
              closeButton: true,
            },
          );
          await queryClient.invalidateQueries({ queryKey: ["skills"] });
        }
      } catch (error) {
        console.error("[App] Failed to check skills migration result:", error);
      }
    };

    checkSkillsMigration();
  }, [queryClient]);

  // 启动时 checkAllEnvConflicts 已查过全部应用，首帧（prev === activeApp）跳过重复查询
  const prevActiveAppRef = useRef<AppId>(activeApp);
  useEffect(() => {
    if (prevActiveAppRef.current === activeApp) return;
    prevActiveAppRef.current = activeApp;
    const checkEnvOnSwitch = async () => {
      try {
        if (!(ENV_CHECK_APPS as readonly string[]).includes(activeApp)) return;
        const conflicts = await checkEnvConflicts(activeApp);

        if (conflicts.length > 0) {
          setEnvConflicts((prev) => {
            const existingKeys = new Set(
              prev.map((c) => `${c.varName}:${c.sourcePath}`),
            );
            const newConflicts = conflicts.filter(
              (c) => !existingKeys.has(`${c.varName}:${c.sourcePath}`),
            );
            return [...prev, ...newConflicts];
          });
          const dismissed = sessionStorage.getItem("env_banner_dismissed");
          if (!dismissed) {
            setShowEnvBanner(true);
          }
        }
      } catch (error) {
        console.error(
          "[App] Failed to check environment conflicts on app switch:",
          error,
        );
      }
    };

    checkEnvOnSwitch();
  }, [activeApp]);

  const currentViewRef = useRef(currentView);
  const managementBusy =
    mcpManagementBusy || skillsNavigationBusy || promptNavigationBusy;
  const managementBusyRef = useRef(false);
  managementBusyRef.current = managementBusy;

  useEffect(() => {
    currentViewRef.current = currentView;
  }, [currentView]);

  // ─── 导航 ───────────────────────────────────────────────────────────────
  // MCP / Skills / 提示词在进行中的操作会锁住导航（卸载面板会丢掉进行中的状态）

  // 添加 / 编辑 / 用量脚本面板只盖住内容区，侧栏还能点。离开当前页就把它们关掉：
  // 面板的 appId 跟着 activeApp 走，开着切应用会把 A 应用的供应商保存进 B 应用
  const closeProviderPanels = () => {
    setIsAddOpen(false);
    editProviderStore.close();
    setUsageProvider(null);
  };

  // 整页编辑器里有未保存的修改：先确认，确认放弃后再执行这次导航
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);
  const confirmLeave = (proceed: () => void) => {
    if (!hasUnsavedChanges()) return false;
    setPendingLeave(() => proceed);
    return true;
  };

  // 路由功能关着时没有「本地路由」这一节
  const shownSettingsSection = isSettingsSectionListed(
    settingsData,
    settingsSection,
  )
    ? settingsSection
    : "general";
  const openSettings = (section?: SettingsSection, appConfigTarget?: AppId) => {
    if (managementBusyRef.current) return;
    const stayingInSameSection =
      currentViewRef.current === "settings" &&
      (section === undefined || section === settingsSectionRef.current);
    if (stayingInSameSection) {
      if (
        appConfigTarget !== undefined &&
        appConfigTarget !== appConfigScrollTargetRef.current
      ) {
        setAppConfigScrollTarget(appConfigTarget);
      }
      return;
    }
    if (confirmLeave(() => openSettings(section, appConfigTarget))) return;
    closeProviderPanels();
    if (currentViewRef.current !== "settings") {
      settingsReturnViewRef.current = currentViewRef.current;
    }
    startTransition(() => {
      if (section !== undefined) {
        setSettingsSection(section);
      }
      setAppConfigScrollTarget(appConfigTarget);
      setCurrentView("settings");
    });
  };

  const exitSettings = () => {
    if (managementBusyRef.current) return;
    // 进设置前所在的页面，可能刚在设置里被关掉（授权中心关掉后虽然还能进，也不回去）
    const back = settingsReturnViewRef.current;
    const target = isViewListed(settingsData, back) ? back : DEFAULT_VIEW;
    if (
      confirmLeave(() => {
        closeProviderPanels();
        startTransition(() => {
          setCurrentView(target);
        });
      })
    ) {
      return;
    }
    closeProviderPanels();
    startTransition(() => {
      setCurrentView(target);
    });
  };
  const exitSettingsRef = useRef(exitSettings);
  exitSettingsRef.current = exitSettings;

  const selectSettingsSection = (section: SettingsSection) => {
    if (managementBusyRef.current) return;
    if (shownSettingsSection === section && !appConfigScrollTarget) return;
    if (confirmLeave(() => selectSettingsSection(section))) return;
    startTransition(() => {
      setAppConfigScrollTarget(undefined);
      setSettingsSection(section);
    });
  };

  const selectApp = (app: AppId) => {
    if (managementBusyRef.current) return;
    if (confirmLeave(() => selectApp(app))) return;
    closeProviderPanels();
    localStorage.setItem(APP_STORAGE_KEY, app);
    startTransition(() => {
      setActiveApp(app);
      setCurrentView("providers");
    });
  };

  const openPage = (
    page: GlobalPage | "settings",
    beforeEnter?: () => void,
  ) => {
    if (page === "settings") {
      openSettings();
      return;
    }
    if (managementBusyRef.current) return;
    // 再点当前页不会离开：不弹确认，也不能清掉编辑页的未保存登记
    if (currentViewRef.current === page) return;
    if (!isViewAvailable(settingsData, page)) return;
    if (confirmLeave(() => openPage(page, beforeEnter))) return;
    closeProviderPanels();
    beforeEnter?.();
    startTransition(() => {
      if (page === "prompts" && currentViewRef.current !== "prompts") {
        // 提示词页默认选中侧栏里最后选的那个应用
        setPromptsApp(promptsHomeApp);
      }
      setCurrentView(page);
    });
  };
  useTrayAppPageSeen(currentView === "providers" ? activeApp : null);

  const pendingTrayNavRef = useRef<TrayNavigation | null>(null);
  const applyTrayNavigation = (navigation: TrayNavigation) => {
    const navigate = () => {
      if (navigation.section) {
        openSettings(navigation.section);
        return;
      }
      if (navigation.page) {
        openPageFromNav(navigation.page);
        if (navigation.page === "lkHome" && relayAccount?.sessionExpired) {
          relayAccount.openLogin();
        }
        return;
      }
      if (!navigation.app) return;
      selectApp(navigation.app);
      // 托盘先换应用：新应用那格还没报上来，按它实际生效的模式
      if (navigation.intent === "add") openAddProvider(undefined);
      if (navigation.intent === "needsRoute" && navigation.providerId) {
        setTrayNeedsRoute({
          app: navigation.app,
          providerId: navigation.providerId,
          nonce: Date.now(),
        });
      }
    };
    if (managementBusyRef.current) return;
    if (!confirmLeave(navigate)) navigate();
  };
  const applyTrayNavigationRef = useRef(applyTrayNavigation);
  applyTrayNavigationRef.current = applyTrayNavigation;

  useTrayNavigation((navigation) => {
    if (authCoveringRef.current) {
      pendingTrayNavRef.current = navigation;
      return;
    }
    applyTrayNavigation(navigation);
  });

  useEffect(() => {
    if (authCovering) return;
    const pending = pendingTrayNavRef.current;
    if (!pending) return;
    pendingTrayNavRef.current = null;
    applyTrayNavigationRef.current(pending);
  }, [authCovering]);

  // 侧栏、⌘K 进用量统计、会话看全部应用；只有应用页 ⋯ 进来时带应用筛选
  const openPageFromNav = (page: GlobalPage | "settings") => {
    if (page === "settings" && skipNextSettingsOpenRef.current) {
      skipNextSettingsOpenRef.current = false;
      return;
    }
    // 「设置」上的绿点说的是有新版本，未忽略前点进去直接到「关于」里的更新按钮
    if (page === "settings" && hasUpdate && !isDismissed) {
      openSettings("about");
      return;
    }
    if (page === "usage") {
      // LuchiKey 外壳：从导航进用量页先看账户用量；已经在用量页上时只是换栏，
      // 本机统计里有没保存的修改（定价）要先问一句
      if (currentViewRef.current === "usage") {
        changeUsageTab("account");
        return;
      }
      openPage("usage", () => {
        setUsageAppFilter("all");
        setUsageTab("account");
      });
      return;
    }
    if (page === "sessions") setSessionsAppFilter("all");
    openPage(page);
  };

  const openSettingsRef = useRef(openSettings);
  openSettingsRef.current = openSettings;
  const openPageFromNavRef = useRef(openPageFromNav);
  openPageFromNavRef.current = openPageFromNav;
  // 包在 App 外层的付款中心、通知这些也能跳页（见 appNavigation.ts）；仍然走 openPageFromNav 的保护
  useEffect(
    () => provideAppNavigation((page) => openPageFromNavRef.current(page)),
    [],
  );
  const [usageAppFilter, setUsageAppFilter] = useState<AppTypeFilter>("all");
  // LuchiKey 外壳里的用量页：账户用量（默认）或本机统计
  const [usageTab, setUsageTab] = useState<UsageTab>("account");
  // 换栏会卸掉另一栏（本机统计里可能开着没保存的定价编辑）：和换页一样先问
  const changeUsageTab = (tab: UsageTab) => {
    if (confirmLeave(() => setUsageTab(tab))) return;
    setUsageTab(tab);
  };
  const changeOpenclawConfigTab = (tab: OpenClawConfigTab) => {
    if (tab === openclawConfigTab) return;
    if (confirmLeave(() => setOpenclawConfigTab(tab))) return;
    setOpenclawConfigTab(tab);
  };
  // 会话页的初始应用筛选：重启恢复到会话页时也是「全部应用」
  const [sessionsAppFilter, setSessionsAppFilter] = useState<string>("all");

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key === ",") {
        if (authCoveringRef.current || hasOpenModal()) {
          return;
        }
        event.preventDefault();
        openSettingsRef.current();
        return;
      }
      if (
        LUCHIKEY_SHELL_ENABLED &&
        mod &&
        !event.altKey &&
        !event.shiftKey &&
        !event.defaultPrevented &&
        event.key >= "1" &&
        event.key <= "6"
      ) {
        if (
          authCoveringRef.current ||
          hasOpenModal() ||
          isTextEditableTarget(event.target)
        ) {
          return;
        }
        const targetPage = SHELL_HOTKEY_PAGES[Number(event.key) - 1];
        if (targetPage) {
          event.preventDefault();
          openPageFromNavRef.current(targetPage);
          return;
        }
      }
      // 界面缩放：= / +（含小键盘）放大、- 缩小、0 复原，档位见 ZOOM_LEVELS
      if (mod && !event.altKey && !event.defaultPrevented) {
        if (event.key === "=" || event.key === "+") {
          event.preventDefault();
          stepZoom(1);
          return;
        }
        if (event.key === "-") {
          event.preventDefault();
          stepZoom(-1);
          return;
        }
        if (event.key === "0") {
          event.preventDefault();
          setZoom(1);
          return;
        }
      }

      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (authCoveringRef.current) return;
      if (hasOpenModal()) return;
      if (managementBusyRef.current) return;
      if (isTextEditableTarget(event.target)) return;

      const view = currentViewRef.current;
      if (view === "skillsDiscovery") {
        event.preventDefault();
        setCurrentView("skills");
      } else if (view === "settings") {
        event.preventDefault();
        exitSettingsRef.current();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  const [launchDashboardOpen, setLaunchDashboardOpen] = useState(false);
  const openHermesWebUI = useOpenHermesWebUI(() =>
    setLaunchDashboardOpen(true),
  );

  const handleOpenWebsite = useCallback(async (url: string) => {
    try {
      await settingsApi.openExternal(url);
    } catch (error) {
      const detail =
        extractErrorMessage(error) ||
        tRef.current("notifications.openLinkFailed", {
          defaultValue: "链接打开失败",
        });
      toast.error(detail);
    }
  }, []);

  const handleEditProvider = async ({
    provider,
    originalId,
    editorSave,
  }: {
    provider: Provider;
    originalId?: string;
    editorSave?: ProviderEditorSave;
  }) => {
    await updateProvider(provider, originalId, editorSave);
  };

  const handleConfirmAction = async () => {
    if (!confirmAction) return;
    const { provider, action } = confirmAction;

    if (action === "remove") {
      // Remove from live config only (for additive mode apps like OpenCode/OpenClaw)
      // Does NOT delete from database - provider remains in the list
      try {
        await providersApi.removeFromLiveConfig(provider.id, activeApp);
      } catch (error) {
        const detail = extractErrorMessage(error);
        const description =
          (appHas(activeApp, "piFamily")
            ? translatePiProviderMutationError(detail, t)
            : activeApp === "kimi"
              ? translateKimiProviderMutationError(detail, t)
              : "") || detail;
        // 默认模型可能在客户端里改过、页面还是旧的：失败了也重读，让「默认」和移除按钮跟上
        void refreshAdditiveLiveState(queryClient, activeApp).catch(
          () => undefined,
        );
        toast.error(t("notifications.removeFromConfigFailed"), {
          description: description || t("common.unknown"),
          closeButton: true,
        });
        return;
      }
      await refreshAdditiveLiveState(queryClient, activeApp);
      await providersApi.updateTrayMenu().catch((error) => {
        console.error(
          "Failed to update tray menu after removing provider from config",
          error,
        );
      });
      toast.success(
        appHas(activeApp, "piFamily")
          ? t(`${activeApp}.provider.removed`, {
              defaultValue: "已从 Pi 移除",
            })
          : t("notifications.removeFromConfigSuccess", {
              defaultValue: "已从配置移除",
            }),
        { closeButton: true },
      );
    } else {
      try {
        await deleteProvider(provider.id);
      } catch {
        // useDeleteProviderMutation 的 onError 已经弹了错误 toast；确认框照样关掉
      }
    }
    setConfirmAction(null);
  };

  const generateUniqueProviderCopyKey = (
    originalKey: string,
    existingKeys: string[],
  ): string => {
    const baseKey = `${originalKey}-copy`;

    if (!existingKeys.includes(baseKey)) {
      return baseKey;
    }

    let counter = 2;
    while (existingKeys.includes(`${baseKey}-${counter}`)) {
      counter++;
    }
    return `${baseKey}-${counter}`;
  };

  const handleDuplicateProvider = async (provider: Provider) => {
    // CodeBuddy's provider key is the model id sent upstream and is locked in
    // the editor, so a "-copy" key would be an unusable model. Cards hide the
    // action; this guards any other caller.
    if (activeApp === "codebuddy") return;
    if (
      activeApp === "opencode" &&
      provider.category !== "omo" &&
      provider.category !== "omo-slim"
    ) {
      // A copy gets a new ID, so it cannot inherit a built-in definition.
      // Native V2 declarations name their package in `package`, not `npm`.
      const isNative = isNativeOpencodeConfig(
        JSON.stringify(provider.settingsConfig),
        provider.meta?.opencodeConfigFormat,
      );
      if (
        !hasOpencodeDefinition(
          provider.settingsConfig,
          isNative ? "package" : "npm",
        )
      ) {
        toast.error(
          t(
            isNative
              ? "opencode.duplicateRequiresNativeDefinition"
              : "opencode.duplicateRequiresDefinition",
          ),
        );
        return;
      }
    }

    const { newSortIndex, updates: sortUpdates } = planDuplicateSortOrder(
      provider,
      providers,
      i18n.language ?? "",
    );

    const duplicatedProvider: Omit<Provider, "id" | "createdAt"> & {
      providerKey?: string;
      addToLive?: boolean;
    } = {
      name: `${provider.name} copy`,
      settingsConfig: deepClone(provider.settingsConfig),
      websiteUrl: provider.websiteUrl,
      category: provider.category,
      sortIndex: newSortIndex, // 复制原 sortIndex + 1
      meta: provider.meta ? deepClone(provider.meta) : undefined,
      icon: provider.icon,
      iconColor: provider.iconColor,
    };

    if (
      activeApp === "opencode" ||
      activeApp === "openclaw" ||
      activeApp === "hermes" ||
      activeApp === "zcode" ||
      appHas(activeApp, "piFamily")
    ) {
      let liveProviderIds: string[] = [];
      try {
        liveProviderIds =
          activeApp === "opencode"
            ? await queryClient.ensureQueryData({
                queryKey: ["opencodeLiveProviderIds"],
                queryFn: () => providersApi.getOpenCodeLiveProviderIds(),
              })
            : activeApp === "openclaw"
              ? await queryClient.ensureQueryData({
                  queryKey: openclawKeys.liveProviderIds,
                  queryFn: () => providersApi.getOpenClawLiveProviderIds(),
                })
              : activeApp === "hermes"
                ? await queryClient.ensureQueryData({
                    queryKey: hermesKeys.liveProviderIds,
                    queryFn: () => providersApi.getHermesLiveProviderIds(),
                  })
                : activeApp === "zcode"
                  ? await queryClient.ensureQueryData({
                      queryKey: zcodeKeys.liveProviderIds,
                      queryFn: () => providersApi.getZCodeLiveProviderIds(),
                    })
                  : (
                      await queryClient.ensureQueryData({
                        queryKey: [activeApp, "currentState"],
                        queryFn: () => piApi.getCurrentState(activeApp),
                      })
                    ).enabledProviderIds;
      } catch (error) {
        console.error(
          "[App] Failed to load live provider IDs for duplication",
          error,
        );
        const errorMessage = extractErrorMessage(error);
        toast.error(
          t("provider.duplicateLiveIdsLoadFailed", {
            defaultValue: "读取配置中的供应商标识失败，请先修复配置后再试",
          }) + (errorMessage ? `: ${errorMessage}` : ""),
        );
        return;
      }
      const existingKeys = Array.from(
        new Set([...Object.keys(providers), ...liveProviderIds]),
      );
      duplicatedProvider.providerKey = generateUniqueProviderCopyKey(
        provider.id,
        existingKeys,
      );
      duplicatedProvider.addToLive = false;
    } else if (
      activeApp === "mcode" ||
      activeApp === "dsh" ||
      activeApp === "kimi"
    ) {
      // The MCode list already includes its live custom nodes; the backend
      // rejects a key that MCode itself owns.
      duplicatedProvider.providerKey = generateUniqueProviderCopyKey(
        provider.id,
        Object.keys(providers),
      );
      if (activeApp === "kimi") {
        const models = duplicatedProvider.settingsConfig.models ?? {};
        duplicatedProvider.settingsConfig.models = Object.fromEntries(
          Object.entries(models).map(([key, value]) => [
            `${duplicatedProvider.providerKey}/${key.startsWith(`${provider.id}/`) ? key.slice(provider.id.length + 1) : key}`,
            {
              ...(value as Record<string, unknown>),
              provider: duplicatedProvider.providerKey,
            },
          ]),
        );
        duplicatedProvider.addToLive = false;
      }
    } else if (activeApp === "workbuddy") {
      // WorkBuddy model IDs are unique across models.json, so a copy that kept
      // the same models would collide; keep it out of the file until edited.
      duplicatedProvider.providerKey = generateUniqueProviderCopyKey(
        provider.id,
        Object.keys(providers),
      );
      duplicatedProvider.addToLive = false;
    } else if (activeApp === "agy") {
      // Copy the launch profile without switching the global agy login.
      duplicatedProvider.addToLive = false;
    } else if (activeApp === "copilot") {
      // 自带模型卡的 id 就是 providers.json 里的供应商名，副本另起一个；官方卡仍用随机 id。
      // 副本都先不写进 providers.json（官方卡本来就不写）
      if (!isOfficialAccount(activeApp, provider)) {
        // 后端要求供应商名不超过 64 个字符：给「-copy-N」留出位置再截断
        const base =
          normalizeCopilotProviderId(provider.id).slice(
            0,
            COPILOT_PROVIDER_ID_MAX - "-copy-999".length,
          ) || "copilot";
        duplicatedProvider.providerKey = generateUniqueProviderCopyKey(
          base,
          Object.keys(providers),
        );
      }
      duplicatedProvider.addToLive = false;
    }

    if (sortUpdates.length > 0) {
      try {
        await providersApi.updateSortOrder(sortUpdates, activeApp);
      } catch (error) {
        console.error("[App] Failed to update sort order", error);
        toast.error(
          t("provider.sortUpdateFailed", {
            defaultValue: "排序更新失败",
          }),
        );
        return; // 如果排序更新失败，不继续添加
      }
    }

    await addProvider(duplicatedProvider);
  };

  const confirmActionMessage = useMemo(() => {
    if (!confirmAction) return "";

    const message =
      confirmAction.action === "remove"
        ? t("confirm.removeProviderMessage", {
            name: confirmAction.provider.name,
          })
        : t("confirm.deleteProviderMessage", {
            name: confirmAction.provider.name,
          });
    const isPiGlobalDefault =
      appHas(activeApp, "piFamily") &&
      piCurrentState?.defaultProviderId === confirmAction.provider.id;

    return isPiGlobalDefault
      ? `${message}\n\n${t("confirm.piDefaultProviderWarning", {
          app: APP_DISPLAY_NAME[activeApp],
        })}`
      : message;
  }, [activeApp, confirmAction, piCurrentState?.defaultProviderId, t]);

  const handleImportSuccess = async () => {
    try {
      await queryClient.invalidateQueries();
      await refetch();
    } catch (error) {
      console.error("[App] Failed to refresh queries after import", error);
      await refetch();
    }
    try {
      await providersApi.updateTrayMenu();
    } catch (error) {
      console.error("[App] Failed to refresh tray menu", error);
    }
  };

  const handleHideActiveApp = async () => {
    const visibleCount = Object.values(visibleApps).filter(Boolean).length;
    if (visibleCount <= 1) return;
    try {
      const current = await settingsApi.get();
      // 以盘上的 visibleApps 为底：界面用的那份把停用的应用也算成 false，写回去就成了「隐藏」
      await settingsApi.save({
        ...current,
        visibleApps: {
          ...DEFAULT_VISIBLE_APPS,
          ...current.visibleApps,
          [activeApp]: false,
        },
      });
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
    } catch (error) {
      toast.error(
        t("settings.saveFailedGeneric", { defaultValue: "保存失败，请重试" }),
        { description: extractErrorMessage(error) || undefined },
      );
    }
  };

  // ─── 应用页 ─────────────────────────────────────────────────────────────

  // 应用页 ⋯ →「查看此应用的用量」：带上这个应用的筛选（Claude Desktop 的流量并在 Claude 里）
  const usageAppOf = (app: AppId): AppTypeFilter | null => {
    const type = sharedFeatureAppOf(app);
    return (KNOWN_APP_TYPES as ReadonlyArray<string>).includes(type)
      ? (type as AppTypeFilter)
      : null;
  };
  const activeUsageApp = usageAppOf(activeApp);

  const appMenu = (
    <DropdownMenu>
      <HoverTip content={t("common.more")}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="quiet"
            size="icon-compact"
            className="h-8 w-8"
            aria-label={t("appPage.moreActions", {
              name: APP_DISPLAY_NAME[activeApp],
            })}
          >
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
      </HoverTip>
      <DropdownMenuContent align="end" className="min-w-[180px]">
        {isFeatureEnabled(settingsData, "sessions") && (
          <DropdownMenuItem
            onSelect={() => {
              setSessionsAppFilter(sessionsApp);
              openPage("sessions");
            }}
          >
            {t("appPage.viewSessions")}
          </DropdownMenuItem>
        )}
        {activeUsageApp && isFeatureEnabled(settingsData, "usage") && (
          <DropdownMenuItem
            onSelect={() => {
              openPage("usage", () => {
                setUsageAppFilter(activeUsageApp);
                // 看某个工具的用量：本机统计才按工具分
                setUsageTab("local");
              });
            }}
          >
            {t("appPage.viewUsage")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => openSettings("appConfig", activeApp)}>
          {t("appPage.configDirectory")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => openPage("apps")}>
          {t("appPage.installAndUpgrade")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={Object.values(visibleApps).filter(Boolean).length <= 1}
          onSelect={() => void handleHideActiveApp()}
        >
          {t("appPage.hideFromSidebar")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const appPageName =
    currentView === "workspace"
      ? t("appPage.workspace")
      : currentView === "openclawConfig"
        ? t("appPage.openclawConfig")
        : currentView === "hermesMemory"
          ? t("appPage.memory")
          : undefined;

  const renderAppPageHeader = () => (
    <AppPageHeader
      variant="app"
      icon={<AppGlyph app={activeApp} size={20} badgeClassName="bg-app" />}
      title={APP_DISPLAY_NAME[activeApp]}
      truncateTitle={currentView === "providers" && Boolean(modeAppId)}
      titleExtra={
        currentView === "providers" && modeAppId ? (
          <div
            ref={setConnectionStatusSlot}
            className="ms-2 flex min-w-0 max-w-[280px] items-center"
          />
        ) : undefined
      }
      subtitle={
        activeApp === "openclaw" ||
        activeApp === "hermes" ||
        (currentView === "providers" && modeAppId)
          ? undefined
          : appPageName
      }
      // LuchiKey 外壳里，有模式页签的接入工具页在标题下写一行「接入工具」（效果图 D-Tool）
      shellSubtitle={
        currentView === "providers" && modeAppId
          ? t("luchikey.tools.pageSubtitle")
          : undefined
      }
      actions={
        <>
          {currentView === "providers" &&
            activeApp !== "mcode" &&
            activeApp !== "dsh" &&
            activeApp !== "kimi" &&
            activeApp !== "workbuddy" &&
            !isQoder &&
            (settingsData?.showProfileSwitcher ?? false) && (
              <Suspense fallback={<DelayedRouteSkeleton variant="inline" />}>
                <ProfileSwitcher activeApp={activeApp} />
              </Suspense>
            )}
          {activeApp === "hermes" && (
            <Button
              variant="quiet"
              size="regular"
              onClick={() => void openHermesWebUI()}
            >
              {t("appPage.webUi")}
              <ExternalLink className="h-3.5 w-3.5" />
            </Button>
          )}
          {currentView === "providers" &&
            (settingsData?.showProviderSearch ?? true) && (
              <HoverTip
                content={t("provider.searchButtonTip", {
                  shortcut: isMac() ? "⌘F" : "Ctrl+F",
                })}
              >
                <Button
                  variant="quiet"
                  size="icon-compact"
                  className="h-8 w-8"
                  aria-label={t("provider.searchAriaLabel")}
                  aria-pressed={providerSearchOpen}
                  onClick={() => setProviderSearchOpen((open) => !open)}
                >
                  <Search className="h-4 w-4" />
                </Button>
              </HoverTip>
            )}
          {currentView === "providers" && (
            <Button
              variant="solid"
              size="regular"
              data-tour="add-provider"
              onClick={() => openAddProvider(currentModeView)}
            >
              <Plus className="h-4 w-4" />
              {t("provider.addProvider")}
            </Button>
          )}
          {currentView === "hermesMemory" && (
            <Suspense fallback={<DelayedRouteSkeleton variant="inline" />}>
              <HermesMemorySaveButton />
            </Suspense>
          )}
          {appMenu}
        </>
      }
    />
  );

  // OpenClaw / Hermes 没有模式 tab，那一行放它们自己的页面导航。
  // 换整块内容的是页面导航，用下划线页签；分段控件只留给模式和页内筛选。
  const renderAppSegments = () => {
    if (activeApp === "openclaw") {
      return (
        <div className="shrink-0 px-6 pt-2">
          <PageTabs
            aria-label={APP_DISPLAY_NAME.openclaw}
            idPrefix="openclaw-page"
            value={currentView}
            onValueChange={(view) => {
              if (
                confirmLeave(() =>
                  startTransition(() => {
                    setCurrentView(view);
                  }),
                )
              ) {
                return;
              }
              startTransition(() => {
                setCurrentView(view);
              });
            }}
            items={[
              { value: "providers", label: t("appPage.providers") },
              { value: "workspace", label: t("appPage.workspace") },
              { value: "openclawConfig", label: t("appPage.openclawConfig") },
            ]}
          />
        </div>
      );
    }
    if (activeApp === "hermes") {
      return (
        <div className="shrink-0 px-6 pt-2">
          <PageTabs
            aria-label={APP_DISPLAY_NAME.hermes}
            idPrefix="hermes-page"
            value={currentView}
            onValueChange={(view) => {
              if (
                confirmLeave(() =>
                  startTransition(() => {
                    setCurrentView(view);
                  }),
                )
              ) {
                return;
              }
              startTransition(() => {
                setCurrentView(view);
              });
            }}
            items={[
              { value: "providers", label: t("appPage.providers") },
              { value: "hermesMemory", label: t("appPage.memory") },
            ]}
          />
        </div>
      );
    }
    return null;
  };

  const handleDuplicateProviderRef = useRef(handleDuplicateProvider);
  handleDuplicateProviderRef.current = handleDuplicateProvider;
  const handleDuplicateProviderStable = useCallback(
    (provider: Provider) => handleDuplicateProviderRef.current(provider),
    [],
  );

  const supportsTerminal =
    activeApp === "claude" ||
    activeApp === "codex" ||
    activeApp === "agy" ||
    activeApp === "grokbuild" ||
    activeApp === "copilot";

  const listCallbacks = useMemo(
    () => ({
      onEdit: (provider: Provider) =>
        editProviderStore.open(provider, currentModeView),
      onDelete: (provider: Provider) =>
        setConfirmAction({ provider, action: "delete" }),
      onDuplicate: handleDuplicateProviderStable,
      onConfigureUsage: openUsageScriptModal,
      onOpenWebsite: handleOpenWebsite,
      onOpenTerminal: supportsTerminal ? setTerminalProvider : undefined,
      onCreate: () => openAddProvider(currentModeView),
      searchOpen: providerSearchOpen,
      onSearchOpenChange: setProviderSearchOpen,
    }),
    [
      currentModeView,
      editProviderStore,
      handleDuplicateProviderStable,
      handleOpenWebsite,
      openAddProvider,
      openUsageScriptModal,
      providerSearchOpen,
      supportsTerminal,
    ],
  );

  const renderProviderList = () => {
    const startupFailure = modeAppId
      ? startupFailures.find((failure) => failure.appType === modeAppId)
      : undefined;
    return (
      <ProvidersWorkspace
        activeApp={activeApp}
        modeAppId={modeAppId}
        connectionStatusSlot={connectionStatusSlot}
        providers={providers}
        currentProviderId={currentProviderId}
        isLoading={isLoading}
        isProvidersError={isProvidersError}
        providersError={providersError}
        onRetry={() => void refetch()}
        scrollRef={providerScrollContainerRef}
        onSwitch={switchProvider}
        onEnablePiProvider={handleEnablePiProvider}
        onAddNativeProvider={handleAddNativeProvider}
        onOpenRoutingSettings={() => openSettings("routing")}
        trayNeedsRoute={trayNeedsRoute}
        onNeedsRouteHandled={() => setTrayNeedsRoute(null)}
        requestedModeView={requestedModeView}
        onRequestedModeViewHandled={() => setRequestedModeView(null)}
        onViewChange={handleProviderModeViewChange}
        startupFailure={startupFailure}
        onDismissStartupFailure={() => {
          if (!modeAppId) return;
          setStartupFailures((list) =>
            list.filter((failure) => failure.appType !== modeAppId),
          );
        }}
        {...listCallbacks}
        onRemoveFromConfig={
          appHas(activeApp, "additive")
            ? (provider) => setConfirmAction({ provider, action: "remove" })
            : undefined
        }
        onDisableOmo={activeApp === "opencode" ? handleDisableOmo : undefined}
        onDisableOmoSlim={
          activeApp === "opencode" ? handleDisableOmoSlim : undefined
        }
        onSetAsDefault={
          activeApp === "openclaw" ||
          activeApp === "opencode" ||
          activeApp === "qoder" ||
          activeApp === "stepcode"
            ? (provider, modelId) => void setAsDefaultModel(provider, modelId)
            : activeApp === "hermes" || activeApp === "kimi"
              ? (provider) => void switchProvider(provider)
              : undefined
        }
      />
    );
  };

  const renderAppPage = () => {
    const body = (() => {
      switch (currentView) {
        case "workspace":
          return (
            <div
              id="main-content"
              className="min-h-0 flex-1 overflow-y-auto scroll-stable"
            >
              <WorkspaceFilesPanel />
            </div>
          );
        case "openclawConfig":
          return (
            <>
              {/* 二级页签：小一号、不画整行底线，挂在一级页签下面 */}
              <div className="shrink-0 px-6 pt-1">
                <PageTabs
                  size="sm"
                  aria-label={t("appPage.openclawConfig")}
                  idPrefix="openclaw-config"
                  controls="main-content"
                  value={openclawConfigTab}
                  onValueChange={changeOpenclawConfigTab}
                  items={[
                    { value: "env", label: t("openclaw.env.title") },
                    { value: "tools", label: t("openclaw.tools.title") },
                    { value: "agents", label: t("openclaw.agents.title") },
                  ]}
                />
              </div>
              <div
                id="main-content"
                role="tabpanel"
                aria-labelledby={`openclaw-config-${openclawConfigTab}`}
                className="min-h-0 flex-1 overflow-y-auto scroll-stable"
              >
                {openclawConfigTab === "env" ? (
                  <EnvPanel />
                ) : openclawConfigTab === "tools" ? (
                  <ToolsPanel />
                ) : (
                  <AgentsDefaultsPanel />
                )}
              </div>
            </>
          );
        case "hermesMemory":
          return (
            <div
              id="main-content"
              className="min-h-0 flex-1 overflow-y-auto scroll-stable"
            >
              <HermesMemoryPanel onOpenWebUI={openHermesWebUI} />
            </div>
          );
        default:
          return renderProviderList();
      }
    })();

    return (
      <>
        {renderAppPageHeader()}
        {renderAppSegments()}
        {isOpenClawView && openclawHealthWarnings.length > 0 && (
          <Suspense fallback={<DelayedRouteSkeleton variant="banner" />}>
            <OpenClawHealthBanner warnings={openclawHealthWarnings} />
          </Suspense>
        )}
        {body}
      </>
    );
  };

  // ─── 全局页 ─────────────────────────────────────────────────────────────

  const renderGlobalPage = () => {
    // 功能关着：上面的 effect 马上会切回供应商页，这一帧不挂载它的页面（不发它的请求）
    if (!isViewAvailable(settingsData, currentView)) return null;
    switch (currentView) {
      case "usage": {
        const localUsage = (
          <UsagePage
            initialAppType={usageAppFilter}
            onOpenRoutingSettings={() => openSettings("routing")}
          />
        );
        return LUCHIKEY_SHELL_ENABLED ? (
          <UsageSection
            tab={usageTab}
            onTabChange={changeUsageTab}
            local={localUsage}
          />
        ) : (
          localUsage
        );
      }
      case "auth":
        return (
          <>
            <AppPageHeader
              icon={<KeyRound className="h-5 w-5" strokeWidth={1.5} />}
              title={t("nav.auth")}
              titleExtra={
                <>
                  <HelpTip title={t("authCenter.helpTitle")}>
                    {t("settings.authCenter.description")}
                  </HelpTip>
                  <Badge
                    variant="outline"
                    className="ms-1 h-5 px-1.5 text-badge font-medium"
                  >
                    {t("settings.authCenter.beta", { defaultValue: "Beta" })}
                  </Badge>
                </>
              }
              actions={
                <Suspense fallback={<DelayedRouteSkeleton variant="inline" />}>
                  <AuthHeaderActions
                    onHideSection={(target) => {
                      setAuthScrollTarget((prev) =>
                        prev === target ? null : prev,
                      );
                    }}
                  />
                </Suspense>
              }
            />
            <div
              id="main-content"
              className="min-h-0 flex-1 overflow-y-auto scroll-stable"
            >
              <div className="px-6 pb-10 pt-4">
                <AuthCenterPanel authScrollTarget={authScrollTarget} />
              </div>
            </div>
          </>
        );
      case "mcp":
        return (
          <UnifiedMcpPanel onInteractionBlockedChange={setMcpManagementBusy} />
        );
      case "skills":
      case "skillsDiscovery":
        // 「已安装 / 发现」合成一页；旧的 skillsDiscovery 视图直接打开「发现」段
        return (
          <UnifiedSkillsPanel
            initialView={
              currentView === "skillsDiscovery" ? "discover" : "installed"
            }
            onNavigationBlockedChange={setSkillsNavigationBusy}
          />
        );
      case "plugins":
        return (
          <PluginsPage
            apps={APP_IDS_WITH.plugins.filter((app) => visibleApps[app])}
            initialApp={featureAppFor(APP_IDS_WITH.plugins) ?? "claude"}
          />
        );
      case "prompts":
        return (
          <div id="main-content" className="flex min-h-0 flex-1 flex-col">
            <PromptPanel
              appId={promptsApp}
              apps={APP_IDS_WITH.prompts.filter(
                (app) =>
                  visibleApps[app] ||
                  (app === "claude" &&
                    visibleApps["claude-desktop"] &&
                    isAppManaged(settingsData, "claude")) ||
                  app === promptsApp,
              )}
              onAppChange={setPromptsApp}
              onNavigationBlockedChange={setPromptNavigationBusy}
            />
          </div>
        );
      case "sessions":
        // 页头（含 ⋯ 菜单）由会话页自己画：菜单里的操作都在页面状态里
        return (
          <SessionManagerPage
            appId={sessionsAppFilter}
            fromApp={activeApp}
            onOpenTerminalSettings={() => openSettings("general")}
          />
        );
      case "apps":
        return <AppsPage />;
      // LuchiKey 版：客户端页面（旧的账号页并进首页）
      case "luchikeyAccount":
      case "lkHome":
        return (
          <HomePage
            visibleApps={visibleApps}
            onNavigate={openPageFromNav}
            onOpenApp={selectApp}
            onOpenAppRoute={(app) => {
              setRequestedModeView({ app, view: "route", nonce: Date.now() });
              selectApp(app);
            }}
          />
        );
      case "lkKeys":
        return (
          <KeysPage
            onOpenUsage={() => openPageFromNav("usage")}
            onOpenPrices={() => openPageFromNav("lkPrices")}
          />
        );
      case "lkPrices":
        return <PricesPage onNavigate={openPageFromNav} />;
      case "lkStatus":
        return <StatusPage />;
      case "lkWallet":
        return (
          <WalletPage
            onOpenUsage={() => openPageFromNav("usage")}
            onOpenPrices={() => openPageFromNav("lkPrices")}
            onOpenInvoices={() => openPageFromNav("lkInvoices")}
          />
        );
      case "lkAccount":
        return <AccountPage />;
      case "lkAll":
        return (
          <AllFeaturesPage
            onNavigate={openPageFromNav}
            onSelectApp={selectApp}
          />
        );
      case "lkLottery":
        return <LotteryPage onNavigate={openPageFromNav} />;
      case "lkPelican":
        return <PelicanPage onNavigate={openPageFromNav} />;
      case "lkInvoices":
        return <InvoicesPage onNavigate={openPageFromNav} />;
      default:
        return null;
    }
  };

  const renderContent = () => {
    if (currentView === "settings") {
      return (
        <SettingsPage
          section={shownSettingsSection}
          appConfigScrollTarget={appConfigScrollTarget}
          onImportSuccess={handleImportSuccess}
          onOpenApps={() => openPage("apps")}
          onOpenApp={selectApp}
        />
      );
    }
    return isAppPage(currentView) ? renderAppPage() : renderGlobalPage();
  };

  const envBannerNode =
    showEnvBanner && envConflicts.length > 0 ? (
      <EnvWarningBanner
        conflicts={envConflicts}
        onDismiss={() => {
          setShowEnvBanner(false);
          sessionStorage.setItem("env_banner_dismissed", "true");
        }}
        onDeleted={async () => {
          try {
            const allConflicts = await checkAllEnvConflicts();
            const flatConflicts = Object.values(allConflicts).flat();
            setEnvConflicts(flatConflicts);
            if (flatConflicts.length === 0) {
              setShowEnvBanner(false);
            }
          } catch (error) {
            console.error(
              "[App] Failed to re-check conflicts after deletion:",
              error,
            );
          }
        }}
      />
    ) : null;

  // 内容区里的东西：LuchiKey 外壳里放进白纸（环境变量警告条交由壳层优先级单槽位统一调度），外壳关着时和上游一样
  const mainContent = (
    <>
      {!LUCHIKEY_SHELL_ENABLED && envBannerNode}
      <div
        key={
          currentView === "settings"
            ? "settings"
            : isAppPage(currentView)
              ? "app"
              : currentView
        }
        className="flex min-h-0 flex-1 flex-col"
      >
        <PageErrorBoundary
          resetKey={`${currentView}:${activeApp}`}
          onGoHome={() =>
            DEFAULT_VIEW === "providers"
              ? selectApp(activeApp)
              : openPage(DEFAULT_VIEW as GlobalPage)
          }
        >
          <Suspense fallback={<DelayedRouteSkeleton variant="page" />}>
            {renderContent()}
          </Suspense>
        </PageErrorBoundary>
      </div>
      <AutoUpdatePrompt
        hidden={
          authCovering ||
          (currentView === "settings" && shownSettingsSection === "about")
        }
      />
    </>
  );
  const openSettingsSectionFromShell = (section: SettingsSection) => {
    if (managementBusyRef.current) return;
    // CommandPalette / AllFeaturesPage 会紧接着调用 onNavigate("settings")：
    // 本次已通过 openSettings(section) 原子完成，跳过同微任务里的后续跳转以避免覆盖到 about 或冲掉 pendingLeave。
    skipNextSettingsOpenRef.current = true;
    queueMicrotask(() => {
      skipNextSettingsOpenRef.current = false;
    });
    openSettings(section);
  };
  const appsUpdateAvailable = checkToolUpdatesOnStartup && toolUpdatesAvailable;
  const windowControls = useMemo(
    () => (useAppWindowControls ? <WindowControls /> : null),
    [useAppWindowControls],
  );
  const gatewayError = relayTransient.gatewayError;
  const retryGateway = relayAccount?.retryGateway;
  const dismissGatewayError = relayAccount?.dismissGatewayError;
  const gatewayBanner = useMemo(
    () =>
      gatewayError && retryGateway && dismissGatewayError
        ? {
            error: gatewayError,
            onRetry: retryGateway,
            onOpenProxy: () => openSettingsRef.current("network"),
            onDismiss: dismissGatewayError,
          }
        : undefined,
    [gatewayError, retryGateway, dismissGatewayError],
  );
  const sessionExpired = relayAccount?.sessionExpired ?? false;
  const sessionError = relayAccount?.sessionError;
  const openLogin = relayAccount?.openLogin;
  const sessionExpiredBanner = useMemo(
    () =>
      sessionExpired && openLogin
        ? {
            error: sessionError,
            onSignIn: openLogin,
          }
        : undefined,
    [sessionExpired, sessionError, openLogin],
  );

  return (
    <AppTooltipProvider>
      <WindowChromeProvider
        controls={windowControls}
        // LuchiKey 版：外壳里窗口按钮在顶上的标题条里，弹窗遮罩、抽屉照这个摆
        placement={LUCHIKEY_SHELL_ENABLED ? "strip" : "header"}
      >
        {LUCHIKEY_SHELL_ENABLED ? (
          // LuchiKey 版：标题条 + 钱包栏 + 白纸（风格 D「卡包」），见 components/luchikey/shell
          <LuchiKeyShell
            view={currentView}
            activeApp={activeApp}
            visibleApps={visibleApps}
            settingsSection={shownSettingsSection}
            onSelectApp={selectApp}
            onSelectPage={openPageFromNav}
            onSelectSettingsSection={openSettingsSectionFromShell}
            onExitSettings={exitSettings}
            appsUpdateAvailable={appsUpdateAvailable}
            mainRef={mainScrollRef}
            gatewayBanner={gatewayBanner}
            sessionExpiredBanner={sessionExpiredBanner}
            envBanner={envBannerNode}
          >
            {mainContent}
          </LuchiKeyShell>
        ) : (
          <div className="flex h-screen overflow-hidden bg-app text-fg-1 selection:bg-[color-mix(in_srgb,var(--action-bg)_25%,transparent)]">
            {Sidebar && (
              <Suspense fallback={<DelayedRouteSkeleton variant="sidebar" />}>
                <Sidebar
                  activeApp={activeApp}
                  view={currentView}
                  visibleApps={sidebarApps}
                  previewDisabledFeatures={setupPreview?.disabledFeatures}
                  settingsSection={shownSettingsSection}
                  onSelectApp={selectApp}
                  onSelectPage={openPageFromNav}
                  onSelectSettingsSection={openSettingsSectionFromShell}
                  onExitSettings={exitSettings}
                  appsUpdateAvailable={appsUpdateAvailable}
                />
              </Suspense>
            )}
            <main
              ref={mainScrollRef}
              id="content-area"
              className="relative isolate flex min-w-0 flex-1 flex-col overflow-hidden bg-app"
            >
              {mainContent}
            </main>
          </div>
        )}

        <Suspense fallback={<DelayedRouteSkeleton variant="dialog" />}>
          {(isAddOpen || hasOpenedAdd) && (
            <AddProviderDialog
              open={isAddOpen}
              onOpenChange={setIsAddOpen}
              appId={activeApp}
              onSubmit={addProvider}
              modeView={formModeView}
              onOpenAuthCenter={handleOpenAuthCenter}
            />
          )}

          <EditProviderHost
            store={editProviderStore}
            appId={activeApp}
            onSubmit={handleEditProvider}
            isProxyTakeover={isCurrentAppTakeoverActive}
            currentProviderId={currentProviderId}
          />

          {effectiveUsageProvider && (
            <UsageScriptModal
              key={`${activeApp}:${effectiveUsageProvider.id}:${usageModalSession}`}
              provider={effectiveUsageProvider}
              appId={activeApp}
              isOpen={Boolean(usageProvider)}
              onClose={() => setUsageProvider(null)}
              onSave={async (script) => {
                if (!usageProvider) return false;
                return await saveUsageScript(usageProvider, script);
              }}
            />
          )}
        </Suspense>

        {(terminalProvider !== null || terminalEverOpened) && (
          <Suspense fallback={<DelayedRouteSkeleton variant="dialog" />}>
            <OpenTerminalDialog
              provider={terminalProvider}
              appId={activeApp}
              onClose={() => setTerminalProvider(null)}
            />
          </Suspense>
        )}

        <ConfirmDialog
          isOpen={Boolean(confirmAction)}
          title={
            confirmAction?.action === "remove"
              ? t("confirm.removeProvider")
              : t("confirm.deleteProvider")
          }
          message={confirmActionMessage}
          // 「移除」只是从应用配置里拿掉、CC Switch 里还留着，可以再加回去，不用红色
          variant={confirmAction?.action === "remove" ? "info" : "destructive"}
          onConfirm={() => void handleConfirmAction()}
          onCancel={() => setConfirmAction(null)}
        />

        <ConfirmDialog
          isOpen={pendingLeave !== null}
          title={t("common.unsavedLeaveTitle")}
          message={t("common.unsavedLeaveMessage")}
          confirmText={t("common.unsavedLeaveConfirm")}
          cancelText={t("common.unsavedLeaveCancel")}
          zIndex="top"
          onConfirm={() => {
            const proceed = pendingLeave;
            setPendingLeave(null);
            discardUnsavedChanges();
            proceed?.();
          }}
          onCancel={() => setPendingLeave(null)}
        />

        <ConfirmDialog
          isOpen={launchDashboardOpen}
          title={t("hermes.webui.launchConfirmTitle")}
          message={t("hermes.webui.launchConfirmMessage")}
          confirmText={t("hermes.webui.launchConfirmAction")}
          variant="info"
          onConfirm={() => {
            setLaunchDashboardOpen(false);
            void (async () => {
              try {
                await hermesApi.launchDashboard();
                toast.success(t("hermes.webui.launching"));
              } catch (error) {
                toast.error(t("hermes.webui.launchFailed"), {
                  description: extractErrorMessage(error) || undefined,
                });
              }
            })();
          }}
          onCancel={() => setLaunchDashboardOpen(false)}
        />

        {/* LuchiKey 版：没登录时整窗盖上登录页（层级低于导入确认框与 MCP 授权提示） */}
        {LUCHIKEY_SHELL_ENABLED && (
          <LoginOverlay
            onOpenProxy={() => {
              relayAccount?.closeLogin();
              openSettings("network");
            }}
          />
        )}
        {LUCHIKEY_SHELL_ENABLED && <McpDeepLinkDialog />}
        <DeepLinkImportDialog />
        {/* LuchiKey 版：登录页开着或临时收起时先不弹首次启动说明（会挡在登录页上面） */}
        {LUCHIKEY_SHELL_ENABLED ? (
          <AfterLogin>
            <FirstRunNoticeDialog
              deferAutoAcknowledge={currentView === "settings"}
              onBeforeOpen={() => {
                // 教程要圈的元素都在供应商页上：从设置 → 关于重新打开时先回到这一页
                closeProviderPanels();
                setCurrentView("providers");
              }}
              onNavigatePage={(page) => {
                closeProviderPanels();
                if (page === "usage") setUsageAppFilter("all");
                setCurrentView(page);
              }}
            />
            {/* LuchiKey 版：升级上来的老用户一次性邀请开启本地路由（大请求压缩上传），已处理时零加载 */}
            {LocalRoutingNotice && needsLocalRoutingDecision && (
              <Suspense fallback={null}>
                <LocalRoutingNotice
                  deferred={whatsNewOpen}
                  onOpenChange={setLocalRoutingOpen}
                  onPendingChange={setLocalRoutingPending}
                />
              </Suspense>
            )}
            {!EDITION.showUpstreamNotices && (
              <LuchiKeyWhatsNewDialog
                deferred={localRoutingOpen}
                waitForDeferred={effectiveLocalRoutingPending}
                onOpenChange={setWhatsNewOpen}
              />
            )}
            {/* LuchiKey 版：登录后弹出要提醒的公告（一次一条，别的对话框开着时等它关了再弹） */}
            <NoticePopup />
          </AfterLogin>
        ) : (
          <FirstRunNoticeDialog
            onBeforeOpen={() => {
              // 教程要圈的元素都在供应商页上：打开时先回到这一页
              closeProviderPanels();
              setCurrentView("providers");
            }}
            onNavigatePage={(page) => {
              closeProviderPanels();
              if (page === "usage") setUsageAppFilter("all");
              setCurrentView(page);
            }}
            onSetupPreview={setSetupPreview}
          />
        )}
        {/* LuchiKey 版：这两个弹窗讲的是上游的界面改版和各版本更新摘要，不显示 */}
        {EDITION.showUpstreamNotices && (
          <Suspense fallback={<DelayedRouteSkeleton variant="dialog" />}>
            {NewLayoutDialog && <NewLayoutDialog />}
            {WhatsNewNotice && <WhatsNewNotice />}
          </Suspense>
        )}
        {!LUCHIKEY_SHELL_ENABLED && !EDITION.showUpstreamNotices && (
          <LuchiKeyWhatsNewDialog />
        )}
        <DesktopAppRestartHost />
      </WindowChromeProvider>
    </AppTooltipProvider>
  );
}

export default App;
