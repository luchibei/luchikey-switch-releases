import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { UseQueryResult } from "@tanstack/react-query";
import { RotateCw } from "lucide-react";
import {
  BarChart,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import type { UsageSnapshot } from "@/lib/api/relayUsage";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  USAGE_METRICS,
  bucketLabel,
  formatAxis,
  formatMetric,
  metricValue,
  type UsageMetric,
} from "@/lib/luchikey/usageChart";
import { ChipGroup } from "./ChipGroup";

/** 读屏那一句最多念几个点 */
const MAX_SPOKEN_POINTS = 62;

/** 趋势：花费 / tokens / 请求按小时或按天的柱状图 */
export function UsageTrend({
  query,
  granularity,
}: {
  query: UseQueryResult<UsageSnapshot, unknown>;
  granularity: "hour" | "day";
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const titleId = useId();
  const [metric, setMetric] = useState<UsageMetric>("cost");
  const trend = query.data?.trend;
  const points = (trend ?? []).map((point) => ({
    key: point.bucket,
    label: bucketLabel(point.bucket, granularity),
    value: metricValue(point, metric),
  }));
  const hasValue = points.some((point) => point.value > 0);
  const every = Math.ceil(points.length / MAX_SPOKEN_POINTS) || 1;
  const spoken = points
    .filter((_, index) => index % every === 0)
    .map(
      (point) => `${point.label} ${formatMetric(point.value, metric, locale)}`,
    )
    .join(t("luchikey.home.weekListSeparator"));

  return (
    <section
      aria-labelledby={titleId}
      aria-busy={query.isFetching || undefined}
      className="lk-panel flex min-w-0 flex-col gap-3 px-[18px] pb-3 pt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id={titleId}
          className="m-0 text-[14px] font-extrabold leading-5 text-[var(--lk-ink-1)]"
        >
          {t("luchikey.usage.trend.title")}
          <span className="ms-2 text-[12px] font-semibold text-[var(--lk-ink-3)]">
            {granularity === "hour"
              ? t("luchikey.usage.trend.byHour")
              : t("luchikey.usage.trend.byDay")}
          </span>
        </h2>
        <ChipGroup
          label={t("luchikey.usage.trend.metricLabel")}
          value={metric}
          onChange={setMetric}
          options={USAGE_METRICS.map((value) => ({
            value,
            label: t(`luchikey.usage.metric.${value}`),
          }))}
        />
      </div>
      {trend ? (
        hasValue ? (
          <BarChart
            points={points}
            formatValue={(value) => formatMetric(value, metric, locale)}
            formatTick={(value) => formatAxis(value, metric, locale)}
            integer={metric !== "cost"}
            ariaLabel={t("luchikey.usage.trend.summary", {
              metric: t(`luchikey.usage.metric.${metric}`),
              points: spoken,
            })}
          />
        ) : (
          <p className="m-0 flex min-h-[150px] items-center justify-center text-[12.5px] text-[var(--lk-ink-3)]">
            {t("luchikey.usage.trend.empty")}
          </p>
        )
      ) : query.isError ? (
        <div className="flex min-h-[150px] flex-col items-start justify-center gap-2">
          <FormErrorAlert>
            {t("luchikey.usage.chartFailed", {
              error: relayErrorMessage(t, query.error),
            })}
          </FormErrorAlert>
          <PillButton
            variant="outline"
            size="sm"
            icon={RotateCw}
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {t("luchikey.home.retry")}
          </PillButton>
        </div>
      ) : (
        <div
          aria-hidden="true"
          className="h-[150px] rounded-[14px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
        />
      )}
    </section>
  );
}
