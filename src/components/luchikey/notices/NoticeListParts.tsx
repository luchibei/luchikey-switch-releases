import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, Megaphone } from "lucide-react";
import { RoundBadge, StatusPill } from "@/components/luchikey/kit";
import type { Announcement } from "@/lib/api/relayNotices";
import { cn } from "@/lib/utils";
import { isUnread } from "./noticeModel";
import { formatNoticeDateTime, noticeTimeLabel } from "./noticeTime";

/** 公告列表的一行、空列表、加载中的占位（NoticeList 用） */

export function NoticeRow({
  notice,
  preview,
  onOpen,
}: {
  notice: Announcement;
  preview: string;
  onOpen: () => void;
}) {
  const { t, i18n } = useTranslation();
  const unread = isUnread(notice);
  return (
    <li>
      <button
        type="button"
        data-notice-id={notice.id}
        onClick={onOpen}
        className="lk-row group flex w-full min-w-0 items-start gap-3 px-3.5 py-3 text-start hover:bg-[var(--lk-fill-hover)] motion-safe:transition-colors"
      >
        <span
          aria-hidden="true"
          className={cn(
            "mt-[7px] h-2 w-2 shrink-0 rounded-full",
            unread ? "bg-[var(--lk-danger)]" : "bg-transparent",
          )}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-[13.5px] leading-5",
                unread
                  ? "font-extrabold text-[var(--lk-ink-1)]"
                  : "font-semibold text-[var(--lk-ink-2)]",
              )}
            >
              {notice.title || t("luchikey.notices.untitled")}
            </span>
            {unread && (
              <StatusPill tone="warn" size="sm">
                {t("luchikey.notices.unread")}
              </StatusPill>
            )}
          </span>
          {preview && (
            <span className="truncate text-[12px] leading-4 text-[var(--lk-ink-3)]">
              {preview}
            </span>
          )}
          <time
            dateTime={notice.createdAt}
            title={formatNoticeDateTime(notice.createdAt, i18n.language)}
            className="text-[11.5px] leading-4 text-[var(--lk-ink-3)]"
          >
            {noticeTimeLabel(notice.createdAt, i18n.language, t)}
          </time>
        </span>
        <ChevronRight
          aria-hidden="true"
          className="lk-icon mt-2 h-4 w-4 shrink-0 text-[var(--lk-ink-3)] group-hover:text-[var(--lk-ink-1)]"
        />
      </button>
    </li>
  );
}

export function NoticeEmptyState({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 py-8 text-center">
      <RoundBadge icon={Megaphone} tone="slate" size={44} />
      <p className="m-0 text-[13.5px] font-bold text-[var(--lk-ink-1)]">
        {title}
      </p>
      {hint && (
        <p className="m-0 max-w-[340px] text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
          {hint}
        </p>
      )}
      {children}
    </div>
  );
}

/** 第一次加载时的三条灰条 */
export function NoticeRowsSkeleton() {
  return (
    <div aria-hidden="true" className="flex flex-col gap-2">
      {[0, 1, 2].map((index) => (
        <div
          key={index}
          className="h-[76px] rounded-[18px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
        />
      ))}
    </div>
  );
}
