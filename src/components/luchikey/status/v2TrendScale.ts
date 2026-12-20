import type { V2Bucket } from "@/lib/api/relayStatus";

/** 趋势图的三个指标 */
export type TrendMetric = "errorRate" | "ttft" | "cache";

/** 一个桶在所选指标下的值；没有样本（或没有首字样本）时 null，图上断线 */
export function trendValue(
  bucket: V2Bucket,
  metric: TrendMetric,
): number | null {
  const m = bucket.metrics;
  if (!m.hasSamples) return null;
  if (metric === "errorRate") {
    return Number.isFinite(m.errorRate) ? m.errorRate : null;
  }
  if (metric === "cache") {
    return Number.isFinite(m.cacheRate) ? m.cacheRate : null;
  }
  const p50 = m.ttft?.p50Ms ?? null;
  return p50 !== null && Number.isFinite(p50) && p50 > 0 ? p50 : null;
}

/** 所选指标下至少有一个有效数据点（非流式请求切到首字 P50 时所有桶都是 null） */
export function hasTrendPoints(
  trend: readonly V2Bucket[],
  metric: TrendMetric,
): boolean {
  return trend.some((bucket) => trendValue(bucket, metric) !== null);
}

function roundUp(value: number, step: number): number {
  return Math.ceil(value / step - 1e-9) * step;
}

/** 百分比轴：0 到 max(5%, 最大值×1.2)，按 1% / 5% / 10% 取整，最多 100% */
function percentTop(max: number): number {
  const raw = Math.max(0.05, max * 1.2);
  const step = raw <= 0.1 ? 0.01 : raw <= 0.5 ? 0.05 : 0.1;
  return Math.min(1, roundUp(raw, step));
}

/** 毫秒轴：0 到 最大值×1.2，按 100 ms / 1 s / 5 s 取整 */
function msTop(max: number): number {
  const raw = Math.max(100, max * 1.2);
  const step = raw <= 1000 ? 100 : raw <= 10_000 ? 1000 : 5000;
  return roundUp(raw, step);
}

/** 纵轴：顶端和三条刻度线（0、中间、顶端） */
export function trendScale(
  metric: TrendMetric,
  values: readonly number[],
): { top: number; ticks: number[] } {
  const max = values.length > 0 ? Math.max(...values) : 0;
  const top = metric === "ttft" ? msTop(max) : percentTop(max);
  return { top, ticks: [0, top / 2, top] };
}
