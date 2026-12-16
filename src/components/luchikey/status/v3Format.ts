import type { V3StatusData } from "@/lib/api/relayStatus";

/** 渠道状态 V3 的纯函数：可用率、时段、翻页数学、搜索（照网页 monitorV3.ts / StatusPage.vue） */

export type V3Category = V3StatusData["categories"][number];
export type V3Component = V3Category["components"][number];

/** 首 Token 直方图最后一个桶的上界（网关 int32 上限） */
const TTFT_OVERFLOW_MS = 2147483647;

function isFiniteNumber(value: number | null | undefined): value is number {
  return value !== null && value !== undefined && Number.isFinite(value);
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * 可用率（百分数）：97.4612→「97.46%」、88.597→「88.6%」、100→「100%」；
 * 四舍五入到 100 但实际不足 100 时写 99.99%（一次失败不能显示成 100%）；不是有限数时「—」。
 */
export function formatV3Availability(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return "—";
  const clamped = Math.min(100, Math.max(0, value));
  let rounded = Math.round(clamped * 100) / 100;
  if (rounded >= 100 && clamped < 100) rounded = 99.99;
  return `${Number(rounded.toFixed(2))}%`;
}

/** 0–1 的成功率：0.98234→「98.23%」 */
export function formatV3Rate(rate: number | null | undefined): string {
  if (!isFiniteNumber(rate)) return "—";
  return formatV3Availability(rate * 100);
}

/** 首 Token 中位数是直方图桶的上界：2000→「≤ 2s」、320→「≤ 0.32s」、溢出桶→「> 600s」 */
export function formatV3Bucket(ms: number | null | undefined): string {
  if (!isFiniteNumber(ms)) return "—";
  if (ms >= TTFT_OVERFLOW_MS) return "> 600s";
  return `≤ ${Number((ms / 1000).toFixed(2))}s`;
}

function shortLocal(date: Date): string {
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 格子时段（本机时间）：同一天「12/03 14:05–14:10」，跨日两端都带日期；解析不了时原样返回 */
export function formatV3Slot(start: string, intervalMinutes: number): string {
  const from = new Date(start);
  if (Number.isNaN(from.getTime())) return start || "—";
  const minutes = Math.max(1, intervalMinutes || 0);
  const to = new Date(from.getTime() + minutes * 60_000);
  const sameDay =
    from.getDate() === to.getDate() && from.getMonth() === to.getMonth();
  const end = sameDay
    ? `${pad(to.getHours())}:${pad(to.getMinutes())}`
    : shortLocal(to);
  return `${shortLocal(from)}–${end}`;
}

/** 第 idx 格的开始时间（null 格子没有 start，按窗口起点推算）；起点解析不了时 null */
export function v3CellStart(
  windowStart: string,
  idx: number,
  intervalMinutes: number,
): string | null {
  const ms = Date.parse(windowStart);
  if (!Number.isFinite(ms)) return null;
  const step = Math.max(1, intervalMinutes || 0) * 60_000;
  return new Date(ms + idx * step).toISOString();
}

/** 本机时区：+8 写「北京时间」（由调用方翻译），否则「UTC±H[:MM]」，0 写「UTC」 */
export function v3ZoneLabel(
  offsetMinutes: number,
): { beijing: true } | { beijing: false; label: string } {
  if (offsetMinutes === 480) return { beijing: true };
  if (offsetMinutes === 0) return { beijing: false, label: "UTC" };
  const sign = offsetMinutes > 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  return {
    beijing: false,
    label: `UTC${sign}${hours}${minutes ? `:${pad(minutes)}` : ""}`,
  };
}

/** 可用率口径（网关 availability_range）：未知值按 7d */
export type V3AvailabilityRange = "24h" | "7d" | "30d";

export function normalizeV3Range(raw: string): V3AvailabilityRange {
  return raw === "24h" || raw === "30d" ? raw : "7d";
}

// ── 翻页数学（只用 UTC 秒） ───────────────────────────────────────────────────

export interface V3PagingEnds {
  /** 「更早」要请求的 end */
  older: number;
  /** 「更新」要请求的 end */
  newer: number;
}

function toSeconds(iso: string): number | null {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function intervalSeconds(intervalMinutes: number): number {
  return Math.max(1, Math.floor(intervalMinutes) || 0) * 60;
}

/**
 * 网页 StatusPage.vue:328-335：older = start − interval；newer = end + (cells−1)·interval
 * （window.end 是最后一格的结束时间，不含）。解析失败或结果 ≤ 0 时 null：绝不发 NaN 或 0。
 */
export function v3PagingEnds(
  window: { start: string; end: string },
  intervalMinutes: number,
  cellCount: number,
): V3PagingEnds | null {
  const startSec = toSeconds(window.start);
  const endSec = toSeconds(window.end);
  if (startSec === null || endSec === null) return null;
  const step = intervalSeconds(intervalMinutes);
  const cells = Math.max(1, Math.floor(cellCount) || 0);
  const older = startSec - step;
  const newer = endSec + (cells - 1) * step;
  if (older <= 0 || newer <= 0) return null;
  return { older, newer };
}

/** 最新时段最后一格的开始（秒）：「更新」算出的 end 不早于它时直接回到最新 */
export function v3LiveLastSlot(
  liveWindowEnd: string,
  intervalMinutes: number,
): number | null {
  const endSec = toSeconds(liveWindowEnd);
  if (endSec === null) return null;
  const value = endSec - intervalSeconds(intervalMinutes);
  return value > 0 ? value : null;
}

// ── 搜索 ─────────────────────────────────────────────────────────────────────

/**
 * 网页 StatusPage.vue:292-307：分类名命中保留整个分类；否则只留名称或任一模型命中的组件，
 * 空分类丢掉。大小写不敏感、忽略首尾空格；不修改入参。
 */
export function filterV3Categories(
  categories: readonly V3Category[],
  query: string,
): V3Category[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...categories];
  const hit = (text: string | null | undefined) =>
    Boolean(text && text.toLowerCase().includes(needle));
  return categories.flatMap((category) => {
    if (hit(category.name)) return [{ ...category }];
    const components = category.components.filter(
      (comp) => hit(comp.name) || comp.models.some((model) => hit(model)),
    );
    return components.length > 0 ? [{ ...category, components }] : [];
  });
}

// ── 事件时长 ──────────────────────────────────────────────────────────────────

/** 事件持续的分钟数（没结束时算到 now，最少 0）；开始时间解析不了时 null */
export function v3IncidentMinutes(
  startedAt: string,
  endedAt: string | null | undefined,
  nowMs: number,
): number | null {
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return null;
  const endParsed = endedAt ? Date.parse(endedAt) : Number.NaN;
  const end = Number.isFinite(endParsed) ? endParsed : nowMs;
  return Math.max(0, Math.round((end - start) / 60_000));
}

// ── 事件跳到状态条 ────────────────────────────────────────────────────────────

const HISTORY_LIMIT_SEC = 7 * 86_400;

/**
 * 「在状态条中查看」要看的 end：让事件开始落在窗口中间（start + cells/2 格）。
 * 早于最新窗口末 7 天（网关只留 7 天）时 null（不给入口）；不早于最新时段最后一格时回到最新。
 * 只用网关给的时间，不用本机时钟。
 */
export function v3IncidentJumpEnd(
  startedAt: string,
  live: { windowEnd: string; intervalMinutes: number; cellCount: number },
): number | "latest" | null {
  const startSec = toSeconds(startedAt);
  const liveEnd = toSeconds(live.windowEnd);
  if (startSec === null || liveEnd === null) return null;
  if (startSec < liveEnd - HISTORY_LIMIT_SEC) return null;
  const step = intervalSeconds(live.intervalMinutes);
  const cells = Math.max(1, Math.floor(live.cellCount) || 0);
  const end = startSec + Math.floor(cells / 2) * step;
  const lastSlot = v3LiveLastSlot(live.windowEnd, live.intervalMinutes);
  if (lastSlot !== null && end >= lastSlot) return "latest";
  return end > 0 ? end : null;
}
