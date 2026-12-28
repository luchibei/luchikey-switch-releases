import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { UseQueryResult } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, RotateCw } from "lucide-react";
import {
  ChipGroup,
  FormErrorAlert,
  PillButton,
  SegmentedSwitch,
} from "@/components/luchikey/kit";
import type {
  UsageShare,
  UsageSnapshot,
  UsageStats,
} from "@/lib/api/relayUsage";
import { formatCount } from "@/lib/luchikey/format";
import { formatLocalizedGroupName } from "@/lib/luchikey/localizedGroupCopy";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import {
  USAGE_METRICS,
  formatMetric,
  sortShares,
  topShares,
  type BreakdownSortKey,
  type UsageMetric,
} from "@/lib/luchikey/usageChart";
import { formatPercent } from "@/lib/luchikey/usageFormat";
import { cn } from "@/lib/utils";

const DIMENSIONS = ["models", "groups", "endpoints"] as const;
type Dimension = (typeof DIMENSIONS)[number];
type BreakdownView = "bars" | "table";
/** 单列几项，其余合成一行 */
const TOP_ROWS = 8;

const BREAKDOWN_VIEW_STORAGE_KEY = "luchikey-usage-breakdown-view";

function readBreakdownView(): BreakdownView {
  try {
    const raw = window.localStorage.getItem(BREAKDOWN_VIEW_STORAGE_KEY);
    return raw === "table" ? "table" : "bars";
  } catch {
    return "bars";
  }
}

function writeBreakdownView(view: BreakdownView): void {
  try {
    window.localStorage.setItem(BREAKDOWN_VIEW_STORAGE_KEY, view);
  } catch {
    // 忽略存储异常
  }
}

function defaultSortForMetric(metric: UsageMetric): {
  key: BreakdownSortKey;
  order: "asc" | "desc";
} {
  switch (metric) {
    case "cost":
      return { key: "actual", order: "desc" };
    case "tokens":
      return { key: "tokens", order: "desc" };
    case "requests":
      return { key: "requests", order: "desc" };
  }
}

