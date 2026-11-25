import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { SegmentedSwitch } from "@/components/luchikey/kit";
import type { UsageQuery } from "@/lib/api/relayUsage";
import type { DateSpan } from "@/lib/luchikey/usageRange";
import { ErrorRequestList } from "./ErrorRequestList";
import { ExportUsageButton } from "./ExportUsageButton";
import { UsageLogList, type UsageLogsQuery } from "./UsageLogList";
import { useErrorRequestsVisible } from "./useAccountUsage";

type RecordsTab = "logs" | "errors";

/**
 * 记录：明细（可以导出 CSV）和错误请求（网站开放了才有这一栏）。
 * 时间段和 Key 筛选跟着页面上面的筛选走。
 */
export function UsageRecords({
  query,
  logs,
  span,
}: {
  query: UsageQuery | null;
  logs: UsageLogsQuery;
  span: DateSpan | null;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const errorsVisible = useErrorRequestsVisible();
  const [tab, setTab] = useState<RecordsTab>("logs");
  const current: RecordsTab = errorsVisible ? tab : "logs";

  return (
    <section
      aria-labelledby={titleId}
      className="lk-panel flex min-w-0 flex-col gap-3 px-[18px] pb-4 pt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h2
            id={titleId}
            className="m-0 text-[14px] font-extrabold leading-5 text-[var(--lk-ink-1)]"
          >
            {t("luchikey.usage.records.label")}
          </h2>
          {errorsVisible && (
            <SegmentedSwitch<RecordsTab>
              ariaLabel={t("luchikey.usage.records.label")}
              value={current}
              onChange={setTab}
              options={[
                { value: "logs", label: t("luchikey.usage.records.logs") },
                { value: "errors", label: t("luchikey.usage.records.errors") },
              ]}
            />
          )}
        </div>
        {/* 切到「错误请求」时只藏起来：正在导出的不能因为换一栏就停了 */}
        <div hidden={current !== "logs"}>
          <ExportUsageButton query={query} span={span} />
        </div>
      </div>
      {current === "logs" ? (
        <UsageLogList logs={logs} />
      ) : (
        <ErrorRequestList base={query} />
      )}
    </section>
  );
}
