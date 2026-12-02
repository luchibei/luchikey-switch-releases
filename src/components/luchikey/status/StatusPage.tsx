import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertCircle,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  RefreshCw,
  RotateCw,
  WifiOff,
} from "lucide-react";
import {
  PillButton,
  SheetHeader,
  StatusPill,
  StatusStrip,
  type StatusStripCell,
  type StatusTone,
} from "@/components/luchikey/kit";
import { EDITION } from "@/config/edition";
import { settingsApi } from "@/lib/api/settings";
import type {
  UnifiedChannelHealth,
  V1ListData,
  V2MatrixData,
  V3StatusData,
} from "@/lib/api/relayStatus";
import { formatMultiplier } from "@/lib/luchikey/modelPrice";
import { formatPlatformName } from "@/lib/luchikey/relay";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { relayQueryKeys } from "../account/queries";
import { staleText } from "../account/staleText";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  useChannelStatusOverview,
  usePelicanList,
  useV1MonitorDetail,
} from "../account/statusQueries";
import { useSupportCenter } from "../support/SupportCenter";
import { IncidentsDialog } from "./IncidentsDialog";

const TONE_FOR_HEALTH: Record<UnifiedChannelHealth, StatusTone> = {
  ok: "ok",
  degraded: "warn",
  down: "exhausted",
  unknown: "off",
};

function healthLabel(
  t: (k: string) => string,
  health: UnifiedChannelHealth,
): string {
  switch (health) {
    case "ok":
      return t("luchikey.status.homeOk");
    case "down":
      return t("luchikey.status.toolGroupDown");
    case "degraded":
      return t("luchikey.status.toolGroupDegraded");
    default:
      return t("luchikey.status.unknownSummary");
  }
}

