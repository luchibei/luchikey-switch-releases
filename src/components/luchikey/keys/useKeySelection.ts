import { useCallback, useEffect, useState } from "react";

export function useKeySelection(existingIds: readonly number[]) {
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());

  // 列表刷新后只保留还存在的 ID
  useEffect(() => {
    const valid = new Set(existingIds);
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
  }, [existingIds]);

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

  const toggleAllVisible = useCallback((visibleIds: readonly number[]) => {
    setSelectedIds((current) => {
      const allSelected =
        visibleIds.length > 0 && visibleIds.every((id) => current.has(id));
      const next = new Set(current);
      if (allSelected) {
        for (const id of visibleIds) next.delete(id);
      } else {
        for (const id of visibleIds) next.add(id);
      }
      return next;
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
