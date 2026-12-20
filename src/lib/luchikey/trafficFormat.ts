import type { TrafficPeriod, TrafficReport } from "@/lib/api/relayTraffic";

const BYTE_UNITS = ["KiB", "MiB", "GiB", "TiB", "PiB"] as const;

/** 字节格式化：<1024 写 `N B`，否则 KiB/MiB/GiB/TiB/PiB 两位小数 */
export function formatBytes(bytes: number): string {
  const n = Number.isFinite(bytes) && bytes >= 0 ? bytes : 0;
  if (n < 1024) return `${Math.round(n)} B`;
  let value = n / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(2)} ${BYTE_UNITS[unitIndex]}`;
}

const MAX_INTL_CACHE = 64;
const siteDateFormatCache = new Map<string, Intl.DateTimeFormat>();

function getSiteDateFormat(tz: string): Intl.DateTimeFormat {
  const cached = siteDateFormatCache.get(tz);
  if (cached) return cached;
  const created = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  if (siteDateFormatCache.size >= MAX_INTL_CACHE) {
    const oldest = siteDateFormatCache.keys().next().value;
    if (oldest !== undefined) siteDateFormatCache.delete(oldest);
  }
  siteDateFormatCache.set(tz, created);
  return created;
}

/** 按站点时区把 ISO 时间转成 `YYYY-MM-DD` */
export function siteDate(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  try {
    return getSiteDateFormat(timeZone || "UTC").format(date);
  } catch {
    return getSiteDateFormat("UTC").format(date);
  }
}

function daysInUtcMonth(year: number, monthIndex0: number): number {
  return new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
}

/** 按周期在站点日历日期上前后翻一周期，返回 `YYYY-MM-DD` */
export function shiftPeriodDate(
  startIso: string,
  timeZone: string,
  period: TrafficPeriod,
  dir: -1 | 1,
): string {
  const dayStr = siteDate(startIso, timeZone);
  const [y, m, d] = dayStr.split("-").map(Number);
  if (!y || !m || !d) return dayStr;

  if (period === "day") {
    return new Date(Date.UTC(y, m - 1, d + dir)).toISOString().slice(0, 10);
  }
  if (period === "week") {
    return new Date(Date.UTC(y, m - 1, d + dir * 7)).toISOString().slice(0, 10);
  }
  if (period === "month") {
    const target = new Date(Date.UTC(y, m - 1 + dir, 1));
    const ty = target.getUTCFullYear();
    const tm = target.getUTCMonth();
    const clampedDay = Math.min(d, daysInUtcMonth(ty, tm));
    return new Date(Date.UTC(ty, tm, clampedDay)).toISOString().slice(0, 10);
  }
  // year
  const ty = y + dir;
  const clampedDay = Math.min(d, daysInUtcMonth(ty, m - 1));
  return new Date(Date.UTC(ty, m - 1, clampedDay)).toISOString().slice(0, 10);
}

/** 报表区间文本：`{start} — {end - 1ms}`（按站点时区） */
export function rangeLabel(
  report: Pick<TrafficReport, "start" | "end" | "timezone">,
): string {
  const startDay = siteDate(report.start, report.timezone);
  const endMs = new Date(report.end).getTime();
  const endDay = Number.isNaN(endMs)
    ? siteDate(report.end, report.timezone)
    : siteDate(new Date(endMs - 1).toISOString(), report.timezone);
  return `${startDay} — ${endDay}`;
}
