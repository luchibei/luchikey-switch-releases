import { useTranslation } from "react-i18next";
import { PillButton, StatusPill, StatusStrip } from "@/components/luchikey/kit";
import { HelpTip } from "@/components/ui/help-tip";
import type { V3StatusData } from "@/lib/api/relayStatus";
import { formatDateTime } from "@/lib/luchikey/format";
import { formatMultiplier } from "@/lib/luchikey/modelPrice";
import { cn } from "@/lib/utils";
import { V3ModelsLine } from "./V3ComponentRow";
import { TONE_FOR_HEALTH } from "./statusFormat";
import { ChannelImpactStrip, type GroupImpact } from "./statusImpact";
import { buildV3Cells } from "./v3Cells";
import {
  formatV3Availability,
  normalizeV3Range,
  v3ZoneLabel,
  type V3Component,
} from "./v3Format";

const P = "luchikey.status.v3";

/** 本机时区的名字（每次渲染重新取偏移：夏令时切换后跟着变） */
function useZoneText(): string {
  const { t } = useTranslation();
  const zone = v3ZoneLabel(-new Date().getTimezoneOffset());
  return zone.beijing ? t(`${P}.beijingTime`) : zone.label;
}

/**
 * 置顶卡片（网页 StatusPage.vue:23-62）：始终是最新时段（网关也总给最新的），翻页时不变。
 * 名称、headline、倍率、大号可用率及口径、状态条、统计起点和时区、数据截止时间。
 */
export function V3FeaturedCard({
  featured,
  live,
  locale,
  highlighted = false,
  impact,
  onReportIssue,
}: {
  featured: V3Component;
  live: V3StatusData;
  locale: string;
  highlighted?: boolean;
  impact?: GroupImpact;
  onReportIssue?: (name: string) => void;
}) {
  const { t } = useTranslation();
  const zone = useZoneText();
  const range = normalizeV3Range(live.availabilityRange);
  const cells = buildV3Cells(t, featured, {
    windowStart: live.window.start,
    intervalMinutes: live.intervalMinutes,
    minRequests: live.minRequests,
    live: true,
  });
  const troubled = featured.health === "down" || featured.health === "degraded";

  return (
    <section
      data-v3-component-id={featured.id}
      data-highlighted={highlighted ? "true" : undefined}
      className={cn(
        "lk-panel rounded-[22px] p-5",
        highlighted && "ring-2 ring-[var(--lk-link)]",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <h2
              title={featured.name}
              className="m-0 truncate text-[17px] font-bold text-[var(--lk-ink-1)]"
            >
              {featured.name}
            </h2>
            {featured.description && (
              <HelpTip title={featured.name}>{featured.description}</HelpTip>
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <StatusPill tone={TONE_FOR_HEALTH[featured.health]}>
              {t(`${P}.headline.${featured.health}`)}
            </StatusPill>
            {featured.multiplier !== null && (
              <StatusPill tone="info" dot={false}>
                {t("luchikey.status.multiplierBadge", {
                  rate: formatMultiplier(featured.multiplier),
                })}
              </StatusPill>
            )}
            {onReportIssue && troubled && (
              <PillButton
                size="sm"
                variant="outline"
                onClick={() => onReportIssue(featured.name)}
              >
                {t("luchikey.status.reportIssue")}
              </PillButton>
            )}
          </div>
          <V3ModelsLine models={featured.models} />
        </div>
        <div className="shrink-0 text-end">
          <div className="lk-num text-[28px] font-bold leading-tight text-[var(--lk-ink-1)]">
            {formatV3Availability(featured.availability)}
          </div>
          <div className="text-[12px] text-[var(--lk-ink-3)]">
            {t(`${P}.availabilityRange.${range}`)}
          </div>
        </div>
      </div>
      <StatusStrip
        className="mt-3"
        cells={cells}
        ariaLabel={featured.name}
        emptyText={t(`${P}.stripEmpty`)}
      />
      {troubled && (
        <ChannelImpactStrip
          health={featured.health}
          groupId={featured.groupId}
          impact={impact}
        />
      )}
      <div className="lk-num mt-1 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--lk-ink-3)]">
        <span>
          {live.availabilitySince
            ? t(`${P}.statsSince`, {
                time: formatDateTime(live.availabilitySince, locale),
                zone,
              })
            : ""}
        </span>
        <span>
          {live.dataThrough
            ? t("luchikey.status.dataThrough", {
                time: formatDateTime(live.dataThrough, locale),
              })
            : t(`${P}.noData`)}
        </span>
      </div>
    </section>
  );
}
