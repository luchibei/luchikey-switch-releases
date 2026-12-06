import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { UseQueryResult } from "@tanstack/react-query";
import { RotateCw } from "lucide-react";
import {
  BarChart,
  ChipGroup,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import type { UsageSnapshot } from "@/lib/api/relayUsage";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  USAGE_METRICS,
  bucketLabel,
  fillBuckets,
  formatAxis,
  formatMetric,
  metricValue,
  spokenBucketLabel,
  trendBuckets,
  type UsageMetric,
} from "@/lib/luchikey/usageChart";
import type { DateSpan } from "@/lib/luchikey/usageRange";

/** 读屏那一句最多念几个点 */
const MAX_SPOKEN_POINTS = 62;

type TrendPoint = UsageSnapshot["trend"][number];

/** 网关没给的桶 = 那段时间没有用量 */
const emptyPoint = (bucket: string): TrendPoint => ({
  bucket,
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheCreationTokens: 0,
  cacheReadTokens: 0,
  totalTokens: 0,
  standardCost: 0,
  actualCost: 0,
});

/**
 * 趋势：花费 / tokens / 请求按小时或按天的柱状图。没有用量的天 / 小时补成 0，
 * 不然只用了几天也会画成挨着的几根柱子，看不出中间空着。
 */
export function UsageTrend({
  query,
  granularity,
  span,
}: {
  query: UseQueryResult<UsageSnapshot, unknown>;
  granularity: "hour" | "day";
  /** 查的时间段（补空档用） */
  span: DateSpan;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const titleId = useId();
  const [metric, setMetric] = useState<UsageMetric>("cost");
  const trend = query.data?.trend;
  const shownGranularityRef = useRef(granularity);
  if (trend && !query.isPlaceholderData) {
    shownGranularityRef.current = granularity;
  }
  const subtitleGranularity = query.isPlaceholderData
    ? shownGranularityRef.current
    : granularity;
  // 换筛选时先留着的旧数据属于上一个时间段：不按新时间段补（不然新旧两段混在一张图里）
  const buckets =
    !trend || query.isPlaceholderData
      ? []
      : trendBuckets(
          span,
          granularity,
          trend.map((point) => point.bucket),
        );
  const filled = trend ? fillBuckets(trend, buckets, emptyPoint) : [];
  // 横轴写短的「11/28」，详情行和读屏写完整的「11月28日」
  const points = filled.map((point) => ({
    key: point.bucket,
    label: bucketLabel(point.bucket, granularity),
    detailLabel: spokenBucketLabel(point.bucket, granularity, locale),
    value: metricValue(point, metric),
  }));
  const hasValue = points.some((point) => point.value > 0);
  const every = Math.ceil(points.length / MAX_SPOKEN_POINTS) || 1;
  const spoken = points
    .filter((_, index) => index % every === 0)
    .map(
      (point) =>
        `${point.detailLabel} ${formatMetric(point.value, metric, locale)}`,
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
            {subtitleGranularity === "hour"
              ? t("luchikey.usage.trend.byHour")
              : t("luchikey.usage.trend.byDay")}
          </span>
        </h2>
        <ChipGroup
          ariaLabel={t("luchikey.usage.trend.metricLabel")}
          value={metric}
          onChange={setMetric}
          options={USAGE_METRICS.map((value) => ({
            value,
            label: t(`luchikey.usage.metric.${value}`),
          }))}
        />
      </div>
      {trend && query.isError && (
        <div className="mb-3 flex flex-wrap items-center gap-3">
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
      )}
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
