import { useTranslation } from "react-i18next";
import { Check, Gift, Star } from "lucide-react";
import type { CheckinStatus } from "@/lib/api/relayCheckin";
import { formatUsd } from "@/lib/luchikey/format";
import { cn } from "@/lib/utils";
import { weekRange, weekSlots, weekTotal } from "./checkinBoard";

interface CheckinWeekProps {
  status: CheckinStatus;
  locale: string;
}

/** 本周足迹：周一到周日 7 格、本周合计与日期范围 */
export function CheckinWeek({ status, locale }: CheckinWeekProps) {
  const { t } = useTranslation();
  const slots = weekSlots(status.currentDate, status.weekRecords);
  const range = weekRange(slots);
  const total = weekTotal(status.weekRecords);

  return (
    <section className="mt-4 w-full">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="m-0 text-[13px] font-extrabold leading-5 text-[var(--lk-ink-1)]">
          {t("luchikey.checkinBoard.weekFootprint")}
        </h3>
        <div className="flex items-baseline gap-2 text-[12px]">
          <span
            className={cn(
              "lk-num font-bold",
              total > 0
                ? "text-[var(--lk-status-ok-fg)]"
                : "text-[var(--lk-ink-3)]",
            )}
          >
            {t("luchikey.checkinBoard.weekTotal", {
              amount:
                total > 0
                  ? `+${formatUsd(total, locale)}`
                  : formatUsd(0, locale),
            })}
          </span>
          {range && (
            <span className="lk-num text-[var(--lk-ink-3)]">
              {t("luchikey.checkinBoard.weekRange", range)}
            </span>
          )}
        </div>
      </div>

      <ol
        aria-label={t("luchikey.checkinBoard.weekFootprint")}
        className="m-0 mt-2 grid list-none grid-cols-7 gap-1 p-0"
      >
        {slots.map((slot) => {
          const weekdayShort = t(
            `luchikey.checkinBoard.weekdayShort.w${slot.weekdayIndex}`,
          );
          const weekdayName = t(
            `luchikey.checkinBoard.weekdayName.w${slot.weekdayIndex}`,
          );
          const dateLabel = slot.date.slice(5).replace("-", "/");
          const rec = slot.record;
          const hasMilestone = Boolean(rec && (rec.milestoneReward ?? 0) > 0);
          const stateText = rec
            ? hasMilestone
              ? t("luchikey.checkinBoard.stateSignedMilestone", {
                  amount: formatUsd(rec.totalReward, locale),
                  days: rec.milestoneDays ?? 0,
                  bonus: formatUsd(rec.milestoneReward ?? 0, locale),
                })
              : t("luchikey.checkinBoard.stateSigned", {
                  amount: formatUsd(rec.totalReward, locale),
                })
            : slot.isToday
              ? t("luchikey.checkinBoard.stateToday")
              : slot.isFuture
                ? t("luchikey.checkinBoard.stateFuture")
                : t("luchikey.checkinBoard.stateMissed");

          const ariaLabel = t("luchikey.checkinBoard.dayLabel", {
            weekday: weekdayName,
            date: dateLabel,
            state: stateText,
          });

          return (
            <li
              key={slot.date}
              aria-label={ariaLabel}
              aria-current={slot.isToday ? "date" : undefined}
              className={cn(
                "flex min-w-0 flex-col items-center gap-1 rounded-[12px] bg-[var(--lk-fill)] px-1 py-2 text-center",
                slot.isToday && "ring-2 ring-[var(--lk-badge-purple-fg)]",
              )}
            >
              <span className="text-[11px] font-semibold leading-3 text-[var(--lk-ink-3)]">
                {weekdayShort}
              </span>
              <span
                aria-hidden="true"
                className={cn(
                  "flex h-6 w-6 items-center justify-center rounded-full",
                  rec
                    ? "bg-[var(--lk-badge-purple-fg)] text-[var(--lk-page)]"
                    : "border border-[var(--lk-line-strong)] text-[var(--lk-ink-3)]",
                )}
              >
                {rec ? (
                  <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
                ) : (
                  <Gift className="h-3.5 w-3.5" />
                )}
              </span>
              <span className="lk-num flex max-w-full items-center justify-center gap-0.5 truncate text-[10.5px] font-bold leading-3">
                {rec ? (
                  <>
                    <span
                      className={cn(
                        "truncate",
                        rec.totalReward > 0
                          ? "text-[var(--lk-status-ok-fg)]"
                          : "text-[var(--lk-ink-3)]",
                      )}
                    >
                      {rec.totalReward > 0
                        ? `+${formatUsd(rec.totalReward, locale)}`
                        : formatUsd(0, locale)}
                    </span>
                    {hasMilestone && (
                      <Star
                        aria-hidden="true"
                        className="h-2.5 w-2.5 shrink-0 fill-current text-[var(--lk-badge-amber-fg)]"
                      />
                    )}
                  </>
                ) : slot.isFuture ? (
                  <span className="truncate font-medium text-[var(--lk-ink-3)]">
                    {t("luchikey.checkinBoard.futureDay")}
                  </span>
                ) : (
                  <span className="font-medium text-[var(--lk-ink-3)]">—</span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
