import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Award, ChevronDown, ChevronUp, Trophy } from "lucide-react";
import { PillButton, RoundBadge } from "@/components/luchikey/kit";
import type {
  RelayDashboardStats,
  RelayPrivateUsageRank,
} from "@/lib/api/relayAccount";
import { formatCount } from "@/lib/luchikey/format";
import { useRelayGroups } from "../account/queries";

interface UsageRankStripProps {
  data: RelayDashboardStats;
  locale: string;
}

interface RankPlotBin {
  x: number;
  width: number;
  y: number;
  point: number;
  mine: boolean;
}

function buildRankPlot(
  chart: RelayPrivateUsageRank["chart"],
): RankPlotBin[] | null {
  if (
    !chart ||
    chart.bars.length < 2 ||
    chart.bars.length > 4 ||
    chart.bars.length !== chart.points.length ||
    !Number.isInteger(chart.ownBin) ||
    chart.ownBin < 0 ||
    chart.ownBin >= chart.bars.length
  ) {
    return null;
  }
  const step = 276 / chart.bars.length;
  return chart.bars.map((height, index) => ({
    x: 12 + (index + 0.5) * step,
    width: step * 0.62,
    y: 86 - height * 7.4,
    point: 78 - chart.points[index] * 17,
    mine: index === chart.ownBin,
  }));
}

/**
 * 昨日个人全站消费排名 & 分组阶梯用量折扣排名（对齐网页控制台 PrivateUsageRankStrip）。
 * 仅在后端返回有效排名快照时渲染，无快照时不占空间。
 */
