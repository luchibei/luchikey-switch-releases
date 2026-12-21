import { useCallback, useEffect, useState } from "react";
import type { V2DimensionsData } from "@/lib/api/relayStatus";
import { EMPTY_V2_FILTERS, pruneFilters, type V2Filters } from "./v2Filters";

/** 筛选改了以后等这么久才去取数（每分钟 60 次的限流和用量页共用） */
export const FILTER_DEBOUNCE_MS = 400;

function sameFilters(a: V2Filters, b: V2Filters): boolean {
  const same = (x: readonly unknown[], y: readonly unknown[]) =>
    x.length === y.length && x.every((v, i) => v === y[i]);
  return (
    same(a.platforms, b.platforms) &&
    same(a.groupIds, b.groupIds) &&
    same(a.models, b.models)
  );
}

/**
 * V2 筛选状态：`filters` 给筛选栏（立刻变），`settled` 给查询（停手 400 ms 后才变）。
 * 新目录到了（不是上一个范围的占位数据）时软裁剪越界的平台、分组和模型；切换账号由外面重新挂载清空。
 * 立即生效（`applyNow` / `reset`）同步更新 `filters` 和 `settled`，避免之后改动时闪回旧的防抖值。
 */
export function useV2Filters(
  dims: V2DimensionsData | undefined,
  dimsSettled: boolean,
) {
  const [filters, setFiltersState] = useState<V2Filters>(EMPTY_V2_FILTERS);
  const [settled, setSettled] = useState<V2Filters>(EMPTY_V2_FILTERS);

  useEffect(() => {
    if (sameFilters(settled, filters)) return;
    const timer = window.setTimeout(
      () => setSettled(filters),
      FILTER_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [filters, settled]);

  useEffect(() => {
    if (!dims || !dimsSettled) return;
    setFiltersState((prev) => pruneFilters(prev, dims));
  }, [dims, dimsSettled]);

  const setFilters = useCallback((next: V2Filters) => {
    setFiltersState(next);
  }, []);

  const applyNow = useCallback((next: V2Filters) => {
    setFiltersState(next);
    setSettled((prev) => (sameFilters(prev, next) ? prev : next));
  }, []);

  const reset = useCallback(() => applyNow(EMPTY_V2_FILTERS), [applyNow]);

  return { filters, settled, setFilters, applyNow, reset };
}
