import { useCallback, useEffect, useRef } from "react";
import { focusManager, useQueryClient } from "@tanstack/react-query";
import { annualReportKeys } from "@/components/usage/annual-report/useAnnualReport";
import { usageApi } from "@/lib/api/usage";
import { reportFrontendError } from "@/lib/frontendLogger";
import { usageKeys } from "@/lib/query/usage";
import type { SessionSyncResult } from "@/types/usage";

interface UsageAutoRefreshOptions {
  refreshIntervalMs: number;
  sessionAutoSyncEnabled: boolean;
  paused?: boolean;
  /** 时间范围随「现在」移动（今天、最近 24 小时等） */
  rollingRange?: boolean;
}

/** 随时间移动的范围多久重算一次：跨过午夜、滚动窗口移出旧记录都靠它 */
const ROLLING_RANGE_REFRESH_MS = 60_000;
const MAX_BACKOFF_MULTIPLIER = 8;

/**
 * 用量页打开期间按所选间隔扫描会话日志：打开即扫一次，之后每隔一段扫一次，
 * 窗口隐藏时停、重新显示时立刻补扫。后台只有 10 分钟一次的兜底扫描。
 * 导入新用量后后端会发 `usage-log-recorded`，统计由 useUsageEventBridge 刷新；
 * 这里每轮只刷新「上次同步」时间，没有新数据时不重读整页。
 * 范围随时间移动时另有每分钟一次的重查，否则没有新用量时跨过午夜「今天」还停在昨天。
 */
export function useUsageAutoRefresh({
  refreshIntervalMs,
  sessionAutoSyncEnabled,
  paused = false,
  rollingRange = false,
}: UsageAutoRefreshOptions) {
  const queryClient = useQueryClient();
  const pendingSync = useRef<Promise<SessionSyncResult> | null>(null);

  // 手动同步复用尚未完成的静默扫描；慢扫描不会在后端互斥锁前排队累积。
  const syncSessionUsage = useCallback(() => {
    if (!pendingSync.current) {
      pendingSync.current = usageApi
        .syncSessionUsage()
        .then((result) => {
          // 命令统计在同步返回前才写完。只标记过期：静默扫描反复跑，
          // 开着的报告不该每轮重查整年，下次打开再取
          void queryClient.invalidateQueries({
            queryKey: annualReportKeys.all,
            refetchType: "none",
          });
          return result;
        })
        .finally(() => {
          pendingSync.current = null;
        });
    }
    return pendingSync.current;
  }, [queryClient]);

  useEffect(() => {
    if (!sessionAutoSyncEnabled || refreshIntervalMs <= 0 || paused) return;
    let disposed = false;
    let timer: number | undefined;
    let consecutiveFailures = 0;

    const scheduleNext = () => {
      if (disposed) return;
      window.clearTimeout(timer);
      const multiplier = Math.min(
        MAX_BACKOFF_MULTIPLIER,
        2 ** consecutiveFailures,
      );
      timer = window.setTimeout(
        () => void scan(),
        refreshIntervalMs * multiplier,
      );
    };

    const scan = async () => {
      if (disposed) return;
      if (!focusManager.isFocused() || pendingSync.current) {
        scheduleNext();
        return;
      }
      let failed = false;
      try {
        const result = await syncSessionUsage();
        if (result.errors.length > 0) {
          failed = true;
          reportFrontendError(
            "[UsageDashboard] Session auto-sync errors",
            result.errors,
          );
        }
      } catch (error) {
        failed = true;
        // 静默扫描失败不弹提示，下一轮指数退避重试
        reportFrontendError("[UsageDashboard] Session auto-sync failed", error);
      }
      consecutiveFailures = failed ? consecutiveFailures + 1 : 0;
      if (!disposed) {
        await queryClient.invalidateQueries({
          queryKey: [...usageKeys.all, "session-last-sync"],
        });
        scheduleNext();
      }
    };

    void scan();
    const unsubscribe = focusManager.subscribe((focused) => {
      if (focused) void scan();
    });
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [
    paused,
    queryClient,
    refreshIntervalMs,
    sessionAutoSyncEnabled,
    syncSessionUsage,
  ]);

  useEffect(() => {
    if (!rollingRange || paused) return;
    const timer = window.setInterval(() => {
      if (focusManager.isFocused()) {
        void queryClient.invalidateQueries({ queryKey: usageKeys.all });
      }
    }, ROLLING_RANGE_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [paused, queryClient, rollingRange]);

  return { syncSessionUsage };
}
