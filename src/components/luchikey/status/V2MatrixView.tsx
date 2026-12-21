import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { PillButton, StatusPill, StatusStrip } from "@/components/luchikey/kit";
import type { V2MatrixData, V2MonitorRange } from "@/lib/api/relayStatus";
import { formatMultiplier } from "@/lib/luchikey/modelPrice";
import { formatPlatformName } from "@/lib/luchikey/relay";
import {
  V2MatrixRow,
  buildStripCells,
  groupByHasGroup,
  rowDisplayName,
  type V2MatrixItem,
} from "./V2MatrixRow";
import type { V2GroupBy } from "./statusRangeQueries";
import {
  TONE_FOR_HEALTH,
  formatLatency,
  formatRatio,
  rangeLabel,
} from "./statusFormat";
import { healthStateFor, type V2HealthMode } from "./v2Health";

type V2Item = V2MatrixItem;
type CandyCheck = V2Item["candyChecks"][number];

/** 紧凑行每个平台默认显示几行（含模型的维度可能上百行） */
const COMPACT_VISIBLE = 10;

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
        key={`${groupBy}:${range}`}
        items={items}
        groupBy={groupBy}
        mode={mode}
        range={range}
        bucketSeconds={bucketSeconds}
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
                locale={locale}
                onReportIssue={onReportIssue}
              />
            ))
          ) : (
            <CompactList
              key={`${groupBy}:${range}`}
              items={rows}
              groupBy={groupBy}
              mode={mode}
              range={range}
              bucketSeconds={bucketSeconds}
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
  locale,
}: {
  items: readonly V2Item[];
  groupBy: V2GroupBy;
  mode: V2HealthMode;
  range: V2MonitorRange;
  bucketSeconds: number;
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
  locale,
  onReportIssue,
}: {
  item: V2Item;
  index: number;
  range: V2MonitorRange;
  mode: V2HealthMode;
  bucketSeconds: number;
  locale: string;
  onReportIssue?: (name: string) => void;
}) {
  const { t } = useTranslation();
  const displayName = rowDisplayName(t, item, "platform_group");
  const state = healthStateFor(item.health, item.metrics, mode);
  const cells = buildStripCells(t, item, bucketSeconds, locale, mode);
  const unhealthy = state === "down" || state === "degraded";

  return (
    <section
      data-testid={`lk-status-group-${item.groupId ?? index}`}
      className="lk-row rounded-[20px] p-4"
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
            />
          ))}
        </div>
      )}
      <StatusStrip
        className="mt-2.5"
        cells={cells}
        ariaLabel={displayName}
        emptyText={t("luchikey.status.range.samplesEmpty", {
          range: rangeLabel(t, range),
        })}
      />
    </section>
  );
}

function V2MetricText({ metrics }: { metrics: V2Item["metrics"] }) {
  const { t } = useTranslation();
  const p50 = metrics.ttft?.p50Ms;
  return (
    <>
      <span>
        {t("luchikey.status.availabilityPercent", {
          percent: (metrics.successRate * 100).toFixed(1),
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

/** 测智（降智检测）最近一次的结论 */
function CandyPill({ candy }: { candy: CandyCheck }) {
  const { t } = useTranslation();
  const latest = candy.results[candy.results.length - 1];
  if (!latest) return null;
  const verdict = latest.verdict.trim().toLowerCase();
  const passed = PASS_VERDICTS.has(verdict);
  const model = candy.model;
  const text = passed
    ? t("luchikey.status.candyVerdictOk", { model })
    : FAIL_VERDICTS.has(verdict)
      ? t("luchikey.status.candyVerdictIncorrect", { model })
      : verdict === "error"
        ? t("luchikey.status.candyVerdictError", { model })
        : t("luchikey.status.candyVerdictWarn", {
            model,
            verdict: latest.verdict,
          });
  return <StatusPill tone={passed ? "ok" : "warn"}>{text}</StatusPill>;
}
