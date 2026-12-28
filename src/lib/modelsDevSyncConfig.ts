import { queryOptions } from "@tanstack/react-query";
import { usageApi } from "@/lib/api/usage";

export const MODELS_DEV_SYNC_CONFIG_QUERY_KEY = [
  "models-dev-sync-config",
] as const;

export const pricingSyncConfigQueryOptions = queryOptions({
  queryKey: MODELS_DEV_SYNC_CONFIG_QUERY_KEY,
  queryFn: usageApi.getModelsDevSyncConfig,
  staleTime: Number.POSITIVE_INFINITY,
  // 供应商表单只读缓存、不订阅。按默认 5 分钟回收的话，下载目录期间配置可能
  // 正好被清掉，拿到的参数会被当成「已切换数据源」丢弃。
  gcTime: Number.POSITIVE_INFINITY,
});
