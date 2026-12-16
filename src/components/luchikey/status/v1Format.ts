import type { StatusStripCell } from "@/components/luchikey/kit";
import type { V1ListData } from "@/lib/api/relayStatus";
import { V1_HEALTH_REASONS } from "./messages/statusV1Messages";
import { formatClock, formatLatency } from "./statusFormat";

/** 服务状态 V1 卡片的纯函数：时间线排序、健康说明、格子明细 */

type Translate = (key: string, options?: Record<string, unknown>) => string;
type V1Item = V1ListData["items"][number];
type V1Slot = V1Item["timeline"][number];

const P = "luchikey.status.v1";
const KNOWN_REASONS: ReadonlySet<string> = new Set(V1_HEALTH_REASONS);
const KNOWN_STATUSES: ReadonlySet<string> = new Set([
  "operational",
  "degraded",
  "failed",
  "error",
]);

/**
 * 网关的时间线是 checked_at 新在前；改成旧在前、最右最新（网页 MonitorTimeline.vue:80-86）。
 * 先反转，再把能解析的时间按升序填回它们原来的位置：解析不了的保持相对次序，排序稳定。
 */
export function orderV1Timeline<T extends { checkedAt: string }>(
  timeline: readonly T[],
): T[] {
  const reversed = [...timeline].reverse();
  const timed = reversed
    .map((slot, idx) => ({ slot, idx, ms: Date.parse(slot.checkedAt) }))
    .filter((entry) => Number.isFinite(entry.ms));
  if (timed.length === 0) return reversed;
  const sorted = [...timed].sort((a, b) => a.ms - b.ms || a.idx - b.idx);
  const result = [...reversed];
  timed.forEach((entry, order) => {
    result[entry.idx] = sorted[order].slot;
  });
  return result;
}

/** 健康说明：只认网关的 9 个已知值，未知值 null（不露出内部代码） */
export function v1HealthReasonText(
  t: Translate,
  reason: string | null | undefined,
): string | null {
  const key = reason?.trim();
  return key && KNOWN_REASONS.has(key) ? t(`${P}.healthReason.${key}`) : null;
}

function v1StatusText(t: Translate, status: string | null | undefined) {
  const key = status?.trim().toLowerCase();
  return key && KNOWN_STATUSES.has(key) ? t(`${P}.status.${key}`) : null;
}

function slotDetail(t: Translate, slot: V1Slot): string {
  const latency = formatLatency(slot.latencyMs);
  const raw = slot.rawStatus?.trim().toLowerCase();
  return [
    v1StatusText(t, slot.status),
    latency === "—" ? null : latency,
    v1HealthReasonText(t, slot.healthReason),
    raw && raw !== slot.status ? v1StatusText(t, raw) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** V1 状态条：旧在前、最右最新；每格写状态、延迟、健康说明和（不同时的）原始状态 */
export function buildV1Cells(
  t: Translate,
  timeline: readonly V1Slot[],
  locale: string,
): StatusStripCell[] {
  return orderV1Timeline(timeline).map((slot, idx) => ({
    key: `${slot.checkedAt}-${idx}`,
    state: slot.health,
    label: formatClock(slot.checkedAt, locale) || slot.checkedAt,
    detail: slotDetail(t, slot) || undefined,
  }));
}
