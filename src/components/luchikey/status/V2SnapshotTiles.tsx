import { useTranslation } from "react-i18next";
import { StatTile, StatusPill } from "@/components/luchikey/kit";
import type {
  UnifiedChannelHealth,
  V2MonitorRange,
  V2SnapshotData,
} from "@/lib/api/relayStatus";
import { cn } from "@/lib/utils";
import {
  TONE_FOR_HEALTH,
  formatLatency,
  formatLatencyDetail,
  formatMonitorPercent,
  formatRate,
  formatTps,
  rangeLabel,
} from "./statusFormat";

const GRID_BASE_CLASS = "grid gap-3 rounded-[22px] p-3";
const GRID_CLASS_ADAPTIVE = `${GRID_BASE_CLASS} grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]`;
const GRID_CLASS_THREE = GRID_CLASS_ADAPTIVE;
const GRID_CLASS_FIVE = GRID_CLASS_ADAPTIVE;

interface SnapshotQuery {
  data?: V2SnapshotData;
  isLoading: boolean;
  isPlaceholderData: boolean;
}

/** 指标旁的小字加一个健康状态（「正常 / 性能下降 / 服务异常 / 样本不足」） */
function HintWithState({
  text,
  state,
}: {
  text?: string;
  state: UnifiedChannelHealth;
}) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {text && <span>{text}</span>}
      <StatusPill tone={TONE_FOR_HEALTH[state]} size="sm">
        {t(`luchikey.statusV2.health.${state}`)}
      </StatusPill>
    </span>
  );
}

/**
 * 整体指标：成功率、首字 P50、缓存命中率，站点允许时再加每秒 Token 和 RPM（网关默认隐藏，
 * 这时 rpm/tpm 也被清零，所以只看设置不看数值）。
 */
export function V2SnapshotTiles({
  query,
  range,
  filtered,
  showThroughput,
}: {
  query: SnapshotQuery;
  range: V2MonitorRange;
  filtered: boolean;
  showThroughput: boolean;
}) {
  const { t } = useTranslation();
  const data = query.data;
  const count = showThroughput ? 5 : 3;
  const gridClass = showThroughput ? GRID_CLASS_FIVE : GRID_CLASS_THREE;
  if (!data) {
    // 汇总取不到时不挡住下面的分组（各分组自己有指标）
    return query.isLoading ? (
      <div aria-hidden="true" className={cn(gridClass, "bg-[var(--lk-fill)]")}>
        {Array.from({ length: count }, (_, i) => (
          <div
            key={i}
            className="h-[84px] rounded-[17px] bg-[var(--lk-page)] motion-safe:animate-pulse"
          />
        ))}
      </div>
    ) : null;
  }
  return (
    <section
      aria-label={
        filtered
          ? t("luchikey.statusV2.kpi.filteredSummary")
          : t("luchikey.status.metrics.summary", {
              range: rangeLabel(t, range),
            })
      }
      aria-busy={query.isPlaceholderData}
      className={cn(
        "lk-panel motion-safe:transition-opacity",
        gridClass,
        query.isPlaceholderData && "opacity-60",
      )}
    >
      <SuccessTile data={data} range={range} />
      <TtftTile data={data} />
      {showThroughput && (
        <StatTile
          label={t("luchikey.statusV2.kpi.tps")}
          value={data.metrics.hasSamples ? formatTps(data.metrics.tpm) : "—"}
          hint={t("luchikey.statusV2.kpi.tpsHint")}
        />
      )}
      <CacheTile data={data} range={range} />
      {showThroughput && (
        <StatTile
          label={t("luchikey.statusV2.kpi.rpm")}
          value={data.metrics.hasSamples ? formatRate(data.metrics.rpm) : "—"}
          hint={t("luchikey.statusV2.kpi.rpmHint")}
        />
      )}
    </section>
  );
}

interface TileProps {
  data: V2SnapshotData;
  range: V2MonitorRange;
}

/** 成功率 = 1 − 错误率；小字「错误率 x」加错误率的健康状态 */
function SuccessTile({ data, range }: TileProps) {
  const { t } = useTranslation();
  const { metrics: m, health: h } = data;
  return (
    <StatTile
      label={t("luchikey.status.metrics.successRate")}
      value={m.hasSamples ? formatMonitorPercent(1 - m.errorRate) : "—"}
      hint={
        m.hasSamples ? (
          <HintWithState
            text={t("luchikey.status.metrics.errorRateValue", {
              value: formatMonitorPercent(m.errorRate),
            })}
            state={h.errorRateHealth}
          />
        ) : (
          t("luchikey.status.range.samplesEmpty", {
            range: rangeLabel(t, range),
          })
        )
      }
    />
  );
}

/** 首字 P50；小字「AVG · P90」（没有 P90 用 P95）。没有首字样本时状态按「样本不足」 */
function TtftTile({ data }: { data: V2SnapshotData }) {
  const { t } = useTranslation();
  const { metrics: m, health: h } = data;
  const p50 = m.ttft?.p50Ms ?? null;
  const detail =
    formatLatencyDetail(m.ttft?.avgMs, null, m.ttft?.p90Ms, m.ttft?.p95Ms) ||
    undefined;
  return (
    <StatTile
      label={t("luchikey.status.metrics.ttftP50")}
      value={formatLatency(p50)}
      hint={
        <HintWithState
          text={detail}
          state={m.hasSamples && p50 !== null ? h.ttftHealth : "unknown"}
        />
      }
    />
  );
}

/** 缓存命中率；严格尊重网关返回的 cacheHealth（显式 unknown 不再用综合健康度覆盖） */
function CacheTile({ data, range }: TileProps) {
  const { t } = useTranslation();
  const { metrics: m, health: h } = data;
  return (
    <StatTile
      label={t("luchikey.status.metrics.cacheRate")}
      value={m.hasSamples ? formatMonitorPercent(m.cacheRate) : "—"}
      hint={
        m.hasSamples ? (
          <HintWithState
            text={t("luchikey.statusV2.kpi.cacheHint")}
            state={h.cacheHealth}
          />
        ) : (
          t("luchikey.status.range.samplesEmpty", {
            range: rangeLabel(t, range),
          })
        )
      }
    />
  );
}
