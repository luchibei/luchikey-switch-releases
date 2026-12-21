import { useTranslation } from "react-i18next";
import {
  StatusPill,
  StatusStrip,
  type StatusStripCell,
} from "@/components/luchikey/kit";
import type {
  V2Coverage,
  V2MatrixData,
  V2MonitorRange,
} from "@/lib/api/relayStatus";
import { formatLocalizedGroupName } from "@/lib/luchikey/localizedGroupCopy";
import { formatPlatformName } from "@/lib/luchikey/relay";
import type { V2GroupBy, V2TimelineMode } from "./statusRangeQueries";
import {
  TONE_FOR_HEALTH,
  formatBucketLabel,
  formatLatency,
  formatLatencyDetail,
  formatMonitorPercent,
  modelDisplayName,
  rangeLabel,
} from "./statusFormat";
import {
  effectiveAvailability,
  healthStateFor,
  modeScore,
  type V2HealthMode,
} from "./v2Health";

export type V2MatrixItem = V2MatrixData["items"][number];
type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 时间轴均匀网格补齐上限，避免极端异常 coverage 造成海量空槽 */
const MAX_ALIGNED_SLOTS = 360;

/** 维度里带分组（倍率、测智、提交工单只在这时有意义） */
export function groupByHasGroup(groupBy: V2GroupBy): boolean {
  return groupBy === "platform_group" || groupBy === "platform_group_model";
}

/** 一行的名字按展示维度生成 */
export function rowDisplayName(
  t: Translate,
  item: V2MatrixItem,
  groupBy: V2GroupBy,
  locale = "zh",
): string {
  const platform = formatPlatformName(item.platform, t);
  const groupLabel = item.groupName
    ? formatLocalizedGroupName(item.groupName, locale)
    : "";
  const model = item.model ? modelDisplayName(t, item.model) : "";
  switch (groupBy) {
    case "platform":
      return platform;
    case "platform_model":
      return model || platform;
    case "platform_group_model":
      return [groupLabel || platform, model].filter(Boolean).join(" · ");
    default:
      return groupLabel || platform;
  }
}