/** 分布：按模型、分组或入口，看花费 / tokens / 请求各占多少（条形支持展开全部 + 表格视图） */
export function UsageBreakdown({
  snapshot,
  stats,
  filterKey = "",
  onSelectModel,
  onSelectGroup,
}: {
  snapshot: UseQueryResult<UsageSnapshot, unknown>;
  stats: UseQueryResult<UsageStats, unknown>;
  filterKey?: string;
  onSelectModel?: (model: string) => void;
  onSelectGroup?: (groupId: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const titleId = useId();
  const [dimension, setDimension] = useState<Dimension>("models");
  const [metric, setMetric] = useState<UsageMetric>("cost");
  const [view, setView] = useState<BreakdownView>(readBreakdownView);
  const [expanded, setExpanded] = useState(false);
  const [sort, setSort] = useState<{
    key: BreakdownSortKey;
    order: "asc" | "desc";
  }>(() => defaultSortForMetric("cost"));

  // 时间段/筛选/维度变化时收起展开态
  useEffect(() => {
    setExpanded(false);
  }, [filterKey, dimension]);

  const handleMetricChange = (next: UsageMetric) => {
    setMetric(next);
    setSort(defaultSortForMetric(next));
  };

  // 入口的分布在合计里，模型和分组在趋势那一份里
  const source = dimension === "endpoints" ? stats : snapshot;
  const noGroupLabel = t("luchikey.usage.breakdown.noGroup");
  const items = itemsFor(
    dimension,
    snapshot.data,
    stats.data,
    noGroupLabel,
    locale,
  );
  const groupIdByLabel = new Map<string, number>();
  if (dimension === "groups" && snapshot.data) {
    for (const group of snapshot.data.groups) {
      if (typeof group.id === "number" && group.id > 0) {
        const label = group.name
          ? formatLocalizedGroupName(group.name, locale)
          : noGroupLabel;
        if (!groupIdByLabel.has(label)) {
          groupIdByLabel.set(label, group.id);
        }
      }
    }
  }
  const drillDownFor = (name: string): (() => void) | undefined => {
    if (dimension === "models" && onSelectModel && name) {
      return () => onSelectModel(name);
    }
    if (dimension === "groups" && onSelectGroup) {
      const id = groupIdByLabel.get(name);
      if (id !== undefined) return () => onSelectGroup(id);
    }
    return undefined;
  };
  const allBarData = topShares(
    items ?? [],
    metric,
    expanded ? Math.max(items?.length ?? 0, TOP_ROWS) : TOP_ROWS,
  );
  const { rows, others } = allBarData;
  const largest = rows[0]?.value ?? 0;
  const totalNonZeroCount = items
    ? topShares(items, metric, items.length).rows.length
    : 0;

  const sortedItems = items ? sortShares(items, sort.key, sort.order) : [];

  const toggleSort = (key: BreakdownSortKey) => {
    setSort((prev) =>
      prev.key === key
        ? { key, order: prev.order === "asc" ? "desc" : "asc" }
        : { key, order: key === "name" ? "asc" : "desc" },
    );
  };

  const columns: ReadonlyArray<{
    key: BreakdownSortKey;
    label: string;
    align: "start" | "end";
  }> = [
    {
      key: "name",
      label: t("luchikey.usageCharts.breakdown.colName"),
      align: "start",
    },
    {
      key: "requests",
      label: t("luchikey.usageCharts.breakdown.colRequests"),
      align: "end",
    },
    {
      key: "tokens",
      label: t("luchikey.usageCharts.breakdown.colTokens"),
      align: "end",
    },
    {
      key: "actual",
      label: t("luchikey.usageCharts.breakdown.colActual"),
      align: "end",
    },
    {
      key: "standard",
      label: t("luchikey.usageCharts.breakdown.colStandard"),
      align: "end",
    },
  ];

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
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedSwitch<BreakdownView>
            ariaLabel={t("luchikey.usageCharts.breakdown.viewLabel")}
            value={view}
            onChange={(next) => {
              setView(next);
              writeBreakdownView(next);
            }}
            options={[
              {
                value: "bars",
                label: t("luchikey.usageCharts.breakdown.viewBars"),
              },
              {
                value: "table",
                label: t("luchikey.usageCharts.breakdown.viewTable"),
              },
            ]}
          />
          {view === "bars" && (
            <ChipGroup
              ariaLabel={t("luchikey.usage.breakdown.metricLabel")}
              value={metric}
              onChange={handleMetricChange}
              options={USAGE_METRICS.map((value) => ({
                value,
                label: t(`luchikey.usage.metric.${value}`),
              }))}
            />
          )}
        </div>
      </div>
      <ChipGroup
        ariaLabel={t("luchikey.usage.breakdown.dimensionLabel")}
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
        view === "table" ? (
          sortedItems.length > 0 ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[420px] border-collapse text-[12.5px]">
                  <thead>
                    <tr className="border-b border-[var(--lk-chart-grid)]">
                      {columns.map((col) => {
                        const active = sort.key === col.key;
                        const ariaSort = active
                          ? sort.order === "asc"
                            ? "ascending"
                            : "descending"
                          : "none";
                        return (
                          <th
                            key={col.key}
                            scope="col"
                            aria-sort={ariaSort}
                            className={cn(
                              "bg-[var(--lk-panel)] px-2 py-1.5 text-[12px] font-semibold text-[var(--lk-ink-3)]",
                              col.align === "end" ? "text-end" : "text-start",
                            )}
                          >
                            <button
                              type="button"
                              onClick={() => toggleSort(col.key)}
                              className={cn(
                                "inline-flex items-center gap-1 font-semibold text-[var(--lk-ink-3)] hover:text-[var(--lk-ink-1)]",
                                col.align === "end" && "flex-row-reverse",
                              )}
                            >
                              <span>{col.label}</span>
                              {active &&
                                (sort.order === "asc" ? (
                                  <ArrowUp
                                    className="h-3 w-3"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <ArrowDown
                                    className="h-3 w-3"
                                    aria-hidden="true"
                                  />
                                ))}
                            </button>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {(expanded
                      ? sortedItems
                      : sortedItems.slice(0, TOP_ROWS)
                    ).map((item, idx) => {
                      const onDrillDown = drillDownFor(item.name);
                      return (
                        <tr
                          key={`${dimension}:${item.name}:${idx}`}
                          className="border-b border-[var(--lk-chart-grid)] hover:bg-[var(--lk-fill)]"
                        >
                          <td
                            className="max-w-[180px] truncate px-2 py-1.5 font-semibold text-[var(--lk-ink-1)]"
                            title={item.name}
                          >
                            {onDrillDown ? (
                              <button
                                type="button"
                                onClick={onDrillDown}
                                aria-label={t(
                                  "luchikey.usage.breakdown.filterByItem",
                                  { name: item.name },
                                )}
                                className="max-w-full cursor-pointer truncate text-start font-semibold text-[var(--lk-ink-1)] hover:text-[var(--lk-link)] hover:underline"
                              >
                                {item.name}
                              </button>
                            ) : (
                              item.name
                            )}
                          </td>
                          <td className="lk-num px-2 py-1.5 text-end text-[var(--lk-ink-2)]">
                            {formatCount(item.requests, locale)}
                          </td>
                          <td className="lk-num px-2 py-1.5 text-end text-[var(--lk-ink-2)]">
                            {formatMetric(item.totalTokens, "tokens", locale)}
                          </td>
                          <td className="lk-num px-2 py-1.5 text-end text-[var(--lk-ink-1)]">
                            {formatMetric(item.actualCost, "cost", locale)}
                          </td>
                          <td className="lk-num px-2 py-1.5 text-end text-[var(--lk-ink-3)]">
                            {formatMetric(item.standardCost, "cost", locale)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {sortedItems.length > TOP_ROWS && (
                <PillButton
                  variant="link"
                  size="sm"
                  className="self-start px-0"
                  onClick={() => setExpanded((v) => !v)}
                >
                  {expanded
                    ? t("luchikey.usageCharts.breakdown.collapse")
                    : t("luchikey.usageCharts.breakdown.showAll", {
                        count: sortedItems.length,
                      })}
                </PillButton>
              )}
            </>
          ) : (
            <p className="m-0 py-6 text-center text-[12.5px] text-[var(--lk-ink-3)]">
              {t("luchikey.usage.breakdown.empty")}
            </p>
          )
        ) : rows.length > 0 ? (
          <>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {rows.map((row, index) => {
                const onDrillDown = drillDownFor(row.name);
                return (
                  <ShareLine
                    key={`${dimension}:${row.name}:${index}`}
                    name={row.name}
                    value={formatMetric(row.value, metric, locale)}
                    share={formatPercent(row.share, locale)}
                    width={largest > 0 ? row.value / largest : 0}
                    onClick={onDrillDown}
                    clickLabel={
                      onDrillDown
                        ? t("luchikey.usage.breakdown.filterByItem", {
                            name: row.name,
                          })
                        : undefined
                    }
                  />
                );
              })}
              {!expanded && others && (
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
            {totalNonZeroCount > TOP_ROWS && (
              <PillButton
                variant="link"
                size="sm"
                className="self-start px-0"
                onClick={() => setExpanded((v) => !v)}
              >
                {expanded
                  ? t("luchikey.usageCharts.breakdown.collapse")
                  : t("luchikey.usageCharts.breakdown.showAll", {
                      count: totalNonZeroCount,
                    })}
              </PillButton>
            )}
          </>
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
  locale: string,
): UsageShare[] | null {
  if (dimension === "endpoints") return stats ? stats.endpoints : null;
  if (!snapshot) return null;
  if (dimension === "models") return snapshot.models;
  return snapshot.groups.map((group) => ({
    ...group,
    name: group.name
      ? formatLocalizedGroupName(group.name, locale)
      : noGroupLabel,
  }));
}

function ShareLine({
  name,
  value,
  share,
  width,
  muted = false,
  onClick,
  clickLabel,
}: {
  name: string;
  value: string;
  share: string;
  /** 条的长度（占最大那一项的比例，0–1） */
  width: number;
  muted?: boolean;
  onClick?: () => void;
  clickLabel?: string;
}) {
  return (
    <li className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        {onClick ? (
          <button
            type="button"
            title={name}
            aria-label={clickLabel ?? name}
            onClick={onClick}
            className="min-w-0 cursor-pointer truncate text-start text-[12.5px] font-semibold text-[var(--lk-ink-1)] hover:text-[var(--lk-link)] hover:underline"
          >
            {name}
          </button>
        ) : (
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
        )}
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
