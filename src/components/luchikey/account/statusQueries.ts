import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { isRelayError } from "@/lib/api/relayAccount";
import type {
  UnifiedChannelHealth,
  V1ListData,
  V2MatrixData,
  V3StatusData,
} from "@/lib/api/relayStatus";
import {
  lazyModule,
  relayQueryKeys,
  retryTransient,
  usePublicSettings,
  useRelaySignedIn,
} from "./queries";
import { useQueryClient } from "@tanstack/react-query";

const loadStatusApi = lazyModule(() => import("@/lib/api/relayStatus"));

export type ChannelMonitorMode = "v1" | "v2" | "v3";

export function normalizeMonitorMode(raw?: string): ChannelMonitorMode {
  const value = raw?.trim().toLowerCase();
  if (value === "v2") return "v2";
  if (value === "v3") return "v3";
  return "v1";
}

function isTerminalStatusError(error: unknown): boolean {
  return (
    isRelayError(error) &&
    (error.status === 403 ||
      error.status === 404 ||
      error.kind === "forbidden" ||
      error.kind === "notFound" ||
      error.kind === "notSignedIn" ||
      error.kind === "sessionExpired" ||
      error.kind === "accountDisabled" ||
      error.reason === "CHANNEL_MONITOR_DISABLED" ||
      error.reason === "CHANNEL_MONITOR_MODE_MISMATCH")
  );
}

function shouldRetryStatus(failureCount: number, error: unknown): boolean {
  if (isTerminalStatusError(error)) {
    return false;
  }
  return retryTransient(failureCount, error);
}

// 不带 recent_samples：应用不画网页卡片的「最近样本」小格，省掉网关的一次额外查询
const DEFAULT_V2_QUERY = {
  range: "90m",
  group_by: "platform_group",
};

export interface ChannelStatusOverview {
  mode: ChannelMonitorMode;
  overallHealth: UnifiedChannelHealth;
  degradedCount: number;
  downCount: number;
  totalCount: number;
  dataThrough: string | null;
  byGroupId: ReadonlyMap<number, UnifiedChannelHealth>;
  byGroupName: ReadonlyMap<string, UnifiedChannelHealth>;
  v2?: V2MatrixData;
  v3?: V3StatusData;
  v1?: V1ListData;
}

const HEALTH_SEVERITY: Record<UnifiedChannelHealth, number> = {
  unknown: 0,
  ok: 1,
  degraded: 2,
  down: 3,
};

function mergeHealth(
  existing: UnifiedChannelHealth | undefined,
  incoming: UnifiedChannelHealth,
): UnifiedChannelHealth {
  if (!existing) return incoming;
  return HEALTH_SEVERITY[incoming] >= HEALTH_SEVERITY[existing]
    ? incoming
    : existing;
}

function summarizeHealth(items: readonly UnifiedChannelHealth[]): {
  overallHealth: UnifiedChannelHealth;
  degradedCount: number;
  downCount: number;
  totalCount: number;
} {
  let okCount = 0;
  let degradedCount = 0;
  let downCount = 0;
  for (const h of items) {
    if (h === "ok") okCount += 1;
    else if (h === "degraded") degradedCount += 1;
    else if (h === "down") downCount += 1;
  }
  const overallHealth: UnifiedChannelHealth =
    downCount > 0
      ? "down"
      : degradedCount > 0
        ? "degraded"
        : okCount > 0
          ? "ok"
          : "unknown";
  return { overallHealth, degradedCount, downCount, totalCount: items.length };
}

export function buildOverviewFromV2(data: V2MatrixData): ChannelStatusOverview {
  const byGroupId = new Map<number, UnifiedChannelHealth>();
  const byGroupName = new Map<string, UnifiedChannelHealth>();
  const healths: UnifiedChannelHealth[] = [];
  for (const item of data.items) {
    const h = item.health.health;
    healths.push(h);
    if (item.groupId !== null && item.groupId !== undefined) {
      byGroupId.set(item.groupId, mergeHealth(byGroupId.get(item.groupId), h));
    }
    if (item.groupName) {
      const nameKey = item.groupName.trim().toLowerCase();
      byGroupName.set(nameKey, mergeHealth(byGroupName.get(nameKey), h));
    }
  }
  return {
    mode: "v2",
    ...summarizeHealth(healths),
    dataThrough: data.coverage.dataThrough || null,
    byGroupId,
    byGroupName,
    v2: data,
  };
}

