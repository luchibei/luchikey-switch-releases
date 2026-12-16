import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Code2 } from "lucide-react";
import {
  FIELD_CLASS,
  PillButton,
  SegmentedSwitch,
} from "@/components/luchikey/kit";
import { useCompactRows } from "@/components/luchikey/keys/useCompactRows";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  UsageQuery,
  UsageSort,
  UsageSortField,
} from "@/lib/api/relayUsage";
import type { DateSpan } from "@/lib/luchikey/usageRange";
import { cn } from "@/lib/utils";
import { ExportUsageButton } from "./ExportUsageButton";
import { UsageApiGuideDialog } from "./UsageApiGuideDialog";
import { UsageLogList, type UsageLogsQuery } from "./UsageLogList";
import { UsageLogTable } from "./UsageLogTable";

type RecordsView = "cards" | "table";

const RECORDS_VIEW_STORAGE_KEY = "luchikey-usage-records-view";

function readRecordsView(): RecordsView {
  try {
    const raw = window.localStorage.getItem(RECORDS_VIEW_STORAGE_KEY);
    return raw === "table" ? "table" : "cards";
  } catch {
    return "cards";
  }
}

function writeRecordsView(view: RecordsView): void {
  try {
    window.localStorage.setItem(RECORDS_VIEW_STORAGE_KEY, view);
  } catch {
    // 忽略存储异常
  }
}

const LOG_SORT_OPTIONS: ReadonlyArray<{
  value: string;
  labelKey: string;
}> = [
  { value: "created_at:desc", labelKey: "luchikey.usageDetail.sort.newest" },
  { value: "created_at:asc", labelKey: "luchikey.usageDetail.sort.oldest" },
  { value: "model:asc", labelKey: "luchikey.usageDetail.sort.modelAsc" },
  { value: "model:desc", labelKey: "luchikey.usageDetail.sort.modelDesc" },
];

/**
 * 记录：明细（可以导出 CSV、卡片/表格、排序）和错误请求（网站开放了才有这一栏）。
 * 时间段和 Key 筛选跟着页面上面的筛选走。
 */
export function UsageRecords({
  query,
  logs,
  span,
  sort,
  onSortChange,
}: {
  query: UsageQuery | null;
  logs: UsageLogsQuery;
  span: DateSpan | null;
  sort: UsageSort;
  onSortChange: (next: UsageSort) => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const [panelRef, compact] = useCompactRows<HTMLElement>();
  const [view, setView] = useState<RecordsView>(readRecordsView);
  const [apiGuideOpen, setApiGuideOpen] = useState(false);
  const effectiveView: RecordsView =
    !compact && view === "table" ? "table" : "cards";

  return (
    <section
      ref={panelRef}
      aria-labelledby={titleId}
      className="lk-panel flex min-w-0 flex-col gap-3 px-[18px] pb-4 pt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id={titleId}
          className="m-0 text-[14px] font-extrabold leading-5 text-[var(--lk-ink-1)]"
        >
          {t("luchikey.usage.records.label")}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={`${sort.by}:${sort.order}`}
              onValueChange={(value) => {
                const [by, order] = value.split(":") as [
                  UsageSortField,
                  "asc" | "desc",
                ];
                onSortChange({ by, order });
              }}
            >
              <SelectTrigger
                aria-label={t("luchikey.usageDetail.sort.label")}
                className={cn(FIELD_CLASS, "w-[150px]")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="rounded-2xl p-1 shadow-v7-lg">
                {LOG_SORT_OPTIONS.map((option) => (
                  <SelectItem
                    key={option.value}
                    value={option.value}
                    className="rounded-xl py-2"
                  >
                    {t(option.labelKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!compact && (
              <SegmentedSwitch<RecordsView>
                ariaLabel={t("luchikey.usageDetail.view.label")}
                value={view}
                onChange={(next) => {
                  setView(next);
                  writeRecordsView(next);
                }}
                options={[
                  {
                    value: "cards",
                    label: t("luchikey.usageDetail.view.cards"),
                  },
                  {
                    value: "table",
                    label: t("luchikey.usageDetail.view.table"),
                  },
                ]}
              />
            )}
            <ExportUsageButton query={query} span={span} />
          </div>
          <PillButton
            variant="link"
            size="sm"
            icon={Code2}
            onClick={() => setApiGuideOpen(true)}
          >
            {t("luchikey.usageApi.entry")}
          </PillButton>
        </div>
      </div>
      {effectiveView === "table" ? (
        <UsageLogTable logs={logs} sort={sort} onSortChange={onSortChange} />
      ) : (
        <UsageLogList logs={logs} />
      )}
      <UsageApiGuideDialog open={apiGuideOpen} onOpenChange={setApiGuideOpen} />
    </section>
  );
}
