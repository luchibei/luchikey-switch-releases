import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw } from "lucide-react";
import {
  ChipGroup,
  LineChart,
  PillButton,
  type LinePoint,
} from "@/components/luchikey/kit";
import type {
  V2Bucket,
  V2MonitorRange,
  V2SnapshotData,
} from "@/lib/api/relayStatus";
import { cn } from "@/lib/utils";
import { V2EmptyState, V2LoadError, type V2EmptyContext } from "./V2Breakdowns";
import {
  formatClock,
  formatDayClock,
  formatLatency,
  formatMonitorPercent,
  formatMonthDay,
  granularityLabel,
  rangeLabel,
} from "./statusFormat";
import {
  hasTrendPoints,
  trendScale,
  trendValue,
  type TrendMetric,
} from "./v2TrendScale";

const METRICS: readonly TrendMetric[] = ["errorRate", "ttft", "cache"];

interface SnapshotQuery {
  data?: V2SnapshotData;
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
  isPlaceholderData: boolean;
  error: unknown;
  refetch: () => unknown;
}

function formatMetric(metric: TrendMetric, value: number | null): string {
  if (value === null) return "—";
  return metric === "ttft" ? formatLatency(value) : formatMonitorPercent(value);
}

/** 回填中、真正有数据的起点之前的桶（涂灰） */
function shadeIndex(data: V2SnapshotData): number | undefined {
  const { coverage } = data;
  if (!coverage.bootstrap?.active || !coverage.coverageStart) return undefined;
  const start = Date.parse(coverage.coverageStart);
  if (!Number.isFinite(start) || start <= Date.parse(coverage.requestedStart)) {
    return undefined;
  }
  const index = data.trend.findIndex((b) => Date.parse(b.bucketStart) >= start);
  return index > 0 ? index : undefined;
}

/**
 * 趋势：错误率 / 首字 P50 / 缓存命中率三选一画一条线（窄窗口里双轴难读）。数据就是已在
 * 轮询的汇总里的 trend，不多发请求；没有样本的桶断线，不画成 0。
 */
