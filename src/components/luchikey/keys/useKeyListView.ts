import { useCallback, useDeferredValue, useMemo, useState } from "react";
import type {
  RelayApiKey,
  RelayGroup,
  RelayKeyUsage,
} from "@/lib/api/relayAccount";
import {
  EMPTY_KEY_FILTER,
  filterKeys,
  isFiltering,
  KEY_DENSE_MIN_KEYS,
  KEY_TOOLBAR_MIN_KEYS,
  keyStatusCounts,
  sortKeys,
  type KeyListFilter,
} from "./keyListModel";
import { useKeyListPrefs } from "./keyListPrefs";

/**
 * Key 列表的搜索、筛选、排序和列表样式。Key 少（不到 {@link KEY_TOOLBAR_MIN_KEYS} 把）时不显示工具条，
 * 列表照网关给的顺序原样显示，记住的筛选也不生效；紧凑列表要 {@link KEY_DENSE_MIN_KEYS} 把以上才给。
 */
export function useKeyListView(
  keys: readonly RelayApiKey[],
  groups: readonly RelayGroup[],
  usageById: ReadonlyMap<number, RelayKeyUsage>,
  isInUse?: (key: RelayApiKey) => boolean,
) {
  const [prefs, updatePrefs] = useKeyListPrefs();
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [groupId, setGroupId] = useState<number | null>(null);
  const showToolbar = keys.length >= KEY_TOOLBAR_MIN_KEYS;
  const showViewToggle = keys.length >= KEY_DENSE_MIN_KEYS;
  const filter: KeyListFilter = useMemo(
    () =>
      showToolbar
        ? { query: deferredQuery, status: prefs.status, groupId }
        : EMPTY_KEY_FILTER,
    [showToolbar, deferredQuery, prefs.status, groupId],
  );

  const counts = useMemo(() => keyStatusCounts(keys, Date.now()), [keys]);
  const visible = useMemo(() => {
    if (showToolbar) {
      return sortKeys(
        filterKeys(keys, filter, groups, Date.now()),
        prefs.sort,
        usageById,
        isInUse,
      );
    }
    if (!isInUse) return [...keys];
    return [...keys.filter(isInUse), ...keys.filter((key) => !isInUse(key))];
  }, [showToolbar, keys, filter, groups, prefs.sort, usageById, isInUse]);

  const clearFilters = useCallback(() => {
    setQuery("");
    setGroupId(null);
    updatePrefs({ status: "all" });
  }, [updatePrefs]);

  return {
    showToolbar,
    showViewToggle,
    query,
    setQuery,
    groupId,
    setGroupId,
    status: prefs.status,
    setStatus: (status: KeyListFilter["status"]) => updatePrefs({ status }),
    sort: prefs.sort,
    setSort: (sort: typeof prefs.sort) => updatePrefs({ sort }),
    dense: showViewToggle && prefs.dense,
    setDense: (dense: boolean) => updatePrefs({ dense }),
    counts,
    visible,
    filtering: isFiltering(filter),
    clearFilters,
  };
}
