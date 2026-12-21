import { memo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Activity } from "lucide-react";
import { StatusPill } from "@/components/luchikey/kit";
import { fetchGroupPerformance } from "@/lib/api/relayPricing";

export const PRICING_PERFORMANCE_QUERY_PREFIX = [
  "luchikey-relay",
  "pricing",
  "performance",
] as const;

const PERF_STALE_MS = 5 * 60_000;

function formatPerfDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function normalizeSuccessPercent(rate: number): number {
  return Math.max(0, Math.min(100, rate));
}

export interface GroupPerformanceStripProps {
  groupId: number;
  platform?: string;
  model?: string;
  enabled: boolean;
  compact?: boolean;
}

/**
 * 模型广场 V2 分组 24h 性能指标（成功率、平均首字延迟 TTFT、平均耗时）。
 * 仅在卡片/明细展开且网关开启 `mode === "v2" && performanceEnabled` 时懒加载，
 * 老网关或 404 静默隐藏。
 */
export const GroupPerformanceStrip = memo(function GroupPerformanceStrip({
  groupId,
  platform,
  model,
  enabled,
  compact = false,
}: GroupPerformanceStripProps) {
  const { t } = useTranslation();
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

  const summary = query.data?.summary;
  if (!enabled || !summary) return null;

  const hasSuccess =
    summary.successRate !== null && Number.isFinite(summary.successRate);
  const hasTtft =
    summary.avgTtftMs !== null &&
    Number.isFinite(summary.avgTtftMs) &&
    summary.avgTtftMs >= 0;
  const hasLatency =
    summary.avgLatencyMs !== null &&
    Number.isFinite(summary.avgLatencyMs) &&
    summary.avgLatencyMs >= 0;

  if (!hasSuccess && !hasTtft && !hasLatency) return null;

  const successPct = hasSuccess
    ? normalizeSuccessPercent(summary.successRate as number)
    : null;
  const successTone =
    successPct !== null
      ? successPct >= 99
        ? "ok"
        : successPct >= 95
          ? "warn"
          : "exhausted"
      : "off";

  return (
    <div
      data-testid={`lk-group-perf-${groupId}`}
      className={
        compact
          ? "lk-num inline-flex flex-wrap items-center gap-1.5 text-badge text-[var(--lk-ink-3)]"
          : "lk-num flex flex-wrap items-center gap-2 rounded-xl bg-[var(--lk-fill)] px-3 py-1.5 text-[11.5px] text-[var(--lk-ink-2)]"
      }
    >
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
            value: formatPerfDuration(summary.avgTtftMs as number),
          })}
        </span>
      )}
      {hasLatency && (
        <span>
          {t("luchikey.pricing.performance.avgLatency", {
            value: formatPerfDuration(summary.avgLatencyMs as number),
          })}
        </span>
      )}
    </div>
  );
});
