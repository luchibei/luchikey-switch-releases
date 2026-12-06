import { useTranslation } from "react-i18next";
import { RotateCcw, RotateCw } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import type { V2DimensionsData } from "@/lib/api/relayStatus";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { MultiSelectFilter } from "./MultiSelectFilter";
import {
  groupOptions,
  hasV2Filters,
  modelOptions,
  platformOptions,
  pruneFilters,
  selectedValues,
  withDimension,
  type V2FilterDimension,
  type V2Filters,
} from "./v2Filters";

const EMPTY_DIMS: V2DimensionsData = { platforms: [], groups: [], models: [] };

export interface V2FilterBarProps {
  filters: V2Filters;
  onChange: (next: V2Filters) => void;
  onReset: () => void;
  dimensions: {
    data?: V2DimensionsData;
    isLoading: boolean;
    isError: boolean;
    error: unknown;
    refetch?: () => unknown;
    isFetching?: boolean;
  };
}

/** 平台 / 分组 / 模型三个多选 + 「重置」；窄窗口自动换行 */
export function V2FilterBar({
  filters,
  onChange,
  onReset,
  dimensions,
}: V2FilterBarProps) {
  const { t } = useTranslation();
  const dims = dimensions.data ?? EMPTY_DIMS;
  const failed = dimensions.isError && !dimensions.data;
  const disabledReason = failed
    ? t("luchikey.statusV2.filters.loadFailed", {
        error: relayErrorMessage(t, dimensions.error),
      })
    : undefined;

  const change = (dimension: V2FilterDimension, values: string[]) => {
    const next = withDimension(filters, dimension, values);
    // 改平台时立刻按新目录裁掉越界的分组和模型（目录为空时不裁）
    onChange(
      dimension === "platforms" && dimensions.data
        ? pruneFilters(next, dimensions.data)
        : next,
    );
  };

  const common = { loading: dimensions.isLoading, disabledReason };
  return (
    <div
      role="group"
      aria-label={t("luchikey.statusV2.filters.barLabel")}
      className="flex flex-wrap items-center gap-2"
    >
      <MultiSelectFilter
        {...common}
        label={t("luchikey.statusV2.filters.platform")}
        options={platformOptions(t, dims)}
        selected={selectedValues(filters, "platforms")}
        onChange={(values) => change("platforms", values)}
      />
      <MultiSelectFilter
        {...common}
        label={t("luchikey.statusV2.filters.group")}
        options={groupOptions(t, dims, filters.platforms)}
        selected={selectedValues(filters, "groupIds")}
        onChange={(values) => change("groupIds", values)}
      />
      <MultiSelectFilter
        {...common}
        label={t("luchikey.statusV2.filters.model")}
        options={modelOptions(t, dims, filters.platforms)}
        selected={selectedValues(filters, "models")}
        onChange={(values) => change("models", values)}
      />
      {hasV2Filters(filters) && (
        <PillButton
          size="sm"
          variant="muted"
          icon={RotateCcw}
          onClick={onReset}
        >
          {t("luchikey.statusV2.filters.reset")}
        </PillButton>
      )}
      {failed && (
        <p
          role="alert"
          className="m-0 flex basis-full flex-wrap items-center gap-2 text-[12.5px] text-[var(--lk-ink-2)]"
        >
          {disabledReason}
          {dimensions.refetch && (
            <PillButton
              size="sm"
              variant="outline"
              icon={RotateCw}
              loading={dimensions.isFetching}
              onClick={() => void dimensions.refetch?.()}
            >
              {t("luchikey.status.retry")}
            </PillButton>
          )}
        </p>
      )}
    </div>
  );
}
