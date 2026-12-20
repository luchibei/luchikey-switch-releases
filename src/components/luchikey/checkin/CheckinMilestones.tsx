import { useTranslation } from "react-i18next";
import { Check, Info } from "lucide-react";
import { StatusPill } from "@/components/luchikey/kit";
import type { CheckinStatus } from "@/lib/api/relayCheckin";
import { formatUsd } from "@/lib/luchikey/format";
import { formatPayAmount } from "@/lib/luchikey/payment";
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
                  : milestone.reached
                    ? "text-[var(--lk-status-warn-fg)]"
                    : "text-[var(--lk-ink-3)]",
              )}
            >
              {milestone.claimed ? (
                <>
                  <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>{t("luchikey.checkin.claimed")}</span>
                </>
              ) : milestone.reached ? (
                <span>
                  {milestone.capLimited
                    ? t("luchikey.checkinPolicy.capLimited", {
                        defaultValue: "受上限限制",
                      })
                    : t("luchikey.checkinPolicy.reachedUnclaimed", {
                        defaultValue: "已达标未领取",
                      })}
                </span>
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

      {status.policy &&
        (status.policy.hybridEnabled || status.policy.enforced) && (
          <div
            data-testid="lk-checkin-policy"
            className="lk-panel mt-3 flex flex-col gap-1.5 px-3.5 py-2.5 text-[11.5px] leading-4 text-[var(--lk-ink-2)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="inline-flex items-center gap-1 font-bold text-[var(--lk-ink-1)]">
                <Info
                  aria-hidden="true"
                  className="h-3.5 w-3.5 text-[var(--lk-ink-3)]"
                />
                {t("luchikey.checkinPolicy.title", {
                  defaultValue: "签到发放规则",
                })}
              </span>
              {status.policy.hybridEnabled && (
                <StatusPill tone="info" dot={false} size="sm">
                  {t("luchikey.checkinPolicy.hybridBadge", {
                    percent: status.policy.matchPercent,
                    defaultValue: `${status.policy.matchPercent}% 混合额度匹配`,
                  })}
                </StatusPill>
              )}
            </div>
            {status.policy.hybridEnabled &&
              status.policy.hybridRemainingCapUsd !== null && (
                <p className="lk-num m-0 text-[var(--lk-ink-3)]">
                  {t("luchikey.checkinPolicy.hybridRemaining", {
                    amount: formatUsd(
                      status.policy.hybridRemainingCapUsd,
                      locale,
                    ),
                    defaultValue: `本期匹配剩余上限 ${formatUsd(status.policy.hybridRemainingCapUsd, locale)}`,
                  })}
                </p>
              )}
            {status.policy.minNetPaidCny > 0 && (
              <p className="lk-num m-0 text-[var(--lk-ink-3)]">
                {t("luchikey.checkinPolicy.netPaid", {
                  paid: formatPayAmount(
                    status.policy.netPaidCny,
                    "CNY",
                    locale,
                  ),
                  min: formatPayAmount(
                    status.policy.minNetPaidCny,
                    "CNY",
                    locale,
                  ),
                  defaultValue: `净充值门槛 ${formatPayAmount(status.policy.netPaidCny, "CNY", locale)} / ${formatPayAmount(status.policy.minNetPaidCny, "CNY", locale)}`,
                })}
              </p>
            )}
            {status.policy.lifetimeCapUsd > 0 && (
              <p className="lk-num m-0 text-[var(--lk-ink-3)]">
                {t("luchikey.checkinPolicy.lifetimeCap", {
                  granted: formatUsd(status.policy.lifetimeGrantedUsd, locale),
                  cap: formatUsd(status.policy.lifetimeCapUsd, locale),
                  remaining: formatUsd(
                    status.policy.remainingLifetimeUsd,
                    locale,
                  ),
                  defaultValue: `累计签到上限 ${formatUsd(status.policy.lifetimeGrantedUsd, locale)} / ${formatUsd(status.policy.lifetimeCapUsd, locale)}（剩余 ${formatUsd(status.policy.remainingLifetimeUsd, locale)}）`,
                })}
              </p>
            )}
            {status.policy.recentUsageWindowDays > 0 &&
              status.policy.recentUsageMinUsd > 0 && (
                <p
                  className={cn(
                    "lk-num m-0",
                    status.policy.recentUsageQualifies
                      ? "text-[var(--lk-status-ok-fg)]"
                      : "text-[var(--lk-ink-3)]",
                  )}
                >
                  {status.policy.recentUsageQualifies
                    ? t("luchikey.checkinPolicy.recentUsageOk", {
                        days: status.policy.recentUsageWindowDays,
                        used: formatUsd(status.policy.recentUsageUsd, locale),
                        defaultValue: `近 ${status.policy.recentUsageWindowDays} 天 API 消费 ${formatUsd(status.policy.recentUsageUsd, locale)}（已达标）`,
                      })
                    : t("luchikey.checkinPolicy.recentUsageNeed", {
                        days: status.policy.recentUsageWindowDays,
                        used: formatUsd(status.policy.recentUsageUsd, locale),
                        min: formatUsd(status.policy.recentUsageMinUsd, locale),
                        defaultValue: `近 ${status.policy.recentUsageWindowDays} 天 API 消费 ${formatUsd(status.policy.recentUsageUsd, locale)} / ${formatUsd(status.policy.recentUsageMinUsd, locale)}`,
                      })}
                </p>
              )}
          </div>
        )}
    </div>
  );
}
