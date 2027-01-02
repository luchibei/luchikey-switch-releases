import {
  USAGE_BILLING_MODES,
  USAGE_REQUEST_TYPES,
  type UsageQuery,
} from "@/lib/api/relayUsage";
import {
  USAGE_RANGES,
  parseDay,
  spanFor,
  spanProblem,
  type DateSpan,
} from "./usageRange";
import {
  DEFAULT_USAGE_FILTERS,
  USAGE_FILTERS_STORAGE_KEY,
  focusRangeInUsage,
  saveUsageFilters,
  type UsageFilters,
} from "./usageFilterIntent";

export {
  DEFAULT_USAGE_FILTERS,
  focusRangeInUsage,
  saveUsageFilters,
  type UsageFilters,
};

const STORAGE_KEY = USAGE_FILTERS_STORAGE_KEY;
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
    billingType:
      raw.billingType === 0 || raw.billingType === 1 ? raw.billingType : null,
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
    filters.billingType !== undefined && filters.billingType !== null,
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
    billingType: filters.billingType ?? null,
    nativeCompaction: filters.nativeCompaction,
  };
}

/** 模型下拉框的候选，记着是在哪一组筛选（除模型以外）下取到的 */
export interface ModelChoices {
  scope: string;
  names: readonly string[];
}

/** 除了模型以外的筛选；一样时模型候选可以沿用 */
export function modelScope(query: UsageQuery): string {
  return JSON.stringify({ ...query, model: null });
}

/**
 * 网关回来一份模型分布以后，下拉框的候选怎么变。没按模型筛时就用这一份（完整的列表）；按某个
 * 模型筛时网关只回这一个模型，所以沿用同一组筛选下记着的完整列表（再并上这次的），免得下拉框里
 * 只剩选中的那个、要先改回「全部模型」才能换。
 */
export function nextModelChoices(
  previous: ModelChoices | null,
  scope: string,
  modelFiltered: boolean,
  names: readonly string[],
): ModelChoices {
  if (!modelFiltered || previous === null || previous.scope !== scope) {
    return { scope, names: [...names] };
  }
  const added = names.filter((name) => !previous.names.includes(name));
  return { scope, names: [...previous.names, ...added] };
}
