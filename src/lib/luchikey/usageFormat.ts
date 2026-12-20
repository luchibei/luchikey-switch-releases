import type { UsageLog } from "@/lib/api/relayUsage";

/**
 * 用量页的数字格式和花费规则（照网页控制台）：tokens 大数写成 K / M / B，
 * 单次请求的花费很小，显示到 4–6 位小数；退款后的实际花费按网关给的净额算。
 */

const MAX_INTL_CACHE = 64;
const numberFormatCache = new Map<string, Intl.NumberFormat>();

function getCachedNumberFormat(
  key: string,
  create: () => Intl.NumberFormat,
): Intl.NumberFormat {
  const cached = numberFormatCache.get(key);
  if (cached) return cached;
  const created = create();
  if (numberFormatCache.size >= MAX_INTL_CACHE) {
    const oldest = numberFormatCache.keys().next().value;
    if (oldest !== undefined) numberFormatCache.delete(oldest);
  }
  numberFormatCache.set(key, created);
  return created;
}

const COMPACT_UNITS = [
  { value: 1e9, suffix: "B" },
  { value: 1e6, suffix: "M" },
  { value: 1e3, suffix: "K" },
] as const;

/** tokens：1000 以下照写（带千分位），再大写成 1.23K / 4.56M / 7.89B */
export function formatTokens(value: number, locale?: string): string {
  const amount = Number.isFinite(value) ? value : 0;
  const unit = COMPACT_UNITS.find((item) => Math.abs(amount) >= item.value);
  if (!unit) {
    return getCachedNumberFormat(
      `int:${locale ?? ""}`,
      () => new Intl.NumberFormat(locale),
    ).format(Math.round(amount));
  }
  const scaled = getCachedNumberFormat(
    `compact2:${locale ?? ""}`,
    () =>
      new Intl.NumberFormat(locale, {
        maximumFractionDigits: 2,
      }),
  ).format(amount / unit.value);
  return `${scaled}${unit.suffix}`;
}

/** 毫秒：1 秒以内写 ms，1 分钟以内写 s，1 小时以内写 Xm Ys，否则 Xh Ym */
export function formatDuration(ms: number | null, locale?: string): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) {
    return `${getCachedNumberFormat(
      `sec2:${locale ?? ""}`,
      () =>
        new Intl.NumberFormat(locale, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }),
    ).format(ms / 1000)} s`;
  }
  if (ms < 3_600_000) {
    const totalSeconds = Math.round(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}m ${seconds}s`;
  }
  const totalMinutes = Math.round(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${minutes}m`;
}

/** 每百万 tokens 单价；tokens <= 0 或非有限数时返回 null */
export function pricePerMillion(cost: number, tokens: number): number | null {
  if (!Number.isFinite(cost) || !Number.isFinite(tokens) || tokens <= 0) {
    return null;
  }
  return (cost / tokens) * 1_000_000;
}

/** 美元，小数位固定（用量的花费常常不到一分钱） */
export function formatCost(value: number, digits: number, locale?: string) {
  const amount = Number.isFinite(value) ? value : 0;
  return getCachedNumberFormat(
    `cost:${digits}:${locale ?? ""}`,
    () =>
      new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "USD",
        currencyDisplay: "narrowSymbol",
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }),
  ).format(amount);
}

type CostFields = Pick<
  UsageLog,
  "actualCost" | "netActualCost" | "refundedAmount" | "refundStatus"
>;

/** 这次请求实际扣了多少：没扣费是 0；有退款时按净额（和网页控制台一样） */
export function netCost(log: CostFields): number {
  if (log.refundStatus === "not_charged") return 0;
  if (log.netActualCost !== null) return Math.max(0, log.netActualCost);
  if (log.refundedAmount !== null) {
    return Math.max(0, log.actualCost - log.refundedAmount);
  }
  return log.actualCost;
}

export type RefundBadge = "refunded" | "partial" | "notCharged" | "pending";

/** 退款情况的小标签；没退款时 null */
export function refundBadge(log: CostFields): RefundBadge | null {
  switch (log.refundStatus) {
    case "reconciled":
    case "already_reconciled":
      return netCost(log) > 0 ? "partial" : "refunded";
    case "not_charged":
      return "notCharged";
    case "pending":
      return "pending";
    default:
      return null;
  }
}

/** 缓存命中率：读缓存的 tokens 占输入（含写缓存、读缓存）的比例；没有输入时 null */
export function cacheHitRate(counts: {
  inputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
}): number | null {
  const total =
    counts.inputTokens + counts.cacheCreationTokens + counts.cacheReadTokens;
  return total > 0 ? counts.cacheReadTokens / total : null;
}

/** 百分比，一位小数 */
export function formatPercent(rate: number | null, locale?: string): string {
  if (rate === null || !Number.isFinite(rate)) return "—";
  return getCachedNumberFormat(
    `pct1:${locale ?? ""}`,
    () =>
      new Intl.NumberFormat(locale, {
        style: "percent",
        maximumFractionDigits: 1,
      }),
  ).format(rate);
}

/** 网关的模型名可能带映射链（`a→b`）：拆成几段显示 */
export function modelChain(model: string): string[] {
  return model
    .split("→")
    .map((part) => part.trim())
    .filter(Boolean);
}
