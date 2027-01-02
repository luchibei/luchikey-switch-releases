import type { UsageBillingMode, UsageRequestType } from "@/lib/api/relayUsage";
import type { DateSpan, PresetRange, UsageRange } from "./usageRange";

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
  billingType?: 0 | 1 | null;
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
  billingType: null,
  nativeCompaction: false,
};

export const USAGE_FILTERS_STORAGE_KEY = "luchikey-usage-filters";

export function saveUsageFilters(filters: UsageFilters): void {
  try {
    localStorage.setItem(USAGE_FILTERS_STORAGE_KEY, JSON.stringify(filters));
  } catch {
    // 记不住只是下次回到默认筛选
  }
}

/** 从首页跳去用量页时切到指定预设时间段，其余筛选清空 */
export function focusRangeInUsage(range: PresetRange): void {
  saveUsageFilters({
    ...DEFAULT_USAGE_FILTERS,
    range,
  });
}
