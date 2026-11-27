import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { UseQueryResult } from "@tanstack/react-query";
import { RotateCw } from "lucide-react";
import { FormErrorAlert, PillButton } from "@/components/luchikey/kit";
import type {
  UsageShare,
  UsageSnapshot,
  UsageStats,
} from "@/lib/api/relayUsage";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  USAGE_METRICS,
  formatMetric,
  topShares,
  type UsageMetric,
} from "@/lib/luchikey/usageChart";
import { formatPercent } from "@/lib/luchikey/usageFormat";
import { ChipGroup } from "./ChipGroup";

const DIMENSIONS = ["models", "groups", "endpoints"] as const;
type Dimension = (typeof DIMENSIONS)[number];
/** 单列几项，其余合成一行 */
const TOP_ROWS = 8;

/** 分布：按模型、分组或入口，看花费 / tokens / 请求各占多少（前 8 项 + 其余） */
export function UsageBreakdown({
  snapshot,
  stats,
}: {
  snapshot: UseQueryResult<UsageSnapshot, unknown>;
  stats: UseQueryResult<UsageStats, unknown>;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const titleId = useId();
  const [dimension, setDimension] = useState<Dimension>("models");
  const [metric, setMetric] = useState<UsageMetric>("cost");
  // 入口的分布在合计里，模型和分组在趋势那一份里
  const source = dimension === "endpoints" ? stats : snapshot;
  const items = itemsFor(
    dimension,
    snapshot.data,
    stats.data,
    t("luchikey.usage.breakdown.noGroup"),
  );
  const { rows, others } = topShares(items ?? [], metric, TOP_ROWS);
  const largest = rows[0]?.value ?? 0;

  return (
    <section
      aria-labelledby={titleId}
      aria-busy={source.isFetching || undefined}
      className="lk-panel flex min-w-0 flex-col gap-3 px-[18px] pb-4 pt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id={titleId}
          className="m-0 text-[14px] font-extrabold leading-5 text-[var(--lk-ink-1)]"
        >
          {t("luchikey.usage.breakdown.title")}
        </h2>
        <ChipGroup
          label={t("luchikey.usage.breakdown.metricLabel")}
          value={metric}
          onChange={setMetric}
          options={USAGE_METRICS.map((value) => ({
            value,
            label: t(`luchikey.usage.metric.${value}`),
          }))}
        />
      </div>
      <ChipGroup
        label={t("luchikey.usage.breakdown.dimensionLabel")}
        value={dimension}
        onChange={setDimension}
        options={DIMENSIONS.map((value) => ({
          value,
          label: t(`luchikey.usage.breakdown.${value}`),
        }))}
      />
      {items && source.isError && (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <FormErrorAlert>
            {t("luchikey.usage.chartFailed", {
              error: relayErrorMessage(t, source.error),
            })}
          </FormErrorAlert>
          <PillButton
            variant="outline"
            size="sm"
            icon={RotateCw}
            loading={source.isFetching}
            onClick={() => void source.refetch()}
          >
            {t("luchikey.home.retry")}
          </PillButton>
        </div>
      )}
      {items ? (
        rows.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {rows.map((row, index) => (
              <ShareLine
                key={`${dimension}:${row.name}:${index}`}
                name={row.name}
                value={formatMetric(row.value, metric, locale)}
                share={formatPercent(row.share, locale)}
                width={largest > 0 ? row.value / largest : 0}
              />
            ))}
            {others && (
              <ShareLine
                name={t("luchikey.usage.breakdown.others", {
                  count: others.count,
                })}
                value={formatMetric(others.value, metric, locale)}
                share={formatPercent(others.share, locale)}
                width={largest > 0 ? Math.min(1, others.value / largest) : 0}
                muted
              />
            )}
          </ul>
        ) : (
          <p className="m-0 py-6 text-center text-[12.5px] text-[var(--lk-ink-3)]">
            {t("luchikey.usage.breakdown.empty")}
          </p>
        )
      ) : source.isError ? (
        <div className="flex flex-wrap items-center gap-3">
          <FormErrorAlert>
            {t("luchikey.usage.chartFailed", {
              error: relayErrorMessage(t, source.error),
            })}
          </FormErrorAlert>
          <PillButton
            variant="outline"
            size="sm"
            icon={RotateCw}
            loading={source.isFetching}
            onClick={() => void source.refetch()}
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

function itemsFor(
  dimension: Dimension,
  snapshot: UsageSnapshot | undefined,
  stats: UsageStats | undefined,
  noGroupLabel: string,
): UsageShare[] | null {
  if (dimension === "endpoints") return stats ? stats.endpoints : null;
  if (!snapshot) return null;
  if (dimension === "models") return snapshot.models;
  return snapshot.groups.map((group) => ({
    ...group,
    name: group.name || noGroupLabel,
  }));
}

function ShareLine({
  name,
  value,
  share,
  width,
  muted = false,
}: {
  name: string;
  value: string;
  share: string;
  /** 条的长度（占最大那一项的比例，0–1） */
  width: number;
  muted?: boolean;
}) {
  return (
    <li className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <span
          title={name}
          className={
            muted
              ? "min-w-0 truncate text-[12.5px] font-semibold text-[var(--lk-ink-3)]"
              : "min-w-0 truncate text-[12.5px] font-semibold text-[var(--lk-ink-1)]"
          }
        >
          {name}
        </span>
        <span className="lk-num shrink-0 text-[12px] text-[var(--lk-ink-2)]">
          {value}
          <span className="ms-1.5 text-[var(--lk-ink-3)]">{share}</span>
        </span>
      </div>
      <span
        aria-hidden="true"
        className="block h-1.5 overflow-hidden rounded-full bg-[var(--lk-fill)]"
      >
        <span
          className="lk-chart-bar block h-full rounded-full bg-[var(--lk-chart-past)]"
          style={{ width: `${Math.max(0, Math.min(1, width)) * 100}%` }}
        />
      </span>
    </li>
  );
}