export function buildOverviewFromV3(data: V3StatusData): ChannelStatusOverview {
  const byGroupId = new Map<number, UnifiedChannelHealth>();
  const byGroupName = new Map<string, UnifiedChannelHealth>();
  const healths: UnifiedChannelHealth[] = [];
  const seen = new Set<string>();
  const allComponents = [
    ...(data.featured ? [data.featured] : []),
    ...data.categories.flatMap((cat) => cat.components),
  ];
  for (const comp of allComponents) {
    const dedupKey =
      comp.id > 0
        ? `id:${comp.id}`
        : `name:${comp.groupId ?? ""}:${comp.name.trim().toLowerCase()}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    healths.push(comp.health);
    if (comp.groupId !== null && comp.groupId !== undefined) {
      byGroupId.set(
        comp.groupId,
        mergeHealth(byGroupId.get(comp.groupId), comp.health),
      );
    }
    if (comp.name) {
      const nameKey = comp.name.trim().toLowerCase();
      byGroupName.set(
        nameKey,
        mergeHealth(byGroupName.get(nameKey), comp.health),
      );
    }
  }
  return {
    mode: "v3",
    ...summarizeHealth(healths),
    // 网页无数据时写「暂无统计数据」，不拿生成时间冒充
    dataThrough: data.dataThrough || null,
    byGroupId,
    byGroupName,
    v3: data,
  };
}

export function buildOverviewFromV1(data: V1ListData): ChannelStatusOverview {
  const byGroupId = new Map<number, UnifiedChannelHealth>();
  const byGroupName = new Map<string, UnifiedChannelHealth>();
  const healths: UnifiedChannelHealth[] = [];
  let newest: string | null = null;
  let newestMs = Number.NEGATIVE_INFINITY;
  for (const item of data.items) {
    healths.push(item.health);
    if (item.groupName) {
      const nameKey = item.groupName.trim().toLowerCase();
      byGroupName.set(
        nameKey,
        mergeHealth(byGroupName.get(nameKey), item.health),
      );
    }
    for (const slot of item.timeline) {
      const ms = Date.parse(slot.checkedAt);
      if (Number.isFinite(ms)) {
        if (ms > newestMs) {
          newestMs = ms;
          newest = slot.checkedAt;
        }
      } else if (!newest || slot.checkedAt > newest) {
        newest = slot.checkedAt;
      }
    }
  }
  return {
    mode: "v1",
    ...summarizeHealth(healths),
    dataThrough: newest,
    byGroupId,
    byGroupName,
    v1: data,
  };
}

const DEFAULT_CHANNEL_STATUS_POLL_MS = 5 * 60_000;

export interface ChannelStatusOverviewOptions {
  /**
   * 定时轮询：TanStack Query 每个观察者各自跑 refetchInterval，仅在常驻单点
   * （TitleStatusDot 或独立状态页）开启 `poll: true`，其余入口共享缓存。
   */
  poll?: boolean;
  pollIntervalMs?: number;
}

export function useChannelStatusOverview(
  options?: number | ChannelStatusOverviewOptions,
) {
  const poll = typeof options === "number" ? true : (options?.poll ?? false);
  const pollIntervalMs =
    typeof options === "number"
      ? options
      : (options?.pollIntervalMs ?? DEFAULT_CHANNEL_STATUS_POLL_MS);
  const signedIn = useRelaySignedIn();
  const queryClient = useQueryClient();
  const settings = usePublicSettings();
  const enabled = signedIn && Boolean(settings.data?.channelMonitorEnabled);
  const mode = normalizeMonitorMode(settings.data?.channelMonitorMode);

  const query = useQuery<ChannelStatusOverview>({
    queryKey: [...relayQueryKeys.channelStatus, mode],
    enabled,
    staleTime: 50_000,
    refetchInterval: poll
      ? (current) => {
          const error = current.state.error;
          if (isTerminalStatusError(error)) return false;
          if (
            isRelayError(error) &&
            (error.status === 429 || error.kind === "rateLimited")
          ) {
            return Math.max(pollIntervalMs, (error.retryAfter ?? 60) * 1000);
          }
          return pollIntervalMs;
        }
      : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    placeholderData: keepPreviousData,
    retry: shouldRetryStatus,
    queryFn: async () => {
      const { statusApi } = await loadStatusApi();
      if (mode === "v2") {
        return buildOverviewFromV2(await statusApi.v2Matrix(DEFAULT_V2_QUERY));
      }
      if (mode === "v3") {
        return buildOverviewFromV3(await statusApi.v3Status());
      }
      return buildOverviewFromV1(await statusApi.v1List());
    },
  });

  // 模式漂移（后端切换到 v2/v3 时立即重取一次公开设置）
  useEffect(() => {
    if (
      isRelayError(query.error) &&
      query.error.reason === "CHANNEL_MONITOR_MODE_MISMATCH"
    ) {
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.publicSettings,
      });
    }
  }, [query.error, queryClient]);

  return {
    ...query,
    mode,
    monitorEnabled: Boolean(settings.data?.channelMonitorEnabled),
    pelicanEnabled: Boolean(settings.data?.pelicanShowcaseEnabled),
    isSettingsPending: settings.isLoading,
    isSettingsError: settings.isError,
    settingsError: settings.error,
  };
}

/** 网关接受的 end：正的安全整数秒（0、负数、NaN 会被网关 400） */
export function isValidV3End(end: number | null): end is number {
  return end !== null && Number.isSafeInteger(end) && end > 0;
}

/**
 * V3 历史时段（end 为 unix 秒）。最新时段用首页共用的总览，这里只取翻过的时段：
 * 看过的 5 分钟内走缓存，不轮询、不随焦点刷新（同网页只在最新时段自动刷新）。
 */
export function useV3StatusWindow(end: number | null) {
  const signedIn = useRelaySignedIn();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: relayQueryKeys.statusV3Window(end ?? 0),
    queryFn: async () =>
      (await loadStatusApi()).statusApi.v3Status(String(end)),
    enabled: signedIn && isValidV3End(end),
    staleTime: 5 * 60_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
    retry: shouldRetryStatus,
  });

  // 模式漂移：重取公开设置，页面随之切到新的模式
  useEffect(() => {
    if (
      isRelayError(query.error) &&
      query.error.reason === "CHANNEL_MONITOR_MODE_MISMATCH"
    ) {
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.publicSettings,
      });
    }
  }, [query.error, queryClient]);

  return query;
}

export function useV3Incidents(page: number, enabled: boolean) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.statusV3Incidents(page),
    queryFn: async () =>
      (await loadStatusApi()).statusApi.v3Incidents(page, 20),
    enabled: signedIn && enabled,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
    retry: shouldRetryStatus,
  });
}

export function useV1MonitorDetail(id: number | null) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.statusV1Detail(id ?? 0),
    queryFn: async () => (await loadStatusApi()).statusApi.v1Detail(id!),
    enabled: signedIn && id !== null && id > 0,
    staleTime: 60_000,
    retry: shouldRetryStatus,
  });
}
