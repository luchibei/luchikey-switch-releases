import { useId } from "react";
import { useTranslation } from "react-i18next";
import { SegmentedSwitch, StatusLegend } from "@/components/luchikey/kit";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { UnifiedChannelHealth } from "@/lib/api/relayStatus";
import {
  V2_GROUP_BYS,
  type V2GroupBy,
  type V2TimelineMode,
} from "./statusRangeQueries";
import { V2_HEALTH_MODES, type V2HealthMode } from "./v2Health";

const SELECT_CONTENT_CLASS = "rounded-2xl p-1 shadow-v7-lg";
const SELECT_ITEM_CLASS = "rounded-xl py-2";

const LEGEND_STATES: readonly UnifiedChannelHealth[] = [
  "ok",
  "degraded",
  "down",
  "unknown",
];

/** 按分组视图上方：「展示维度」下拉、「健康显示」开关、「时间轴」模式切换和图例 */
export function V2MatrixControls({
  groupBy,
  onGroupByChange,
  mode,
  onModeChange,
  timelineMode,
  onTimelineModeChange,
}: {
  groupBy: V2GroupBy;
  onGroupByChange: (value: V2GroupBy) => void;
  mode: V2HealthMode;
  onModeChange: (value: V2HealthMode) => void;
  timelineMode?: V2TimelineMode;
  onTimelineModeChange?: (value: V2TimelineMode) => void;
}) {
  const { t } = useTranslation();
  const labelId = useId();
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="flex items-center gap-2">
        <span
          id={labelId}
          className="text-[12.5px] font-semibold text-[var(--lk-ink-3)]"
        >
          {t("luchikey.statusV2.matrix.groupBy")}
        </span>
        <Select
          value={groupBy}
          onValueChange={(value) => onGroupByChange(value as V2GroupBy)}
        >
          <SelectTrigger
            aria-labelledby={labelId}
            className="h-8 w-auto min-w-[140px] rounded-full border border-[color:var(--lk-control-border)] bg-[var(--lk-page)] text-[12.5px]"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={SELECT_CONTENT_CLASS}>
            {V2_GROUP_BYS.map((value) => (
              <SelectItem
                key={value}
                value={value}
                className={SELECT_ITEM_CLASS}
              >
                {t(`luchikey.statusV2.matrix.groupByOptions.${value}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex items-center gap-2">
        <span className="text-[12.5px] font-semibold text-[var(--lk-ink-3)]">
          {t("luchikey.statusV2.matrix.healthMode")}
        </span>
        <SegmentedSwitch<V2HealthMode>
          ariaLabel={t("luchikey.statusV2.matrix.healthMode")}
          value={mode}
          onChange={onModeChange}
          options={V2_HEALTH_MODES.map((value) => ({
            value,
            label: t(`luchikey.statusV2.matrix.modes.${value}`),
          }))}
        />
      </div>
      {timelineMode && onTimelineModeChange && (
        <div className="flex items-center gap-2">
          <span className="text-[12.5px] font-semibold text-[var(--lk-ink-3)]">
            {t("luchikey.statusV2.matrix.timelineMode")}
          </span>
          <SegmentedSwitch<V2TimelineMode>
            ariaLabel={t("luchikey.statusV2.matrix.timelineMode")}
            value={timelineMode}
            onChange={onTimelineModeChange}
            options={[
              {
                value: "windows",
                label: t("luchikey.statusV2.matrix.timelineWindows"),
              },
              {
                value: "samples",
                label: t("luchikey.statusV2.matrix.timelineSamples"),
              },
            ]}
          />
        </div>
      )}
    </div>
  );
}

/** 图例：和状态条的格子同色、同高低（kit 的 StatusLegend） */
export function V2HealthLegend() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="text-caption font-semibold text-[var(--lk-ink-3)]">
        {t("luchikey.statusV2.matrix.legendTitle")}
      </span>
      <StatusLegend
        ariaLabel={t("luchikey.statusV2.matrix.legendLabel")}
        items={LEGEND_STATES.map((state) => ({
          state,
          label: t(`luchikey.statusV2.matrix.legend.${state}`),
        }))}
      />
    </div>
  );
}
