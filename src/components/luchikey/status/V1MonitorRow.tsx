import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, History, RotateCw } from "lucide-react";
import { PillButton, StatusPill, StatusStrip } from "@/components/luchikey/kit";
import type { V1ListData } from "@/lib/api/relayStatus";
import { formatLocalizedGroupName } from "@/lib/luchikey/localizedGroupCopy";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { relayQueryKeys } from "../account/queries";
import { useV1MonitorDetail } from "../account/statusQueries";
import { TONE_FOR_HEALTH, formatLatency, formatRatio } from "./statusFormat";
import { ChannelImpactStrip, type GroupImpact } from "./statusImpact";
import { V1DegradationDialog } from "./V1DegradationDialog";
import { buildV1Cells, v1HealthReasonText } from "./v1Format";

/** V1 的可用率窗口（和网页控制台一样：7 / 15 / 30 天） */
export const V1_WINDOWS = ["7d", "15d", "30d"] as const;
export type V1Window = (typeof V1_WINDOWS)[number];

const MAX_CONCURRENT_V1_DETAILS = 4;
const activeV1Details = new Set<number>();
const waitingV1Details: Array<() => void> = [];

function releaseV1DetailSlot(id: number) {
  if (!activeV1Details.delete(id)) return;
  while (
    activeV1Details.size < MAX_CONCURRENT_V1_DETAILS &&
    waitingV1Details.length > 0
  ) {
    const next = waitingV1Details.shift();
    next?.();
  }
}

