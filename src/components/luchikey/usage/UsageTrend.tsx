import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { UseQueryResult } from "@tanstack/react-query";
import { RotateCw } from "lucide-react";
import {
  ChipGroup,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import type { UsageSnapshot } from "@/lib/api/relayUsage";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  USAGE_METRICS,
  fillBuckets,
  formatMetric,
  metricValue,
  spokenBucketLabel,
  trendBuckets,
  trendRows,
  type UsageMetric,
} from "@/lib/luchikey/usageChart";
import {
  localDaySpan,
  spanDays,
  type DateSpan,
} from "@/lib/luchikey/usageRange";
import { cn } from "@/lib/utils";
import { AccountTrendChart, type TrendChartPoint } from "./AccountTrendChart";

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
  onGranularityChange,
  span,
}: {
  query: UseQueryResult<UsageSnapshot, unknown>;
  granularity: "hour" | "day";
  onGranularityChange: (next: "hour" | "day") => void;
  /** 查的时间段（补空档用） */
  span: DateSpan;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const titleId = useId();
  const [metric, setMetric] = useState<UsageMetric>("cost");
  const trend = query.data?.trend;
  const shownGranularityRef = useRef(granularity);
  const shownSpanRef = useRef(span);
  if (trend && !query.isPlaceholderData) {
    shownGranularityRef.current = granularity;
    shownSpanRef.current = span;
  }
  const activeGranularity = query.isPlaceholderData
    ? shownGranularityRef.current
    : granularity;
  const activeSpan = query.isPlaceholderData ? shownSpanRef.current : span;
  const hourDisabled = spanDays(span) > 7;
  // 换筛选时先留着的旧数据属于上一个时间段：沿用旧数据对应的 span 和 granularity 补齐空桶，避免过渡期间丢桶塌缩
  const buckets = !trend
    ? []
    : trendBuckets(
        activeGranularity === "day" ? localDaySpan(activeSpan) : activeSpan,
        activeGranularity,
        trend.map((point) => point.bucket),
      );
  const filled = trend ? fillBuckets(trend, buckets, emptyPoint) : [];
  const rows: TrendChartPoint[] = trendRows(filled, activeGranularity).map(
    (row) => ({
      ...row,
      detailLabel: spokenBucketLabel(row.key, activeGranularity, locale),
      cacheRatePercent:
        row.cacheRate !== null ? Math.round(row.cacheRate * 1000) / 10 : null,
    }),
  );
  const hasValue = filled.some((point) => metricValue(point, metric) > 0);
  const hasRequests = filled.some((point) => point.requests > 0);
  const hasTokens = filled.some((point) => point.totalTokens > 0);
  const hasAnyUsage =
    hasValue ||
    hasRequests ||
    hasTokens ||
    filled.some((point) => point.actualCost > 0);
  const alternateMetric: UsageMetric | null =
    metric === "cost"
      ? hasTokens
        ? "tokens"
        : hasRequests
          ? "requests"
          : null
      : metric === "tokens"
        ? hasRequests
          ? "requests"
          : null
        : null;
  const every = Math.ceil(rows.length / MAX_SPOKEN_POINTS) || 1;
  const spoken = rows
    .filter((_, index) => index % every === 0)
    .map((row) => {
      const val =
        metric === "cost"
          ? row.actualCost
          : metric === "tokens"
            ? row.totalTokens
            : row.requests;
      return `${row.detailLabel} ${formatMetric(val, metric, locale)}`;
    })
    .join(t("luchikey.home.weekListSeparator"));

  return (
    <section
      aria-labelledby={titleId}
      aria-busy={query.isFetching || undefined}
      className="lk-panel flex min-w-0 flex-col gap-3 px-[18px] pb-3 pt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2
            id={titleId}
            className="m-0 text-[14px] font-extrabold leading-5 text-[var(--lk-ink-1)]"
          >
            {t("luchikey.usage.trend.title")}
          </h2>
          <div
            role="group"
            aria-label={t("luchikey.usageCharts.granularityLabel")}
            className="flex items-center gap-1"
          >
            {(["hour", "day"] as const).map((g) => {
              const selected = activeGranularity === g;
              const disabled = g === "hour" && hourDisabled;
              return (
                <button
                  key={g}
                  type="button"
                  aria-pressed={selected}
                  aria-disabled={disabled || undefined}
                  title={
                    disabled ? t("luchikey.usageCharts.hourTooLong") : undefined
                  }
                  onClick={() => {
                    if (!disabled && !selected) onGranularityChange(g);
                  }}
                  className={cn(
                    "lk-choice inline-flex h-7 shrink-0 select-none items-center justify-center whitespace-nowrap rounded-full px-2.5 text-caption",
                    selected
                      ? "bg-[var(--lk-navy)] font-bold text-[var(--lk-navy-fg)]"
                      : "bg-[var(--lk-fill)] font-semibold text-[var(--lk-ink-2)] hover:bg-[var(--lk-fill-hover)] hover:text-[var(--lk-ink-1)]",
                    disabled &&
                      "cursor-not-allowed opacity-50 hover:bg-[var(--lk-fill)]",
                  )}
                >
                  {g === "hour"
                    ? t("luchikey.usage.trend.byHour")
                    : t("luchikey.usage.trend.byDay")}
                </button>
              );
            })}
          </div>
        </div>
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
          <AccountTrendChart
            rows={rows}
            metric={metric}
            ariaLabel={t("luchikey.usage.trend.summary", {
              metric: t(`luchikey.usage.metric.${metric}`),
              points: spoken,
            })}
          />
        ) : hasAnyUsage ? (
          <div className="flex min-h-[150px] flex-col items-center justify-center gap-2 text-center">
            <p className="m-0 text-[12.5px] text-[var(--lk-ink-3)]">
              {metric === "cost"
                ? t("luchikey.usage.trend.zeroCost", {
                    defaultValue:
                      "这段时间有使用记录，但实际花费为 $0（如免费模型或未产生扣费）",
                  })
                : t("luchikey.usage.trend.zeroMetric", {
                    metric: t(`luchikey.usage.metric.${metric}`),
                    defaultValue:
                      "这段时间有使用记录，但当前指标（{{metric}}）为 0",
                  })}
            </p>
            {alternateMetric && (
              <PillButton
                variant="link"
                size="sm"
                onClick={() => setMetric(alternateMetric)}
              >
                {t("luchikey.usage.trend.switchMetric", {
                  metric: t(`luchikey.usage.metric.${alternateMetric}`),
                  defaultValue: "查看{{metric}}",
                })}
              </PillButton>
            )}
          </div>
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
