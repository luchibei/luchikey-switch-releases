import {
  USAGE_BILLING_MODES,
  USAGE_REQUEST_TYPES,
  type UsageBillingMode,
  type UsageQuery,
  type UsageRequestType,
} from "@/lib/api/relayUsage";
import {
  USAGE_RANGES,
  parseDay,
  spanFor,
  spanProblem,
  type DateSpan,
  type UsageRange,
} from "./usageRange";

/**
 * 用量页的筛选，记在本机（下次打开还是上次的时间段和筛选）。读的时候逐项检查，
 * 认不出的项回到默认值；「查看这把 Key 的明细」也是改这里再打开用量页。
 */
export interface UsageFilters {
  range: UsageRange;
  /** `range` 是 `custom` 时用 */
  custom: DateSpan | null;
  apiKeyId: number | null;
  groupId: number | null;
  model: string | null;
  requestType: UsageRequestType | null;
  billingMode: UsageBillingMode | null;
  nativeCompaction: boolean;
}

export const DEFAULT_USAGE_FILTERS: UsageFilters = {
  range: "7d",
  custom: null,
  apiKeyId: null,
  groupId: null,
  model: null,
  requestType: null,
  billingMode: null,
  nativeCompaction: false,
};

const STORAGE_KEY = "luchikey-usage-filters";
const MAX_MODEL_CHARS = 200;

const oneOf = <T extends string>(
  values: readonly T[],
  value: unknown,
): T | null =>
  typeof value === "string" && (values as readonly string[]).includes(value)
    ? (value as T)
    : null;

const positiveId = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : null;

function readSpan(value: unknown): DateSpan | null {
  if (!value || typeof value !== "object") return null;
  const { startDate, endDate } = value as Record<string, unknown>;
  if (typeof startDate !== "string" || typeof endDate !== "string") return null;
  return parseDay(startDate) && parseDay(endDate)
    ? { startDate, endDate }
    : null;
}

/** 把存着的（或别处给的）东西整理成合法的筛选 */
export function normalizeFilters(value: unknown): UsageFilters {
  if (!value || typeof value !== "object") return DEFAULT_USAGE_FILTERS;
  const raw = value as Record<string, unknown>;
  const custom = readSpan(raw.custom);
  const range = oneOf(USAGE_RANGES, raw.range) ?? DEFAULT_USAGE_FILTERS.range;
  const model =
    typeof raw.model === "string" &&
    raw.model.trim() &&
    raw.model.length <= MAX_MODEL_CHARS
      ? raw.model.trim()
      : null;
  return {
    // 自定义但没有日期：回到默认范围
    range: range === "custom" && !custom ? DEFAULT_USAGE_FILTERS.range : range,
    custom,
    apiKeyId: positiveId(raw.apiKeyId),
    groupId: positiveId(raw.groupId),
    model,
    requestType: oneOf(USAGE_REQUEST_TYPES, raw.requestType),
    billingMode: oneOf(USAGE_BILLING_MODES, raw.billingMode),
    nativeCompaction: raw.nativeCompaction === true,
  };
}

export function readUsageFilters(): UsageFilters {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved ? normalizeFilters(JSON.parse(saved)) : DEFAULT_USAGE_FILTERS;
  } catch {
    return DEFAULT_USAGE_FILTERS;
  }
}

export function saveUsageFilters(filters: UsageFilters): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(filters));
  } catch {
    // 记不住只是下次回到默认筛选
  }
}

/** 「查看这把 Key 的明细」：只看这把 Key，其余筛选清空，时间段保留 */
export function focusKeyInUsage(apiKeyId: number): void {
  const current = readUsageFilters();
  saveUsageFilters({
    ...DEFAULT_USAGE_FILTERS,
    range: current.range,
    custom: current.custom,
    apiKeyId,
  });
}

/** 筛选里有几项不是默认值（时间段不算），给「更多筛选」按钮标个数 */
export function activeFilterCount(filters: UsageFilters): number {
  return [
    filters.apiKeyId !== null,
    filters.groupId !== null,
    filters.model !== null,
    filters.requestType !== null,
    filters.billingMode !== null,
    filters.nativeCompaction,
  ].filter(Boolean).length;
}

/** 当前筛选的时间段；自定义日期不对时 null */
export function filterSpan(filters: UsageFilters, now: Date): DateSpan | null {
  if (filters.range !== "custom") return spanFor(filters.range, now);
  if (!filters.custom || spanProblem(filters.custom, now)) return null;
  return filters.custom;
}

/** 筛选 → 网关的查询；时间段不对时 null（不发请求） */
export function usageQueryFor(
  filters: UsageFilters,
  now: Date,
  timezone: string,
): UsageQuery | null {
  const span = filterSpan(filters, now);
  if (!span) return null;
  return {
    startDate: span.startDate,
    endDate: span.endDate,
    timezone,
    apiKeyId: filters.apiKeyId,
    groupId: filters.groupId,
    model: filters.model,
    requestType: filters.requestType,
    billingMode: filters.billingMode,
    nativeCompaction: filters.nativeCompaction,
  };
}
