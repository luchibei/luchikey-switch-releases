import { memo, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Activity } from "lucide-react";
import { StatusPill } from "@/components/luchikey/kit";
import {
  fetchGroupPerformance,
  type PlazaPerformance,
} from "@/lib/api/relayPricing";
import { cn } from "@/lib/utils";

export const PRICING_PERFORMANCE_QUERY_PREFIX = [
  "luchikey-relay",
  "pricing",
  "performance",
] as const;

const PERF_STALE_MS = 5 * 60_000;

type PerfMetricKey = "successRate" | "avgTtftMs" | "avgLatencyMs" | "requests";

function formatPerfDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function normalizeSuccessPercent(rate: number): number {
  return Math.max(0, Math.min(100, rate));
}

function heatBarClass(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) {
    return "bg-[var(--lk-line-strong)]";
  }
  const pct = normalizeSuccessPercent(rate);
  if (pct >= 99) return "bg-[var(--lk-status-ok-fg)]";
  if (pct >= 95)
    return "bg-[color-mix(in_srgb,var(--lk-status-ok-fg)_65%,transparent)]";
  if (pct >= 80) return "bg-[var(--lk-status-warn-fg)]";
  return "bg-[var(--lk-danger-fg)]";
}

function formatMetricValue(
  metric: PerfMetricKey,
  value: number | null,
  noSample: string,
): string {
  if (value === null || !Number.isFinite(value)) return noSample;
  if (metric === "successRate") {
    return `${normalizeSuccessPercent(value).toFixed(1)}%`;
  }
  if (metric === "requests") {
    return Math.round(value).toLocaleString();
  }
  return formatPerfDuration(value);
}

export interface GroupPerformanceStripProps {
  groupId: number;
  platform?: string;
  model?: string;
  enabled: boolean;
  compact?: boolean;
}

/**
 * 模型广场 V2 分组 24h 性能指标（成功率、平均首字延迟 TTFT、平均耗时 + 24h 小时分桶折线与热力条）。
 * 支持登录态与公开匿名 V2 广场（Rust `pricing.performance` 已启用 `Access::OptionalUser`）。
 */
