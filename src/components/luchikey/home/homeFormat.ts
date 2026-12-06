import { formatUsd } from "@/lib/luchikey/format";
import { formatCost } from "@/lib/luchikey/usageFormat";

/**
 * 首页花费格与平台卡：0 或 |x| ≥ 1 保留 2 位小数；0 < |x| < 1 保留 4 位小数。
 */
export function formatSpend(value: number, locale?: string): string {
  const amount = Number.isFinite(value) ? value : 0;
  const abs = Math.abs(amount);
  if (abs === 0 || abs >= 1) return formatUsd(amount, locale);
  return formatCost(amount, 4, locale);
}

/**
 * 首页「最近使用」单行扣费：默认 4 位小数；极小非零金额（0 < |x| < 0.0001）保留 6 位。
 */
export function formatRowCost(value: number, locale?: string): string {
  const amount = Number.isFinite(value) ? value : 0;
  const abs = Math.abs(amount);
  const digits = abs > 0 && abs < 0.0001 ? 6 : 4;
  return formatCost(amount, digits, locale);
}

/**
 * 标准价与实际价是否有可感知差异（与 UsageStatTiles 一致：standard > 0 且差额 ≥ 0.00005）。
 */
export function standardDiffers(actual: number, standard?: number): boolean {
  return (
    standard !== undefined &&
    standard > 0 &&
    Math.abs(standard - actual) >= 0.00005
  );
}
