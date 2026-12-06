import type { PlatformQuota } from "@/lib/api/relayPlatformQuotas";

export const QUOTA_WINDOWS = ["daily", "weekly", "monthly"] as const;
export type QuotaWindow = (typeof QUOTA_WINDOWS)[number];

export interface QuotaWindowView {
  window: QuotaWindow;
  state: "active" | "disabled";
  percent: number;
  tone: "normal" | "warn" | "exhausted";
  used: number;
  limit: number;
  resetInMs: number | null;
}

const WINDOW_FIELDS: Record<
  QuotaWindow,
  {
    usage: keyof PlatformQuota;
    limit: keyof PlatformQuota;
    resetsAt: keyof PlatformQuota;
  }
> = {
  daily: {
    usage: "dailyUsageUsd",
    limit: "dailyLimitUsd",
    resetsAt: "dailyWindowResetsAt",
  },
  weekly: {
    usage: "weeklyUsageUsd",
    limit: "weeklyLimitUsd",
    resetsAt: "weeklyWindowResetsAt",
  },
  monthly: {
    usage: "monthlyUsageUsd",
    limit: "monthlyLimitUsd",
    resetsAt: "monthlyWindowResetsAt",
  },
};

/** 任一档限额不为 null 即视为已配置（含 limit <= 0 表示禁用） */
export function hasConfiguredQuota(quota: PlatformQuota): boolean {
  return (
    quota.dailyLimitUsd !== null ||
    quota.weeklyLimitUsd !== null ||
    quota.monthlyLimitUsd !== null
  );
}

/** 计算某个平台各已配置窗口的展示状态；limit 为 null 的窗口跳过 */
export function quotaWindows(
  quota: PlatformQuota,
  nowMs: number,
): QuotaWindowView[] {
  const views: QuotaWindowView[] = [];
  for (const window of QUOTA_WINDOWS) {
    const fields = WINDOW_FIELDS[window];
    const limit = quota[fields.limit] as number | null;
    if (limit === null) continue;
    if (limit <= 0) {
      views.push({
        window,
        state: "disabled",
        percent: 100,
        tone: "exhausted",
        used: 0,
        limit: 0,
        resetInMs: null,
      });
      continue;
    }
    const rawUsed = quota[fields.usage] as number;
    const resetsAt = quota[fields.resetsAt] as string | undefined;
    const resetMs = resetsAt ? Date.parse(resetsAt) : Number.NaN;
    const expiredWindow = Number.isFinite(resetMs) && nowMs >= resetMs;
    const used = expiredWindow ? 0 : rawUsed;
    const percent = Math.max(0, Math.min(100, (used / limit) * 100));
    const tone =
      percent >= 100 ? "exhausted" : percent >= 80 ? "warn" : "normal";
    const resetInMs =
      Number.isFinite(resetMs) && !expiredWindow
        ? Math.max(0, resetMs - nowMs)
        : null;
    views.push({
      window,
      state: "active",
      percent,
      tone,
      used,
      limit,
      resetInMs,
    });
  }
  return views;
}

/** 是否有需要倒计时的启用的限额窗口 */
export function hasResetCountdown(quotas: readonly PlatformQuota[]): boolean {
  return quotas.some(
    (item) =>
      (item.dailyLimitUsd !== null &&
        item.dailyLimitUsd > 0 &&
        Boolean(item.dailyWindowResetsAt)) ||
      (item.weeklyLimitUsd !== null &&
        item.weeklyLimitUsd > 0 &&
        Boolean(item.weeklyWindowResetsAt)) ||
      (item.monthlyLimitUsd !== null &&
        item.monthlyLimitUsd > 0 &&
        Boolean(item.monthlyWindowResetsAt)),
  );
}
