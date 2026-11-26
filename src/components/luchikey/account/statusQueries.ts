import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { isRelayError } from "@/lib/api/relayAccount";
import {
  statusApi,
  type UnifiedChannelHealth,
  type V1ListData,
  type V2MatrixData,
  type V3StatusData,
} from "@/lib/api/relayStatus";
import {
  relayQueryKeys,
  retryTransient,
  usePublicSettings,
  useRelaySignedIn,
} from "./queries";
import { useQueryClient } from "@tanstack/react-query";

export type ChannelMonitorMode = "v1" | "v2" | "v3";

export function normalizeMonitorMode(raw?: string): ChannelMonitorMode {
  const value = raw?.trim().toLowerCase();
  if (value === "v2") return "v2";
  if (value === "v3") return "v3";
  return "v1";
}

function shouldRetryStatus(failureCount: number, error: unknown): boolean {
  if (
    isRelayError(error) &&
    (error.kind === "forbidden" ||
      error.kind === "notFound" ||
      error.reason === "CHANNEL_MONITOR_MODE_MISMATCH")
  ) {
    return false;
  }
  return retryTransient(failureCount, error);
}

const DEFAULT_V2_QUERY = {
  range: "90m",
  group_by: "platform_group",
  recent_samples: "1",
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

function summarizeHealth(items: readonly UnifiedChannelHealth[]): {
  overallHealth: UnifiedChannelHealth;
  degradedCount: number;
  downCount: number;
  totalCount: number;
} {
  let degradedCount = 0;
  let downCount = 0;
  for (const h of items) {
    if (h === "degraded") degradedCount += 1;
    else if (h === "down") downCount += 1;
  }
  const overallHealth: UnifiedChannelHealth =
    downCount > 0
      ? "down"
      : degradedCount > 0
        ? "degraded"
        : items.length > 0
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
      byGroupId.set(item.groupId, h);
    }
    if (item.groupName) {
      byGroupName.set(item.groupName.trim().toLowerCase(), h);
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
  for (const cat of data.categories) {
    for (const comp of cat.components) {
      healths.push(comp.health);
      if (comp.groupId !== null && comp.groupId !== undefined) {
        byGroupId.set(comp.groupId, comp.health);
      }
      if (comp.name) {
        byGroupName.set(comp.name.trim().toLowerCase(), comp.health);
      }
    }
  }
  return {
    mode: "v3",
    ...summarizeHealth(healths),
    dataThrough: data.dataThrough || data.generatedAt || null,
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
  for (const item of data.items) {
    healths.push(item.health);
    if (item.groupName) {
      byGroupName.set(item.groupName.trim().toLowerCase(), item.health);
    }
    for (const slot of item.timeline) {
      if (!newest || slot.checkedAt > newest) newest = slot.checkedAt;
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

export function useChannelStatusOverview(pollIntervalMs: number = 5 * 60_000) {
  const signedIn = useRelaySignedIn();
  const queryClient = useQueryClient();
  const settings = usePublicSettings();
  const enabled = signedIn && Boolean(settings.data?.channelMonitorEnabled);
  const mode = normalizeMonitorMode(settings.data?.channelMonitorMode);

  const query = useQuery<ChannelStatusOverview>({
    queryKey: [...relayQueryKeys.channelStatus, mode],
    enabled,
    staleTime: 50_000,
    refetchInterval: pollIntervalMs,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    placeholderData: keepPreviousData,
    retry: shouldRetryStatus,
    queryFn: async () => {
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
  };
}

export function useV3Incidents(page: number, enabled: boolean) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.statusV3Incidents(page),
    queryFn: () => statusApi.v3Incidents(page, 20),
    enabled: signedIn && enabled,
    staleTime: 60_000,
    retry: shouldRetryStatus,
  });
}

export function useV1MonitorDetail(id: number | null) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.statusV1Detail(id ?? 0),
    queryFn: () => statusApi.v1Detail(id!),
    enabled: signedIn && id !== null && id > 0,
    staleTime: 60_000,
    retry: shouldRetryStatus,
  });
}

export function usePelicanList(enabled: boolean) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.pelicanList,
    queryFn: () => statusApi.pelicanList(),
    enabled: signedIn && enabled,
    staleTime: 5 * 60_000,
    retry: shouldRetryStatus,
  });
}
