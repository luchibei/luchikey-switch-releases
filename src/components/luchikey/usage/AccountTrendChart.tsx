import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatCount } from "@/lib/luchikey/format";
import {
  formatAxis,
  formatMetric,
  type TrendRow,
  type UsageMetric,
} from "@/lib/luchikey/usageChart";
import {
  formatCost,
  formatPercent,
  formatTokens,
} from "@/lib/luchikey/usageFormat";
import { cn } from "@/lib/utils";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";

const AXIS_TICK = { fill: "var(--lk-ink-3)", fontSize: 11 } as const;

type TokenSeriesKey = "input" | "output" | "cacheWrite" | "cacheRead";

const TOKEN_SERIES: ReadonlyArray<{
  key: TokenSeriesKey;
  color: string;
  labelKey: string;
}> = [
  {
    key: "input",
    color: "var(--lk-status-info-dot)",
    labelKey: "luchikey.usageCharts.series.input",
  },
  {
    key: "output",
    color: "var(--lk-status-ok-dot)",
    labelKey: "luchikey.usageCharts.series.output",
  },
  {
    key: "cacheWrite",
    color: "var(--lk-status-warn-dot)",
    labelKey: "luchikey.usageCharts.series.cacheWrite",
  },
  {
    key: "cacheRead",
    color: "var(--lk-status-cyan-dot)",
    labelKey: "luchikey.usageCharts.series.cacheRead",
  },
];

export interface TrendChartPoint extends TrendRow {
  detailLabel: string;
  cacheRatePercent: number | null;
}

/**
 * 用量趋势图：花费/请求画单柱，Tokens 画输入/输出/写缓存/读缓存四段堆叠 + 缓存命中率折线。
 */