export function UsageRankStrip({ data, locale }: UsageRankStripProps) {
  const { t } = useTranslation();
  const groupsQuery = useRelayGroups();
  const [expanded, setExpanded] = useState(false);

  const siteRank =
    data.yesterdaySiteRank &&
    Number.isSafeInteger(data.yesterdaySiteRank.rank) &&
    data.yesterdaySiteRank.rank > 0
      ? data.yesterdaySiteRank
      : null;

  const discountRanks = useMemo(
    () =>
      (data.usageDiscountRanks ?? []).filter(
        (item) => Number.isSafeInteger(item.rank) && item.rank > 0,
      ),
    [data.usageDiscountRanks],
  );

  const groupNameById = useMemo(() => {
    const map = new Map<number, string>();
    for (const group of groupsQuery.data ?? []) {
      map.set(group.id, group.name);
    }
    return map;
  }, [groupsQuery.data]);

  if (!siteRank && discountRanks.length === 0) return null;

  const hasCharts = discountRanks.some(
    (item) => buildRankPlot(item.chart) !== null,
  );

  return (
    <section
      data-testid="lk-home-usage-ranks"
      aria-label={t("luchikey.dashboard.usageDiscountDistribution")}
      className="lk-panel mt-3.5 space-y-2.5 p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <RoundBadge icon={siteRank ? Trophy : Award} tone="amber" size={32} />
          {siteRank && (
            <span
              data-testid="lk-home-site-rank"
              className="lk-num text-[13px] font-bold text-[var(--lk-ink-1)]"
            >
              {t("luchikey.dashboard.yesterdaySiteRank", {
                rank: formatCount(siteRank.rank, locale),
              })}
              {siteRank.day ? (
                <span className="ms-1.5 text-[11.5px] font-medium text-[var(--lk-ink-3)]">
                  {siteRank.day}
                </span>
              ) : null}
            </span>
          )}
        </div>
        {hasCharts && (
          <PillButton
            variant="link"
            size="sm"
            trailingIcon={expanded ? ChevronUp : ChevronDown}
            data-testid="lk-home-rank-chart-toggle"
            className="-my-1 gap-1 px-2 text-[12px]"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded
              ? t("luchikey.dashboard.usageDiscountToggleHide")
              : t("luchikey.dashboard.usageDiscountToggleShow")}
          </PillButton>
        )}
      </div>

      {discountRanks.length > 0 && (
        <div className="space-y-2">
          {discountRanks.map((snapshot) => {
            const groupLabel =
              snapshot.groupId > 0
                ? (groupNameById.get(snapshot.groupId) ??
                  `#${snapshot.groupId}`)
                : "";
            const plot = buildRankPlot(snapshot.chart);
            return (
              <div
                key={`${snapshot.groupId}:${snapshot.day}`}
                data-testid={`lk-home-discount-rank-${snapshot.groupId}`}
                className="rounded-[14px] border border-[var(--lk-line)] bg-[var(--lk-page)] px-3 py-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                  <span className="lk-num font-semibold text-[var(--lk-ink-1)]">
                    {snapshot.groupId > 0
                      ? t("luchikey.dashboard.usageDiscountGroupRank", {
                          group: groupLabel,
                          rank: formatCount(snapshot.rank, locale),
                        })
                      : t("luchikey.dashboard.yesterdaySiteRank", {
                          rank: formatCount(snapshot.rank, locale),
                        })}
                  </span>
                  {snapshot.chart && snapshot.chart.topPercent > 0 && (
                    <span className="lk-num rounded-full bg-[var(--lk-badge-green-bg)] px-2 py-0.5 text-[11.5px] font-bold text-[var(--lk-badge-green-fg)]">
                      {t("luchikey.dashboard.usageDiscountTopBand", {
                        percent: snapshot.chart.topPercent,
                      })}
                    </span>
                  )}
                </div>

                {expanded && plot && snapshot.chart && (
                  <figure className="mt-2.5 max-w-md rounded-lg border border-[var(--lk-line)] bg-[var(--lk-fill)] p-2.5">
                    <figcaption className="flex flex-wrap items-center justify-between gap-1 text-[11.5px] font-medium text-[var(--lk-ink-2)]">
                      <span>
                        {t("luchikey.dashboard.usageDiscountDistribution")}
                      </span>
                      <span className="lk-num font-bold text-[var(--lk-status-ok-fg)]">
                        {t("luchikey.dashboard.usageDiscountTopBand", {
                          percent: snapshot.chart.topPercent,
                        })}
                      </span>
                    </figcaption>
                    <svg
                      role="img"
                      aria-label={t(
                        "luchikey.dashboard.usageDiscountChartAlt",
                        {
                          bin: snapshot.chart.ownBin + 1,
                          total: plot.length,
                        },
                      )}
                      viewBox="0 0 300 94"
                      className="mt-1.5 w-full"
                    >
                      {plot.map((bin, idx) => (
                        <rect
                          key={idx}
                          x={bin.x - bin.width / 2}
                          y={bin.y}
                          width={bin.width}
                          height={86 - bin.y}
                          rx={3}
                          className={
                            bin.mine
                              ? "fill-teal-600 dark:fill-teal-400"
                              : "fill-slate-200 dark:fill-slate-600"
                          }
                        />
                      ))}
                      <polyline
                        points={plot.map((b) => `${b.x},${b.point}`).join(" ")}
                        fill="none"
                        strokeWidth={2}
                        className="stroke-amber-600 dark:stroke-amber-400"
                      />
                      {plot.map((bin, idx) => (
                        <circle
                          key={idx}
                          cx={bin.x}
                          cy={bin.point}
                          r={bin.mine ? 4 : 2.5}
                          className="fill-amber-600 dark:fill-amber-400"
                        />
                      ))}
                    </svg>
                    <div className="flex justify-between text-[11px] text-[var(--lk-ink-3)]">
                      <span>
                        {t("luchikey.dashboard.usageDiscountLowSpend")}
                      </span>
                      <span>
                        {t("luchikey.dashboard.usageDiscountHighSpend")}
                      </span>
                    </div>
                    <p className="m-0 mt-1 text-[11px] text-[var(--lk-ink-3)]">
                      {t("luchikey.dashboard.usageDiscountChartLegend")}
                    </p>
                  </figure>
                )}
              </div>
            );
          })}
          <p className="m-0 px-0.5 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
            {t("luchikey.dashboard.usageDiscountRateHint")}
          </p>
        </div>
      )}
    </section>
  );
}
