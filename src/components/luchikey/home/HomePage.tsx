import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, House, RefreshCw } from "lucide-react";
import { DelayedRouteSkeleton } from "@/components/DelayedRouteSkeleton";
import { PillButton, SheetHeader } from "@/components/luchikey/kit";
import { RELAY_APPS, type RelayAppId } from "@/config/edition";
import { providersApi } from "@/lib/api";
import { CLAUDE_DESKTOP_STATUS_QUERY_KEY } from "@/lib/query/queries";
import { settingsApi } from "@/lib/api/settings";
import { focusRangeInUsage } from "@/lib/luchikey/usageFilterIntent";
import type { PresetRange } from "@/lib/luchikey/usageRange";
import type { GlobalPage } from "@/lib/navigation";
import type { VisibleApps } from "@/types";
import { SecurityTotpNudgeBanner } from "../account/SecurityTotpNudgeBanner";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useGroupRates } from "../account/pricingQueries";
import {
  relayQueryKeys,
  usePublicSettings,
  useRelayDashboard,
  useRelayGroups,
  useRelayKeys,
  useRelayUsageTrend,
} from "../account/queries";
import { useChannelStatusOverview } from "../account/statusQueries";
import { useSubscriptions } from "../account/subscriptionQueries";
import { HomeDownBanner, HomeStatusRow } from "../status/HomeStatusRow";
import { HomeStudioSection } from "../studio/HomeStudioSection";
import { useSupportCenter } from "../support/SupportCenter";
import { requestCreateKey } from "../keys/createKeyIntent";
import { refreshPaymentSwitches } from "../wallet/payment/paymentSwitches";
import { usePaymentCenter } from "../wallet/payment/PaymentCenter";
import { useTopUpState } from "../wallet/payment/useTopUpState";
import { requestRedeemFocus } from "../wallet/redeemIntent";
import { requestRenewSubscription } from "../wallet/subscriptions/subscriptionIntent";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import { CodexWsReminder } from "./CodexWsReminder";
import { LocalRoutingTipBanner } from "./LocalRoutingTipBanner";
import { useHomeGreeting } from "./greeting";
import {
  collectSubscriptionNotices,
  ExpiredNotice,
  SignedOutCard,
  SubscriptionNoticeBanner,
} from "./HomeNotices";
import { HomeSection } from "./HomeSection";
import {
  LowBalanceBannerView,
  useLowBalanceBannerState,
} from "./LowBalanceBanner";
import { NewUserChecklist } from "./NewUserChecklist";
import { RecentUsage } from "./RecentUsage";
import { TodayStrip } from "./TodayStrip";
import { ToolCard } from "./ToolCard";
import { useSharedProxyRunning } from "./useToolTile";
import { USAGE_HEADING_ID, UsageOverview } from "./UsageOverview";

const RelaySetupDialog = lazy(() =>
  import("../RelaySetupDialog").then((m) => ({ default: m.RelaySetupDialog })),
);
const HomeQuickSetupDialog = lazy(() =>
  import("./HomeQuickSetupDialog").then((m) => ({
    default: m.HomeQuickSetupDialog,
  })),
);

/** 4 张工具卡：默认 2×2，宽屏 4×1，避免出现 3+1 孤行与 1360px 窄卡片挤压。 */
const TOOL_GRID_CLASS =
  "grid grid-cols-1 gap-3.5 sm:grid-cols-2 min-[1500px]:grid-cols-4";

/** 首页顶部状态横幅初始最多展示 2 条高优先级提醒，余项折叠避免把首屏工具挤出视口 */
const MAX_VISIBLE_TOP_ALERTS = 2;

/** 滚到下面的「用量概览」（减少动态效果时直接跳过去） */
function scrollToUsageOverview(): void {
  const heading = document.getElementById(USAGE_HEADING_ID);
  const reduced =
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  heading?.scrollIntoView?.({
    behavior: reduced ? "auto" : "smooth",
    block: "start",
  });
}

