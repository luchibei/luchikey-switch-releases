import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { isRelayError } from "@/lib/api/relayAccount";
import { statusApi, type V2MonitorRange } from "@/lib/api/relayStatus";
import {
  relayQueryKeys,
  retryTransient,
  useRelaySignedIn,
} from "../account/queries";

/**
 * 服务状态页按时间范围取数（V2）。90 分钟的分组矩阵和首页共用 useChannelStatusOverview 的
 * 那一份，这里只取其余范围、整体汇总、按模型和错误分布。查询键都以 "luchikey-relay" 开头
 * （退出登录、切换账号时会清掉）；这组接口在网关有较紧的限流，所以长范围刷新得慢、
 * 按模型和错误分布只在打开对应页签时才取。
 */

/** 和 statusQueries 里 90 分钟的参数保持一致（只换 range） */
export function v2MatrixParams(range: V2MonitorRange): Record<string, string> {
  return { range, group_by: "platform_group", recent_samples: "1" };
}

/** 各范围多久自动刷新一次（越长的范围变得越慢） */
const REFRESH_MS: Record<V2MonitorRange, number> = {
  "90m": 60_000,
  "24h": 5 * 60_000,
  "7d": 10 * 60_000,
  "30d": 10 * 60_000,
};
const STALE_MS = 50_000;

function isTerminal(error: unknown): boolean {
  return (
    isRelayError(error) &&
    (error.status === 403 ||
      error.status === 404 ||
      error.kind === "forbidden" ||
      error.kind === "notFound" ||
      error.kind === "notSignedIn" ||
      error.kind === "sessionExpired" ||
      error.reason === "CHANNEL_MONITOR_DISABLED" ||
      error.reason === "CHANNEL_MONITOR_MODE_MISMATCH")
  );
}

function shouldRetry(failureCount: number, error: unknown): boolean {
  return !isTerminal(error) && retryTransient(failureCount, error);
}

/** 被限流或接口不可用时停止轮询 */
function pollInterval(range: V2MonitorRange) {
  return (query: { state: { error: unknown } }) =>
    query.state.error &&
    (isTerminal(query.state.error) ||
      (isRelayError(query.state.error) &&
        query.state.error.kind === "rateLimited"))
      ? false
      : REFRESH_MS[range];
}

/** 非 90 分钟范围的分组矩阵 */
export function useV2RangeMatrix(range: V2MonitorRange, enabled: boolean) {
  const signedIn = useRelaySignedIn();
  const params = v2MatrixParams(range);
  return useQuery({
    queryKey: relayQueryKeys.statusV2Matrix(params),
    queryFn: () => statusApi.v2Matrix(params),
    enabled: signedIn && enabled && range !== "90m",
    staleTime: STALE_MS,
    refetchInterval: pollInterval(range),
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    retry: shouldRetry,
  });
}

/** 整体汇总：成功率、首字耗时、缓存命中率 */
export function useV2Snapshot(range: V2MonitorRange, enabled: boolean) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.statusV2Snapshot({ range }),
    queryFn: () => statusApi.v2Snapshot(range),
    enabled: signedIn && enabled,
    staleTime: STALE_MS,
    refetchInterval: pollInterval(range),
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    retry: shouldRetry,
  });
}

export function useV2Models(range: V2MonitorRange, enabled: boolean) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: ["luchikey-relay", "channel-status", "v2-models", range],
    queryFn: () => statusApi.v2Models(range),
    enabled: signedIn && enabled,
    staleTime: STALE_MS,
    refetchInterval: pollInterval(range),
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    retry: shouldRetry,
  });
}

export function useV2Errors(range: V2MonitorRange, enabled: boolean) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: ["luchikey-relay", "channel-status", "v2-errors", range],
    queryFn: () => statusApi.v2Errors(range),
    enabled: signedIn && enabled,
    staleTime: STALE_MS,
    refetchInterval: pollInterval(range),
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    retry: shouldRetry,
  });
}
