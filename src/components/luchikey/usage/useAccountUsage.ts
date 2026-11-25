import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import {
  usageApi,
  type ErrorQuery,
  type UsageGranularity,
  type UsageQuery,
} from "@/lib/api/relayUsage";
import {
  relayQueryKeys,
  retryTransient,
  useRelaySignedIn,
} from "../account/queries";

/**
 * 用量页的查询。这一组接口在网关共用每分钟约 60 次的限流，所以：数据 1 分钟内算新鲜、
 * 切回窗口不自动重取（页面上有「刷新」）、换筛选时先留着旧数据（不闪白，但只在登录着、
 * 时间段有效时）、被限流不自动重试；都要登录着才查。
 */
const USAGE_STALE_MS = 60_000;
/** 公开设置很少变 */
const SETTINGS_STALE_MS = 10 * 60_000;

export function useUsageStats(query: UsageQuery | null) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.usageStats(query ?? {}),
    queryFn: () => usageApi.stats(query as UsageQuery),
    enabled: signedIn && query !== null,
    staleTime: USAGE_STALE_MS,
    refetchOnWindowFocus: false,
    // 退出登录、时间段不对时不留上一次的数（那是别的账号或别的时间段的）
    placeholderData: signedIn && query ? keepPreviousData : undefined,
    retry: retryTransient,
  });
}

export function useUsageSnapshot(
  query: UsageQuery | null,
  granularity: UsageGranularity,
) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.usageSnapshot(query ?? {}, granularity),
    queryFn: () => usageApi.snapshot(query as UsageQuery, granularity),
    enabled: signedIn && query !== null,
    staleTime: USAGE_STALE_MS,
    refetchOnWindowFocus: false,
    // 退出登录、时间段不对时不留上一次的数（那是别的账号或别的时间段的）
    placeholderData: signedIn && query ? keepPreviousData : undefined,
    retry: retryTransient,
  });
}

export function useUsageLogs(query: UsageQuery | null) {
  const signedIn = useRelaySignedIn();
  return useInfiniteQuery({
    queryKey: relayQueryKeys.usageLogs(query ?? {}),
    queryFn: ({ pageParam }) => usageApi.list(query as UsageQuery, pageParam),
    initialPageParam: 1,
    getNextPageParam: (last) =>
      last.page < last.pages ? last.page + 1 : undefined,
    enabled: signedIn && query !== null,
    staleTime: USAGE_STALE_MS,
    refetchOnWindowFocus: false,
    retry: retryTransient,
  });
}

export function useUsageErrors(query: ErrorQuery | null, enabled: boolean) {
  const signedIn = useRelaySignedIn();
  return useInfiniteQuery({
    queryKey: relayQueryKeys.usageErrors(query ?? {}),
    queryFn: ({ pageParam }) => usageApi.errors(query as ErrorQuery, pageParam),
    initialPageParam: 1,
    getNextPageParam: (last) =>
      last.page < last.pages ? last.page + 1 : undefined,
    enabled: enabled && signedIn && query !== null,
    staleTime: USAGE_STALE_MS,
    refetchOnWindowFocus: false,
    retry: retryTransient,
  });
}

export function useErrorDetail(id: number | null) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.usageErrorDetail(id ?? 0),
    queryFn: () => usageApi.errorDetail(id ?? 0),
    enabled: signedIn && id !== null,
    staleTime: USAGE_STALE_MS,
    retry: retryTransient,
  });
}

/** 管理员有没有开放「错误请求」（没取到时当没开放，不显示那一栏） */
export function useErrorRequestsVisible(): boolean {
  const signedIn = useRelaySignedIn();
  const settings = useQuery({
    queryKey: relayQueryKeys.publicSettings,
    queryFn: () => usageApi.publicSettings(),
    enabled: signedIn,
    staleTime: SETTINGS_STALE_MS,
    retry: retryTransient,
  });
  return settings.data?.errorRequestsVisible === true;
}

export function useKeyDailyUsage(id: number | null, timezone: string) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.keyDaily(id ?? 0),
    queryFn: () => usageApi.keyDaily(id ?? 0, timezone),
    enabled: signedIn && id !== null,
    staleTime: USAGE_STALE_MS,
    retry: retryTransient,
  });
}
