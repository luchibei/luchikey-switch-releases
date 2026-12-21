import type { RelaySubscription } from "@/lib/api/relaySubscriptions";

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS: Record<"daily" | "weekly" | "monthly", number> = {
  daily: 1,
  weekly: 7,
  monthly: 30,
};

export interface QuotaWindowProgress {
  kind: "daily" | "weekly" | "monthly";
  usedUsd: number;
  limitUsd: number | null;
  percent: number;
  resetsAtMs: number | null;
  remainingMs: number | null;
  /** 日卡一次性配额（有效期 <= 1 天）：跨 0 点不重置，随订阅到期结束 */
  isOneTime?: boolean;
  /** 日卡一次性配额到期时间戳（毫秒） */
  oneTimeEndsAtMs?: number | null;
}

/**
 * 判断订阅是否属于「日卡一次性配额」（与后端 `HasOneTimeDailyQuota()` 完全一致）：
 * 当 `startsAt` 与 `expiresAt` 均有效且总有效期不超过 24 小时（`expiresAt <= startsAt + 1 day`）时，
 * 日额度为整卡一次性配额，跨自然日 0 点绝不重置。
 */
export function isOneTimeDailyQuota(
  sub: Pick<RelaySubscription, "startsAt" | "expiresAt">,
): boolean {
  if (!sub.startsAt || !sub.expiresAt) return false;
  const startMs = Date.parse(sub.startsAt);
  const expMs = Date.parse(sub.expiresAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(expMs)) return false;
  return expMs <= startMs + DAY_MS;
}

/**
 * 结合当前时间推导订阅有效状态：服务端状态仍为 `active` 但 `expiresAt <= nowMs` 时按 `expired` 展示。
 */
export function effectiveSubscriptionStatus(
  sub: Pick<RelaySubscription, "status" | "expiresAt">,
  nowMs: number = Date.now(),
): string {
  if (sub.status === "active" && sub.expiresAt) {
    const expMs = Date.parse(sub.expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      return "expired";
    }
  }
  return sub.status;
}

function parseIsoOffsetMs(iso: string): number | null {
  const trimmed = iso.trim();
  if (/[zZ]$/.test(trimmed)) return 0;
  const match = trimmed.match(/([+-])(\d{2}):?(\d{2})$/);
  if (!match) return null;
  const sign = match[1] === "-" ? -1 : 1;
  const hours = Number(match[2]);
  const mins = Number(match[3]);
  if (!Number.isFinite(hours) || !Number.isFinite(mins)) return null;
  return sign * (hours * 60 + mins) * 60_000;
}

export function computeWindowResetMs(
  windowStartIso: string | null,
  kind: "daily" | "weekly" | "monthly",
): number | null {
  if (!windowStartIso) return null;
  const startMs = Date.parse(windowStartIso);
  if (!Number.isFinite(startMs)) return null;
  if (kind === "daily") {
    // 日窗口与服务端保持一致：按窗口起点所在时区的次日 00:00:00 重置
    const offsetMs = parseIsoOffsetMs(windowStartIso);
    if (offsetMs !== null) {
      const shifted = new Date(startMs + offsetMs);
      return (
        Date.UTC(
          shifted.getUTCFullYear(),
          shifted.getUTCMonth(),
          shifted.getUTCDate() + 1,
          0,
          0,
          0,
          0,
        ) - offsetMs
      );
    }
    const local = new Date(startMs);
    return new Date(
      local.getFullYear(),
      local.getMonth(),
      local.getDate() + 1,
      0,
      0,
      0,
      0,
    ).getTime();
  }
  return startMs + WINDOW_DAYS[kind] * DAY_MS;
}

