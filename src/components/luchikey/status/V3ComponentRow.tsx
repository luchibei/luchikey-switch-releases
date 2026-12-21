import { useTranslation } from "react-i18next";
import { PillButton, StatusPill, StatusStrip } from "@/components/luchikey/kit";
import { HelpTip } from "@/components/ui/help-tip";
import { formatMultiplier } from "@/lib/luchikey/modelPrice";
import { cn } from "@/lib/utils";
import { TONE_FOR_HEALTH } from "./statusFormat";
import { ChannelImpactStrip, type GroupImpact } from "./statusImpact";
import { buildV3Cells, v3HealthText, type V3CellContext } from "./v3Cells";
import { formatV3Availability, type V3Component } from "./v3Format";

const MAX_LISTED_MODELS = 3;

/** 模型行：前三个，多出的写「等 N 个模型」；没有模型时不显示 */
export function V3ModelsLine({ models }: { models: readonly string[] }) {
  const { t } = useTranslation();
  if (models.length === 0) return null;
  const listed = models.slice(0, MAX_LISTED_MODELS).join(", ");
  const extra = models.length - MAX_LISTED_MODELS;
  return (
    <p
      title={models.join(", ")}
      className="lk-num m-0 mt-1 truncate text-[11.5px] text-[var(--lk-ink-3)]"
    >
      {listed}
      {extra > 0 ? ` ${t("luchikey.status.v3.moreModels", { n: extra })}` : ""}
    </p>
  );
}

/** V3 一个组件：名称（悬停看说明）、状态、倍率、可用率、模型、状态条 */
export function V3ComponentRow({
  comp,
  cellContext,
  highlighted = false,
  impact,
  onReportIssue,
}: {
  comp: V3Component;
  cellContext: V3CellContext;
  highlighted?: boolean;
  impact?: GroupImpact;
  /** 只在最新时段给：历史时段的状态是那时的，不该据此提工单 */
  onReportIssue?: (name: string) => void;
}) {
  const { t } = useTranslation();
  const cells = buildV3Cells(t, comp, cellContext);
  const troubled = comp.health === "down" || comp.health === "degraded";

  return (
    <section
      data-v3-component-id={comp.id}
      data-highlighted={highlighted ? "true" : undefined}
      className={cn(
        "lk-row rounded-[20px] p-4",
        highlighted && "ring-2 ring-[var(--lk-link)]",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span
              title={comp.name}
              className="truncate text-[14.5px] font-bold text-[var(--lk-ink-1)]"
            >
              {comp.name}
            </span>
            {comp.description && (
              <HelpTip title={comp.name}>{comp.description}</HelpTip>
            )}
            <StatusPill tone={TONE_FOR_HEALTH[comp.health]}>
              {v3HealthText(t, comp.health)}
            </StatusPill>
            {comp.multiplier !== null && (
              <StatusPill tone="info" dot={false}>
                {t("luchikey.status.multiplierBadge", {
                  rate: formatMultiplier(comp.multiplier),
                })}
              </StatusPill>
            )}
          </div>
          <V3ModelsLine models={comp.models} />
        </div>
        <div className="lk-num flex shrink-0 flex-wrap items-center gap-2 text-[12px] text-[var(--lk-ink-2)]">
          <span>
            {t("luchikey.status.v3.availabilityValue", {
              value: formatV3Availability(comp.availability),
            })}
          </span>
          {onReportIssue && troubled && (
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
        emptyText={t("luchikey.status.v3.stripEmpty")}
      />
      {cellContext.live && troubled && (
        <ChannelImpactStrip
          health={comp.health}
          groupId={comp.groupId}
          impact={impact}
        />
      )}
    </section>
  );
}