function formatClock(iso?: string | null, locale?: string): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleTimeString(locale || undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function V1MonitorRow({
  item,
  locale,
  onReportIssue,
}: {
  item: V1ListData["items"][number];
  locale: string;
  onReportIssue?: (name: string) => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const detailQuery = useV1MonitorDetail(expanded ? item.id : null);

  const cells: StatusStripCell[] = item.timeline.map((slot, idx) => ({
    key: `${slot.checkedAt}-${idx}`,
    state: slot.health,
    label: formatClock(slot.checkedAt, locale) || slot.checkedAt,
    detail: slot.latencyMs ? `${Math.round(slot.latencyMs)} ms` : undefined,
  }));

  return (
    <section className="lk-row rounded-[20px] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-left text-[14.5px] font-bold text-[var(--lk-ink-1)] hover:text-[var(--lk-link)]"
          >
            {expanded ? (
              <ChevronDown className="h-4 w-4 shrink-0" />
            ) : (
              <ChevronRight className="h-4 w-4 shrink-0" />
            )}
            <span title={item.name} className="truncate">
              {item.name}
            </span>
          </button>
          <StatusPill tone={TONE_FOR_HEALTH[item.health]}>
            {formatPlatformName(item.provider, t)}
          </StatusPill>
          {item.primaryModel && (
            <StatusPill tone="off">{item.primaryModel}</StatusPill>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--lk-ink-2)]">
          <span className="lk-num">
            {t("luchikey.status.availabilityPercent", {
              percent: Math.round(item.availability7d * 10) / 10,
            })}
          </span>
          {onReportIssue &&
            (item.health === "down" || item.health === "degraded") && (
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

      {expanded && (
        <div className="mt-2.5 border-t border-[var(--lk-line)] pt-2.5 text-[12px]">
          {detailQuery.isLoading ? (
            <span role="status" className="text-[var(--lk-ink-3)]">
              {t("luchikey.status.loadingDetail")}
            </span>
          ) : detailQuery.isError ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[var(--lk-status-exhausted-fg)]">
              <span>
                {t("luchikey.status.errors.loadFailed", {
                  error: relayErrorMessage(t, detailQuery.error),
                })}
              </span>
              <PillButton
                size="sm"
                variant="outline"
                icon={RotateCw}
                loading={detailQuery.isFetching}
                onClick={() => void detailQuery.refetch()}
              >
                {t("luchikey.status.retry")}
              </PillButton>
            </div>
          ) : (
            <div className="grid gap-1.5">
              {(detailQuery.data?.models ?? []).map((m) => (
                <div
                  key={m.model}
                  className="flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2">
                    <StatusPill tone={TONE_FOR_HEALTH[m.health]}>
                      {m.model}
                    </StatusPill>
                  </div>
                  <div className="lk-num flex items-center gap-3 text-[var(--lk-ink-3)]">
                    <span>
                      {t("luchikey.status.v1WindowAvailability", {
                        a7: m.availability7d.toFixed(1),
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
      )}
    </section>
  );
}

function V2MatrixView({
  data,
  locale,
  onReportIssue,
}: {
  data: V2MatrixData;
  locale: string;
  onReportIssue?: (name: string) => void;
}) {
  const { t } = useTranslation();

  const groupedByPlatform = new Map<string, V2MatrixData["items"]>();
  for (const item of data.items) {
    const key = item.platform || "other";
    const list = groupedByPlatform.get(key) ?? [];
    list.push(item);
    groupedByPlatform.set(key, list);
  }

  return (
    <div className="flex flex-col gap-4">
      {data.coverage.bootstrap?.active && (
        <div className="rounded-2xl bg-[var(--lk-notice-bg)] px-4 py-2 text-[12.5px] text-[var(--lk-ink-2)]">
          {t("luchikey.status.v2Bootstrap", {
            percent: Math.round(data.coverage.bootstrap.progressPercent),
          })}
        </div>
      )}

      {Array.from(groupedByPlatform.entries()).map(([platform, items]) => (
        <div key={platform} className="flex flex-col gap-2.5">
          <h2 className="m-0 text-[13px] font-bold text-[var(--lk-ink-3)]">
            {formatPlatformName(platform, t)}
          </h2>
          {items.map((item, idx) => {
            const displayName =
              item.groupName || formatPlatformName(platform, t);
            const cells: StatusStripCell[] = item.buckets.map((bucket) => ({
              key: bucket.bucketStart,
              state: bucket.metrics.hasSamples
                ? bucket.health.health
                : "unknown",
              label:
                formatClock(bucket.bucketStart, locale) || bucket.bucketStart,
              detail: bucket.metrics.hasSamples
                ? [
                    `${(bucket.metrics.successRate * 100).toFixed(1)}%`,
                    bucket.metrics.ttft?.p50Ms
                      ? `${Math.round(bucket.metrics.ttft.p50Ms)} ms`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : undefined,
            }));

            return (
              <section
                key={`${item.platform}-${item.groupId ?? item.groupName}-${idx}`}
                data-testid={`lk-status-group-${item.groupId ?? idx}`}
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
                      <>
                        <span>
                          {t("luchikey.status.availabilityPercent", {
                            percent: (item.metrics.successRate * 100).toFixed(
                              1,
                            ),
                          })}
                        </span>
                        {item.metrics.ttft?.p50Ms !== null &&
                          item.metrics.ttft?.p50Ms !== undefined && (
                            <span>
                              {t("luchikey.status.ttftMs", {
                                ms: Math.round(item.metrics.ttft.p50Ms),
                              })}
                            </span>
                          )}
                      </>
                    ) : (
                      <span className="text-[var(--lk-ink-3)]">
                        {t("luchikey.status.v2SamplesEmpty")}
                      </span>
                    )}
                    {onReportIssue &&
                      (item.health.health === "down" ||
                        item.health.health === "degraded") && (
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
                    {item.candyChecks.map((candy) => {
                      const latest = candy.results[candy.results.length - 1];
                      if (!latest) return null;
                      const verdict = latest.verdict.trim().toLowerCase();
                      const passed =
                        verdict === "correct" ||
                        verdict === "ok" ||
                        verdict === "pass";
                      const verdictText = passed
                        ? t("luchikey.status.candyVerdictOk", {
                            model: candy.model,
                          })
                        : verdict === "incorrect" ||
                            verdict === "fail" ||
                            verdict === "failed"
                          ? t("luchikey.status.candyVerdictIncorrect", {
                              model: candy.model,
                            })
                          : verdict === "error"
                            ? t("luchikey.status.candyVerdictError", {
                                model: candy.model,
                              })
                            : t("luchikey.status.candyVerdictWarn", {
                                model: candy.model,
                                verdict: latest.verdict,
                              });
                      return (
                        <StatusPill
                          key={`${candy.model}-${candy.reasoningEffort}`}
                          tone={passed ? "ok" : "warn"}
                        >
                          {verdictText}
                        </StatusPill>
                      );
                    })}
                  </div>
                )}
                <StatusStrip
                  className="mt-2.5"
                  cells={cells}
                  ariaLabel={displayName}
                  emptyText={t("luchikey.status.v2SamplesEmpty")}
                />
              </section>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function V3StatusView({
  data,
  locale,
  onReportIssue,
}: {
  data: V3StatusData;
  locale: string;
  onReportIssue?: (name: string) => void;
}) {
  const { t } = useTranslation();

  const renderComponent = (
    comp: V3StatusData["categories"][number]["components"][number],
  ) => {
    const cells: StatusStripCell[] = comp.cells.map((cell, idx) =>
      cell
        ? {
            key: `${cell.start}-${idx}`,
            state: cell.health,
            label: formatClock(cell.start, locale) || cell.start,
            detail: [
              cell.insufficient
                ? t("luchikey.status.unknownSummary")
                : `${(cell.successRate * 100).toFixed(1)}%`,
              cell.ttftP50Ms ? `${Math.round(cell.ttftP50Ms)} ms` : null,
              cell.probed && cell.probeLatencyMs
                ? t("luchikey.status.probedBadge", {
                    ms: Math.round(cell.probeLatencyMs),
                  })
                : null,
              cell.topError,
            ]
              .filter(Boolean)
              .join(" · "),
          }
        : {
            key: `empty-${idx}`,
            state: "unknown",
            label: "—",
          },
    );

    return (
      <section key={comp.id} className="lk-row rounded-[20px] p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <span
              title={comp.name}
              className="truncate text-[14.5px] font-bold text-[var(--lk-ink-1)]"
            >
              {comp.name}
            </span>
            <StatusPill tone={TONE_FOR_HEALTH[comp.health]}>
              {comp.model || healthLabel(t, comp.health)}
            </StatusPill>
            {comp.multiplier !== null && (
              <StatusPill tone="info">
                {t("luchikey.status.multiplierBadge", {
                  rate: formatMultiplier(comp.multiplier),
                })}
              </StatusPill>
            )}
          </div>
          <div className="lk-num flex shrink-0 flex-wrap items-center gap-2 text-[12px] text-[var(--lk-ink-2)]">
            {comp.availability !== null && (
              <span>
                {t("luchikey.status.availabilityPercent", {
                  percent: comp.availability.toFixed(1),
                })}
              </span>
            )}
            {onReportIssue &&
              (comp.health === "down" || comp.health === "degraded") && (
                <PillButton
                  size="sm"
                  variant="outline"
                  onClick={() => onReportIssue(comp.name)}
                >
                  {t("luchikey.status.reportIssue")}
                </PillButton>
              )}
          </div>
        </div>
        <StatusStrip
          className="mt-2.5"
          cells={cells}
          ariaLabel={comp.name}
          emptyText={t("luchikey.status.unknownSummary")}
        />
      </section>
    );
  };

  const featuredListed =
    data.featured !== null &&
    data.categories.some((cat) =>
      cat.components.some((comp) => comp.id === data.featured?.id),
    );

  return (
    <div className="flex flex-col gap-4">
      {data.featured && !featuredListed && renderComponent(data.featured)}
      {data.categories.map((cat) => (
        <div key={cat.id} className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between">
            <h2 className="m-0 text-[13.5px] font-bold text-[var(--lk-ink-2)]">
              {cat.name}
            </h2>
            {cat.availability !== null && (
              <span className="lk-num text-[12px] text-[var(--lk-ink-3)]">
                {t("luchikey.status.availabilityPercent", {
                  percent: cat.availability.toFixed(1),
                })}
              </span>
            )}
          </div>

          {cat.components.map(renderComponent)}
        </div>
      ))}
    </div>
  );
}

export function StatusPage() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const {
    loading,
    signedIn,
    status: accountStatus,
    openLogin,
  } = useRelayAccount();
  const currentOwner = signedIn ? (accountStatus?.user?.id ?? null) : null;
  const lastOwnerRef = useRef<number | null>(currentOwner);
  const status = useChannelStatusOverview(60_000);
  const support = useSupportCenter();
  const pelicanQuery = usePelicanList(signedIn && status.pelicanEnabled);
  const [incidentsOpen, setIncidentsOpen] = useState(false);

  useEffect(() => {
    const prevOwner = lastOwnerRef.current;
    lastOwnerRef.current = currentOwner;
    const switchedAccount = prevOwner !== null && prevOwner !== currentOwner;
    if (!loading && signedIn && !switchedAccount) return;
    setIncidentsOpen(false);
  }, [loading, signedIn, currentOwner]);

  const overview = status.data;
  const staleMsg =
    signedIn && status.isError && overview
      ? staleText(t, status, i18n.language)
      : undefined;

  const refreshStatus = () => {
    void status.refetch();
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.publicSettings,
    });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.pelicanList,
    });
    void queryClient.invalidateQueries({
      queryKey: [...relayQueryKeys.channelStatus, "v1-detail"],
    });
    void queryClient.invalidateQueries({
      queryKey: [...relayQueryKeys.channelStatus, "v3-incidents"],
    });
  };

  const openSupportWithContext = (channelName: string) => {
    if (!support.enabled) return;
    support.openTickets({
      title: `[${t("luchikey.status.title")}] ${channelName}`,
      body: `${channelName} (${status.mode.toUpperCase()})`,
    });
  };

  const subtitle =
    status.mode === "v2"
      ? t("luchikey.status.subtitleV2")
      : status.mode === "v3"
        ? t("luchikey.status.subtitleV3")
        : t("luchikey.status.subtitleV1");

  return (
    <>
      <SheetHeader
        className="px-[30px] pt-6"
        icon={Activity}
        tone="navy"
        title={t("luchikey.status.title")}
        subtitle={subtitle}
        actions={
          signedIn ? (
            <>
              {status.mode === "v3" && overview?.v3 && (
                <PillButton
                  size="sm"
                  variant="outline"
                  icon={AlertCircle}
                  onClick={() => setIncidentsOpen(true)}
                >
                  {t("luchikey.status.incidentsButton")}
                  {overview.v3.openIncidents > 0
                    ? ` (${overview.v3.openIncidents})`
                    : ""}
                </PillButton>
              )}
              <PillButton
                size="md"
                variant="muted"
                icon={RefreshCw}
                loading={status.isFetching}
                onClick={refreshStatus}
              >
                {t("luchikey.status.refresh")}
              </PillButton>
            </>
          ) : undefined
        }
      />

      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        <div className="flex flex-col gap-4 pb-8 pe-[22px] ps-[30px] pt-[18px]">
          {loading || (signedIn && status.isSettingsPending) ? (
            <div className="flex flex-col gap-3">
              {[0, 1].map((i) => (
                <div
                  key={i}
                  className="lk-row h-24 rounded-[20px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
                />
              ))}
            </div>
          ) : !signedIn ? (
            <div className="lk-row flex flex-col items-start gap-3 rounded-[22px] p-6">
              <p className="m-0 text-[14px] font-bold text-[var(--lk-ink-1)]">
                {t("luchikey.status.goSignIn")}
              </p>
              <PillButton onClick={() => openLogin()}>
                {t("luchikey.status.signIn")}
              </PillButton>
            </div>
          ) : status.isSettingsError ? (
            <div className="lk-row flex flex-col items-start gap-3 rounded-[22px] p-5">
              <p className="m-0 text-[13.5px] text-[var(--lk-ink-1)]">
                {t("luchikey.status.errors.loadFailed", {
                  error: relayErrorMessage(t, status.settingsError),
                })}
              </p>
              <PillButton
                size="sm"
                variant="outline"
                icon={RotateCw}
                loading={status.isFetching}
                onClick={refreshStatus}
              >
                {t("luchikey.status.retry")}
              </PillButton>
            </div>
          ) : !status.monitorEnabled ? (
            <div className="lk-row rounded-[22px] p-5 text-[13.5px] text-[var(--lk-ink-2)]">
              {t("luchikey.status.disabled")}
            </div>
          ) : status.isLoading && !overview ? (
            <div className="flex flex-col gap-3">
              {[0, 1].map((i) => (
                <div
                  key={i}
                  className="lk-row h-24 rounded-[20px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
                />
              ))}
            </div>
          ) : status.isError && !overview ? (
            <div className="lk-row flex flex-col items-start gap-3 rounded-[22px] p-5">
              <p className="m-0 text-[13.5px] text-[var(--lk-ink-1)]">
                {t("luchikey.status.errors.loadFailed", {
                  error: relayErrorMessage(t, status.error),
                })}
              </p>
              <PillButton
                size="sm"
                variant="outline"
                icon={RotateCw}
                loading={status.isFetching}
                onClick={refreshStatus}
              >
                {t("luchikey.status.retry")}
              </PillButton>
            </div>
          ) : (
            overview && (
              <>
                {staleMsg && (
                  <div
                    role="alert"
                    className="lk-row flex flex-wrap items-center gap-3 px-4 py-3"
                  >
                    <WifiOff
                      aria-hidden="true"
                      className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-status-warn-fg)]"
                    />
                    <p className="m-0 min-w-0 flex-1 text-[13px] text-[var(--lk-ink-2)]">
                      {staleMsg}
                    </p>
                    <PillButton
                      size="sm"
                      variant="outline"
                      icon={RotateCw}
                      loading={status.isFetching}
                      onClick={refreshStatus}
                    >
                      {t("luchikey.status.retry")}
                    </PillButton>
                  </div>
                )}
                <div className="lk-panel flex flex-wrap items-center justify-between gap-3 rounded-[22px] p-4">
                  <div className="flex items-center gap-2.5">
                    <StatusPill tone={TONE_FOR_HEALTH[overview.overallHealth]}>
                      {overview.overallHealth === "down"
                        ? t("luchikey.status.downSummary", {
                            n: overview.downCount,
                          })
                        : overview.overallHealth === "degraded"
                          ? t("luchikey.status.degradedSummary", {
                              n: overview.degradedCount,
                            })
                          : overview.overallHealth === "ok"
                            ? t("luchikey.status.allOperational")
                            : t("luchikey.status.unknownSummary")}
                    </StatusPill>
                  </div>
                  {overview.dataThrough && (
                    <span className="lk-num text-[12px] text-[var(--lk-ink-3)]">
                      {t("luchikey.status.dataThrough", {
                        time: formatClock(overview.dataThrough, i18n.language),
                      })}
                    </span>
                  )}
                </div>

                {overview.mode === "v2" && overview.v2 && (
                  <V2MatrixView
                    data={overview.v2}
                    locale={i18n.language}
                    onReportIssue={
                      support.enabled ? openSupportWithContext : undefined
                    }
                  />
                )}
                {overview.mode === "v3" && overview.v3 && (
                  <V3StatusView
                    data={overview.v3}
                    locale={i18n.language}
                    onReportIssue={
                      support.enabled ? openSupportWithContext : undefined
                    }
                  />
                )}
                {overview.mode === "v1" && overview.v1 && (
                  <div className="flex flex-col gap-3">
                    {overview.v1.items.map((item) => (
                      <V1MonitorRow
                        key={item.id}
                        item={item}
                        locale={i18n.language}
                        onReportIssue={
                          support.enabled ? openSupportWithContext : undefined
                        }
                      />
                    ))}
                  </div>
                )}

                {status.pelicanEnabled && (
                  <section className="lk-row rounded-[22px] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="m-0 text-[14px] font-bold text-[var(--lk-ink-1)]">
                          {t("luchikey.status.pelicanTitle")}
                        </h2>
                        <p className="m-0 mt-0.5 text-[12px] text-[var(--lk-ink-3)]">
                          {t("luchikey.status.pelicanHint")}
                        </p>
                      </div>
                      <PillButton
                        size="sm"
                        variant="outline"
                        icon={ExternalLink}
                        onClick={() =>
                          void settingsApi
                            .openExternal(EDITION.pelicanShowcaseUrl)
                            .catch((error) =>
                              toast.error(relayErrorMessage(t, error)),
                            )
                        }
                      >
                        {t("luchikey.status.pelicanOpenBrowser")}
                      </PillButton>
                    </div>
                    {pelicanQuery.data && pelicanQuery.data.length > 0 && (
                      <ul className="m-0 mt-3 flex list-none flex-col gap-1.5 p-0">
                        {pelicanQuery.data.slice(0, 6).map((item) => (
                          <li
                            key={item.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--lk-fill)] px-3 py-1.5 text-[12px]"
                          >
                            <span className="font-medium text-[var(--lk-ink-1)]">
                              {item.groupName} · {item.model}
                              {item.reasoningEffort
                                ? ` (${item.reasoningEffort})`
                                : ""}
                            </span>
                            <span className="lk-num text-[var(--lk-ink-3)]">
                              {formatClock(item.checkedAt, i18n.language) ||
                                item.checkedAt}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                )}
              </>
            )
          )}
        </div>
      </div>

      {signedIn && !loading && status.mode === "v3" && (
        <IncidentsDialog open={incidentsOpen} onOpenChange={setIncidentsOpen} />
      )}
    </>
  );
}
