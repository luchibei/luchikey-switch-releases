import { useCallback, useEffect, useState } from "react";

export function useKeySelection(visibleIds: readonly number[]) {
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());

  // 列表刷新或筛选变化后只保留当前可见的 ID，避免隐藏的 Key 被静默批量操作
  useEffect(() => {
    const valid = new Set(visibleIds);
    setSelectedIds((current) => {
      let changed = false;
      const next = new Set<number>();
      for (const id of current) {
        if (valid.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [visibleIds]);

  const toggleSelectMode = useCallback(() => {
    setSelecting((current) => {
      if (current) setSelectedIds(new Set());
      return !current;
    });
  }, []);

  const exitSelectMode = useCallback(() => {
    setSelecting(false);
    setSelectedIds(new Set());
  }, []);

  const toggleId = useCallback((id: number) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleAllVisible = useCallback((ids: readonly number[]) => {
    setSelectedIds((current) => {
      const allSelected =
        ids.length > 0 && ids.every((id) => current.has(id));
      return allSelected ? new Set() : new Set(ids);
    });
  }, []);

  const retainOnly = useCallback((ids: readonly number[]) => {
    setSelectedIds(new Set(ids));
  }, []);

  return {
    selecting,
    selectedIds,
    toggleSelectMode,
    exitSelectMode,
    toggleId,
    toggleAllVisible,
    retainOnly,
  };
}
