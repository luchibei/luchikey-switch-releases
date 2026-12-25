import { useTranslation } from "react-i18next";
import {
  Activity,
  ChevronRight,
  RotateCw,
  TriangleAlert,
  WifiOff,
} from "lucide-react";
import {
  PillButton,
  StatusPill,
  type StatusTone,
} from "@/components/luchikey/kit";
import type { UnifiedChannelHealth } from "@/lib/api/relayStatus";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { staleText } from "../account/staleText";
import { useChannelStatusOverview } from "../account/statusQueries";
import { navigateInApp } from "../appNavigation";
import { requestUsageView } from "../usage/usageViewIntent";

const TONE_FOR_HEALTH: Record<UnifiedChannelHealth, StatusTone> = {
  ok: "ok",
  degraded: "warn",
  down: "exhausted",
  unknown: "off",
};

export function TitleStatusDot({
  onOpenStatus,
  poll = true,
}: {
  onOpenStatus: () => void;
  poll?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const status = useChannelStatusOverview({ poll });

  if (!status.monitorEnabled || !status.data) return null;
  const { overallHealth, downCount, degradedCount } = status.data;
  if (overallHealth !== "down" && overallHealth !== "degraded") return null;

  const label =
    overallHealth === "down"
      ? t("luchikey.status.homeDown", { n: downCount })
      : t("luchikey.status.homeDegraded", { n: degradedCount });
  const staleMsg = status.isError
    ? staleText(t, status, i18n.language)
    : undefined;

  return (
    <button
      type="button"
      onClick={onOpenStatus}
      aria-label={`${t("luchikey.status.homeLabel")} ${label}`}
      title={staleMsg ? `${label} · ${staleMsg}` : label}
      className="lk-num inline-flex h-9 min-w-0 max-w-[156px] shrink items-center gap-1.5 rounded-full bg-[var(--lk-fill)] px-3 text-[12px] font-semibold text-[var(--lk-ink-1)] motion-safe:transition-colors hover:bg-[var(--lk-fill-hover)]"
    >
      <span
        aria-hidden="true"
        className={
          overallHealth === "down"
            ? "h-2 w-2 shrink-0 rounded-full bg-[var(--lk-status-exhausted-dot)]"
            : "h-2 w-2 shrink-0 rounded-full bg-[var(--lk-status-warn-dot)]"
        }
      />
      <span className="truncate">{label}</span>
    </button>
  );
}

export function HomeDownBanner({
  onOpenStatus,
  onOpenSupport,
}: {
  onOpenStatus: () => void;
  onOpenSupport?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const status = useChannelStatusOverview();

  if (
    !status.monitorEnabled ||
    !status.data ||
    status.data.overallHealth !== "down"
  ) {
    return null;
  }

  const staleMsg = status.isError
    ? staleText(t, status, i18n.language)
    : undefined;

  return (
    <div
      role="alert"
      data-testid="lk-home-outage-banner"
      className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] border border-[color-mix(in_srgb,var(--lk-status-exhausted-dot)_30%,transparent)] bg-[var(--lk-status-exhausted-bg)] px-4 py-3 text-[var(--lk-status-exhausted-fg)]"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <div className="text-[13.5px] font-bold">
            {t("luchikey.status.homeDownBannerTitle", {
              n: status.data.downCount,
            })}
          </div>
          <div className="text-[12px] opacity-90">
            {t("luchikey.status.homeDownBannerBody")}
          </div>
          {staleMsg && (
            <div className="mt-1 flex items-center gap-1.5 text-[11.5px] font-medium opacity-95">
              <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{staleMsg}</span>
            </div>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {staleMsg && (
          <PillButton
            size="sm"
            variant="outline"
            icon={RotateCw}
            loading={status.isFetching}
            onClick={() => void status.refetch()}
          >
            {t("luchikey.status.retry")}
          </PillButton>
        )}
        <PillButton size="sm" variant="outline" onClick={onOpenStatus}>
          {t("luchikey.status.viewDetails")}
        </PillButton>
        <PillButton
          size="sm"
          variant="muted"
          onClick={() => {
            requestUsageView({ tab: "errors" });
            navigateInApp("usage");
          }}
        >
          {t("luchikey.status.openErrors")}
        </PillButton>
        {onOpenSupport && (
          <PillButton size="sm" variant="muted" onClick={onOpenSupport}>
            {t("luchikey.status.reportIssue")}
          </PillButton>
        )}
      </div>
    </div>
  );
}

export function HomeStatusRow({ onOpenStatus }: { onOpenStatus: () => void }) {
  const { t, i18n } = useTranslation();
  const status = useChannelStatusOverview();

  if (!status.monitorEnabled) return null;

  const summary = status.data;
  const staleMsg =
    summary && status.isError ? staleText(t, status, i18n.language) : undefined;
  const loadFailedNoData = !summary && status.isError;
  const initialLoading = !summary && !status.isError;
  const label = !summary
    ? status.isError
      ? t("luchikey.status.refreshFailed")
      : t("luchikey.status.loading")
    : summary.overallHealth === "down"
      ? t("luchikey.status.homeDown", { n: summary.downCount })
      : summary.overallHealth === "degraded"
        ? t("luchikey.status.homeDegraded", { n: summary.degradedCount })
        : summary.overallHealth === "ok"
          ? t("luchikey.status.homeOk")
          : t("luchikey.status.unknownSummary");

  return (
    <div
      data-testid="lk-home-status-row"
      aria-busy={initialLoading || undefined}
      className="lk-row flex w-full flex-wrap items-center justify-between gap-2 rounded-[18px] px-4 py-2.5"
    >
      <button
        type="button"
        onClick={onOpenStatus}
        className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2 rounded-xl text-left motion-safe:transition-colors hover:opacity-90"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <Activity
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-[var(--lk-link)]"
            />
            <span className="text-[13px] font-semibold text-[var(--lk-ink-1)]">
              {t("luchikey.status.homeLabel")}
            </span>
            <StatusPill
              dot={!initialLoading}
              tone={
                loadFailedNoData
                  ? "warn"
                  : summary
                    ? TONE_FOR_HEALTH[summary.overallHealth]
                    : "off"
              }
            >
              {label}
            </StatusPill>
            {staleMsg && (
              <StatusPill tone="warn">
                {t("luchikey.status.staleBadge")}
              </StatusPill>
            )}
          </div>
          {(staleMsg || loadFailedNoData) && (
            <div className="flex items-center gap-1.5 ps-[26px] text-[11.5px] text-[var(--lk-ink-3)]">
              <WifiOff
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0 text-[var(--lk-status-warn-fg)]"
              />
              <span className="truncate">
                {staleMsg ??
                  t("luchikey.status.errors.loadFailed", {
                    error: relayErrorMessage(t, status.error),
                  })}
              </span>
            </div>
          )}
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-[var(--lk-ink-3)]">
          {t("luchikey.status.viewDetails")}
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
      </button>
      {(staleMsg || loadFailedNoData) && (
        <div className="flex shrink-0 items-center gap-2">
          <PillButton
            size="sm"
            variant="outline"
            icon={RotateCw}
            loading={status.isFetching}
            onClick={() => void status.refetch()}
          >
            {t("luchikey.status.retry")}
          </PillButton>
        </div>
      )}
    </div>
  );
}