/** 一个时间桶的明细：健康分 · 可用率 (1 - errorRate) · 首字 AVG/P50/P90 · 缓存 · 请求时长 P50 */
function bucketDetail(
  t: Translate,
  bucket: V2MatrixItem["buckets"][number],
  mode: V2HealthMode,
): string | undefined {
  const m = bucket.metrics;
  if (!m.hasSamples) return undefined;
  const score = modeScore(bucket.health, mode);
  const durationP50 = m.duration?.p50Ms ?? null;
  const avail = effectiveAvailability(m.errorRate);
  return [
    score !== null
      ? t("luchikey.statusV2.matrix.score", { score: Math.round(score) })
      : null,
    t("luchikey.status.availabilityPercent", {
      percent: (avail * 100).toFixed(1),
    }),
    formatLatencyDetail(
      m.ttft?.avgMs,
      m.ttft?.p50Ms,
      m.ttft?.p90Ms,
      m.ttft?.p95Ms,
    ) || null,
    t("luchikey.status.metrics.cacheValue", {
      value: formatMonitorPercent(m.cacheRate),
    }),
    durationP50 !== null && durationP50 > 0
      ? t("luchikey.statusV2.matrix.duration", {
          value: formatLatency(durationP50),
        })
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function toStripCell(
  t: Translate,
  bucket: V2MatrixItem["buckets"][number],
  bucketSeconds: number,
  locale: string,
  mode: V2HealthMode,
): StatusStripCell {
  return {
    key: bucket.bucketStart,
    state: healthStateFor(bucket.health, bucket.metrics, mode),
    label: formatBucketLabel(bucket.bucketStart, bucketSeconds, locale),
    detail: bucketDetail(t, bucket, mode),
  };
}

export interface BuildStripCellsOptions {
  coverage?: V2Coverage;
  timelineMode?: V2TimelineMode;
  zoomSlice?: { start: number; end: number } | null;
}

/**
 * 状态条的格子：
 * - `samples` 模式下优先使用 `item.sampleBuckets`（最近样本时间轴）；
 * - `windows` 模式下当 `coverage.requestedStart` 与 `bucketSeconds` 可对齐均匀时间轴时，
 *   按时间槽补齐缺失空桶（防止单桶稀疏数据把整条时间轴撑满或跨卡片错位）。
 */
export function buildStripCells(
  t: Translate,
  item: V2MatrixItem,
  bucketSeconds: number,
  locale: string,
  mode: V2HealthMode,
  options?: BuildStripCellsOptions,
): StatusStripCell[] {
  let cells: StatusStripCell[];
  const useSamples =
    options?.timelineMode === "samples" && item.sampleBuckets.length > 0;
  if (useSamples) {
    cells = item.sampleBuckets.map((bucket) =>
      toStripCell(t, bucket, bucketSeconds, locale, mode),
    );
  } else {
    const coverage = options?.coverage;
    const stepMs = bucketSeconds > 0 ? bucketSeconds * 1000 : 0;
    const startMs = coverage?.requestedStart
      ? Date.parse(coverage.requestedStart)
      : Number.NaN;
    const endRaw = coverage?.requestedEnd || coverage?.dataThrough || "";
    const endMs = endRaw ? Date.parse(endRaw) : Number.NaN;

    let aligned: StatusStripCell[] | null = null;
    if (
      item.buckets.length > 0 &&
      stepMs > 0 &&
      Number.isFinite(startMs) &&
      Number.isFinite(endMs) &&
      endMs > startMs
    ) {
      const totalSlots = Math.round((endMs - startMs) / stepMs);
      if (totalSlots > item.buckets.length && totalSlots <= MAX_ALIGNED_SLOTS) {
        const bySlot = new Map<number, V2MatrixItem["buckets"][number]>();
        let allMapped = true;
        for (const bucket of item.buckets) {
          const ts = Date.parse(bucket.bucketStart);
          if (!Number.isFinite(ts)) {
            allMapped = false;
            break;
          }
          const idx = Math.round((ts - startMs) / stepMs);
          if (idx < 0 || idx >= totalSlots) {
            allMapped = false;
            break;
          }
          bySlot.set(idx, bucket);
        }
        if (allMapped && bySlot.size === item.buckets.length) {
          aligned = [];
          for (let i = 0; i < totalSlots; i += 1) {
            const existing = bySlot.get(i);
            if (existing) {
              aligned.push(
                toStripCell(t, existing, bucketSeconds, locale, mode),
              );
            } else {
              const slotIso = new Date(startMs + i * stepMs).toISOString();
              aligned.push({
                key: `gap-${slotIso}`,
                state: "unknown",
                label: formatBucketLabel(slotIso, bucketSeconds, locale),
              });
            }
          }
        }
      }
    }

    cells =
      aligned ??
      item.buckets.map((bucket) =>
        toStripCell(t, bucket, bucketSeconds, locale, mode),
      );
  }

  const slice = options?.zoomSlice;
  if (slice && cells.length > 4) {
    const start = Math.max(0, Math.min(cells.length - 1, slice.start));
    const end = Math.max(start + 1, Math.min(cells.length, slice.end));
    return cells.slice(start, end);
  }
  return cells;
}

/** 紧凑行（含模型的维度可能上百行）：名字、状态、三项指标一行，下面一条状态条 */
export function V2MatrixRow({
  item,
  groupBy,
  mode,
  range,
  bucketSeconds,
  coverage,
  timelineMode,
  locale,
}: {
  item: V2MatrixItem;
  groupBy: V2GroupBy;
  mode: V2HealthMode;
  range: V2MonitorRange;
  bucketSeconds: number;
  coverage?: V2Coverage;
  timelineMode?: V2TimelineMode;
  locale: string;
}) {
  const { t } = useTranslation();
  const name = rowDisplayName(t, item, groupBy, locale);
  const state = healthStateFor(item.health, item.metrics, mode);
  const m = item.metrics;
  const avail = effectiveAvailability(m.errorRate);
  const showRawTitle = Math.abs(avail - m.successRate) >= 0.001;
  return (
    <li className="lk-row list-none rounded-[16px] px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span
            title={name}
            className="truncate text-[13px] font-bold text-[var(--lk-ink-1)]"
          >
            {name}
          </span>
          <StatusPill tone={TONE_FOR_HEALTH[state]} size="sm">
            {t(`luchikey.statusV2.health.${state}`)}
          </StatusPill>
        </span>
        <span className="lk-num flex shrink-0 flex-wrap gap-x-2.5 text-[12px] text-[var(--lk-ink-2)]">
          {m.hasSamples ? (
            <>
              <span
                title={
                  showRawTitle
                    ? t("luchikey.statusV2.matrix.rawSuccessRate", {
                        value: `${(m.successRate * 100).toFixed(1)}%`,
                      })
                    : undefined
                }
              >
                {t("luchikey.status.availabilityPercent", {
                  percent: (avail * 100).toFixed(1),
                })}
              </span>
              {m.ttft?.p50Ms !== null && m.ttft?.p50Ms !== undefined && (
                <span>
                  {t("luchikey.status.ttftValue", {
                    value: formatLatency(m.ttft.p50Ms),
                  })}
                </span>
              )}
              <span>
                {t("luchikey.status.metrics.cacheValue", {
                  value: formatMonitorPercent(m.cacheRate),
                })}
              </span>
            </>
          ) : (
            <span className="text-[var(--lk-ink-3)]">
              {t("luchikey.status.range.samplesEmpty", {
                range: rangeLabel(t, range),
              })}
            </span>
          )}
        </span>
      </div>
      <StatusStrip
        className="mt-2"
        cells={buildStripCells(t, item, bucketSeconds, locale, mode, {
          coverage,
          timelineMode,
        })}
        ariaLabel={name}
        emptyText={t("luchikey.status.range.samplesEmpty", {
          range: rangeLabel(t, range),
        })}
      />
    </li>
  );
}
