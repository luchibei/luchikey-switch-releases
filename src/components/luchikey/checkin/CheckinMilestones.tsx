import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Info, TriangleAlert } from "lucide-react";
import { PillButton, StatusPill } from "@/components/luchikey/kit";
import type { CheckinStatus } from "@/lib/api/relayCheckin";
import { formatUsd } from "@/lib/luchikey/format";
import { formatPayAmount } from "@/lib/luchikey/payment";
import { cn } from "@/lib/utils";
import { milestoneStates } from "./checkinBoard";

const MAX_MILESTONE_DAYS = 26;

interface CheckinMilestonesProps {
  status: CheckinStatus;
  locale: string;
  tempBalance?: number;
  onRecharge?: () => void;
}

/** 本月累计 7 / 15 / 26 天的里程碑格子 + 量规式进度条 */
export function CheckinMilestones({
  status,
  locale,
  tempBalance,
  onRecharge,
}: CheckinMilestonesProps) {
  const { t } = useTranslation();
  const [rulesOpen, setRulesOpen] = useState(false);
  const rulesPanelId = useId();
  const states = milestoneStates(status);
  const allDone =
    status.nextMilestoneDays <= 0 || states.every((item) => item.claimed);
  const remaining = Math.max(0, status.nextMilestoneDays - status.totalDays);
  const meterNow = Math.min(status.totalDays, MAX_MILESTONE_DAYS);
  const meterPercent = (meterNow / MAX_MILESTONE_DAYS) * 100;
  const policy = status.policy;
  const isLegacyCapReached = Boolean(
    policy?.enforced &&
      !policy.hybridEnabled &&
      policy.remainingLifetimeUsd <= 0,
  );
  const isHybridCapZero = Boolean(
    policy?.enforced &&
      policy.hybridEnabled &&
      (policy.hybridRemainingCapUsd ?? 0) <= 0,
  );
  const fallbackMilestone7 = policy?.milestones.find((m) => m.days === 7);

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
                <span className="rounded-full bg-[var(--lk-badge-purple-bg)] px-1.5 text-badge font-bold leading-[15px] text-[var(--lk-badge-purple-fg)]">
                  {t("luchikey.checkinBoard.nextBadge")}
                </span>
              )}
            </p>
            <p className="lk-num m-0 mt-0.5 text-[16px] font-extrabold leading-5 text-[var(--lk-ink-1)]">
              {formatUsd(
                milestone.capLimited &&
                  milestone.standardReward !== undefined &&
                  milestone.standardReward > 0
                  ? milestone.paidEligible === false &&
                    milestone.desiredReward !== undefined
                    ? milestone.desiredReward
                    : milestone.standardReward
                  : milestone.reward,
                locale,
              )}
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
            {!milestone.claimed &&
              milestone.standardReward !== undefined &&
              milestone.standardReward > milestone.reward && (
                <p className="m-0 mt-0.5 text-badge leading-3.5 text-[var(--lk-ink-3)]">
                  {milestone.paidEligible === false
                    ? milestone.fallback && milestone.reward > 0
                      ? t("luchikey.checkinPolicy.milestoneFallback", {
                          standard: formatUsd(milestone.standardReward, locale),
                          defaultValue: `未达充值门槛，降档（标准 ${formatUsd(milestone.standardReward, locale)}）`,
                        })
                      : t("luchikey.checkinPolicy.milestoneNeedPaid", {
                          standard: formatUsd(milestone.standardReward, locale),
                          defaultValue: `达充值门槛解锁 ${formatUsd(milestone.standardReward, locale)}`,
                        })
                    : milestone.capLimited
                      ? milestone.reward > 0
                        ? t("luchikey.checkinBoard.milestoneCapActual", {
                            actual: formatUsd(milestone.reward, locale),
                          })
                        : t("luchikey.checkinPolicy.milestoneCapNote", {
                            standard: formatUsd(
                              milestone.standardReward,
                              locale,
                            ),
                            defaultValue: `受上限限制（标准 ${formatUsd(milestone.standardReward, locale)}）`,
                          })
                      : null}
                </p>
              )}
          </li>
        ))}
      </ul>

      <div
        role="meter"
        aria-label={t("luchikey.checkin.milestonesTitle")}
        aria-valuemin={0}
        aria-valuemax={MAX_MILESTONE_DAYS}
        aria-valuenow={meterNow}
        aria-valuetext={t("luchikey.checkinBoard.milestoneCounter", {
          days: status.totalDays,
        })}
        className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--lk-fill)]"
      >
        <div
          className="h-full w-full origin-left rounded-full bg-[var(--lk-badge-purple-fg)] motion-safe:transition-transform motion-safe:duration-300"
          style={{ transform: `scaleX(${meterPercent / 100})` }}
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
              typeof status.policy.qualifyingPrincipalBalance === "number" && (
                <p className="lk-num m-0 text-[var(--lk-ink-3)]">
                  {t("luchikey.checkinPolicy.qualifyingPrincipal", {
                    amount: formatUsd(
                      status.policy.qualifyingPrincipalBalance,
                      locale,
                    ),
                    defaultValue: `合格充值本金 ${formatUsd(status.policy.qualifyingPrincipalBalance, locale)}`,
                  })}
                </p>
              )}
            {status.policy.hybridEnabled &&
              typeof status.policy.spendableCheckinBalance === "number" && (
                <p className="lk-num m-0 text-[var(--lk-ink-3)]">
                  {t("luchikey.checkinPolicy.spendableCheckin", {
                    amount: formatUsd(
                      status.policy.spendableCheckinBalance,
                      locale,
                    ),
                    defaultValue: `当前可用签到额度 ${formatUsd(status.policy.spendableCheckinBalance, locale)}`,
                  })}
                </p>
              )}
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
            {status.policy.hybridEnabled &&
              (tempBalance ?? 0) > 0 &&
              typeof status.policy.qualifyingPrincipalBalance === "number" &&
              status.policy.qualifyingPrincipalBalance <= 0 && (
                <div
                  data-testid="lk-checkin-principal-unlock"
                  className="mt-1 flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[var(--lk-status-warn-bg)] px-3 py-2 text-[11.5px] leading-4 text-[var(--lk-status-warn-fg)]"
                >
                  <span className="flex min-w-0 flex-1 items-start gap-1.5">
                    <TriangleAlert
                      aria-hidden="true"
                      className="mt-0.5 h-3.5 w-3.5 shrink-0"
                    />
                    <span>
                      {t("luchikey.checkinPolicy.principalUnlockNotice", {
                        amount: formatUsd(tempBalance ?? 0, locale),
                        defaultValue: `当前有 ${formatUsd(tempBalance ?? 0, locale)} 签到临时余额，因合格充值本金为 $0.00 暂不可抵扣；充值后即可按混合比例解锁使用。`,
                      })}
                    </span>
                  </span>
                  {onRecharge && (
                    <PillButton size="sm" variant="soft" onClick={onRecharge}>
                      {t("luchikey.checkinPolicy.goRecharge", {
                        defaultValue: "去充值",
                      })}
                    </PillButton>
                  )}
                </div>
              )}
            {(isLegacyCapReached || isHybridCapZero) && (
              <div
                data-testid="lk-checkin-zero-cap"
                className="mt-1 flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[var(--lk-status-warn-bg)] px-3 py-2 text-[11.5px] leading-4 text-[var(--lk-status-warn-fg)]"
              >
                <span className="flex min-w-0 flex-1 items-start gap-1.5">
                  <TriangleAlert
                    aria-hidden="true"
                    className="mt-0.5 h-3.5 w-3.5 shrink-0"
                  />
                  <span>
                    {isHybridCapZero
                      ? t("luchikey.checkinBoard.hybridCapZeroNotice")
                      : status.policy.lifetimeCapUsd <= 0
                        ? status.policy.minNetPaidCny > 0
                          ? t("luchikey.checkinPolicy.zeroCapNotice", {
                              min: formatPayAmount(
                                status.policy.minNetPaidCny,
                                "CNY",
                                locale,
                              ),
                              defaultValue: `当前累计签到发放上限为 $0.00，完成充值（门槛 ${formatPayAmount(status.policy.minNetPaidCny, "CNY", locale)}）后即可提升签到额度上限。`,
                            })
                          : t("luchikey.checkinPolicy.zeroCapNoticeNoMin", {
                              defaultValue:
                                "当前累计签到发放上限为 $0.00，充值后即可提升签到额度上限。",
                            })
                        : t("luchikey.checkinPolicy.capExhaustedNotice", {
                            defaultValue:
                              "累计签到奖励上限已用完，继续充值可提升签到额度上限。",
                          })}
                  </span>
                </span>
                {onRecharge && (
                  <PillButton size="sm" variant="soft" onClick={onRecharge}>
                    {t("luchikey.checkinPolicy.goRecharge", {
                      defaultValue: "去充值",
                    })}
                  </PillButton>
                )}
              </div>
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
            {status.policy.hybridEnabled ? (
              <p
                data-testid="lk-checkin-lifetime-granted"
                className="lk-num m-0 text-[var(--lk-ink-3)]"
              >
                {t("luchikey.checkinBoard.lifetimeGranted", {
                  amount: formatUsd(status.policy.lifetimeGrantedUsd, locale),
                })}
              </p>
            ) : (
              status.policy.lifetimeCapUsd > 0 && (
                <p className="lk-num m-0 text-[var(--lk-ink-3)]">
                  {t("luchikey.checkinPolicy.lifetimeCap", {
                    granted: formatUsd(
                      status.policy.lifetimeGrantedUsd,
                      locale,
                    ),
                    cap: formatUsd(status.policy.lifetimeCapUsd, locale),
                    remaining: formatUsd(
                      status.policy.remainingLifetimeUsd,
                      locale,
                    ),
                    defaultValue: `累计签到上限 ${formatUsd(status.policy.lifetimeGrantedUsd, locale)} / ${formatUsd(status.policy.lifetimeCapUsd, locale)}（剩余 ${formatUsd(status.policy.remainingLifetimeUsd, locale)}）`,
                  })}
                </p>
              )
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
            {status.policy.enforced && (
              <div className="mt-0.5 border-t border-[color:var(--lk-line-soft)] pt-1.5">
                <button
                  type="button"
                  aria-expanded={rulesOpen}
                  aria-controls={rulesPanelId}
                  onClick={() => setRulesOpen((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--lk-link)] hover:underline"
                >
                  <span>{t("luchikey.checkinBoard.policyRulesToggle")}</span>
                  <ChevronDown
                    aria-hidden="true"
                    className={cn(
                      "h-3 w-3 motion-safe:transition-transform",
                      rulesOpen && "rotate-180",
                    )}
                  />
                </button>
                {rulesOpen && (
                  <ul
                    id={rulesPanelId}
                    data-testid="lk-checkin-policy-rules"
                    className="m-0 mt-1.5 list-disc space-y-0.5 ps-4 text-[11.5px] leading-4 text-[var(--lk-ink-3)]"
                  >
                    {status.policy.minNetPaidCny > 0 && (
                      <li>
                        {t("luchikey.checkinBoard.policyPaidRule", {
                          amount: formatPayAmount(
                            status.policy.minNetPaidCny,
                            "CNY",
                            locale,
                          ),
                        })}
                      </li>
                    )}
                    <li>
                      {status.policy.hybridEnabled
                        ? t("luchikey.checkinBoard.policyHybridRule", {
                            percent: status.policy.matchPercent,
                          })
                        : t("luchikey.checkinBoard.policyLifetimeRule", {
                            percent: status.policy.lifetimeCapPercent,
                          })}
                    </li>
                    {fallbackMilestone7 && (
                      <li>
                        {t("luchikey.checkinBoard.policyFallbackRule", {
                          amount: formatUsd(
                            fallbackMilestone7.desiredReward,
                            locale,
                          ),
                        })}
                      </li>
                    )}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
    </div>
  );
}
