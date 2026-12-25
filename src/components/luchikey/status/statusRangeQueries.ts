import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { isRelayError } from "@/lib/api/relayAccount";
import {
  statusApi,
  v2FilterQuery,
  type V2Filters,
  type V2MonitorRange,
  type V2SnapshotData,
} from "@/lib/api/relayStatus";
import {
  relayQueryKeys,
  retryTransient,
  useRelaySignedIn,
} from "../account/queries";

/**
 * 服务状态页按时间范围取数（V2）。90 分钟、无筛选、默认展示维度的分组矩阵和首页共用
 * useChannelStatusOverview 的那一份，这里取其余组合、整体汇总、按模型、错误分布、用户排行和筛选项目录。
 * 查询键都在 ["luchikey-relay","channel-status"] 下（退出登录、切换账号时清掉，刷新按钮一次
 * 全部失效）。这组接口在网关共用每分钟 60 次的限流，所以长范围刷新得慢、各页签只在打开时取。
 */

export type V2GroupBy =
  | "platform"
  | "platform_group"
  | "platform_model"
  | "platform_group_model";

export const V2_GROUP_BYS: readonly V2GroupBy[] = [
  "platform",
  "platform_group",
  "platform_model",
  "platform_group_model",
];

export const DEFAULT_GROUP_BY: V2GroupBy = "platform_group";

export type V2TimelineMode = "windows" | "samples";

/**
 * 分组矩阵的参数：范围、筛选、展示维度，以及可选的 `recent_samples=1`（仅在「最近样本」模式下开启）。
 */
export function v2AnalysisMatrixParams(
  range: V2MonitorRange,
  groupBy: V2GroupBy,
  filters: V2Filters,
  options?: { recentSamples?: boolean },
): Record<string, string> {
  return {
    ...v2FilterQuery(range, filters),
    group_by: groupBy,
    ...(options?.recentSamples ? { recent_samples: "1" } : {}),
  };
}

/** 各范围多久自动刷新一次（越长的范围变得越慢；比网页的 5 分钟更勤的 90 分钟保留） */
const REFRESH_MS: Record<V2MonitorRange, number> = {
  "90m": 60_000,
  "24h": 5 * 60_000,
  "7d": 10 * 60_000,
  "30d": 10 * 60_000,
};
/** 后台回填历史数据时只让汇总快些刷，推进进度条 */
export const BOOTSTRAP_REFRESH_MS = 15_000;
const STALE_MS = 50_000;
const DIMENSIONS_STALE_MS = 5 * 60_000;

/** 汇总当前的刷新间隔（倒计时也用它） */
export function snapshotRefreshMs(
  range: V2MonitorRange,
  data: V2SnapshotData | undefined,
): number {
  return data?.coverage.bootstrap?.active
    ? BOOTSTRAP_REFRESH_MS
    : REFRESH_MS[range];
}

export function isTerminalV2Error(error: unknown): boolean {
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

function shouldRetry(failureCount: number, error: unknown): boolean {
  return !isTerminalV2Error(error) && retryTransient(failureCount, error);
}

/** 被限流时等够 Retry-After 再取；接口不可用时停止轮询 */
export function nextPollMs(error: unknown, baseMs: number): number | false {
  if (!error) return baseMs;
  if (isTerminalV2Error(error)) return false;
  if (
    isRelayError(error) &&
    (error.kind === "rateLimited" || error.status === 429)
  ) {
    return Math.max(baseMs, (error.retryAfter ?? 60) * 1000);
  }
  return baseMs;
}

function pollInterval(range: V2MonitorRange) {
  return (query: { state: { error: unknown } }) =>
    nextPollMs(query.state.error, REFRESH_MS[range]);
}

const COMMON = {
  staleTime: STALE_MS,
  refetchIntervalInBackground: false,
  placeholderData: keepPreviousData,
  retry: shouldRetry,
} as const;

/** 分组矩阵（90 分钟默认组合由首页那份提供，这里不重复取） */
export function useV2RangeMatrix(
  range: V2MonitorRange,
  params: Record<string, string>,
  enabled: boolean,
) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    ...COMMON,
    queryKey: relayQueryKeys.statusV2Matrix(params),
    queryFn: () => statusApi.v2Matrix(params),
    enabled: signedIn && enabled,
    refetchInterval: pollInterval(range),
  });
}

/** 整体汇总：指标、健康度、趋势、刷新间隔、覆盖与回填 */
export function useV2Snapshot(
  range: V2MonitorRange,
  filters: V2Filters,
  enabled: boolean,
) {
  const signedIn = useRelaySignedIn();
  const params = v2FilterQuery(range, filters);
  return useQuery({
    ...COMMON,
    queryKey: relayQueryKeys.statusV2Snapshot(params),
    queryFn: () => statusApi.v2Snapshot(range, filters),
    enabled: signedIn && enabled,
    refetchInterval: (query) =>
      nextPollMs(query.state.error, snapshotRefreshMs(range, query.state.data)),
  });
}

export function useV2Models(
  range: V2MonitorRange,
  filters: V2Filters,
  enabled: boolean,
) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    ...COMMON,
    queryKey: relayQueryKeys.statusV2Models(v2FilterQuery(range, filters)),
    queryFn: () => statusApi.v2Models(range, filters),
    enabled: signedIn && enabled,
    refetchInterval: pollInterval(range),
  });
}

export function useV2Errors(
  range: V2MonitorRange,
  filters: V2Filters,
  enabled: boolean,
) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    ...COMMON,
    queryKey: relayQueryKeys.statusV2Errors(v2FilterQuery(range, filters)),
    queryFn: () => statusApi.v2Errors(range, filters),
    enabled: signedIn && enabled,
    refetchInterval: pollInterval(range),
  });
}

/**
 * 用户排行：只在页签打开时取，节奏同按模型。网关另限每人 10 秒 30 次，被限流时
 * 等够 Retry-After 再取，并保留上次的数据（keepPreviousData）。
 */
export function useV2Users(
  range: V2MonitorRange,
  filters: V2Filters,
  enabled: boolean,
) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    ...COMMON,
    queryKey: relayQueryKeys.statusV2Users(v2FilterQuery(range, filters)),
    queryFn: () => statusApi.v2Users(range, filters),
    enabled: signedIn && enabled,
    refetchInterval: pollInterval(range),
  });
}

/** 筛选项目录：只按范围取，不定时轮询（刷新按钮会随 channelStatus 一起作废） */
export function useV2Dimensions(range: V2MonitorRange, enabled: boolean) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.statusV2Dimensions(range),
    queryFn: () => statusApi.v2Dimensions(range),
    enabled: signedIn && enabled,
    staleTime: DIMENSIONS_STALE_MS,
    placeholderData: keepPreviousData,
    retry: shouldRetry,
  });
}
