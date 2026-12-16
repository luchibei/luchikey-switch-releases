import { useTranslation } from "react-i18next";
import { Check } from "lucide-react";
import type { CheckinStatus } from "@/lib/api/relayCheckin";
import { formatUsd } from "@/lib/luchikey/format";
import { cn } from "@/lib/utils";
import { milestoneStates } from "./checkinBoard";

const MAX_MILESTONE_DAYS = 26;

interface CheckinMilestonesProps {
  status: CheckinStatus;
  locale: string;
}

/** 本月累计 7 / 15 / 26 天的里程碑格子 + 量规式进度条 */
export function CheckinMilestones({ status, locale }: CheckinMilestonesProps) {
  const { t } = useTranslation();
  const states = milestoneStates(status);
  const allDone =
    status.nextMilestoneDays <= 0 || states.every((item) => item.claimed);
  const remaining = Math.max(0, status.nextMilestoneDays - status.totalDays);
  const meterNow = Math.min(status.totalDays, MAX_MILESTONE_DAYS);
  const meterPercent = (meterNow / MAX_MILESTONE_DAYS) * 100;

  return (
    <div className="mt-4 w-full">
      <ul
        aria-label={t("luchikey.checkin.milestonesTitle")}
        className="lk-panel m-0 grid w-full list-none grid-cols-3 gap-1.5 p-1.5"
      >
        {states.map((milestone) => (
          <li
            key={milestone.days}
            className={cn(
              "relative rounded-[14px] bg-[var(--lk-page)] px-2 py-2 text-center",
              milestone.isNext && "ring-1 ring-[var(--lk-badge-purple-fg)]",
            )}
          >
            <p className="m-0 flex items-center justify-center gap-1 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
              <span>
                {t("luchikey.checkin.days", { days: milestone.days })}
              </span>
              {milestone.isNext && (
                <span className="rounded-full bg-[var(--lk-badge-purple-bg)] px-1.5 text-[10px] font-bold leading-[15px] text-[var(--lk-badge-purple-fg)]">
                  {t("luchikey.checkinBoard.nextBadge")}
                </span>
              )}
            </p>
            <p className="lk-num m-0 mt-0.5 text-[16px] font-extrabold leading-5 text-[var(--lk-ink-1)]">
              {formatUsd(milestone.reward, locale)}
            </p>
            <p
              className={cn(
                "lk-num m-0 mt-0.5 flex items-center justify-center gap-1 text-[11.5px] font-semibold leading-4",
                milestone.claimed
                  ? "text-[var(--lk-status-ok-fg)]"
                  : "text-[var(--lk-ink-3)]",
              )}
            >
              {milestone.claimed ? (
                <>
                  <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>{t("luchikey.checkin.claimed")}</span>
                </>
              ) : (
                t("luchikey.checkin.milestoneProgress", {
                  done: milestone.progress,
                  days: milestone.days,
                })
              )}
            </p>
          </li>
        ))}
      </ul>

      <div
        role="meter"
        aria-valuemin={0}
        aria-valuemax={MAX_MILESTONE_DAYS}
        aria-valuenow={meterNow}
        aria-valuetext={t("luchikey.checkinBoard.milestoneCounter", {
          days: status.totalDays,
        })}
        className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--lk-fill)]"
      >
        <div
          className="h-full rounded-full bg-[var(--lk-badge-purple-fg)] motion-safe:transition-[width] motion-safe:duration-300"
          style={{ width: `${meterPercent}%` }}
        />
      </div>

      <p className="m-0 mt-2 text-center text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
        {allDone ? (
          t("luchikey.checkinBoard.allMilestonesDone")
        ) : (
          <>
            {t("luchikey.checkin.progress", { days: status.totalDays })}
            {remaining > 0 &&
              ` · ${t("luchikey.checkin.nextMilestone", { days: remaining })}`}
          </>
        )}
      </p>
      <p className="m-0 mt-0.5 text-center text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
        {t("luchikey.checkin.monthlyReset")}
      </p>
    </div>
  );
}
