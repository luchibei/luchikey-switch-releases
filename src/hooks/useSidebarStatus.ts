import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import type { AppId } from "@/lib/api";
import * as authApi from "@/lib/api/auth";
import type { ManagedAuthProvider } from "@/lib/api/auth";
import { proxyKeys } from "@/lib/query/proxy";
import { proxyApi } from "@/lib/api/proxy";
import { useSettingsQuery } from "@/lib/query";
import { useUsageSummary } from "@/lib/query/usage";
import { resolveAuthSections } from "@/components/settings/auth/authSectionOrder";
import { parseFiniteNumber } from "@/components/usage/format";
import type { UsageRangeSelection } from "@/types/usage";
import type { AppMode } from "@/types/proxy";
import { ROUTE_MODE_APP_IDS, appHas } from "@/config/appSpecs";

export interface AppNavStatus {
  mode: AppMode;
  /** 需要处理：在路由 / 聚合，但路由服务没在运行 */
  alert: boolean;
}

const TODAY: UsageRangeSelection = { preset: "today" };
const MANAGED_AUTH_PROVIDERS: ManagedAuthProvider[] = [
  "claude_official",
  "github_copilot",
  "codex_oauth",
  "xai_oauth",
];

export interface UseSidebarStatusOptions {
  /** 是否订阅今日本地 SQLite 用量统计（LuchiKey 外壳侧栏不展示今日用量，设为 false 以免每分钟空轮询） */
  includeUsage?: boolean;
}

/**
 * 侧栏需要的状态：每个应用的模式标签和提醒、今日花费与 Token、授权中心是否有账号要重新登录。
 */
export function useSidebarStatus(options?: UseSidebarStatusOptions) {
  const includeUsage = options?.includeUsage ?? true;
  const { data: settings } = useSettingsQuery();
  // 复用 App.tsx 的 proxyKeys.status 2s 单主轮询，侧栏只订阅缓存中的 running 状态，不再起第二份定时轮询
  const { data: proxyRunning } = useQuery({
    queryKey: proxyKeys.status,
    queryFn: () => proxyApi.getProxyStatus(),
    refetchInterval: false,
    placeholderData: (previousData) => previousData,
    select: (status) => status.running,
  });
  const visibleAuthTargets = useMemo(() => {
    const { visibleSections } = resolveAuthSections({
      visibleApps: settings?.visibleApps,
      appOrder: settings?.appOrder,
      authSectionOrder: settings?.authSectionOrder,
      hiddenAuthSections: settings?.hiddenAuthSections,
    });
    return new Set<string>(visibleSections.map((section) => section.target));
  }, [
    settings?.visibleApps,
    settings?.appOrder,
    settings?.authSectionOrder,
    settings?.hiddenAuthSections,
  ]);
  // 和应用页的模式行同一份数据（["providers", app, "mode"]），进出模式时一起刷新
  const modeQueries = useQueries({
    queries: ROUTE_MODE_APP_IDS.map((app) => ({
      queryKey: ["providers", app, "mode"],
      queryFn: () => proxyApi.getAppMode(app),
      staleTime: 30_000,
    })),
  });
  const { data: todaySummary } = useUsageSummary(TODAY, undefined, {
    enabled: includeUsage,
    refetchInterval: includeUsage ? 60_000 : false,
  });

  const authStatuses = useQueries({
    queries: MANAGED_AUTH_PROVIDERS.map((provider) => ({
      queryKey: ["managed-auth-status", provider],
      queryFn: () => authApi.authGetStatus(provider),
      staleTime: 60_000,
      enabled: visibleAuthTargets.has(provider),
    })),
  });

  const modes = ROUTE_MODE_APP_IDS.map(
    (_, index) => modeQueries[index]?.data?.mode,
  );
  const modeKey = modes.join(",");

  const appStatus = useMemo(() => {
    return (app: AppId): AppNavStatus => {
      if (!appHas(app, "routeMode")) {
        return { mode: "direct", alert: false };
      }
      const mode = modes[ROUTE_MODE_APP_IDS.indexOf(app)] ?? "direct";
      return {
        mode,
        alert: mode !== "direct" && proxyRunning === false,
      };
    };
    // modes 是每次渲染新建的数组，用 modeKey 判断变化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proxyRunning, modeKey]);

  const todayCost = parseFiniteNumber(todaySummary?.totalCost) ?? 0;
  // 和用量页「真实消耗 Tokens」同口径
  const todayTokens = todaySummary?.realTotalTokens ?? 0;
  const todayRequests = todaySummary?.totalRequests ?? 0;
  const todayHitRate = todaySummary?.cacheHitRate ?? 0;

  const authNeedsAttention = authStatuses.some(
    (query, index) =>
      visibleAuthTargets.has(MANAGED_AUTH_PROVIDERS[index]) &&
      Boolean(
        query.data?.accounts.some(
          (account) =>
            account.requires_reauth || account.reauth_required === true,
        ),
      ),
  );

  return {
    appStatus,
    todayCost,
    todayTokens,
    todayRequests,
    todayHitRate,
    authNeedsAttention,
  };
}