export function AccountTrendChart({
  rows,
  metric,
  ariaLabel,
}: {
  rows: readonly TrendChartPoint[];
  metric: UsageMetric;
  ariaLabel: string;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const reducedMotion = usePrefersReducedMotion();
  const [visibleTokens, setVisibleTokens] = useState<
    Record<TokenSeriesKey, boolean>
  >({
    input: true,
    output: true,
    cacheWrite: true,
    cacheRead: true,
  });
  const [showRate, setShowRate] = useState(true);

  const activeTokenKeys = TOKEN_SERIES.filter((s) => visibleTokens[s.key]);
  const onlyOneTokenLeft = activeTokenKeys.length <= 1;

  const chartData = useMemo(() => [...rows], [rows]);
  const chartMargin = useMemo(
    () => ({
      top: 6,
      right: metric === "tokens" && showRate ? 4 : 8,
      left: 0,
      bottom: 0,
    }),
    [metric, showRate],
  );
  const formatLeftTick = useCallback(
    (value: number) => formatAxis(value, metric, locale),
    [metric, locale],
  );
  const formatRateTick = useCallback((value: number) => `${value}%`, []);
  const renderTooltip = useCallback(
    ({
      active,
      payload,
    }: {
      active?: boolean;
      payload?: ReadonlyArray<{ payload?: unknown }>;
    }) => {
      if (!active || !payload?.length) return null;
      const row = payload[0]?.payload as TrendChartPoint | undefined;
      if (!row) return null;
      return (
        <TrendTooltip
          row={row}
          metric={metric}
          visibleTokens={visibleTokens}
          showRate={showRate}
          locale={locale}
        />
      );
    },
    [metric, visibleTokens, showRate, locale],
  );

  const toggleTokenSeries = (key: TokenSeriesKey) => {
    setVisibleTokens((prev) => {
      const currentlyOn = prev[key];
      const onCount = TOKEN_SERIES.filter((s) => prev[s.key]).length;
      if (currentlyOn && onCount <= 1) return prev;
      return { ...prev, [key]: !currentlyOn };
    });
  };

  return (
    <div className="flex flex-col gap-2">
      {metric === "tokens" && (
        <div
          role="group"
          aria-label={t("luchikey.usageCharts.legendLabel")}
          className="flex flex-wrap items-center gap-1.5"
        >
          {TOKEN_SERIES.map((series) => {
            const pressed = visibleTokens[series.key];
            const disabled = pressed && onlyOneTokenLeft;
            return (
              <button
                key={series.key}
                type="button"
                aria-pressed={pressed}
                disabled={disabled}
                title={disabled ? t("luchikey.usageCharts.keepOne") : undefined}
                onClick={() => toggleTokenSeries(series.key)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border border-[var(--lk-line)] px-2.5 py-0.5 text-[11.5px] font-semibold transition-opacity",
                  pressed
                    ? "bg-[var(--lk-fill)] text-[var(--lk-ink-1)]"
                    : "bg-transparent text-[var(--lk-ink-3)] opacity-55",
                  disabled && "cursor-not-allowed",
                )}
              >
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: series.color }}
                />
                <span>{t(series.labelKey)}</span>
              </button>
            );
          })}
          <button
            type="button"
            aria-pressed={showRate}
            onClick={() => setShowRate((v) => !v)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border border-[var(--lk-line)] px-2.5 py-0.5 text-[11.5px] font-semibold transition-opacity",
              showRate
                ? "bg-[var(--lk-fill)] text-[var(--lk-ink-1)]"
                : "bg-transparent text-[var(--lk-ink-3)] opacity-55",
            )}
          >
            <span
              aria-hidden="true"
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: "var(--lk-badge-purple-fg)" }}
            />
            <span>{t("luchikey.usageCharts.series.cacheRate")}</span>
          </button>
        </div>
      )}

      <div
        role="img"
        aria-label={ariaLabel}
        className="h-[200px] w-full min-w-0"
      >
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={chartData} margin={chartMargin}>
            <CartesianGrid
              vertical={false}
              stroke="var(--lk-chart-grid)"
              strokeDasharray="3 3"
            />
            <XAxis
              dataKey="label"
              interval="preserveStartEnd"
              minTickGap={24}
              tick={AXIS_TICK}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              yAxisId="left"
              width={48}
              tick={AXIS_TICK}
              axisLine={false}
              tickLine={false}
              tickFormatter={formatLeftTick}
            />
            {metric === "tokens" && showRate && (
              <YAxis
                yAxisId="rate"
                orientation="right"
                domain={[0, 100]}
                width={38}
                tick={AXIS_TICK}
                axisLine={false}
                tickLine={false}
                tickFormatter={formatRateTick}
              />
            )}
            <Tooltip content={renderTooltip} />
            {metric === "cost" && (
              <Bar
                yAxisId="left"
                dataKey="actualCost"
                fill="var(--lk-chart-past)"
                radius={[3, 3, 0, 0]}
                isAnimationActive={!reducedMotion}
              />
            )}
            {metric === "requests" && (
              <Bar
                yAxisId="left"
                dataKey="requests"
                fill="var(--lk-chart-past)"
                radius={[3, 3, 0, 0]}
                isAnimationActive={!reducedMotion}
              />
            )}
            {metric === "tokens" &&
              activeTokenKeys.map((series) => (
                <Bar
                  key={series.key}
                  yAxisId="left"
                  dataKey={series.key}
                  stackId="tokens"
                  fill={series.color}
                  isAnimationActive={!reducedMotion}
                />
              ))}
            {metric === "tokens" && showRate && (
              <Line
                yAxisId="rate"
                type="monotone"
                dataKey="cacheRatePercent"
                stroke="var(--lk-badge-purple-fg)"
                strokeWidth={2}
                strokeDasharray="4 3"
                dot={false}
                connectNulls={false}
                isAnimationActive={!reducedMotion}
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <table className="sr-only">
        <caption>{t("luchikey.usageCharts.tableCaption")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("luchikey.usageDetail.table.time")}</th>
            {metric === "cost" && (
              <>
                <th scope="col">
                  {t("luchikey.usageCharts.breakdown.colActual")}
                </th>
                <th scope="col">
                  {t("luchikey.usageCharts.breakdown.colStandard")}
                </th>
                <th scope="col">
                  {t("luchikey.usageCharts.breakdown.colRequests")}
                </th>
              </>
            )}
            {metric === "requests" && (
              <>
                <th scope="col">
                  {t("luchikey.usageCharts.breakdown.colRequests")}
                </th>
                <th scope="col">
                  {t("luchikey.usageCharts.breakdown.colActual")}
                </th>
              </>
            )}
            {metric === "tokens" && (
              <>
                {activeTokenKeys.map((s) => (
                  <th key={s.key} scope="col">
                    {t(s.labelKey)}
                  </th>
                ))}
                <th scope="col">{t("luchikey.usageDetail.totalTokens")}</th>
                {showRate && (
                  <th scope="col">
                    {t("luchikey.usageCharts.series.cacheRate")}
                  </th>
                )}
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <td>{row.detailLabel}</td>
              {metric === "cost" && (
                <>
                  <td>{formatMetric(row.actualCost, "cost", locale)}</td>
                  <td>{formatMetric(row.standardCost, "cost", locale)}</td>
                  <td>{formatCount(row.requests, locale)}</td>
                </>
              )}
              {metric === "requests" && (
                <>
                  <td>{formatCount(row.requests, locale)}</td>
                  <td>{formatMetric(row.actualCost, "cost", locale)}</td>
                </>
              )}
              {metric === "tokens" && (
                <>
                  {activeTokenKeys.map((s) => (
                    <td key={s.key}>{formatTokens(row[s.key], locale)}</td>
                  ))}
                  <td>{formatTokens(row.totalTokens, locale)}</td>
                  {showRate && <td>{formatPercent(row.cacheRate, locale)}</td>}
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TrendTooltip({
  row,
  metric,
  visibleTokens,
  showRate,
  locale,
}: {
  row: TrendChartPoint;
  metric: UsageMetric;
  visibleTokens: Record<TokenSeriesKey, boolean>;
  showRate: boolean;
  locale: string;
}) {
  const { t } = useTranslation();
  const fmtCost = (v: number) => formatCost(v, v < 1 ? 4 : 2, locale);

  return (
    <div className="lk-num flex flex-col gap-1 rounded-xl border border-[var(--lk-line)] bg-[var(--lk-panel)] px-3 py-2 text-[12px] text-[var(--lk-ink-1)] shadow-v7-lg">
      <div className="font-bold">{row.detailLabel}</div>
      {metric === "cost" && (
        <>
          <div>
            {t("luchikey.usageCharts.tip.actual", {
              value: fmtCost(row.actualCost),
            })}
          </div>
          <div className="text-[var(--lk-ink-3)]">
            {t("luchikey.usageCharts.tip.standard", {
              value: fmtCost(row.standardCost),
            })}
          </div>
          <div className="text-[var(--lk-ink-3)]">
            {t("luchikey.usageCharts.tip.requests", {
              value: formatCount(row.requests, locale),
            })}
          </div>
        </>
      )}
      {metric === "requests" && (
        <>
          <div>
            {t("luchikey.usageCharts.tip.requests", {
              value: formatCount(row.requests, locale),
            })}
          </div>
          <div className="text-[var(--lk-ink-3)]">
            {t("luchikey.usageCharts.tip.actual", {
              value: fmtCost(row.actualCost),
            })}
          </div>
        </>
      )}
      {metric === "tokens" && (
        <>
          {TOKEN_SERIES.filter((s) => visibleTokens[s.key]).map((s) => (
            <div
              key={s.key}
              className="flex items-center justify-between gap-3"
            >
              <span className="flex items-center gap-1.5 text-[var(--lk-ink-2)]">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: s.color }}
                />
                {t(s.labelKey)}
              </span>
              <span>{formatTokens(row[s.key], locale)}</span>
            </div>
          ))}
          <div className="border-t border-[var(--lk-line)] pt-1 font-semibold">
            {t("luchikey.usageCharts.tip.total", {
              value: formatTokens(row.totalTokens, locale),
            })}
          </div>
          {showRate && row.cacheRate !== null && (
            <div className="text-[var(--lk-ink-2)]">
              {t("luchikey.usageCharts.tip.cacheRate", {
                value: formatPercent(row.cacheRate, locale),
              })}
            </div>
          )}
          <div className="text-[var(--lk-ink-3)]">
            {t("luchikey.usageCharts.tip.actualStandard", {
              actual: fmtCost(row.actualCost),
              standard: fmtCost(row.standardCost),
            })}
          </div>
        </>
      )}
    </div>
  );
}
