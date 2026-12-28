import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import type { AppId } from "@/lib/api";
import * as authApi from "@/lib/api/auth";
import type { ManagedAuthProvider } from "@/lib/api/auth";
import { proxyKeys, useAppModes } from "@/lib/query/proxy";
import { proxyApi } from "@/lib/api/proxy";
import { useSettingsQuery } from "@/lib/query";
import { useUsageSummary } from "@/lib/query/usage";
import { resolveAuthSections } from "@/components/settings/auth/authSectionOrder";
import { parseFiniteNumber } from "@/components/usage/format";
import type { UsageRangeSelection } from "@/types/usage";
import type { AppMode } from "@/types/proxy";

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
  /** 用量统计功能开着才查今日用量；关着时各项都是 0 */
  usage?: boolean;
}

/**
 * 侧栏需要的状态：每个应用的模式标签和提醒、今日花费与 Token、授权中心是否有账号要重新登录。
 */
export function useSidebarStatus(options?: UseSidebarStatusOptions) {
  const includeUsage =
    (options?.includeUsage ?? true) && (options?.usage ?? true);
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
      managedApps: settings?.managedApps,
      appOrder: settings?.appOrder,
      authSectionOrder: settings?.authSectionOrder,
      hiddenAuthSections: settings?.hiddenAuthSections,
    });
    return new Set<string>(visibleSections.map((section) => section.target));
  }, [
    settings?.visibleApps,
    settings?.managedApps,
    settings?.appOrder,
    settings?.authSectionOrder,
    settings?.hiddenAuthSections,
  ]);
  // 和应用页的模式行同一份数据（["providers", app, "mode"]），进出模式时一起刷新
  const modes = useAppModes();
  const { data: cachedTodaySummary } = useUsageSummary(TODAY, undefined, {
    enabled: includeUsage,
    refetchInterval: includeUsage ? 60_000 : false,
  });
  // 查询停了缓存还在：功能关着时不拿旧数显示
  const todaySummary = includeUsage ? cachedTodaySummary : undefined;

  const authStatuses = useQueries({
    queries: MANAGED_AUTH_PROVIDERS.map((provider) => ({
      queryKey: ["managed-auth-status", provider],
      queryFn: () => authApi.authGetStatus(provider),
      staleTime: 60_000,
      enabled: visibleAuthTargets.has(provider),
    })),
  });

  const appStatus = useMemo(() => {
    return (app: AppId): AppNavStatus => {
      const mode = modes[app] ?? "direct";
      return {
        mode,
        alert: mode !== "direct" && proxyRunning === false,
      };
    };
  }, [proxyRunning, modes]);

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
