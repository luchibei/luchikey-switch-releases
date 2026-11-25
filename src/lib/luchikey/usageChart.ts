import { formatCount } from "./format";
import { formatTick } from "./spendWeek";
import { formatCost, formatTokens } from "./usageFormat";

/** 图和分布看哪一项 */
export const USAGE_METRICS = ["cost", "tokens", "requests"] as const;
export type UsageMetric = (typeof USAGE_METRICS)[number];

interface MetricFields {
  actualCost: number;
  totalTokens: number;
  requests: number;
}

export function metricValue(item: MetricFields, metric: UsageMetric): number {
  const value =
    metric === "cost"
      ? item.actualCost
      : metric === "tokens"
        ? item.totalTokens
        : item.requests;
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** 刻度、悬停提示里的数：花费不到 1 美元时多写两位小数 */
export function formatMetric(
  value: number,
  metric: UsageMetric,
  locale?: string,
): string {
  if (metric === "cost") return formatCost(value, value < 1 ? 4 : 2, locale);
  if (metric === "tokens") return formatTokens(value, locale);
  return formatCount(value, locale);
}

const DAY_BUCKET = /^(\d{4})-(\d{2})-(\d{2})$/;
const HOUR_BUCKET = /^\d{4}-\d{2}-\d{2}[ T](\d{2}):(\d{2})/;

/** 横轴上的字：按小时写 `13:00`，按天写 `11/24`；认不出的照原样 */
export function bucketLabel(bucket: string, granularity: "hour" | "day") {
  if (granularity === "hour") {
    const hour = HOUR_BUCKET.exec(bucket);
    if (hour) return `${hour[1]}:${hour[2]}`;
  }
  const day = DAY_BUCKET.exec(bucket.slice(0, 10));
  if (day) return `${Number(day[2])}/${Number(day[3])}`;
  return bucket;
}

export interface ShareRow {
  name: string;
  value: number;
  /** 占全部的比例（0–1） */
  share: number;
}

/** 分布：按这一项从大到小，前 `limit` 个单列，其余合成「其余 N 项」 */
export function topShares<T extends MetricFields & { name: string }>(
  items: readonly T[],
  metric: UsageMetric,
  limit: number,
): {
  rows: ShareRow[];
  others: { count: number; value: number; share: number } | null;
} {
  const valued = items
    .map((item) => ({ name: item.name, value: metricValue(item, metric) }))
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value);
  const total = valued.reduce((sum, item) => sum + item.value, 0);
  const share = (value: number) => (total > 0 ? value / total : 0);
  const rows = valued
    .slice(0, limit)
    .map((item) => ({ ...item, share: share(item.value) }));
  const rest = valued.slice(limit);
  const restValue = rest.reduce((sum, item) => sum + item.value, 0);
  return {
    rows,
    others:
      rest.length > 0
        ? { count: rest.length, value: restValue, share: share(restValue) }
        : null,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `YYYY-MM-DD` → 那天 0 点的 UTC 毫秒数；认不出时 null */
function utcDay(day: string): number | null {
  const match = DATE_ONLY.exec(day.slice(0, 10));
  if (!match) return null;
  const [year, month, date] = match.slice(1).map(Number);
  const time = Date.UTC(year, month - 1, date);
  const parsed = new Date(time);
  return parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === date
    ? time
    : null;
}

/**
 * 从 `startDate` 起连续 `count` 天，每天一项：网关没给的日子（没有用量）补 `empty(date)`。
 * 起始日期认不出时照原样返回。
 */
export function fillDays<T extends { date: string }>(
  days: readonly T[],
  startDate: string,
  count: number,
  empty: (date: string) => T,
): T[] {
  const start = utcDay(startDate);
  if (start === null || count <= 0) return [...days];
  const byDate = new Map(days.map((day) => [day.date.slice(0, 10), day]));
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(start + index * DAY_MS).toISOString().slice(0, 10);
    return byDate.get(date) ?? empty(date);
  });
}

/** 纵轴刻度：要短（$5、$0.25、2.5M、40），不像悬停提示那样补齐小数 */
export function formatAxis(
  value: number,
  metric: UsageMetric,
  locale?: string,
): string {
  if (metric === "cost") return formatTick(value, locale);
  if (metric === "tokens") return formatTokens(value, locale);
  return formatCount(value, locale);
}
