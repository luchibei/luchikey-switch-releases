import { useQuery, type QueryClient } from "@tanstack/react-query";
import { usageApi, type UsageDisplaySettings } from "@/lib/api/relayUsage";
import { retryTransient } from "../account/queries";

/** 查询键以 "luchikey-relay" 开头：退出登录、切换账号时一起清掉 */
export const USAGE_DISPLAY_SETTINGS_KEY = [
  "luchikey-relay",
  "usage",
  "display-settings",
] as const;

const DISPLAY_SETTINGS_STALE_MS = 5 * 60_000;

/**
 * 用量明细的显示开关（缓存命中率、上游回应模型）。读的是公开设置，不需要登录；取不到时
 * 按「都不显示」处理（和网页控制台没拿到设置时一样）。
 */
export function useUsageDisplaySettings() {
  const query = useQuery({
    queryKey: USAGE_DISPLAY_SETTINGS_KEY,
    queryFn: () => usageApi.displaySettings(),
    staleTime: DISPLAY_SETTINGS_STALE_MS,
    refetchOnWindowFocus: false,
    retry: retryTransient,
  });
  return {
    showCacheRate: query.data?.showCacheRate ?? false,
    showUpstreamResponseModel: query.data?.showUpstreamResponseModel ?? false,
    showLongContextBadge: query.data?.showLongContextBadge ?? true,
    /** 设置还在读：导出时等一下再拼表头 */
    isPending: query.isPending,
    refetch: query.refetch,
  };
}

const HIDDEN: UsageDisplaySettings = {
  showCacheRate: false,
  showUpstreamResponseModel: false,
  showLongContextBadge: true,
};

/** 导出前取一次（有缓存直接用）；取不到时按都不显示，不挡导出 */
export async function loadUsageDisplaySettings(
  queryClient: QueryClient,
): Promise<UsageDisplaySettings> {
  try {
    return await queryClient.fetchQuery({
      queryKey: USAGE_DISPLAY_SETTINGS_KEY,
      queryFn: () => usageApi.displaySettings(),
      staleTime: DISPLAY_SETTINGS_STALE_MS,
    });
  } catch {
    return HIDDEN;
  }
}
