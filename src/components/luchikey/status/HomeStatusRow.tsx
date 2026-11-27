import { useTranslation } from "react-i18next";
import { Activity, ChevronRight, TriangleAlert } from "lucide-react";
import {
  PillButton,
  StatusPill,
  type StatusTone,
} from "@/components/luchikey/kit";
import type { UnifiedChannelHealth } from "@/lib/api/relayStatus";
import { useChannelStatusOverview } from "../account/statusQueries";

const TONE_FOR_HEALTH: Record<UnifiedChannelHealth, StatusTone> = {
  ok: "ok",
  degraded: "warn",
  down: "exhausted",
  unknown: "off",
};

export function TitleStatusDot({ onOpenStatus }: { onOpenStatus: () => void }) {
  const { t } = useTranslation();
  const status = useChannelStatusOverview(5 * 60_000);

  if (!status.monitorEnabled || !status.data) return null;
  const { overallHealth, downCount, degradedCount } = status.data;
  if (overallHealth !== "down" && overallHealth !== "degraded") return null;

  const label =
    overallHealth === "down"
      ? t("luchikey.status.homeDown", { n: downCount })
      : t("luchikey.status.homeDegraded", { n: degradedCount });

  return (
    <button
      type="button"
      onClick={onOpenStatus}
      aria-label={`${t("luchikey.status.homeLabel")} ${label}`}
      title={label}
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
  const { t } = useTranslation();
  const status = useChannelStatusOverview(5 * 60_000);

  if (
    !status.monitorEnabled ||
    !status.data ||
    status.data.overallHealth !== "down"
  ) {
    return null;
  }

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
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <PillButton size="sm" variant="outline" onClick={onOpenStatus}>
          {t("luchikey.status.viewDetails")}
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
  const { t } = useTranslation();
  const status = useChannelStatusOverview(5 * 60_000);

  if (!status.monitorEnabled) return null;

  const summary = status.data;
  const label = !summary
    ? t("luchikey.status.unknownSummary")
    : summary.overallHealth === "down"
      ? t("luchikey.status.homeDown", { n: summary.downCount })
      : summary.overallHealth === "degraded"
        ? t("luchikey.status.homeDegraded", { n: summary.degradedCount })
        : summary.overallHealth === "ok"
          ? t("luchikey.status.homeOk")
          : t("luchikey.status.unknownSummary");

  return (
    <button
      type="button"
      data-testid="lk-home-status-row"
      onClick={onOpenStatus}
      className="lk-row flex w-full items-center justify-between gap-3 rounded-[18px] px-4 py-2.5 text-left motion-safe:transition-colors hover:bg-[var(--lk-fill)]"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <Activity
          aria-hidden="true"
          className="h-4 w-4 shrink-0 text-[var(--lk-link)]"
        />
        <span className="text-[13px] font-semibold text-[var(--lk-ink-1)]">
          {t("luchikey.status.homeLabel")}
        </span>
        <StatusPill
          tone={summary ? TONE_FOR_HEALTH[summary.overallHealth] : "off"}
        >
          {label}
        </StatusPill>
      </div>
      <span className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-[var(--lk-ink-3)]">
        {t("luchikey.status.viewDetails")}
        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    </button>
  );
}
