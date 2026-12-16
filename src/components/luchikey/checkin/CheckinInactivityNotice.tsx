import { useTranslation } from "react-i18next";
import { Lock, TriangleAlert } from "lucide-react";
import type { CheckinInactivity } from "@/lib/api/relayCheckin";
import { cn } from "@/lib/utils";
import { inactivityNotice } from "./inactivity";

/**
 * 签到弹窗顶上的提醒：连续签到却一直没调用 API，再签几天会清零（琥珀色；下一次就清零时红色），
 * 或者已经清零、签到暂时锁住（红色）。没有要提醒的就不画。
 */
export function CheckinInactivityNotice({
  inactivity,
}: {
  inactivity: CheckinInactivity | undefined;
}) {
  const { t } = useTranslation();
  const notice = inactivityNotice(inactivity);
  if (!notice) return null;

  const danger = notice.kind === "locked" || notice.urgent;
  const Icon = notice.kind === "locked" ? Lock : TriangleAlert;
  const text =
    notice.kind === "locked"
      ? t("luchikey.checkinAlert.locked")
      : t(
          notice.urgent
            ? "luchikey.checkinAlert.urgent"
            : "luchikey.checkinAlert.warning",
          {
            days: notice.days,
            remaining: notice.remaining,
            limit: notice.limit,
          },
        );

  return (
    <div
      data-testid="lk-checkin-inactivity"
      data-tone={danger ? "danger" : "warn"}
      className={cn(
        "mx-7 mb-2 flex items-start gap-2 rounded-[14px] px-3.5 py-2.5",
        danger
          ? "bg-[var(--lk-danger-bg)] text-[var(--lk-danger-fg)]"
          : "bg-[var(--lk-status-warn-bg)] text-[var(--lk-status-warn-fg)]",
      )}
    >
      <Icon aria-hidden="true" className="lk-icon mt-0.5 h-4 w-4 shrink-0" />
      <p className="m-0 min-w-0 text-[12.5px] font-semibold leading-[18px]">
        {text}
      </p>
    </div>
  );
}
