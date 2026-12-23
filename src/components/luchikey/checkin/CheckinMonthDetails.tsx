import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import type { CheckinStatus } from "@/lib/api/relayCheckin";
import { formatUsd } from "@/lib/luchikey/format";
import { cn } from "@/lib/utils";
import { monthCalendar, weekSlots } from "./checkinBoard";

const WEEKDAY_KEYS = ["w1", "w2", "w3", "w4", "w5", "w6", "w7"] as const;

interface CheckinMonthDetailsProps {
  status: CheckinStatus;
  locale: string;
}

/** 默认收起的「本月签到日历和记录」展开区 */
export function CheckinMonthDetails({
  status,
  locale,
}: CheckinMonthDetailsProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const panelId = useId();

  const calendar = monthCalendar(
    status.currentDate,
    status.monthDates,
    status.weekRecords,
  );
  const slots = weekSlots(status.currentDate, status.weekRecords);
  const weekdayByDate = new Map(slots.map((s) => [s.date, s.weekdayIndex]));
  const sortedRecords = [...status.weekRecords].sort((a, b) =>
    b.signedDate.localeCompare(a.signedDate),
  );

  return (
    <div className="mt-3 w-full">
      <div className="flex justify-center">
        <PillButton
          variant="link"
          size="sm"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((prev) => !prev)}
          className="gap-1"
        >
          <span>{t("luchikey.checkinBoard.monthToggle")}</span>
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "h-3.5 w-3.5 motion-safe:transition-transform",
              open && "rotate-180",
            )}
          />
        </PillButton>
      </div>

      {open && (
        <div id={panelId} className="mt-2 flex flex-col gap-3.5">
          <section className="lk-panel p-3">
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <div className="flex items-baseline gap-2">
                <h3 className="m-0 text-[13px] font-extrabold leading-5 text-[var(--lk-ink-1)]">
                  {t("luchikey.checkinBoard.calendarTitle")}
                </h3>
                <span className="text-[12px] text-[var(--lk-ink-3)]">
                  {calendar.monthLabel(locale)}
                </span>
              </div>
              <span className="lk-num text-[12px] font-semibold text-[var(--lk-badge-purple-fg)]">
                {t("luchikey.checkinBoard.monthSignedCount", {
                  days: calendar.signedCount,
                })}
              </span>
            </div>

            <table className="w-full table-fixed border-collapse text-center">
              <caption className="sr-only">
                {t("luchikey.checkinBoard.calendarTitle")}
              </caption>
              <thead>
                <tr>
                  {WEEKDAY_KEYS.map((key) => (
                    <th
                      key={key}
                      scope="col"
                      className="pb-1 text-[11px] font-semibold text-[var(--lk-ink-3)]"
                    >
                      {t(`luchikey.checkinBoard.weekdayShort.${key}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {calendar.weeks.map((week, rowIdx) => (
                  <tr key={rowIdx}>
                    {week.map((cell, colIdx) => {
                      if (!cell) {
                        return <td key={colIdx} className="h-8 p-0.5" />;
                      }
                      return (
                        <td key={cell.date} className="h-8 p-0.5">
                          <div
                            aria-current={cell.isToday ? "date" : undefined}
                            className={cn(
                              "relative mx-auto flex h-7 w-7 flex-col items-center justify-center rounded-full text-[12px]",
                              cell.signed
                                ? "bg-[var(--lk-badge-purple-bg)] font-bold text-[var(--lk-badge-purple-fg)]"
                                : "text-[var(--lk-ink-2)]",
                              cell.isToday &&
                                "ring-1 ring-[var(--lk-badge-purple-fg)]",
                            )}
                          >
                            <span className="lk-num leading-none">
                              {cell.day}
                            </span>
                            {cell.signed && (
                              <>
                                <span
                                  aria-hidden="true"
                                  className="mt-0.5 h-1 w-1 rounded-full bg-[var(--lk-badge-purple-fg)]"
                                />
                                <span className="sr-only">
                                  {t("luchikey.checkinBoard.signedMark")}
                                </span>
                              </>
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section>
            <h3 className="m-0 text-[13px] font-extrabold leading-5 text-[var(--lk-ink-1)]">
              {t("luchikey.checkinBoard.recordsTitle")}
            </h3>
            {sortedRecords.length > 0 ? (
              <ul className="m-0 mt-1.5 flex list-none flex-col gap-1.5 p-0">
                {sortedRecords.map((rec) => {
                  const shortDate = rec.signedDate.slice(5);
                  const wIdx = weekdayByDate.get(rec.signedDate.slice(0, 10));
                  const wLabel = wIdx
                    ? t(`luchikey.checkinBoard.weekdayName.w${wIdx}`)
                    : "";
                  const isToday =
                    rec.signedDate.slice(0, 10) ===
                    status.currentDate.slice(0, 10);
                  const milestoneDays = rec.milestoneDays ?? 0;
                  const milestoneReward = rec.milestoneReward ?? 0;
                  const hasMilestone = milestoneDays > 0 || milestoneReward > 0;
                  return (
                    <li
                      key={rec.id}
                      className="flex items-center justify-between gap-3 rounded-[12px] bg-[var(--lk-fill)] px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] font-bold text-[var(--lk-ink-1)]">
                          <span className="lk-num">
                            {wLabel ? `${shortDate} ${wLabel}` : shortDate}
                          </span>
                          {isToday && (
                            <span className="text-[11.5px] font-semibold text-[var(--lk-badge-purple-fg)]">
                              · {t("luchikey.checkinBoard.todayTag")}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--lk-ink-3)]">
                          <span>
                            {rec.totalReward > 0
                              ? t("luchikey.checkinBoard.dailyRecordNote")
                              : t("luchikey.checkinBoard.zeroRecordNote", {
                                  defaultValue:
                                    "今日签到天数已计入（本次未发放临时余额）",
                                })}
                          </span>
                          {hasMilestone && (
                            <span className="rounded-full bg-[var(--lk-badge-amber-bg)] px-1.5 py-0.5 text-[10.5px] font-semibold leading-none text-[var(--lk-badge-amber-fg)]">
                              {milestoneReward > 0
                                ? t("luchikey.checkinBoard.milestoneTag", {
                                    days: milestoneDays,
                                    amount: formatUsd(milestoneReward, locale),
                                  })
                                : t(
                                    "luchikey.checkinBoard.milestoneCappedTag",
                                    {
                                      days: milestoneDays,
                                    },
                                  )}
                            </span>
                          )}
                        </div>
                      </div>
                      <span
                        className={cn(
                          "lk-num shrink-0 text-[13px] font-extrabold",
                          rec.totalReward > 0
                            ? "text-[var(--lk-status-ok-fg)]"
                            : "text-[var(--lk-ink-3)]",
                        )}
                      >
                        {rec.totalReward > 0
                          ? `+${formatUsd(rec.totalReward, locale)}`
                          : formatUsd(0, locale)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="m-0 mt-1 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
                {t("luchikey.checkin.emptyHistory")}
              </p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