export const GroupPerformanceStrip = memo(function GroupPerformanceStrip({
  groupId,
  platform,
  model,
  enabled,
  compact = false,
}: GroupPerformanceStripProps) {
  const { t, i18n } = useTranslation();
  const query = useQuery({
    queryKey: [
      ...PRICING_PERFORMANCE_QUERY_PREFIX,
      groupId,
      platform ?? "",
      model ?? "",
    ] as const,
    queryFn: () => fetchGroupPerformance(groupId, platform, model),
    enabled: enabled && groupId > 0,
    staleTime: PERF_STALE_MS,
    retry: false,
  });

  const data = query.data;
  const summary = data?.summary;
  const buckets = data?.buckets ?? [];

  const [metric, setMetric] = useState<PerfMetricKey>("avgTtftMs");
  const [activeIdx, setActiveIdx] = useState<number>(-1);
  const bucketBtnRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const hasSuccess =
    summary?.successRate !== null &&
    summary?.successRate !== undefined &&
    Number.isFinite(summary.successRate);
  const hasTtft =
    summary?.avgTtftMs !== null &&
    summary?.avgTtftMs !== undefined &&
    Number.isFinite(summary.avgTtftMs) &&
    summary.avgTtftMs >= 0;
  const hasLatency =
    summary?.avgLatencyMs !== null &&
    summary?.avgLatencyMs !== undefined &&
    Number.isFinite(summary.avgLatencyMs) &&
    summary.avgLatencyMs >= 0;
  const hasRequests =
    summary?.requests !== null &&
    summary?.requests !== undefined &&
    Number.isFinite(summary.requests) &&
    summary.requests > 0;

  const availableMetrics = useMemo<PerfMetricKey[]>(() => {
    const list: PerfMetricKey[] = [];
    if (
      hasSuccess ||
      buckets.some(
        (b) => b.successRate !== null && Number.isFinite(b.successRate),
      )
    ) {
      list.push("successRate");
    }
    if (
      hasTtft ||
      buckets.some((b) => b.avgTtftMs !== null && Number.isFinite(b.avgTtftMs))
    ) {
      list.push("avgTtftMs");
    }
    if (
      hasLatency ||
      buckets.some(
        (b) => b.avgLatencyMs !== null && Number.isFinite(b.avgLatencyMs),
      )
    ) {
      list.push("avgLatencyMs");
    }
    if (
      hasRequests ||
      buckets.some((b) => b.requests !== null && Number.isFinite(b.requests))
    ) {
      list.push("requests");
    }
    return list;
  }, [hasSuccess, hasTtft, hasLatency, hasRequests, buckets]);

  const effectiveMetric: PerfMetricKey = availableMetrics.includes(metric)
    ? metric
    : (availableMetrics[0] ?? "successRate");

  const resolvedActiveIdx =
    buckets.length === 0
      ? -1
      : activeIdx >= 0 && activeIdx < buckets.length
        ? activeIdx
        : buckets.length - 1;

  const bucketTimes = useMemo(() => {
    if (!data || buckets.length === 0) return [];
    const startMs = Date.parse(data.start);
    const stepMs = (data.bucketSeconds > 0 ? data.bucketSeconds : 3600) * 1000;
    const locale = i18n.language || "zh";
    let clockFmt: Intl.DateTimeFormat | null = null;
    let dayFmt: Intl.DateTimeFormat | null = null;
    try {
      clockFmt = new Intl.DateTimeFormat(locale, {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      });
      dayFmt = new Intl.DateTimeFormat(locale, {
        month: "numeric",
        day: "numeric",
      });
    } catch {
      clockFmt = null;
      dayFmt = null;
    }
    return buckets.map((_, idx) => {
      if (!Number.isFinite(startMs)) {
        return { clock: `#${idx + 1}`, label: `#${idx + 1}` };
      }
      const d = new Date(startMs + idx * stepMs);
      const clock = clockFmt
        ? clockFmt.format(d)
        : d.toISOString().slice(11, 16);
      const day = dayFmt ? dayFmt.format(d) : d.toISOString().slice(5, 10);
      return { clock, label: `${day} ${clock}` };
    });
  }, [data, buckets, i18n.language]);

  const chartGeometry = useMemo(() => {
    if (buckets.length === 0) return null;
    const values = buckets.map((b) => {
      const v = b[effectiveMetric];
      return v !== null && Number.isFinite(v) ? v : null;
    });
    const nonNull = values.filter((v): v is number => v !== null);
    if (nonNull.length === 0) return null;
    const ceiling =
      effectiveMetric === "successRate" ? 100 : Math.max(1, ...nonNull) * 1.1;
    const width = 240;
    const height = 44;
    const step = width / Math.max(1, buckets.length);
    const points = values.map((v, idx) => {
      if (v === null) return null;
      const x = idx * step + step / 2;
      const clamped = Math.max(0, Math.min(ceiling, v));
      const y = height - 4 - ((height - 8) * clamped) / ceiling;
      return { x, y };
    });
    const path = points
      .map((pt, idx, all) => {
        if (!pt) return "";
        const cmd = idx === 0 || !all[idx - 1] ? "M" : "L";
        return `${cmd}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`;
      })
      .filter(Boolean)
      .join(" ");
    return { path, points, width, height };
  }, [buckets, effectiveMetric]);

  if (!enabled || (!summary && buckets.length === 0)) return null;
  if (
    !hasSuccess &&
    !hasTtft &&
    !hasLatency &&
    !hasRequests &&
    buckets.length === 0
  ) {
    return null;
  }

  const successPct = hasSuccess
    ? normalizeSuccessPercent(summary!.successRate as number)
    : null;
  const successTone =
    successPct !== null
      ? successPct >= 99
        ? "ok"
        : successPct >= 95
          ? "warn"
          : "exhausted"
      : "off";

  const activeBucket: PlazaPerformance["buckets"][number] | null =
    resolvedActiveIdx >= 0 ? (buckets[resolvedActiveIdx] ?? null) : null;
  const activeTime =
    resolvedActiveIdx >= 0 ? (bucketTimes[resolvedActiveIdx] ?? null) : null;
  const noSampleText = t("luchikey.pricing.performance.noSample");

  const metricLabel = (key: PerfMetricKey): string => {
    switch (key) {
      case "successRate":
        return t("luchikey.pricing.performance.metricSuccess");
      case "avgTtftMs":
        return t("luchikey.pricing.performance.metricTtft");
      case "avgLatencyMs":
        return t("luchikey.pricing.performance.metricLatency");
      case "requests":
        return t("luchikey.pricing.performance.metricRequests");
    }
  };

  return (
    <div
      data-testid={`lk-group-perf-${groupId}`}
      className={
        compact
          ? "lk-num inline-flex flex-wrap items-center gap-1.5 text-badge text-[var(--lk-ink-3)]"
          : "lk-num flex flex-col gap-2 rounded-xl bg-[var(--lk-fill)] px-3 py-2 text-[11.5px] text-[var(--lk-ink-2)]"
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        {!compact && (
          <span className="inline-flex items-center gap-1 font-semibold text-[var(--lk-ink-3)]">
            <Activity aria-hidden="true" className="h-3 w-3 shrink-0" />
            {t("luchikey.pricing.performance.windowLabel")}
          </span>
        )}
        {successPct !== null && (
          <StatusPill tone={successTone} size="sm" dot={!compact}>
            {t("luchikey.pricing.performance.successRate", {
              percent: successPct.toFixed(1),
            })}
          </StatusPill>
        )}
        {hasTtft && (
          <span>
            {t("luchikey.pricing.performance.avgTtft", {
              value: formatPerfDuration(summary!.avgTtftMs as number),
            })}
          </span>
        )}
        {hasLatency && (
          <span>
            {t("luchikey.pricing.performance.avgLatency", {
              value: formatPerfDuration(summary!.avgLatencyMs as number),
            })}
          </span>
        )}
        {hasRequests && !compact && (
          <span>
            {t("luchikey.pricing.performance.requests", {
              count: Math.round(summary!.requests as number),
            })}
          </span>
        )}
      </div>

      {!compact && buckets.length > 0 && (
        <div
          data-testid={`lk-group-perf-buckets-${groupId}`}
          className="flex flex-col gap-1.5 border-t border-[var(--lk-line)] pt-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              role="group"
              aria-label={t("luchikey.pricing.performance.metricLabel")}
              className="flex flex-wrap items-center gap-1"
            >
              {availableMetrics.map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={effectiveMetric === m}
                  onClick={() => setMetric(m)}
                  className={cn(
                    "rounded-full px-2 py-0.5 text-[11px] font-medium motion-safe:transition-colors",
                    effectiveMetric === m
                      ? "bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
                      : "bg-[var(--lk-page)] text-[var(--lk-ink-2)] hover:text-[var(--lk-ink-1)]",
                  )}
                >
                  {metricLabel(m)}
                </button>
              ))}
            </div>
            {activeBucket && activeTime && (
              <span
                data-testid={`lk-group-perf-active-${groupId}`}
                className="text-[11px] font-medium text-[var(--lk-ink-1)]"
              >
                {activeTime.label} ·{" "}
                {formatMetricValue(
                  effectiveMetric,
                  activeBucket[effectiveMetric],
                  noSampleText,
                )}
                {effectiveMetric !== "successRate" &&
                  activeBucket.successRate !== null && (
                    <span className="text-[var(--lk-ink-3)]">
                      {" "}
                      (
                      {normalizeSuccessPercent(
                        activeBucket.successRate,
                      ).toFixed(1)}
                      %)
                    </span>
                  )}
              </span>
            )}
          </div>

          {chartGeometry && chartGeometry.path && (
            <div className="relative h-11 w-full">
              <svg
                aria-hidden="true"
                viewBox={`0 0 ${chartGeometry.width} ${chartGeometry.height}`}
                preserveAspectRatio="none"
                className="h-full w-full text-[var(--lk-link)]"
              >
                <path
                  d={chartGeometry.path}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            </div>
          )}

          <div
            className="flex h-3 w-full items-stretch gap-[2px]"
            role="list"
            aria-label={t("luchikey.pricing.performance.hourlyHint")}
          >
            {buckets.map((bucket, idx) => {
              const time = bucketTimes[idx];
              const selected = idx === resolvedActiveIdx;
              const label = `${time?.label ?? `#${idx + 1}`}: ${metricLabel(effectiveMetric)} ${formatMetricValue(effectiveMetric, bucket[effectiveMetric], noSampleText)}`;
              return (
                <div
                  key={idx}
                  role="listitem"
                  className="flex min-w-0 flex-1 items-stretch"
                >
                  <button
                    ref={(el) => {
                      bucketBtnRefs.current[idx] = el;
                    }}
                    type="button"
                    tabIndex={selected ? 0 : -1}
                    aria-label={label}
                    title={label}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onFocus={() => setActiveIdx(idx)}
                    onClick={() => setActiveIdx(idx)}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowLeft" && idx > 0) {
                        e.preventDefault();
                        const target = idx - 1;
                        setActiveIdx(target);
                        bucketBtnRefs.current[target]?.focus();
                      } else if (
                        e.key === "ArrowRight" &&
                        idx < buckets.length - 1
                      ) {
                        e.preventDefault();
                        const target = idx + 1;
                        setActiveIdx(target);
                        bucketBtnRefs.current[target]?.focus();
                      } else if (e.key === "Home" && idx > 0) {
                        e.preventDefault();
                        setActiveIdx(0);
                        bucketBtnRefs.current[0]?.focus();
                      } else if (e.key === "End" && idx < buckets.length - 1) {
                        e.preventDefault();
                        const target = buckets.length - 1;
                        setActiveIdx(target);
                        bucketBtnRefs.current[target]?.focus();
                      }
                    }}
                    className={cn(
                      "min-w-0 flex-1 rounded-[3px] motion-safe:transition-opacity",
                      heatBarClass(bucket.successRate),
                      selected
                        ? "opacity-100 ring-1 ring-[var(--lk-ink-1)]"
                        : "opacity-80 hover:opacity-100",
                    )}
                  />
                </div>
              );
            })}
          </div>
          {bucketTimes.length >= 2 && (
            <div className="flex justify-between text-[10px] text-[var(--lk-ink-3)]">
              <span>{bucketTimes[0]?.clock}</span>
              <span>
                {bucketTimes[Math.floor(bucketTimes.length / 2)]?.clock}
              </span>
              <span>{bucketTimes[bucketTimes.length - 1]?.clock}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
