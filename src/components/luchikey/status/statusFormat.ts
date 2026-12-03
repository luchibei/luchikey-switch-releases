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

export function healthLabel(
  t: Translate,
  health: UnifiedChannelHealth,
): string {
  switch (health) {
    case "ok":
      return t("luchikey.status.homeOk");
    case "down":
      return t("luchikey.status.toolGroupDown");
    case "degraded":
      return t("luchikey.status.toolGroupDegraded");
    default:
      return t("luchikey.status.unknownSummary");
  }
}

/** 时:分（解析不了时原样返回） */
export function formatClock(iso?: string | null, locale?: string): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleTimeString(locale || undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** 月/日 时:分（长时间范围的格子、作品生成时间用） */
export function formatDayClock(iso?: string | null, locale?: string): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString(locale || undefined, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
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
