import { useEffect, useMemo, useRef } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { usageApi } from "@/lib/api/relayUsage";
import { localTimezone, spanFor } from "@/lib/luchikey/usageRange";
import {
  relayQueryKeys,
  retryTransient,
  useRelayDashboard,
  useRelaySignedIn,
} from "../account/queries";

const RECENT_STALE_MS = 60_000;
const DASHBOARD_SYNC_GAP_MS = 10_000;

/** 首页「最近使用」：近 7 天最新 5 条请求，与今日请求数联动刷新 */
export function useHomeRecentUsage() {
  const signedIn = useRelaySignedIn();
  const dashboard = useRelayDashboard();
  const query = useMemo(
    () => ({
      ...spanFor("7d", new Date()),
      timezone: localTimezone(),
      apiKeyId: null,
      groupId: null,
      model: null,
      requestType: null,
      billingMode: null,
      billingType: null,
      nativeCompaction: false,
    }),
    [],
  );

  const result = useQuery({
    queryKey: relayQueryKeys.homeRecentUsage(query),
    queryFn: () =>
      usageApi.list(query, 1, 5, { by: "created_at", order: "desc" }),
    enabled: signedIn,
    staleTime: RECENT_STALE_MS,
    refetchOnWindowFocus: true,
    retry: retryTransient,
    placeholderData: keepPreviousData,
  });

  const todayRequests = dashboard.data?.todayRequests;
  const lastRequestsRef = useRef<number | undefined>(todayRequests);
  const { dataUpdatedAt, refetch } = result;

  useEffect(() => {
    const prev = lastRequestsRef.current;
    lastRequestsRef.current = todayRequests;
    if (
      prev !== undefined &&
      todayRequests !== undefined &&
      todayRequests > prev &&
      Date.now() - dataUpdatedAt > DASHBOARD_SYNC_GAP_MS
    ) {
      void refetch();
    }
  }, [todayRequests, dataUpdatedAt, refetch]);

  return result;
}