export function V2TrendView({
  query,
  range,
  locale,
  ctx,
}: {
  query: SnapshotQuery;
  range: V2MonitorRange;
  locale: string;
  ctx: V2EmptyContext;
}) {
  const { t } = useTranslation();
  const [metric, setMetric] = useState<TrendMetric>("errorRate");
  const data = query.data;
  if (!data) {
    if (query.isError) {
      return (
        <V2LoadError
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      );
    }
    return (
      <div
        role="status"
        aria-label={t("luchikey.status.loadingDetail")}
        className="lk-row h-[240px] rounded-[20px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
      />
    );
  }
  const hasTraffic = data.trend.some((b) => b.metrics.hasSamples);
  const hasPoints = hasTrendPoints(data.trend, metric);
  const empty = !hasPoints;
  const ttftNoSamples = hasTraffic && metric === "ttft" && !hasPoints;
  const zhLocale = locale.toLowerCase().startsWith("zh");
  const granularity = granularityLabel(t, data.coverage.bucketSeconds);
  const metricTitle = t("luchikey.statusV2.trend.title", {
    metric: t(`luchikey.statusV2.trend.${metric}`),
  });
  return (
    <section
      aria-label={metricTitle}
      aria-busy={query.isPlaceholderData}
      className={cn(
        "lk-row flex flex-col gap-3 rounded-[20px] p-4 motion-safe:transition-opacity",
        query.isPlaceholderData && "opacity-60",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 flex items-center gap-2 text-[13.5px] font-bold text-[var(--lk-ink-1)]">
          {metricTitle}
          {granularity && (
            <span className="rounded-full bg-[var(--lk-fill)] px-2 py-0.5 text-[11px] font-semibold text-[var(--lk-ink-3)]">
              {granularity}
            </span>
          )}
        </h3>
        <ChipGroup<TrendMetric>
          ariaLabel={t("luchikey.statusV2.trend.metricLabel")}
          value={metric}
          onChange={setMetric}
          options={METRICS.map((value) => ({
            value,
            label: t(`luchikey.statusV2.trend.${value}`),
          }))}
        />
      </div>
      {empty ? (
        ctx.bootstrapping ? (
          <V2EmptyState ctx={ctx} />
        ) : (
          <div className="flex flex-col items-center gap-1.5 py-8 text-center">
            <p className="m-0 text-[13.5px] font-bold text-[var(--lk-ink-1)]">
              {ttftNoSamples
                ? t("luchikey.statusV2.trend.ttftEmptyTitle", {
                    defaultValue: zhLocale
                      ? "当前窗口暂无首字耗时数据"
                      : "No time-to-first-token data in this range",
                  })
                : t("luchikey.statusV2.trend.emptyTitle")}
            </p>
            <p className="m-0 text-[12.5px] text-[var(--lk-ink-3)]">
              {ttftNoSamples
                ? t("luchikey.statusV2.trend.ttftEmptyHint", {
                    defaultValue: zhLocale
                      ? "非流式请求不统计首字 P50，可切换查看错误率或缓存命中率"
                      : "Non-streaming requests do not report TTFT P50; switch to error rate or cache hit rate instead",
                  })
                : t("luchikey.statusV2.trend.emptyHint")}
            </p>
            {ctx.filtered && (
              <div className="mt-1.5">
                <PillButton
                  size="sm"
                  variant="muted"
                  icon={RotateCcw}
                  onClick={ctx.onReset}
                >
                  {t("luchikey.statusV2.filters.reset")}
                </PillButton>
              </div>
            )}
          </div>
        )
      ) : (
        <TrendChart data={data} metric={metric} range={range} locale={locale} />
      )}
    </section>
  );
}

function TrendChart({
  data,
  metric,
  range,
  locale,
}: {
  data: V2SnapshotData;
  metric: TrendMetric;
  range: V2MonitorRange;
  locale: string;
}) {
  const { t } = useTranslation();
  const short =
    data.coverage.bucketSeconds > 0 && data.coverage.bucketSeconds < 43_200;
  const points: LinePoint[] = data.trend.map((bucket) => ({
    key: bucket.bucketStart,
    label: formatDayClock(bucket.bucketStart, locale),
    axisLabel: short
      ? formatClock(bucket.bucketStart, locale)
      : formatMonthDay(bucket.bucketStart, locale),
    value: trendValue(bucket, metric),
  }));
  const values = points.flatMap((p) => (p.value === null ? [] : [p.value]));
  const scale = trendScale(metric, values);
  const metricName = t(`luchikey.statusV2.trend.${metric}`);
  const describe = (index: number) =>
    describeBucket(t, data.trend[index], points[index].label);
  return (
    <LineChart
      points={points}
      yMax={scale.top}
      ticks={scale.ticks}
      formatTick={(v) =>
        v === 0 ? (metric === "ttft" ? "0" : "0%") : formatMetric(metric, v)
      }
      describe={describe}
      ariaLabel={t("luchikey.statusV2.trend.aria", {
        range: rangeLabel(t, range),
        metric: metricName,
        max: formatMetric(metric, values.length ? Math.max(...values) : null),
        min: formatMetric(metric, values.length ? Math.min(...values) : null),
      })}
      shadeBefore={shadeIndex(data)}
      shadeLabel={t("luchikey.statusV2.trend.backfilling")}
      table={{
        caption: t("luchikey.statusV2.trend.tableCaption", {
          metric: metricName,
        }),
        timeHeader: t("luchikey.statusV2.trend.time"),
        valueHeader: metricName,
        format: (v) => formatMetric(metric, v),
      }}
    />
  );
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 详情行：「12/03 10:05 · 错误率 0.4% · 首字 P50 820 ms · 缓存命中率 63.2%」 */
function describeBucket(t: Translate, bucket: V2Bucket, time: string): string {
  const m = bucket.metrics;
  if (!m.hasSamples) return t("luchikey.statusV2.trend.noTraffic", { time });
  return [
    time,
    `${t("luchikey.statusV2.trend.errorRate")} ${formatMonitorPercent(m.errorRate)}`,
    `${t("luchikey.statusV2.trend.ttft")} ${formatLatency(m.ttft?.p50Ms)}`,
    `${t("luchikey.statusV2.trend.cache")} ${formatMonitorPercent(m.cacheRate)}`,
  ].join(" · ");
}
