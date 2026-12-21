import {
  useEffect,
  useMemo,
  useState,
  type ReactNode,
  type WheelEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw } from "lucide-react";
import { PillButton, StatusPill, StatusStrip } from "@/components/luchikey/kit";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type {
  V2Coverage,
  V2MatrixData,
  V2MonitorRange,
} from "@/lib/api/relayStatus";
import { formatDateTime } from "@/lib/luchikey/format";
import { formatMultiplier } from "@/lib/luchikey/modelPrice";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { cn } from "@/lib/utils";
import {
  V2MatrixRow,
  buildStripCells,
  groupByHasGroup,
  rowDisplayName,
  type V2MatrixItem,
} from "./V2MatrixRow";
import { ChannelImpactStrip, type GroupImpact } from "./statusImpact";
import type { V2GroupBy, V2TimelineMode } from "./statusRangeQueries";
import {
  TONE_FOR_HEALTH,
  formatLatency,
  formatRatio,
  rangeLabel,
} from "./statusFormat";
import {
  effectiveAvailability,
  healthStateFor,
  type V2HealthMode,
} from "./v2Health";

type V2Item = V2MatrixItem;
type CandyCheck = V2Item["candyChecks"][number];

/** 紧凑行每个平台默认显示几行（含模型的维度可能上百行） */
const COMPACT_VISIBLE = 10;
const MIN_ZOOM_CELLS = 6;
const MAX_CANDY_HISTORY = 100;

/** 按平台线性分组（O(N)，保持网关给的顺序） */
export function groupByPlatform(
  items: readonly V2Item[],
): [string, V2Item[]][] {
  const grouped = new Map<string, V2Item[]>();
  for (const item of items) {
    const key = item.platform || "other";
    const bucket = grouped.get(key);
    if (bucket) {
      bucket.push(item);
    } else {
      grouped.set(key, [item]);
    }
  }
  return Array.from(grouped.entries());
}

/** 含分组的维度丢掉没有分组 id 的行（同网页） */
function visibleItems(items: readonly V2Item[], groupBy: V2GroupBy): V2Item[] {
  return groupByHasGroup(groupBy)
    ? items.filter((item) => item.groupId !== null && item.groupId > 0)
    : [...items];
}

export interface V2MatrixViewProps {
  data: V2MatrixData;
  range: V2MonitorRange;
  locale: string;
  groupBy?: V2GroupBy;
  mode?: V2HealthMode;
  timelineMode?: V2TimelineMode;
  impactByGroupId?: ReadonlyMap<number, GroupImpact>;
  highlightedGroupId?: number | null;
  /** 没有行时显示的内容（回填中 / 筛选太窄 / 样本不足） */
  empty?: ReactNode;
  onReportIssue?: (name: string) => void;
}

