import { useTranslation } from "react-i18next";
import {
  StatusPill,
  StatusStrip,
  type StatusStripCell,
} from "@/components/luchikey/kit";
import type { V2MatrixData, V2MonitorRange } from "@/lib/api/relayStatus";
import { formatPlatformName } from "@/lib/luchikey/relay";
import type { V2GroupBy } from "./statusRangeQueries";
import {
  TONE_FOR_HEALTH,
  formatBucketLabel,
  formatLatency,
  formatLatencyDetail,
  formatMonitorPercent,
  modelDisplayName,
  rangeLabel,
} from "./statusFormat";
import { healthStateFor, modeScore, type V2HealthMode } from "./v2Health";

export type V2MatrixItem = V2MatrixData["items"][number];
type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 维度里带分组（倍率、测智、提交工单只在这时有意义） */
export function groupByHasGroup(groupBy: V2GroupBy): boolean {
  return groupBy === "platform_group" || groupBy === "platform_group_model";
}

/** 一行的名字按展示维度生成 */
export function rowDisplayName(
  t: Translate,
  item: V2MatrixItem,
  groupBy: V2GroupBy,
): string {
  const platform = formatPlatformName(item.platform, t);
  const model = item.model ? modelDisplayName(t, item.model) : "";
  switch (groupBy) {
    case "platform":
      return platform;
    case "platform_model":
      return model || platform;
    case "platform_group_model":
      return [item.groupName || platform, model].filter(Boolean).join(" · ");
    default:
      return item.groupName || platform;
  }
}

/** 一个时间桶的明细：健康分 · 成功率 · 首字 AVG/P50/P90 · 缓存 · 请求时长 P50 */
function bucketDetail(
  t: Translate,
  bucket: V2MatrixItem["buckets"][number],
  mode: V2HealthMode,
): string | undefined {
  const m = bucket.metrics;
  if (!m.hasSamples) return undefined;
  const score = modeScore(bucket.health, mode);
  const durationP50 = m.duration?.p50Ms ?? null;
  return [
    score !== null
      ? t("luchikey.statusV2.matrix.score", { score: Math.round(score) })
      : null,
    t("luchikey.status.availabilityPercent", {
      percent: (m.successRate * 100).toFixed(1),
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

/** 状态条的格子：颜色按所选健康模式的分数 */
export function buildStripCells(
  t: Translate,
  item: V2MatrixItem,
  bucketSeconds: number,
  locale: string,
  mode: V2HealthMode,
): StatusStripCell[] {
  return item.buckets.map((bucket) => ({
    key: bucket.bucketStart,
    state: healthStateFor(bucket.health, bucket.metrics, mode),
    label: formatBucketLabel(bucket.bucketStart, bucketSeconds, locale),
    detail: bucketDetail(t, bucket, mode),
  }));
}

/** 紧凑行（含模型的维度可能上百行）：名字、状态、三项指标一行，下面一条状态条 */
export function V2MatrixRow({
  item,
  groupBy,
  mode,
  range,
  bucketSeconds,
  locale,
}: {
  item: V2MatrixItem;
  groupBy: V2GroupBy;
  mode: V2HealthMode;
  range: V2MonitorRange;
  bucketSeconds: number;
  locale: string;
}) {
  const { t } = useTranslation();
  const name = rowDisplayName(t, item, groupBy);
  const state = healthStateFor(item.health, item.metrics, mode);
  const m = item.metrics;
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
              <span>
                {t("luchikey.status.availabilityPercent", {
                  percent: (m.successRate * 100).toFixed(1),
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
        cells={buildStripCells(t, item, bucketSeconds, locale, mode)}
        ariaLabel={name}
        emptyText={t("luchikey.status.range.samplesEmpty", {
          range: rangeLabel(t, range),
        })}
      />
    </li>
  );
}
