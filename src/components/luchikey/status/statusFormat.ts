import type { StatusTone } from "@/components/luchikey/kit";
import type {
  UnifiedChannelHealth,
  V2MonitorRange,
} from "@/lib/api/relayStatus";

/** 服务状态页共用的小工具：健康度配色、时间格式、百分比 */

export const TONE_FOR_HEALTH: Record<UnifiedChannelHealth, StatusTone> = {
  ok: "ok",
  degraded: "warn",
  down: "exhausted",
  unknown: "off",
};

type Translate = (key: string, options?: Record<string, unknown>) => string;

const MAX_INTL_CACHE = 64;
const intlFormatCache = new Map<
  string,
  Intl.NumberFormat | Intl.DateTimeFormat
>();

function cachedIntl<T extends Intl.NumberFormat | Intl.DateTimeFormat>(
  key: string,
  create: () => T,
): T {
  const existing = intlFormatCache.get(key);
  if (existing) return existing as T;
  if (intlFormatCache.size >= MAX_INTL_CACHE) {
    const oldest = intlFormatCache.keys().next().value;
    if (oldest !== undefined) intlFormatCache.delete(oldest);
  }
  const formatter = create();
  intlFormatCache.set(key, formatter);
  return formatter;
}

/** 时:分（解析不了时原样返回） */
export function formatClock(iso?: string | null, locale?: string): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  const tag = locale || "";
  const fmt = cachedIntl(
    `dt:clock:${tag}`,
    () =>
      new Intl.DateTimeFormat(tag || undefined, {
        hour: "2-digit",
        minute: "2-digit",
      }),
  );
  return fmt.format(dt);
}

/** 月/日 时:分（长时间范围的格子、作品生成时间用） */
export function formatDayClock(iso?: string | null, locale?: string): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  const tag = locale || "";
  const fmt = cachedIntl(
    `dt:dayClock:${tag}`,
    () =>
      new Intl.DateTimeFormat(tag || undefined, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }),
  );
  return fmt.format(dt);
}

/** 状态条一格的时间：格子跨度不到 1 小时只写时:分，否则带上日期 */
export function formatBucketLabel(
  iso: string,
  bucketSeconds: number,
  locale?: string,
): string {
  const text =
    bucketSeconds > 0 && bucketSeconds < 3600
      ? formatClock(iso, locale)
      : formatDayClock(iso, locale);
  return text || iso;
}

/** 0–1 的比例写成「12.3%」；不是有限数时「—」 */
export function formatRatio(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return `${(value * 100).toFixed(1)}%`;
}

/** 毫秒写成「820 ms」或「1.6 s」；没有时「—」 */
export function formatLatency(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) {
    return "—";
  }
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/** V2 时间范围的名字（i18n 键） */
export function rangeLabel(t: Translate, range: V2MonitorRange): string {
  return t(`luchikey.status.range.${range}`);
}

// ── V2 分析视图（照网页 monitorFormat.ts） ─────────────────────────────────────

function isFiniteNumber(value: number | null | undefined): value is number {
  return value !== null && value !== undefined && Number.isFinite(value);
}

/** 0–1 的比例：不到 1% 写两位小数（「0.35%」），否则一位；不是有限数时「—」 */
export function formatMonitorPercent(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return "—";
  return `${(value * 100).toFixed(Math.abs(value) < 0.01 ? 2 : 1)}%`;
}

/**
 * 延迟明细「AVG 1.2 s · P50 820 ms · P90 2.4 s」：缺的那项不写，P90 没有时用 P95；
 * 全都没有时空串。KPI 和表格的小字传 p50=null（P50 已是主值）。
 */
export function formatLatencyDetail(
  avg: number | null | undefined,
  p50: number | null | undefined,
  p90: number | null | undefined,
  p95?: number | null | undefined,
): string {
  const parts: string[] = [];
  if (isFiniteNumber(avg) && avg > 0) parts.push(`AVG ${formatLatency(avg)}`);
  if (isFiniteNumber(p50) && p50 > 0) parts.push(`P50 ${formatLatency(p50)}`);
  if (isFiniteNumber(p90) && p90 > 0) parts.push(`P90 ${formatLatency(p90)}`);
  else if (isFiniteNumber(p95) && p95 > 0) {
    parts.push(`P95 ${formatLatency(p95)}`);
  }
  return parts.join(" · ");
}

const RATE_UNITS = [
  { value: 1e6, suffix: "M" },
  { value: 1e3, suffix: "K" },
] as const;

/** 吞吐（RPM、每秒 Token）：1000 以下最多一位小数，再大写成 1.2K / 3.4M */
export function formatRate(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return "—";
  const unit = RATE_UNITS.find((item) => Math.abs(value) >= item.value);
  const scaled = unit ? value / unit.value : value;
  const maxFrac = unit ? 2 : 1;
  const fmt = cachedIntl(
    `nf:en-US:${maxFrac}`,
    () =>
      new Intl.NumberFormat("en-US", {
        maximumFractionDigits: maxFrac,
        useGrouping: false,
      }),
  );
  return `${fmt.format(scaled)}${unit?.suffix ?? ""}`;
}

/** 每秒 Token = TPM ÷ 60 */
export function formatTps(tpm: number | null | undefined): string {
  return isFiniteNumber(tpm) ? formatRate(tpm / 60) : "—";
}

/** 趋势的粒度角标：「5 分钟粒度」「1 小时粒度」「1 天粒度」 */
export function granularityLabel(t: Translate, bucketSeconds: number): string {
  if (!Number.isFinite(bucketSeconds) || bucketSeconds <= 0) return "";
  if (bucketSeconds < 3600) {
    return t("luchikey.statusV2.trend.granularityMinutes", {
      count: Math.max(1, Math.round(bucketSeconds / 60)),
    });
  }
  if (bucketSeconds < 86_400) {
    return t("luchikey.statusV2.trend.granularityHours", {
      count: Math.round(bucketSeconds / 3600),
    });
  }
  return t("luchikey.statusV2.trend.granularityDays", {
    count: Math.round(bucketSeconds / 86_400),
  });
}

/** __other__ 是网关把长尾模型并成的一行：显示「其他模型」，不用网关的英文 label */
export function modelDisplayName(t: Translate, model: string): string {
  return model === "__other__" ? t("luchikey.status.models.other") : model;
}

/** 月/日（7 天、30 天趋势的横轴） */
export function formatMonthDay(iso?: string | null, locale?: string): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  const tag = locale || "";
  const fmt = cachedIntl(
    `dt:monthDay:${tag}`,
    () =>
      new Intl.DateTimeFormat(tag || undefined, {
        month: "2-digit",
        day: "2-digit",
      }),
  );
  return fmt.format(dt);
}
