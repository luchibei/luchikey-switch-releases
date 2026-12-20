import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertCircle,
  RefreshCw,
  RotateCw,
  WifiOff,
} from "lucide-react";
import {
  PillButton,
  SegmentedSwitch,
  SheetHeader,
  StatusLegend,
  StatusPill,
} from "@/components/luchikey/kit";
import type { ChannelStatusOverview } from "../account/statusQueries";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { relayQueryKeys } from "../account/queries";
import { staleText } from "../account/staleText";
import { useRelayAccount } from "../account/RelayAccountProvider";
import { useChannelStatusOverview } from "../account/statusQueries";
import { useSupportCenter } from "../support/SupportCenter";
import { IncidentsDialog, type IncidentJump } from "./IncidentsDialog";
import { PelicanSection } from "./PelicanSection";
import { V1MonitorRow, V1_WINDOWS, type V1Window } from "./V1MonitorRow";
import { V2Section } from "./V2Section";
import { V3Section } from "./V3Section";
import type { V3JumpRequest } from "./useV3Window";
import { v3IncidentJumpEnd } from "./v3Format";
import { TONE_FOR_HEALTH, formatClock, rangeLabel } from "./statusFormat";

/** V1 图例的四项（文案和 V2 的健康状态共用） */
const V1_LEGEND_STATES = ["ok", "degraded", "down", "unknown"] as const;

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
  const [incidentsOpen, setIncidentsOpen] = useState(false);
  const [v1Window, setV1Window] = useState<V1Window>("7d");
  const [v3Jump, setV3Jump] = useState<V3JumpRequest | undefined>();
  // 换范围、换筛选、各页签取数时头部「刷新」也转圈（服务状态的键都在 channelStatus 下）
  const statusFetching =
    useIsFetching({ queryKey: relayQueryKeys.channelStatus }) > 0;

  useEffect(() => {
    const prevOwner = lastOwnerRef.current;
    lastOwnerRef.current = currentOwner;
    const switchedAccount = prevOwner !== null && prevOwner !== currentOwner;
    if (!loading && signedIn && !switchedAccount) return;
    setIncidentsOpen(false);
    setV1Window("7d");
    setV3Jump(undefined);
  }, [loading, signedIn, currentOwner]);

  const overview = status.data;
  const staleMsg =
    signedIn && status.isError && overview
      ? staleText(t, status, i18n.language)
      : undefined;

  // 服务状态的查询键都在 channelStatus 前缀下（各时间范围、按模型、错误分布、V1 详情、V3 事件）
  const refreshStatus = () => {
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.channelStatus,
    });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.publicSettings,
    });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.pelicanList,
    });
  };

  const openSupportWithContext = (channelName: string) => {
    if (!support.enabled) return;
    support.openTickets({
      title: `[${t("luchikey.status.title")}] ${channelName}`,
      body: `${channelName} (${status.mode.toUpperCase()})`,
    });
  };

  const reportIssue = support.enabled ? openSupportWithContext : undefined;

  // 事件记录「在状态条中查看」：按最新窗口算 end，交给 V3Section 翻过去
  const v3Live = overview?.v3;
  const incidentJump: IncidentJump | undefined = v3Live
    ? {
        resolve: (startedAt) =>
          v3IncidentJumpEnd(startedAt, {
            windowEnd: v3Live.window.end,
            intervalMinutes: v3Live.intervalMinutes,
            cellCount: v3Live.cellCount,
          }),
        onJump: (end, component) =>
          setV3Jump((prev) => ({
            end,
            seq: (prev?.seq ?? 0) + 1,
            componentId: component?.id,
            componentName: component?.name,
          })),
      }
    : undefined;

  const subtitle = status.isSettingsPending
    ? t("luchikey.status.subtitlePending")
    : status.mode === "v2"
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
                loading={status.isFetching || statusFetching}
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
        className="lk-page-scroll min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        <div className="flex flex-col gap-4 pb-8 pe-[22px] ps-[30px] pt-[18px]">
          {loading || (signedIn && status.isSettingsPending) ? (
            <div role="status" className="flex flex-col gap-3">
              <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
                {t("luchikey.status.loading")}
              </p>
              {[0, 1].map((i) => (
                <div
                  key={i}
                  aria-hidden="true"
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
            <div role="status" className="flex flex-col gap-3">
              <p className="m-0 text-[12px] text-[var(--lk-ink-3)]">
                {t("luchikey.status.loading")}
              </p>
              {[0, 1].map((i) => (
                <div
                  key={i}
                  aria-hidden="true"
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
                      loading={status.isFetching || statusFetching}
                      onClick={refreshStatus}
                    >
                      {t("luchikey.status.retry")}
                    </PillButton>
                  </div>
                )}
                <div className="lk-panel flex flex-wrap items-center justify-between gap-3 rounded-[22px] p-4">
                  <div className="flex flex-wrap items-center gap-2.5">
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
                    {staleMsg && (
                      <StatusPill tone="warn">
                        {t("luchikey.status.staleBadge")}
                      </StatusPill>
                    )}
                  </div>
                  {/* V2 的顶部汇总始终是未筛选的近 90 分钟全部可见分组，标明范围避免与下方筛选/时间范围混淆 */}
                  {overview.mode === "v2" ? (
                    <span className="text-[12px] text-[var(--lk-ink-3)]">
                      {t("luchikey.statusV2.overviewScope", {
                        range: rangeLabel(t, "90m"),
                        defaultValue: i18n.language
                          .toLowerCase()
                          .startsWith("zh")
                          ? "全部可见分组 · 近 {{range}}（不受下方筛选影响）"
                          : "All visible groups · last {{range}} (unfiltered)",
                      })}
                    </span>
                  ) : overview.dataThrough ? (
                    <span className="lk-num text-[12px] text-[var(--lk-ink-3)]">
                      {t("luchikey.status.dataThrough", {
                        time: formatClock(overview.dataThrough, i18n.language),
                      })}
                    </span>
                  ) : (
                    overview.mode === "v3" && (
                      <span className="text-[12px] text-[var(--lk-ink-3)]">
                        {t("luchikey.status.v3.noData")}
                      </span>
                    )
                  )}
                </div>

                {overview.mode === "v2" && overview.v2 && (
                  <V2Section
                    key={currentOwner ?? "signed-out"}
                    liveMatrix={overview.v2}
                    locale={i18n.language}
                    onReportIssue={reportIssue}
                  />
                )}
                {overview.mode === "v3" && overview.v3 && (
                  <V3Section
                    key={currentOwner ?? "signed-out"}
                    live={overview.v3}
                    locale={i18n.language}
                    onReportIssue={reportIssue}
                    jump={v3Jump}
                  />
                )}
                {overview.mode === "v1" && overview.v1 && (
                  <V1Monitors
                    key={currentOwner ?? "signed-out"}
                    items={overview.v1.items}
                    window={v1Window}
                    onWindowChange={setV1Window}
                    locale={i18n.language}
                    onReportIssue={reportIssue}
                  />
                )}

                {status.pelicanEnabled && <PelicanSection enabled={signedIn} />}
              </>
            )
          )}
        </div>
      </div>

      {signedIn && !loading && status.mode === "v3" && (
        <IncidentsDialog
          open={incidentsOpen}
          onOpenChange={setIncidentsOpen}
          jump={incidentJump}
        />
      )}
    </>
  );
}

function V1Monitors({
  items,
  window,
  onWindowChange,
  locale,
  onReportIssue,
}: {
  items: NonNullable<ChannelStatusOverview["v1"]>["items"];
  window: V1Window;
  onWindowChange: (value: V1Window) => void;
  locale: string;
  onReportIssue?: (name: string) => void;
}) {
  const { t } = useTranslation();
  if (items.length === 0) {
    return (
      <div className="lk-row rounded-[20px] p-4 text-[13px] text-[var(--lk-ink-2)]">
        {t("luchikey.status.v1.empty")}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedSwitch<V1Window>
          ariaLabel={t("luchikey.status.range.v1Label")}
          value={window}
          onChange={onWindowChange}
          options={V1_WINDOWS.map((value) => ({
            value,
            label: t(`luchikey.status.range.${value}`),
          }))}
        />
        <StatusLegend
          ariaLabel={t("luchikey.statusV2.matrix.legendLabel")}
          items={V1_LEGEND_STATES.map((state) => ({
            state,
            label: t(`luchikey.statusV2.health.${state}`),
          }))}
        />
      </div>
      {items.map((item) => (
        <V1MonitorRow
          key={item.id}
          item={item}
          window={window}
          locale={locale}
          onReportIssue={onReportIssue}
        />
      ))}
    </div>
  );
}