/** 新手第 2 步先配哪个工具：本机装了的第一个，都没检测到时 Claude Code */
function firstToolToSetUp(installed: Map<string, boolean>): RelayAppId {
  return RELAY_APPS.find((appId) => installed.get(appId)) ?? RELAY_APPS[0];
}

interface HomePageProps {
  /** 从侧栏隐藏了的工具不给「高级设置」入口（它的页面打不开） */
  visibleApps: VisibleApps;
  onNavigate: (page: GlobalPage) => void;
  onOpenApp: (app: RelayAppId) => void;
  /** 打开工具页并直接切到「本地路由」页签（首页本地路由引导使用） */
  onOpenAppRoute?: (app: RelayAppId) => void;
}

/**
 * 客户端首页（风格 D，放在右边的白纸里）：页头问候 + 刷新；第一屏是要紧的事——余额不足提醒、
 * 今日概况条（今日花费、今日请求、可用 Key）、四个主力工具的状态与切换、新手引导；
 * 下面是服务状态、在线工作室、用量概览（Token 与累计四格、近 7 天花费图）。
 * 余额和常用操作（充值、兑换码、签到、新建 Key）在左边的钱包栏，这里不重复。
 */
export function HomePage({
  visibleApps,
  onNavigate,
  onOpenApp,
  onOpenAppRoute,
}: HomePageProps) {
  const { t } = useTranslation();
  const { status, loading, signedIn, sessionExpired, sessionError, openLogin } =
    useRelayAccount();
  const keysQuery = useRelayKeys();
  const groupsQuery = useRelayGroups();
  const groupRatesQuery = useGroupRates();
  const dashboardQuery = useRelayDashboard();
  // 首页作为近 7 天花费趋势的唯一轮询拥有者（SpendChart 共享同一份缓存）
  const trendQuery = useRelayUsageTrend({ poll: true });
  const settings = usePublicSettings();
  const queryClient = useQueryClient();
  const subscriptionsQuery = useSubscriptions();
  const statusQuery = useChannelStatusOverview();
  const toolVersionsQuery = useQuery({
    queryKey: relayQueryKeys.mcpToolVersions,
    queryFn: async () => {
      try {
        return await settingsApi.getToolVersions(
          RELAY_APPS.filter((a) => a !== "claude-desktop"),
          undefined,
          { localOnly: true },
        );
      } catch {
        return null;
      }
    },
    staleTime: 5 * 60_000,
  });
  const claudeDesktopStatusQuery = useQuery({
    queryKey: CLAUDE_DESKTOP_STATUS_QUERY_KEY,
    queryFn: async () => {
      try {
        return await providersApi.getClaudeDesktopStatus();
      } catch {
        return null;
      }
    },
    staleTime: 5 * 60_000,
  });
  const cliInstalledByApp = useMemo(() => {
    const map = new Map<string, boolean>(
      (toolVersionsQuery.data ?? []).map((item) => [
        item.name,
        // 只装了 Codex 桌面版也能用，别催着装 CLI
        Boolean(item.version) || item.desktop_bundled_only === true,
      ]),
    );
    if (typeof claudeDesktopStatusQuery.data?.installed === "boolean") {
      map.set("claude-desktop", claudeDesktopStatusQuery.data.installed);
    }
    return map;
  }, [toolVersionsQuery.data, claudeDesktopStatusQuery.data?.installed]);
  const proxyRunning = useSharedProxyRunning();
  const support = useSupportCenter();
  const payment = usePaymentCenter();
  const topUpState = useTopUpState();
  const canTopUp = topUpState === "available";
  const viaRedeem = topUpState === "paymentOff";
  const lowBalanceState = useLowBalanceBannerState();
  const [alertsExpanded, setAlertsExpanded] = useState(false);
  const openConsole = useOpenRelayConsole();
  const greeting = useHomeGreeting(signedIn ? status?.user : null);
  const [setupApp, setSetupApp] = useState<RelayAppId | null>(null);
  const [quickSetup, setQuickSetup] = useState<{
    appId: RelayAppId;
    currentKey?: string;
    preferImageKey?: boolean;
  } | null>(null);

  const accountId = signedIn ? (status?.user?.id ?? null) : null;
  const prevAccountIdRef = useRef<number | null>(accountId);
  useEffect(() => {
    const switched = prevAccountIdRef.current !== accountId;
    prevAccountIdRef.current = accountId;
    if (!signedIn || switched) {
      setQuickSetup(null);
      setAlertsExpanded(false);
      if (switched) setSetupApp(null);
    }
  }, [signedIn, accountId]);

  const refresh = () => {
    void dashboardQuery.refetch();
    void trendQuery.refetch();
    void keysQuery.refetch();
    void groupsQuery.refetch();
    void groupRatesQuery.refetch();
    void toolVersionsQuery.refetch();
    void claudeDesktopStatusQuery.refetch();
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.profile });
    void queryClient.invalidateQueries({ queryKey: ["providers"] });
    void queryClient.refetchQueries({
      queryKey: relayQueryKeys.homeRecentUsageAll,
      type: "active",
    });
    void queryClient.refetchQueries({
      queryKey: relayQueryKeys.platformQuotas,
      type: "active",
    });
    void queryClient.refetchQueries({
      queryKey: ["luchikey-relay", "dashboard-models"],
      type: "active",
    });
    if (statusQuery.monitorEnabled) void statusQuery.refetch();
    if (settings.data?.subscriptionEnabled) void subscriptionsQuery.refetch();
    // 支付开关（余额提醒、订阅提醒给不给「充值」「续费」）：网关重新打开支付后马上回来；
    // 和钱包页一样连结账信息一起重新读
    refreshPaymentSwitches(queryClient);
  };

  const openUsage = (range: PresetRange) => {
    focusRangeInUsage(range);
    onNavigate("usage");
  };

  const handleInstallCli = useCallback(() => onNavigate("apps"), [onNavigate]);
  const handleOpenStatus = useCallback(
    () => onNavigate("lkStatus"),
    [onNavigate],
  );
  const handleFixKey = useCallback(() => onNavigate("lkKeys"), [onNavigate]);
  const handleTopUp = useCallback(() => {
    if (canTopUp) {
      payment.openTopUp();
    } else {
      requestRedeemFocus();
      onNavigate("lkWallet");
    }
  }, [canTopUp, onNavigate, payment]);
  const hasActiveSubscription = useMemo(
    () =>
      Boolean(subscriptionsQuery.data?.some((sub) => sub.status === "active")),
    [subscriptionsQuery.data],
  );
  const handleSetUpTool = useCallback(
    (
      app: RelayAppId,
      currentKey?: string,
      options?: { preferImageKey?: boolean },
    ) => {
      if (signedIn) {
        setQuickSetup({
          appId: app,
          currentKey,
          preferImageKey: options?.preferImageKey,
        });
      } else {
        setSetupApp(app);
      }
    },
    [signedIn],
  );

  const openWallet = useCallback(() => onNavigate("lkWallet"), [onNavigate]);

  const topAlertItems = useMemo(() => {
    const items: Array<{ id: string; node: ReactNode }> = [];
    if (sessionExpired) {
      items.push({
        id: "expired",
        node: <ExpiredNotice error={sessionError} onSignIn={openLogin} />,
      });
    }
    if (
      signedIn &&
      statusQuery.monitorEnabled &&
      statusQuery.data?.overallHealth === "down"
    ) {
      items.push({
        id: "outage",
        node: (
          <HomeDownBanner
            onOpenStatus={handleOpenStatus}
            onOpenSupport={
              support.enabled ? () => support.openTickets() : undefined
            }
          />
        ),
      });
    }
    if (signedIn && lowBalanceState.visible && lowBalanceState.alert) {
      items.push({
        id: "low-balance",
        node: (
          <LowBalanceBannerView
            alert={lowBalanceState.alert}
            start={lowBalanceState.start}
            onDismiss={lowBalanceState.dismiss}
            onNavigate={onNavigate}
          />
        ),
      });
    }
    if (
      signedIn &&
      settings.data?.subscriptionEnabled &&
      subscriptionsQuery.data
    ) {
      const subNotices = collectSubscriptionNotices(
        t,
        subscriptionsQuery.data,
        viaRedeem,
      );
      for (const notice of subNotices) {
        items.push({
          id: `sub-${notice.id}`,
          node: (
            <SubscriptionNoticeBanner
              notice={notice}
              viaRedeem={viaRedeem}
              onOpenWallet={openWallet}
              onRenewGroup={(groupId) => requestRenewSubscription(groupId)}
            />
          ),
        });
      }
    }
    return items;
  }, [
    sessionExpired,
    sessionError,
    openLogin,
    signedIn,
    statusQuery.monitorEnabled,
    statusQuery.data?.overallHealth,
    handleOpenStatus,
    support,
    lowBalanceState.visible,
    lowBalanceState.alert,
    lowBalanceState.start,
    lowBalanceState.dismiss,
    onNavigate,
    settings.data?.subscriptionEnabled,
    subscriptionsQuery.data,
    t,
    viaRedeem,
    openWallet,
  ]);

  const hiddenTopAlertsCount = Math.max(
    0,
    topAlertItems.length - MAX_VISIBLE_TOP_ALERTS,
  );
  const visibleTopAlerts = alertsExpanded
    ? topAlertItems
    : topAlertItems.slice(0, MAX_VISIBLE_TOP_ALERTS);

  return (
    <>
      <SheetHeader
        icon={House}
        title={t("luchikey.nav.home")}
        subtitle={greeting}
        actions={
          signedIn ? (
            <PillButton
              variant="muted"
              icon={RefreshCw}
              loading={dashboardQuery.isFetching || trendQuery.isFetching}
              onClick={refresh}
            >
              {t("luchikey.home.refresh")}
            </PillButton>
          ) : undefined
        }
        className="px-[30px] pt-6"
      />
      <div
        id="main-content"
        className="lk-page-scroll min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        {/* 右边少 8px：常显的滚动条占了这一条，内容左右看起来还是各留 30px */}
        <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-[22px] pb-6 pe-[22px] ps-[30px] pt-[18px]">
          {topAlertItems.length > 0 && (
            <div
              data-testid="lk-home-alert-stack"
              className="flex flex-col gap-2"
            >
              {visibleTopAlerts.map((item) => (
                <div key={item.id}>{item.node}</div>
              ))}
              {hiddenTopAlertsCount > 0 && (
                <PillButton
                  variant="link"
                  size="sm"
                  data-testid="lk-home-alert-toggle"
                  aria-expanded={alertsExpanded}
                  trailingIcon={alertsExpanded ? ChevronUp : ChevronDown}
                  className="self-start px-1"
                  onClick={() => setAlertsExpanded((prev) => !prev)}
                >
                  {alertsExpanded
                    ? t("luchikey.home.collapseAlerts", {
                        defaultValue: "收起提醒",
                      })
                    : t("luchikey.home.moreAlerts", {
                        count: hiddenTopAlertsCount,
                        defaultValue: "还有 {{count}} 条提醒",
                      })}
                </PillButton>
              )}
            </div>
          )}
          {/* 还在读本机记住的登录时先不画：已登录的用户启动时不闪一下「登录后查看…」 */}
          {/* 登录过期时上面已经有一条带「重新登录」的提示，不再叠一张「登录」卡 */}
          {!signedIn && !loading && !sessionExpired && (
            <SignedOutCard onSignIn={openLogin} />
          )}
          {signedIn && <TodayStrip onShowOverview={scrollToUsageOverview} />}

          {/* 默认 1000×650 首屏优先呈现 4 张主力工具卡，新手四步引导置于工具区下方避免顶出视口 */}
          <HomeSection
            id="lk-home-tools"
            title={t("luchikey.home.toolsTitle")}
            aside={
              <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
                {t("luchikey.bar.sessionsHint")}
              </p>
            }
          >
            <div className={TOOL_GRID_CLASS}>
              {RELAY_APPS.map((appId) => (
                <ToolCard
                  key={appId}
                  appId={appId}
                  accountKeys={signedIn ? keysQuery.data : undefined}
                  accountGroups={signedIn ? groupsQuery.data : undefined}
                  statusOverview={signedIn ? statusQuery.data : undefined}
                  accountBalance={
                    signedIn ? dashboardQuery.data?.availableBalance : undefined
                  }
                  hasActiveSubscription={signedIn && hasActiveSubscription}
                  onTopUp={signedIn ? handleTopUp : undefined}
                  cliInstalled={cliInstalledByApp.get(appId)}
                  proxyRunning={proxyRunning ?? null}
                  onInstallCli={handleInstallCli}
                  onOpenStatus={handleOpenStatus}
                  onOpenToolPage={visibleApps[appId] ? onOpenApp : undefined}
                  onSetUp={handleSetUpTool}
                  onFixKey={handleFixKey}
                />
              ))}
            </div>
            {signedIn && (
              <div className="mt-3">
                <HomeStatusRow onOpenStatus={() => onNavigate("lkStatus")} />
              </div>
            )}
          </HomeSection>

          {signedIn && (
            <NewUserChecklist
              // 换账号时重来：「×」只隐藏当前账号的这张卡
              key={status?.user?.id ?? "none"}
              onRedeem={() => {
                requestRedeemFocus();
                onNavigate("lkWallet");
              }}
              onCreateKey={() => {
                requestCreateKey();
                onNavigate("lkKeys");
              }}
              onSetUpTool={() =>
                setQuickSetup({ appId: firstToolToSetUp(cliInstalledByApp) })
              }
              onOpenTutorial={() => void openConsole("tutorial")}
            />
          )}

          {/* 低紧急度引导放到「我的工具」下方，避免异步返回时把核心工具区推走引发 CLS */}
          <div
            data-testid="lk-home-nudges"
            className="flex flex-col gap-2 empty:hidden"
          >
            {signedIn && <SecurityTotpNudgeBanner onNavigate={onNavigate} />}
            <CodexWsReminder />
            <LocalRoutingTipBanner
              visibleApps={visibleApps}
              proxyRunning={proxyRunning ?? null}
              onOpenApp={onOpenApp}
              onOpenAppRoute={onOpenAppRoute}
            />
          </div>

          <HomeStudioSection />

          {signedIn && (
            <>
              <UsageOverview onOpenDetails={() => openUsage("7d")} />
              <RecentUsage onOpenAll={() => openUsage("7d")} />
            </>
          )}
        </div>
      </div>

      {setupApp && (
        <Suspense fallback={<DelayedRouteSkeleton variant="dialog" />}>
          <RelaySetupDialog
            open
            initialApp={setupApp}
            onOpenChange={(open) => !open && setSetupApp(null)}
          />
        </Suspense>
      )}

      {signedIn && quickSetup !== null && (
        <Suspense fallback={<DelayedRouteSkeleton variant="dialog" />}>
          <HomeQuickSetupDialog
            key={accountId ?? "none"}
            appId={quickSetup.appId}
            currentKey={quickSetup.currentKey}
            preferImageKey={quickSetup.preferImageKey}
            keys={keysQuery.data ?? []}
            groups={groupsQuery.data ?? []}
            groupRates={groupRatesQuery.data}
            loading={keysQuery.isLoading || groupsQuery.isLoading}
            loadError={keysQuery.error ?? groupsQuery.error}
            keysLoading={keysQuery.isLoading}
            groupsLoading={groupsQuery.isLoading}
            keysError={keysQuery.error}
            groupsError={groupsQuery.error}
            onRetry={() => {
              void keysQuery.refetch();
              void groupsQuery.refetch();
            }}
            onOpenKeysPage={() => onNavigate("lkKeys")}
            onOpenChange={(open) => !open && setQuickSetup(null)}
          />
        </Suspense>
      )}
    </>
  );
}
