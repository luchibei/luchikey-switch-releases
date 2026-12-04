import { useId } from "react";
import { useTranslation } from "react-i18next";
import { FIELD_CLASS, SegmentedSwitch } from "@/components/luchikey/kit";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { UnifiedChannelHealth } from "@/lib/api/relayStatus";
import { cn } from "@/lib/utils";
import { V2_GROUP_BYS, type V2GroupBy } from "./statusRangeQueries";
import { V2_HEALTH_MODES, type V2HealthMode } from "./v2Health";

const SELECT_CONTENT_CLASS = "rounded-2xl p-1 shadow-v7-lg";
const SELECT_ITEM_CLASS = "rounded-xl py-2";

const LEGEND: readonly { state: UnifiedChannelHealth; dot: string }[] = [
  { state: "ok", dot: "bg-[var(--lk-status-ok-dot)]" },
  { state: "degraded", dot: "bg-[var(--lk-status-warn-dot)]" },
  { state: "down", dot: "bg-[var(--lk-status-exhausted-dot)]" },
  { state: "unknown", dot: "bg-[var(--lk-status-off-dot)] opacity-45" },
];

/** 按分组视图上方：「展示维度」下拉、「健康显示」开关和图例 */
export function V2MatrixControls({
  groupBy,
  onGroupByChange,
  mode,
  onModeChange,
}: {
  groupBy: V2GroupBy;
  onGroupByChange: (value: V2GroupBy) => void;
  mode: V2HealthMode;
  onModeChange: (value: V2HealthMode) => void;
}) {
  const { t } = useTranslation();
  const labelId = useId();
  return (
    <div className="flex flex-col gap-2">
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
              className={cn(FIELD_CLASS, "h-9 w-[190px]")}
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
      <V2HealthLegend />
    </div>
  );
}

export function V2HealthLegend() {
  const { t } = useTranslation();
  return (
    <ul
      aria-label={t("luchikey.statusV2.matrix.legendLabel")}
      className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0 text-[11.5px] text-[var(--lk-ink-3)]"
    >
      {LEGEND.map(({ state, dot }) => (
        <li key={state} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={cn("h-2 w-2 shrink-0 rounded-[2px]", dot)}
          />
          {t(`luchikey.statusV2.matrix.legend.${state}`)}
        </li>
      ))}
    </ul>
  );
}