export function V2MatrixView({
  data,
  range,
  locale,
  groupBy = "platform_group",
  mode = "overall",
  timelineMode = "windows",
  impactByGroupId,
  highlightedGroupId,
  empty,
  onReportIssue,
}: V2MatrixViewProps) {
  const { t } = useTranslation();
  const items = useMemo(
    () => visibleItems(data.items, groupBy),
    [data.items, groupBy],
  );
  const groupedByPlatform = useMemo(() => groupByPlatform(items), [items]);
  const bucketSeconds = data.coverage.bucketSeconds;

  if (items.length === 0) {
    return (
      <>
        {empty ?? (
          <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
            {t("luchikey.status.range.samplesEmpty", {
              range: rangeLabel(t, range),
            })}
          </p>
        )}
      </>
    );
  }
  if (groupBy === "platform") {
    return (
      <CompactList
        key={`${groupBy}:${range}:${timelineMode}`}
        items={items}
        groupBy={groupBy}
        mode={mode}
        range={range}
        bucketSeconds={bucketSeconds}
        coverage={data.coverage}
        timelineMode={timelineMode}
        locale={locale}
      />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {groupedByPlatform.map(([platform, rows]) => (
        <div key={platform} className="flex flex-col gap-2.5">
          <h2 className="m-0 text-[13px] font-bold text-[var(--lk-ink-3)]">
            {formatPlatformName(platform, t)}
          </h2>
          {groupBy === "platform_group" ? (
            rows.map((item, idx) => (
              <V2GroupCard
                key={`${item.platform}-${item.groupId ?? item.groupName}-${idx}`}
                item={item}
                index={idx}
                range={range}
                mode={mode}
                bucketSeconds={bucketSeconds}
                coverage={data.coverage}
                timelineMode={timelineMode}
                impact={
                  item.groupId !== null
                    ? impactByGroupId?.get(item.groupId)
                    : undefined
                }
                highlighted={
                  highlightedGroupId !== null &&
                  highlightedGroupId !== undefined &&
                  item.groupId === highlightedGroupId
                }
                locale={locale}
                onReportIssue={onReportIssue}
              />
            ))
          ) : (
            <CompactList
              key={`${groupBy}:${range}:${timelineMode}`}
              items={rows}
              groupBy={groupBy}
              mode={mode}
              range={range}
              bucketSeconds={bucketSeconds}
              coverage={data.coverage}
              timelineMode={timelineMode}
              locale={locale}
            />
          )}
        </div>
      ))}
    </div>
  );
}

/** 紧凑行列表：先显示 10 行，其后「展开其余 n 个」 */
function CompactList({
  items,
  groupBy,
  mode,
  range,
  bucketSeconds,
  coverage,
  timelineMode,
  locale,
}: {
  items: readonly V2Item[];
  groupBy: V2GroupBy;
  mode: V2HealthMode;
  range: V2MonitorRange;
  bucketSeconds: number;
  coverage: V2Coverage;
  timelineMode: V2TimelineMode;
  locale: string;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const hidden = Math.max(0, items.length - COMPACT_VISIBLE);
  const shown = expanded ? items : items.slice(0, COMPACT_VISIBLE);
  return (
    <div className="flex flex-col gap-2">
      <ul className="m-0 flex flex-col gap-2 p-0">
        {shown.map((item, idx) => (
          <V2MatrixRow
            key={`${item.platform}-${item.groupId ?? ""}-${item.model ?? ""}-${idx}`}
            item={item}
            groupBy={groupBy}
            mode={mode}
            range={range}
            bucketSeconds={bucketSeconds}
            coverage={coverage}
            timelineMode={timelineMode}
            locale={locale}
          />
        ))}
      </ul>
      {hidden > 0 && (
        <PillButton
          size="sm"
          variant="muted"
          className="self-start"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded
            ? t("luchikey.statusV2.matrix.showLess")
            : t("luchikey.statusV2.matrix.showMore", { n: hidden })}
        </PillButton>
      )}
    </div>
  );
}

function V2GroupCard({
  item,
  index,
  range,
  mode,
  bucketSeconds,
  coverage,
  timelineMode,
  impact,
  highlighted = false,
  locale,
  onReportIssue,
}: {
  item: V2Item;
  index: number;
  range: V2MonitorRange;
  mode: V2HealthMode;
  bucketSeconds: number;
  coverage: V2Coverage;
  timelineMode: V2TimelineMode;
  impact?: GroupImpact;
  highlighted?: boolean;
  locale: string;
  onReportIssue?: (name: string) => void;
}) {
  const { t } = useTranslation();
  const displayName = rowDisplayName(t, item, "platform_group", locale);
  const state = healthStateFor(item.health, item.metrics, mode);
  const [zoomSlice, setZoomSlice] = useState<{
    start: number;
    end: number;
  } | null>(null);

  useEffect(() => {
    setZoomSlice(null);
  }, [range, timelineMode, item.buckets.length, item.sampleBuckets.length]);

  const allCells = useMemo(
    () =>
      buildStripCells(t, item, bucketSeconds, locale, mode, {
        coverage,
        timelineMode,
      }),
    [t, item, bucketSeconds, locale, mode, coverage, timelineMode],
  );
  const cells = useMemo(() => {
    if (!zoomSlice || allCells.length <= MIN_ZOOM_CELLS) return allCells;
    const start = Math.max(0, Math.min(allCells.length - 1, zoomSlice.start));
    const end = Math.max(start + 1, Math.min(allCells.length, zoomSlice.end));
    return allCells.slice(start, end);
  }, [allCells, zoomSlice]);

  const handleStripWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (
      (!event.ctrlKey && !event.metaKey) ||
      allCells.length <= MIN_ZOOM_CELLS
    ) {
      return;
    }
    event.preventDefault();
    const total = allCells.length;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio =
      rect.width > 0
        ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
        : 0.5;
    setZoomSlice((prev) => {
      const curStart = prev?.start ?? 0;
      const curEnd = prev?.end ?? total;
      const curSpan = Math.max(MIN_ZOOM_CELLS, curEnd - curStart);
      const nextSpan =
        event.deltaY < 0
          ? Math.max(MIN_ZOOM_CELLS, Math.floor(curSpan * 0.75))
          : Math.min(total, Math.ceil(curSpan * 1.35));
      if (nextSpan >= total) return null;
      const anchor = curStart + Math.round(curSpan * ratio);
      const nextStart = Math.max(
        0,
        Math.min(total - nextSpan, Math.round(anchor - nextSpan * ratio)),
      );
      return { start: nextStart, end: nextStart + nextSpan };
    });
  };

  const unhealthy = state === "down" || state === "degraded";

  return (
    <section
      data-testid={`lk-status-group-${item.groupId ?? index}`}
      data-highlighted={highlighted ? "true" : undefined}
      className={cn(
        "lk-row rounded-[20px] p-4",
        highlighted && "ring-2 ring-[var(--lk-link)]",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <span
            title={displayName}
            className="truncate text-[14.5px] font-bold text-[var(--lk-ink-1)]"
          >
            {displayName}
          </span>
          <StatusPill tone={TONE_FOR_HEALTH[state]}>
            {t(`luchikey.statusV2.health.${state}`)}
          </StatusPill>
          {item.groupRateMultiplier !== null && (
            <StatusPill tone="info" dot={false}>
              {t("luchikey.status.multiplierBadge", {
                rate: formatMultiplier(item.groupRateMultiplier),
              })}
            </StatusPill>
          )}
        </div>
        <div className="lk-num flex shrink-0 flex-wrap items-center gap-2 text-[12px] text-[var(--lk-ink-2)]">
          {item.metrics.hasSamples ? (
            <V2MetricText metrics={item.metrics} />
          ) : (
            <span className="text-[var(--lk-ink-3)]">
              {t("luchikey.status.range.samplesEmpty", {
                range: rangeLabel(t, range),
              })}
            </span>
          )}
          {onReportIssue && unhealthy && (
            <PillButton
              size="sm"
              variant="outline"
              onClick={() => onReportIssue(displayName)}
            >
              {t("luchikey.status.reportIssue")}
            </PillButton>
          )}
        </div>
      </div>
      {item.candyChecks.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {item.candyChecks.map((candy) => (
            <CandyPill
              key={`${candy.model}-${candy.reasoningEffort}`}
              candy={candy}
              locale={locale}
            />
          ))}
        </div>
      )}
      <div
        onWheel={handleStripWheel}
        title={
          allCells.length > MIN_ZOOM_CELLS
            ? t("luchikey.statusV2.matrix.zoomHint")
            : undefined
        }
        className="mt-2.5 flex flex-col gap-1.5"
      >
        {zoomSlice && (
          <div className="flex justify-end">
            <PillButton
              size="sm"
              variant="ghost"
              icon={RotateCcw}
              onClick={() => setZoomSlice(null)}
            >
              {t("luchikey.statusV2.matrix.resetZoom")}
            </PillButton>
          </div>
        )}
        <StatusStrip
          cells={cells}
          ariaLabel={displayName}
          emptyText={t("luchikey.status.range.samplesEmpty", {
            range: rangeLabel(t, range),
          })}
        />
      </div>
      {unhealthy && (
        <ChannelImpactStrip
          health={state}
          groupId={item.groupId}
          platform={item.platform}
          impact={impact}
        />
      )}
    </section>
  );
}

function V2MetricText({ metrics }: { metrics: V2Item["metrics"] }) {
  const { t } = useTranslation();
  const p50 = metrics.ttft?.p50Ms;
  const avail = effectiveAvailability(metrics.errorRate);
  const showRawTitle = Math.abs(avail - metrics.successRate) >= 0.001;
  return (
    <>
      <span
        title={
          showRawTitle
            ? t("luchikey.statusV2.matrix.rawSuccessRate", {
                value: `${(metrics.successRate * 100).toFixed(1)}%`,
              })
            : undefined
        }
      >
        {t("luchikey.status.availabilityPercent", {
          percent: (avail * 100).toFixed(1),
        })}
      </span>
      {p50 !== null && p50 !== undefined && (
        <span>
          {t("luchikey.status.ttftValue", { value: formatLatency(p50) })}
        </span>
      )}
      <span>
        {t("luchikey.status.metrics.cacheValue", {
          value: formatRatio(metrics.cacheRate),
        })}
      </span>
    </>
  );
}

const PASS_VERDICTS = new Set(["correct", "ok", "pass"]);
const FAIL_VERDICTS = new Set(["incorrect", "fail", "failed"]);

function candyVerdictText(
  t: (key: string, options?: Record<string, unknown>) => string,
  model: string,
  rawVerdict: string,
): { passed: boolean; failed: boolean; text: string } {
  const verdict = rawVerdict.trim().toLowerCase();
  const passed = PASS_VERDICTS.has(verdict);
  const failed = FAIL_VERDICTS.has(verdict);
  const text = passed
    ? t("luchikey.status.candyVerdictOk", { model })
    : failed
      ? t("luchikey.status.candyVerdictIncorrect", { model })
      : verdict === "error"
        ? t("luchikey.status.candyVerdictError", { model })
        : t("luchikey.status.candyVerdictWarn", {
            model,
            verdict: rawVerdict,
          });
  return { passed, failed, text };
}

/** 测智（降智检测）：保留最近一次结论药丸 + 多槽历史柱状条，点击展开最多 100 条历史明细 */
function CandyPill({ candy, locale }: { candy: CandyCheck; locale: string }) {
  const { t } = useTranslation();
  const latest = candy.results[candy.results.length - 1];
  if (!latest) return null;
  const recent = candy.results.slice(-MAX_CANDY_HISTORY);
  const sparkSlice = recent.slice(-24);
  const { passed, text } = candyVerdictText(t, candy.model, latest.verdict);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex max-w-full items-center gap-1.5 rounded-full text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)]"
        >
          <StatusPill tone={passed ? "ok" : "warn"} className="shrink-0">
            {text}
          </StatusPill>
          {sparkSlice.length > 1 && (
            <span
              aria-hidden="true"
              className="inline-flex items-center gap-[1.5px] rounded-full bg-[var(--lk-fill)] px-1.5 py-1"
            >
              {sparkSlice.map((entry, idx) => {
                const v = entry.verdict.trim().toLowerCase();
                const barClass = PASS_VERDICTS.has(v)
                  ? "bg-[var(--lk-status-ok-dot)]"
                  : FAIL_VERDICTS.has(v)
                    ? "bg-[var(--lk-status-exhausted-dot)]"
                    : "bg-[var(--lk-status-warn-dot)]";
                return (
                  <span
                    key={`${entry.checkedAt}-${idx}`}
                    className={cn("h-2.5 w-[2px] rounded-full", barClass)}
                  />
                );
              })}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[340px] max-w-[90vw] rounded-[18px] p-3">
        <div className="mb-2 flex items-center justify-between gap-2 text-[12px] font-semibold text-[var(--lk-ink-1)]">
          <span className="truncate">
            {t("luchikey.statusV2.matrix.candyHistoryTitle", {
              model: candy.model,
              count: recent.length,
            })}
          </span>
          {candy.reasoningEffort && (
            <StatusPill tone="off" dot={false} size="sm">
              {candy.reasoningEffort}
            </StatusPill>
          )}
        </div>
        <ul className="m-0 flex max-h-60 list-none flex-col gap-1.5 overflow-y-auto p-0">
          {[...recent].reverse().map((entry, idx) => {
            const info = candyVerdictText(t, candy.model, entry.verdict);
            return (
              <li
                key={`${entry.checkedAt}-${idx}`}
                className="rounded-xl bg-[var(--lk-fill)] px-2.5 py-2 text-[11.5px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <StatusPill
                    tone={
                      info.passed ? "ok" : info.failed ? "exhausted" : "warn"
                    }
                    size="sm"
                  >
                    {info.text}
                  </StatusPill>
                  <span className="lk-num text-[11px] text-[var(--lk-ink-3)]">
                    {[
                      entry.latencyMs !== null
                        ? formatLatency(entry.latencyMs)
                        : null,
                      formatDateTime(entry.checkedAt, locale),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>
                {entry.reason && (
                  <p className="m-0 mt-1 break-words text-[var(--lk-ink-2)]">
                    {entry.reason}
                  </p>
                )}
                {entry.answerPreview && (
                  <p className="m-0 mt-1 line-clamp-3 break-words font-mono text-[11px] text-[var(--lk-ink-3)]">
                    {entry.answerPreview}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
