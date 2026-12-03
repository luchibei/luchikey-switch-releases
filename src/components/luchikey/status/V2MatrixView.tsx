import { useTranslation } from "react-i18next";
import {
  PillButton,
  StatusPill,
  StatusStrip,
  type StatusStripCell,
} from "@/components/luchikey/kit";
import type { V2MatrixData, V2MonitorRange } from "@/lib/api/relayStatus";
import { formatMultiplier } from "@/lib/luchikey/modelPrice";
import { formatPlatformName } from "@/lib/luchikey/relay";
import {
  TONE_FOR_HEALTH,
  formatBucketLabel,
  formatRatio,
  healthLabel,
  rangeLabel,
} from "./statusFormat";

type V2Item = V2MatrixData["items"][number];
type CandyCheck = V2Item["candyChecks"][number];

/** 按平台分组（保持网关给的顺序） */
function groupByPlatform(items: readonly V2Item[]): [string, V2Item[]][] {
  return items.reduce<[string, V2Item[]][]>((acc, item) => {
    const key = item.platform || "other";
    const found = acc.find(([platform]) => platform === key);
    return found
      ? acc.map((entry) =>
          entry === found ? [entry[0], [...entry[1], item]] : entry,
        )
      : [...acc, [key, [item]]];
  }, []);
}

export function V2MatrixView({
  data,
  range,
  locale,
  onReportIssue,
}: {
  data: V2MatrixData;
  range: V2MonitorRange;
  locale: string;
  onReportIssue?: (name: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col gap-4">
      {data.coverage.bootstrap?.active && (
        <div className="rounded-2xl bg-[var(--lk-notice-bg)] px-4 py-2 text-[12.5px] text-[var(--lk-ink-2)]">
          {t("luchikey.status.v2Bootstrap", {
            percent: Math.round(data.coverage.bootstrap.progressPercent),
          })}
        </div>
      )}
      {data.items.length === 0 && (
        <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
          {t("luchikey.status.range.samplesEmpty", {
            range: rangeLabel(t, range),
          })}
        </p>
      )}
      {groupByPlatform(data.items).map(([platform, items]) => (
        <div key={platform} className="flex flex-col gap-2.5">
          <h2 className="m-0 text-[13px] font-bold text-[var(--lk-ink-3)]">
            {formatPlatformName(platform, t)}
          </h2>
          {items.map((item, idx) => (
            <V2GroupCard
              key={`${item.platform}-${item.groupId ?? item.groupName}-${idx}`}
              item={item}
              index={idx}
              range={range}
              bucketSeconds={data.coverage.bucketSeconds}
              locale={locale}
              onReportIssue={onReportIssue}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

function V2GroupCard({
  item,
  index,
  range,
  bucketSeconds,
  locale,
  onReportIssue,
}: {
  item: V2Item;
  index: number;
  range: V2MonitorRange;
  bucketSeconds: number;
  locale: string;
  onReportIssue?: (name: string) => void;
}) {
  const { t } = useTranslation();
  const displayName = item.groupName || formatPlatformName(item.platform, t);
  const cells: StatusStripCell[] = item.buckets.map((bucket) => ({
    key: bucket.bucketStart,
    state: bucket.metrics.hasSamples ? bucket.health.health : "unknown",
    label: formatBucketLabel(bucket.bucketStart, bucketSeconds, locale),
    detail: bucket.metrics.hasSamples
      ? [
          formatRatio(bucket.metrics.successRate),
          bucket.metrics.ttft?.p50Ms
            ? `${Math.round(bucket.metrics.ttft.p50Ms)} ms`
            : null,
          t("luchikey.status.metrics.cacheValue", {
            value: formatRatio(bucket.metrics.cacheRate),
          }),
        ]
          .filter(Boolean)
          .join(" · ")
      : undefined,
  }));
  const unhealthy =
    item.health.health === "down" || item.health.health === "degraded";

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
          <StatusPill tone={TONE_FOR_HEALTH[item.health.health]}>
            {healthLabel(t, item.health.health)}
          </StatusPill>
          {item.groupRateMultiplier !== null && (
            <StatusPill tone="info">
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
        <span>{t("luchikey.status.ttftMs", { ms: Math.round(p50) })}</span>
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
