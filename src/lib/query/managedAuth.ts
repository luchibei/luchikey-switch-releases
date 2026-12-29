import { queryOptions } from "@tanstack/react-query";
import { authApi } from "@/lib/api";
import type { ManagedAuthProvider, ManagedAuthStatus } from "@/lib/api/auth";

export const XAI_AUTH_STATUS_POLL_INTERVAL_MS = 15_000;

export const managedAuthStatusQueryKey = (authProvider: ManagedAuthProvider) =>
  ["managed-auth-status", authProvider] as const;

export function managedAuthStatusQuery(authProvider: ManagedAuthProvider) {
  return queryOptions<ManagedAuthStatus>({
    queryKey: managedAuthStatusQueryKey(authProvider),
    queryFn: () => authApi.authGetStatus(authProvider),
    staleTime: 30_000,
  });
}

export interface XaiAuthStatusQueryOptions {
  /**
   * 默认不轮询，避免 K 张绑号卡并发挂 K 个错峰 15s 定时器；
   * 仅在列表/区域级（如 `ProviderList`）单点开启 `poll: true`。
   */
  poll?: boolean;
}

export function xaiAuthStatusQueryOptions({
  poll = false,
}: XaiAuthStatusQueryOptions = {}) {
  return queryOptions<ManagedAuthStatus>({
    ...managedAuthStatusQuery("xai_oauth"),
    refetchInterval: poll ? XAI_AUTH_STATUS_POLL_INTERVAL_MS : false,
  });
}

// The proxy can expire an account or change the default without an Auth Center mutation.
// Card subscribers default to `refetchInterval: false`; 15s polling is hoisted to the list level.
export const xaiAuthStatusQuery = xaiAuthStatusQueryOptions();
