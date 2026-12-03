import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RotateCw } from "lucide-react";
import {
  PillButton,
  SegmentedSwitch,
  StatTile,
} from "@/components/luchikey/kit";
import {
  V2_MONITOR_RANGES,
  type V2MatrixData,
  type V2MonitorRange,
} from "@/lib/api/relayStatus";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { cn } from "@/lib/utils";
import { V2ErrorsList, V2ModelsTable } from "./V2Breakdowns";
import { V2MatrixView } from "./V2MatrixView";
import {
  useV2Errors,
  useV2Models,
  useV2RangeMatrix,
  useV2Snapshot,
} from "./statusRangeQueries";
import { formatLatency, formatRatio, rangeLabel } from "./statusFormat";

type V2View = "groups" | "models" | "errors";

/**
 * 渠道状态 V2：时间范围（90 分钟 / 24 小时 / 7 天 / 30 天，和网页控制台一样）+ 整体指标
 * （成功率、首字、缓存命中率）+ 三个视图（按分组、按模型、错误分布）。90 分钟的分组数据
 * 直接用首页那份（不重复请求），其余范围和视图按需再取。
 */
export function V2Section({
  liveMatrix,
  locale,
  onReportIssue,
}: {
  liveMatrix: V2MatrixData;
  locale: string;
  onReportIssue?: (name: string) => void;
}) {
  const { t } = useTranslation();
  const [range, setRange] = useState<V2MonitorRange>("90m");
  const [view, setView] = useState<V2View>("groups");
  const rangeMatrix = useV2RangeMatrix(range, view === "groups");
  const snapshot = useV2Snapshot(range, true);
  const models = useV2Models(range, view === "models");
  const errors = useV2Errors(range, view === "errors");

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedSwitch<V2MonitorRange>
          ariaLabel={t("luchikey.status.range.label")}
          value={range}
          onChange={setRange}
          busyValue={
            snapshot.isFetching || rangeMatrix.isFetching ? range : null
          }
          options={V2_MONITOR_RANGES.map((value) => ({
            value,
            label: rangeLabel(t, value),
          }))}
        />
        <SegmentedSwitch<V2View>
          ariaLabel={t("luchikey.status.views.label")}
          value={view}
          onChange={setView}
          options={[
            { value: "groups", label: t("luchikey.status.views.groups") },
            { value: "models", label: t("luchikey.status.views.models") },
            { value: "errors", label: t("luchikey.status.views.errors") },
          ]}
        />
      </div>

      <SnapshotTiles query={snapshot} range={range} />

      {view === "groups" && (
        <GroupsView
          range={range}
          liveMatrix={liveMatrix}
          query={rangeMatrix}
          locale={locale}
          onReportIssue={onReportIssue}
        />
      )}
      {view === "models" && <V2ModelsTable query={models} range={range} />}
      {view === "errors" && <V2ErrorsList query={errors} range={range} />}
    </div>
  );
}

function SnapshotTiles({
  query,
  range,
}: {
  query: ReturnType<typeof useV2Snapshot>;
  range: V2MonitorRange;
}) {
  const { t } = useTranslation();
  const data = query.data;
  if (!data) {
    // 汇总取不到时不挡住下面的分组（各分组自己有指标）
    return query.isLoading ? (
      <div
        aria-hidden="true"
        className="grid grid-cols-3 gap-3 rounded-[22px] bg-[var(--lk-fill)] p-3"
      >
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="h-[84px] rounded-[17px] bg-[var(--lk-page)] motion-safe:animate-pulse"
          />
        ))}
      </div>
    ) : null;
  }
  const has = data.metrics.hasSamples;
  return (
    <section
      aria-label={t("luchikey.status.metrics.summary", {
        range: rangeLabel(t, range),
      })}
      aria-busy={query.isPlaceholderData}
      className={cn(
        "lk-panel grid grid-cols-3 gap-3 rounded-[22px] p-3 motion-safe:transition-opacity",
        query.isPlaceholderData && "opacity-60",
      )}
    >
      <StatTile
        label={t("luchikey.status.metrics.successRate")}
        value={has ? formatRatio(1 - data.metrics.errorRate) : "—"}
        hint={
          has
            ? t("luchikey.status.metrics.errorRateValue", {
                value: formatRatio(data.metrics.errorRate),
              })
            : undefined
        }
      />
      <StatTile
        label={t("luchikey.status.metrics.ttftP50")}
        value={formatLatency(data.metrics.ttft?.p50Ms)}
        hint={
          data.metrics.ttft?.p90Ms
            ? t("luchikey.status.metrics.p90Value", {
                value: formatLatency(data.metrics.ttft.p90Ms),
              })
            : undefined
        }
      />
      <StatTile
        label={t("luchikey.status.metrics.cacheRate")}
        value={has ? formatRatio(data.metrics.cacheRate) : "—"}
        hint={rangeLabel(t, range)}
      />
    </section>
  );
}

function GroupsView({
  range,
  liveMatrix,
  query,
  locale,
  onReportIssue,
}: {
  range: V2MonitorRange;
  liveMatrix: V2MatrixData;
  query: ReturnType<typeof useV2RangeMatrix>;
  locale: string;
  onReportIssue?: (name: string) => void;
}) {
  const { t } = useTranslation();
  if (range === "90m") {
    return (
      <V2MatrixView
        data={liveMatrix}
        range={range}
        locale={locale}
        onReportIssue={onReportIssue}
      />
    );
  }
  if (query.isError && !query.data) {
    return (
      <div className="lk-row flex flex-wrap items-center justify-between gap-3 rounded-[20px] p-4 text-[13px] text-[var(--lk-ink-1)]">
        <span>
          {t("luchikey.status.errors.loadFailed", {
            error: relayErrorMessage(t, query.error),
          })}
        </span>
        <PillButton
          size="sm"
          variant="outline"
          icon={RotateCw}
          loading={query.isFetching}
          onClick={() => void query.refetch()}
        >
          {t("luchikey.status.retry")}
        </PillButton>
      </div>
    );
  }
  if (!query.data) {
    return (
      <div
        role="status"
        aria-label={t("luchikey.status.loadingDetail")}
        className="flex flex-col gap-3"
      >
        {[0, 1].map((i) => (
          <div
            key={i}
            className="lk-row h-24 rounded-[20px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
          />
        ))}
      </div>
    );
  }
  return (
    <div
      aria-busy={query.isPlaceholderData}
      className={cn(
        "motion-safe:transition-opacity",
        query.isPlaceholderData && "opacity-60",
      )}
    >
      <V2MatrixView
        data={query.data}
        range={range}
        locale={locale}
        onReportIssue={onReportIssue}
      />
    </div>
  );
}