function useNearRow(): [React.RefObject<HTMLElement>, boolean] {
  const ref = useRef<HTMLElement>(null);
  const [near, setNear] = useState(
    () => typeof IntersectionObserver === "undefined",
  );
  useEffect(() => {
    if (near) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      {
        root: el.closest(".lk-page-scroll"),
        rootMargin: "200px",
      },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [near]);
  return [ref, near];
}

type V1Item = V1ListData["items"][number];

/**
 * 窗口内的可用率：7 天直接用列表里的数；15 / 30 天要读详情里主模型那一行（读到之前 null）。
 * 网关给的是百分数（如 99.4）。
 */
function windowAvailability(
  item: V1Item,
  window: V1Window,
  detail: ReturnType<typeof useV1MonitorDetail>["data"],
): number | null {
  if (window === "7d") return item.availability7d;
  const primary = detail?.models.find((m) => m.model === item.primaryModel);
  if (!primary) return null;
  return window === "15d" ? primary.availability15d : primary.availability30d;
}

export function V1MonitorRow({
  item,
  locale,
  window,
  groupId,
  impact,
  onReportIssue,
}: {
  item: V1Item;
  locale: string;
  window: V1Window;
  groupId?: number | null;
  impact?: GroupImpact;
  onReportIssue?: (name: string) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [degradationOpen, setDegradationOpen] = useState(false);
  const [rowRef, near] = useNearRow();
  const wantDetail = expanded || (window !== "7d" && near);
  const hasCached =
    queryClient.getQueryData(relayQueryKeys.statusV1Detail(item.id)) !==
    undefined;
  const [granted, setGranted] = useState(false);
  const [failed, setFailed] = useState(false);
  const needDetail = expanded || (wantDetail && (hasCached || granted));
  const detailQuery = useV1MonitorDetail(needDetail ? item.id : null);
  const resolvedCached = hasCached || detailQuery.data !== undefined;
  const availability = windowAvailability(item, window, detailQuery.data);

  // 列表刷新或换条目时清掉旧的失败标记，让失败行重新排队重试
  useEffect(() => {
    setFailed(false);
  }, [item]);

  const settled = detailQuery.isSuccess || detailQuery.isError;
  useEffect(() => {
    if (!wantDetail || expanded || resolvedCached) {
      releaseV1DetailSlot(item.id);
      setGranted(false);
      setFailed(false);
      return;
    }
    if (failed) {
      releaseV1DetailSlot(item.id);
      setGranted(false);
      return;
    }
    if (granted) {
      if (settled && !detailQuery.isFetching) {
        releaseV1DetailSlot(item.id);
        setGranted(false);
        if (detailQuery.isError) setFailed(true);
      }
      return;
    }
    let cancelled = false;
    const tryAcquire = () => {
      if (cancelled) return;
      if (
        activeV1Details.size < MAX_CONCURRENT_V1_DETAILS ||
        activeV1Details.has(item.id)
      ) {
        activeV1Details.add(item.id);
        setGranted(true);
        return;
      }
      waitingV1Details.push(tryAcquire);
    };
    tryAcquire();
    return () => {
      cancelled = true;
      const idx = waitingV1Details.indexOf(tryAcquire);
      if (idx >= 0) waitingV1Details.splice(idx, 1);
    };
  }, [
    wantDetail,
    expanded,
    resolvedCached,
    failed,
    granted,
    settled,
    detailQuery.isError,
    detailQuery.isFetching,
    item.id,
  ]);

  useEffect(
    () => () => {
      releaseV1DetailSlot(item.id);
      setGranted(false);
      setFailed(false);
    },
    [item.id],
  );

  const cells = useMemo(
    () => buildV1Cells(t, item.timeline, locale),
    [t, item.timeline, locale],
  );
  const cache = item.todayCacheRate;
  const providerName = formatPlatformName(item.provider, t);
  const rawGroupName = item.groupName.trim();
  const groupName = rawGroupName
    ? formatLocalizedGroupName(rawGroupName, locale)
    : "";
  const showGroup =
    rawGroupName !== "" &&
    rawGroupName.toLowerCase() !== item.provider.trim().toLowerCase() &&
    rawGroupName !== providerName;
  const reason = v1HealthReasonText(t, item.healthReason);
  const unhealthy = item.health === "down" || item.health === "degraded";

  return (
    <section ref={rowRef} className="lk-row rounded-[20px] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-left text-[14.5px] font-bold text-[var(--lk-ink-1)] hover:text-[var(--lk-link)]"
          >
            {expanded ? (
              <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0" />
            ) : (
              <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" />
            )}
            <span title={item.name} className="truncate">
              {item.name}
            </span>
          </button>
          <StatusPill tone={TONE_FOR_HEALTH[item.health]} className="shrink-0">
            {t(`luchikey.statusV2.health.${item.health}`)}
          </StatusPill>
          <StatusPill tone="off" dot={false}>
            {providerName}
          </StatusPill>
          {showGroup && <StatusPill tone="off">{groupName}</StatusPill>}
          {item.primaryModel && (
            <StatusPill tone="off">{item.primaryModel}</StatusPill>
          )}
          {item.extraModels.length > 0 && (
            <StatusPill tone="info">
              {t("luchikey.status.v1.extraModels", {
                n: item.extraModels.length,
              })}
            </StatusPill>
          )}
          {reason && (
            <p className="m-0 w-full text-[12px] text-[var(--lk-ink-3)]">
              {reason}
            </p>
          )}
        </div>
        <div className="lk-num flex flex-wrap items-center gap-2 text-[12px] text-[var(--lk-ink-2)]">
          <span>
            {availability !== null ? (
              t("luchikey.status.availabilityPercent", {
                percent: Math.round(availability * 10) / 10,
              })
            ) : detailQuery.isError || failed ? (
              <PillButton
                size="sm"
                variant="outline"
                icon={RotateCw}
                loading={detailQuery.isFetching}
                onClick={() => {
                  if (needDetail) {
                    void detailQuery.refetch();
                  } else {
                    setFailed(false);
                  }
                }}
              >
                {t("luchikey.status.retry")}
              </PillButton>
            ) : detailQuery.isSuccess ? (
              "—"
            ) : (
              t("luchikey.status.range.availabilityLoading")
            )}
          </span>
          <span>
            {t("luchikey.status.v1.dialogLatency", {
              value: formatLatency(item.primaryLatencyMs),
            })}
          </span>
          <span>
            {t("luchikey.status.v1.endpointPing", {
              value: formatLatency(item.primaryPingLatencyMs),
            })}
          </span>
          {cache?.hasSamples && (
            <span>
              {t("luchikey.status.metrics.cacheTodayValue", {
                value: formatRatio(cache.cacheRate),
              })}
            </span>
          )}
          {item.degradationCheckEnabled && (
            <PillButton
              size="sm"
              variant="ghost"
              icon={History}
              onClick={() => setDegradationOpen(true)}
            >
              {t("luchikey.status.degradation.open")}
            </PillButton>
          )}
          {onReportIssue && unhealthy && (
            <PillButton
              size="sm"
              variant="outline"
              onClick={() => onReportIssue(item.name)}
            >
              {t("luchikey.status.reportIssue")}
            </PillButton>
          )}
        </div>
      </div>

      <StatusStrip
        className="mt-2.5"
        cells={cells}
        ariaLabel={item.name}
        emptyText={t("luchikey.status.unknownSummary")}
      />

      {unhealthy && (
        <ChannelImpactStrip
          health={item.health}
          groupId={groupId}
          platform={item.provider}
          impact={impact}
        />
      )}

      {expanded && <V1ModelDetail query={detailQuery} />}
      {item.degradationCheckEnabled && (
        <V1DegradationDialog
          item={item}
          open={degradationOpen}
          locale={locale}
          onOpenChange={setDegradationOpen}
        />
      )}
    </section>
  );
}

function V1ModelDetail({
  query,
}: {
  query: ReturnType<typeof useV1MonitorDetail>;
}) {
  const { t } = useTranslation();
  return (
    <div className="mt-2.5 border-t border-[var(--lk-line)] pt-2.5 text-[12px]">
      {query.isLoading ? (
        <span role="status" className="text-[var(--lk-ink-3)]">
          {t("luchikey.status.loadingDetail")}
        </span>
      ) : query.isError ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[var(--lk-status-exhausted-fg)]">
          <span>
            {t("luchikey.status.errors.loadFailed", {
              error: relayErrorMessage(t, query.error),
            })}
          </span>
          <PillButton
            size="sm"
            variant="outline"
            icon={RotateCw}
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {t("luchikey.status.retry")}
          </PillButton>
        </div>
      ) : (
        <div className="grid gap-1.5">
          {(query.data?.models ?? []).map((m) => (
            <div
              key={m.model}
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate font-semibold text-[var(--lk-ink-1)]">
                  {m.model}
                </span>
                <StatusPill
                  tone={TONE_FOR_HEALTH[m.health]}
                  size="sm"
                  className="shrink-0"
                >
                  {t(`luchikey.statusV2.health.${m.health}`)}
                </StatusPill>
              </span>
              <div className="lk-num flex items-center gap-3 text-[var(--lk-ink-3)]">
                <span>
                  {t("luchikey.status.range.v1Windows", {
                    a7: m.availability7d.toFixed(1),
                    a15: m.availability15d.toFixed(1),
                    a30: m.availability30d.toFixed(1),
                  })}
                </span>
                {m.latestLatencyMs !== null && (
                  <span>{Math.round(m.latestLatencyMs)} ms</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