export function subscriptionWindowProgress(
  sub: RelaySubscription,
  nowMs: number = Date.now(),
): QuotaWindowProgress[] {
  const g = sub.group;
  const defs: Array<{
    kind: "daily" | "weekly" | "monthly";
    used: number;
    limit: number | null;
    start: string | null;
  }> = [
    {
      kind: "daily",
      used: sub.dailyUsageUsd,
      limit: g?.dailyLimitUsd && g.dailyLimitUsd > 0 ? g.dailyLimitUsd : null,
      start: sub.dailyWindowStart,
    },
    {
      kind: "weekly",
      used: sub.weeklyUsageUsd,
      limit:
        g?.weeklyLimitUsd && g.weeklyLimitUsd > 0 ? g.weeklyLimitUsd : null,
      start: sub.weeklyWindowStart,
    },
    {
      kind: "monthly",
      used: sub.monthlyUsageUsd,
      limit:
        g?.monthlyLimitUsd && g.monthlyLimitUsd > 0 ? g.monthlyLimitUsd : null,
      start: sub.monthlyWindowStart,
    },
  ];

  const oneTimeDaily = isOneTimeDailyQuota(sub);
  const expiresAtMs = sub.expiresAt ? Date.parse(sub.expiresAt) : Number.NaN;
  const rows: QuotaWindowProgress[] = [];
  for (const d of defs) {
    if (d.limit === null && d.used <= 0) continue;
    if (d.kind === "daily" && oneTimeDaily) {
      const percent =
        d.limit !== null && d.limit > 0
          ? Math.min(100, Math.max(0, (d.used / d.limit) * 100))
          : 0;
      rows.push({
        kind: d.kind,
        usedUsd: d.used,
        limitUsd: d.limit,
        percent,
        resetsAtMs: null,
        remainingMs: null,
        isOneTime: true,
        oneTimeEndsAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : null,
      });
      continue;
    }
    const resetsAtMs = computeWindowResetMs(d.start, d.kind);
    const expiredWindow = resetsAtMs !== null && nowMs >= resetsAtMs;
    const effectiveUsed = expiredWindow ? 0 : d.used;
    const percent =
      d.limit !== null && d.limit > 0
        ? Math.min(100, Math.max(0, (effectiveUsed / d.limit) * 100))
        : 0;
    rows.push({
      kind: d.kind,
      usedUsd: effectiveUsed,
      limitUsd: d.limit,
      percent,
      resetsAtMs,
      remainingMs:
        resetsAtMs !== null && !expiredWindow
          ? Math.max(0, resetsAtMs - nowMs)
          : null,
    });
  }
  return rows;
}

export function daysUntilExpiry(
  expiresAtIso: string | null,
  nowMs: number = Date.now(),
): number | null {
  if (!expiresAtIso) return null;
  const exp = Date.parse(expiresAtIso);
  if (!Number.isFinite(exp)) return null;
  const diff = exp - nowMs;
  if (diff <= 0) return -1;
  if (diff <= DAY_MS) return 0;
  return Math.ceil(diff / DAY_MS);
}

export function canRenewSubscription(sub: RelaySubscription): boolean {
  return (
    sub.status === "active" ||
    sub.status === "expired" ||
    sub.status === "revoked"
  );
}

/** 从激活订阅里选最贴近代表性的一条作会员卡进度条（优先剩余额度比例最低的受限周期） */
export function primarySubscriptionMeter(
  subs: readonly RelaySubscription[],
  nowMs: number = Date.now(),
): {
  groupName: string;
  usedPercent: number;
  remainingPercent: number;
} | null {
  const active = subs.filter(
    (s) => effectiveSubscriptionStatus(s, nowMs) === "active",
  );
  if (active.length === 0) return null;
  let chosen: {
    groupName: string;
    usedPercent: number;
    remainingPercent: number;
  } | null = null;

  for (const sub of active) {
    const windows = subscriptionWindowProgress(sub, nowMs).filter(
      (w) => w.limitUsd !== null && w.limitUsd > 0,
    );
    if (windows.length === 0) continue;
    const tightest = [...windows].sort((a, b) => b.percent - a.percent)[0];
    const usedPercent = Math.round(tightest.percent);
    const remainingPercent = Math.max(0, 100 - usedPercent);
    if (!chosen || usedPercent > chosen.usedPercent) {
      chosen = {
        groupName: sub.group?.name || `#${sub.groupId}`,
        usedPercent,
        remainingPercent,
      };
    }
  }
  return chosen;
}

export function formatResetCountdown(
  remainingMs: number,
  t?: (key: string, opts?: Record<string, unknown>) => string,
): string {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return t ? t("luchikey.subscriptions.countdownMinutes", { mins: 1 }) : "1m";
  }
  const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    if (remHours === 0) {
      return t
        ? t("luchikey.subscriptions.countdownDays", { days })
        : `${days}d`;
    }
    return t
      ? t("luchikey.subscriptions.countdownDaysHours", {
          days,
          hours: remHours,
        })
      : `${days}d ${remHours}h`;
  }
  if (hours > 0) {
    if (mins === 0) {
      return t
        ? t("luchikey.subscriptions.countdownHours", { hours })
        : `${hours}h`;
    }
    return t
      ? t("luchikey.subscriptions.countdownHoursMinutes", { hours, mins })
      : `${hours}h ${mins}m`;
  }
  return t
    ? t("luchikey.subscriptions.countdownMinutes", { mins })
    : `${mins}m`;
}
