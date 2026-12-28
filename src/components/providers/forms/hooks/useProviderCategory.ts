import { useState, useEffect } from "react";
import type { ProviderCategory } from "@/types";
import type { AppId } from "@/lib/api";

interface CategoryPresetEntry {
  id: string;
  preset: {
    category?: ProviderCategory;
    isOfficial?: boolean;
  };
}

interface UseProviderCategoryProps {
  appId: AppId;
  selectedPresetId: string | null;
  isEditMode: boolean;
  initialCategory?: ProviderCategory;
  presetEntries?: readonly CategoryPresetEntry[];
}

/**
 * 管理供应商类别状态
 * 根据选择的预设自动更新类别（直接读取调用方已加载的 presetEntries，避免静态引入全应用预设）。
 */
export function useProviderCategory({
  appId,
  selectedPresetId,
  isEditMode,
  initialCategory,
  presetEntries = [],
}: UseProviderCategoryProps) {
  const [category, setCategory] = useState<ProviderCategory | undefined>(
    // 编辑模式：使用 initialCategory
    isEditMode ? initialCategory : undefined,
  );

  useEffect(() => {
    // 编辑模式：只在初始化时设置，后续不自动更新
    if (isEditMode) {
      setCategory(initialCategory);
      return;
    }

    if (selectedPresetId === "custom") {
      setCategory("custom");
      return;
    }

    if (!selectedPresetId) return;

    const entry = presetEntries.find((item) => item.id === selectedPresetId);
    if (!entry) return;

    if (appId === "codex" || appId === "claude") {
      setCategory(
        entry.preset.category ||
          (entry.preset.isOfficial ? "official" : undefined),
      );
    } else {
      setCategory(entry.preset.category || undefined);
    }
  }, [appId, selectedPresetId, isEditMode, initialCategory, presetEntries]);

  return { category, setCategory };
}
