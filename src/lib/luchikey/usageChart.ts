import type { UsageShare, UsageSnapshot } from "@/lib/api/relayUsage";
import { formatCount } from "./format";
import { getCachedDateTimeFormat } from "./intlCache";
import { formatTick } from "./spendWeek";
import { cacheHitRate, formatCost, formatTokens } from "./usageFormat";
import { MAX_SPAN_DAYS, type DateSpan } from "./usageRange";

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

/**
 * 读屏和详情行里的写法：按天写完整的「11月28日」/「Nov 28」（「11/28」念出来像分数，
 * 不同地区的月日顺序也不一样）；按小时仍是 `13:00`；认不出的照原样。
 */
export function spokenBucketLabel(
  bucket: string,
  granularity: "hour" | "day",
  locale?: string,
): string {
  if (granularity === "hour") return bucketLabel(bucket, "hour");
  const time = utcDay(bucket);
  if (time === null) return bucketLabel(bucket, "day");
  try {
    return getCachedDateTimeFormat(
      locale,
      {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      },
      `${locale ?? ""}::spoken-day-utc`,
    ).format(time);
  } catch {
    // 认不出的语言代码：退回横轴的写法
    return bucketLabel(bucket, "day");
  }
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

const HOUR_MS = 60 * 60 * 1000;
/** 网关按小时的桶名（`YYYY-MM-DD HH:00`） */
const GATEWAY_HOUR = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):00$/;
/** 按小时只查一天；上限只防着怪数据 */
const MAX_HOUR_BUCKETS = 7 * 24;

/** 网关的小时桶名 → 按 UTC 记的毫秒数（只用来数隔了几个小时，不换时区）；认不出时 null */
function hourStamp(bucket: string): number | null {
  const match = GATEWAY_HOUR.exec(bucket);
  if (!match) return null;
  const [year, month, date, hour] = match.slice(1).map(Number);
  const time = Date.UTC(year, month - 1, date, hour);
  const parsed = new Date(time);
  return parsed.getUTCDate() === date && parsed.getUTCHours() === hour
    ? time
    : null;
}

/** 网关第一个到最后一个小时桶之间的每个小时，用网关的写法；有认不出的桶名时不补（空列表） */
function gatewayHours(gatewayBuckets: readonly string[]): string[] {
  const stamps = gatewayBuckets.map(hourStamp);
  if (stamps.length === 0 || stamps.some((stamp) => stamp === null)) return [];
  const known = stamps as number[];
  const first = Math.min(...known);
  const count = Math.min(
    Math.round((Math.max(...known) - first) / HOUR_MS) + 1,
    MAX_HOUR_BUCKETS,
  );
  return Array.from({ length: count }, (_, index) => {
    const iso = new Date(first + index * HOUR_MS).toISOString();
    return `${iso.slice(0, 10)} ${iso.slice(11, 13)}:00`;
  });
}

/**
 * 趋势图该有的桶，写法和网关的桶名一样。网关只回有用量的桶，补齐了图上才看得出哪些天 / 小时没用。
 * - 按天：时段里的每一天（`YYYY-MM-DD`，本机时区的日期，网关按天的桶也这么写）。
 * - 按小时（含 `24h` 等跨度 ≤ 2 天的时段）：网关第一个到最后一个桶之间的每个小时（`YYYY-MM-DD HH:00`）。
 *   网关按其时区口径生成小时桶字符串，前端直接按桶字面时间步进补齐并展示 `HH:00`，不做二次时区偏移，
 *   避免本机时区与网关口径不一致时出现错位或重复；也不补到「现在」，未查询的未来小时保持留白。
 * 日期认不出时空列表（照网关给的画）。
 */
export function trendBuckets(
  span: DateSpan,
  granularity: "hour" | "day",
  gatewayBuckets: readonly string[],
): string[] {
  if (granularity === "hour") return gatewayHours(gatewayBuckets);
  const start = utcDay(span.startDate);
  if (start === null) return [];
  const end = utcDay(span.endDate);
  if (end === null || end < start) return [];
  const count = Math.min(Math.round((end - start) / DAY_MS) + 1, MAX_SPAN_DAYS);
  return Array.from({ length: count }, (_, index) =>
    new Date(start + index * DAY_MS).toISOString().slice(0, 10),
  );
}

/**
 * 按 `buckets` 补上网关没给的桶（`empty(bucket)`）；网关多给的桶也留着。桶名按时间排序
 * （`YYYY-MM-DD[ HH:00]` 的字面顺序就是时间顺序）。
 */
export function fillBuckets<T extends { bucket: string }>(
  points: readonly T[],
  buckets: readonly string[],
  empty: (bucket: string) => T,
): T[] {
  const byBucket = new Map(points.map((point) => [point.bucket, point]));
  const all = [...new Set([...buckets, ...byBucket.keys()])].sort();
  return all.map((bucket) => byBucket.get(bucket) ?? empty(bucket));
}

export type BreakdownSortKey =
  | "name"
  | "requests"
  | "tokens"
  | "actual"
  | "standard";

export function sortShares(
  items: readonly UsageShare[],
  key: BreakdownSortKey,
  order: "asc" | "desc",
): UsageShare[] {
  const dir = order === "asc" ? 1 : -1;
  return [...items].sort((a, b) => {
    let cmp = 0;
    switch (key) {
      case "name":
        cmp = a.name.localeCompare(b.name);
        break;
      case "requests":
        cmp = a.requests - b.requests;
        break;
      case "tokens":
        cmp = a.totalTokens - b.totalTokens;
        break;
      case "actual":
        cmp = a.actualCost - b.actualCost;
        break;
      case "standard":
        cmp = a.standardCost - b.standardCost;
        break;
    }
    return cmp * dir;
  });
}

export interface TrendRow {
  key: string;
  label: string;
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  totalTokens: number;
  /** 0..1 的缓存命中率；分母为 0 时 null */
  cacheRate: number | null;
  actualCost: number;
  standardCost: number;
  requests: number;
}

type TrendPoint = UsageSnapshot["trend"][number];

export function trendRows(
  filled: readonly TrendPoint[],
  granularity: "hour" | "day",
): TrendRow[] {
  return filled.map((point) => ({
    key: point.bucket,
    label: bucketLabel(point.bucket, granularity),
    input: point.inputTokens,
    output: point.outputTokens,
    cacheWrite: point.cacheCreationTokens,
    cacheRead: point.cacheReadTokens,
    totalTokens:
      point.totalTokens > 0
        ? point.totalTokens
        : point.inputTokens +
          point.outputTokens +
          point.cacheCreationTokens +
          point.cacheReadTokens,
    cacheRate: cacheHitRate({
      inputTokens: point.inputTokens,
      cacheCreationTokens: point.cacheCreationTokens,
      cacheReadTokens: point.cacheReadTokens,
    }),
    actualCost: point.actualCost,
    standardCost: point.standardCost,
    requests: point.requests,
  }));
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
