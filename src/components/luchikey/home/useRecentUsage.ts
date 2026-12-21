import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { usageApi } from "@/lib/api/relayUsage";
import { localDay, localTimezone, spanFor } from "@/lib/luchikey/usageRange";
import {
  relayQueryKeys,
  retryTransient,
  useRelayDashboard,
  useRelaySignedIn,
  useRelayStatus,
} from "../account/queries";

const RECENT_STALE_MS = 60_000;
const DASHBOARD_SYNC_GAP_MS = 10_000;

function currentDayKey(now = new Date()): string {
  return `${localDay(now)}|${localTimezone()}`;
}

function msUntilNextMidnight(now = new Date()): number {
  const next = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    0,
    500,
  );
  return Math.max(1_000, next.getTime() - now.getTime());
}

/**
 * 监听跨午夜与窗口重新聚焦（focus / visibilitychange），在日期或时区变化时触发重算。
 */
export function useRollingDayKey(): string {
  const [dayKey, setDayKey] = useState(() => currentDayKey());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;

    const sync = () => {
      const next = currentDayKey();
      setDayKey((prev) => (prev === next ? prev : next));
    };

    const scheduleMidnight = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        sync();
        scheduleMidnight();
      }, msUntilNextMidnight());
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        sync();
      }
    };

    scheduleMidnight();
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  return dayKey;
}

/** 首页「最近使用」：近 7 天最新 5 条请求，与今日请求数联动刷新 */
export function useHomeRecentUsage() {
  const signedIn = useRelaySignedIn();
  const status = useRelayStatus().data;
  const ownerKey = signedIn ? String(status?.user?.id ?? "signed-in") : "guest";
  const dashboard = useRelayDashboard();
  const dayKey = useRollingDayKey();
  const query = useMemo(() => {
    void dayKey;
    return {
      ...spanFor("7d", new Date()),
      timezone: localTimezone(),
      apiKeyId: null,
      groupId: null,
      model: null,
      requestType: null,
      billingMode: null,
      billingType: null,
      nativeCompaction: false,
    };
  }, [dayKey]);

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
  const lastOwnerRef = useRef<string>(ownerKey);
  const lastRequestsRef = useRef<number | undefined>(todayRequests);
  const { dataUpdatedAt, refetch } = result;

  useEffect(() => {
    if (lastOwnerRef.current !== ownerKey) {
      lastOwnerRef.current = ownerKey;
      lastRequestsRef.current = todayRequests;
      return;
    }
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
  }, [ownerKey, todayRequests, dataUpdatedAt, refetch]);

  return result;
}
