import { useTranslation } from "react-i18next";
import {
  PillButton,
  StatusPill,
  StatusStrip,
  type StatusStripCell,
} from "@/components/luchikey/kit";
import type { V3StatusData } from "@/lib/api/relayStatus";
import { formatMultiplier } from "@/lib/luchikey/modelPrice";
import { TONE_FOR_HEALTH, formatClock, healthLabel } from "./statusFormat";

export function V3StatusView({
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
