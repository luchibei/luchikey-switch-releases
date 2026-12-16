import { useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import type { Page } from "@/lib/api/relayGateway";
import {
  SECURITY_EVENTS_PAGE_SIZE,
  type SecurityEvent,
} from "@/lib/api/relaySecurityRecords";
import { cn } from "@/lib/utils";
import { SecurityEventItem } from "./SecurityEventItem";

/** 一共几页：网关没给 `pages` 时按总数和每页条数算，至少 1 页 */
function pageCount(events: Page<SecurityEvent>): number {
  if (events.pages > 0) return events.pages;
  const size =
    events.pageSize > 0 ? events.pageSize : SECURITY_EVENTS_PAGE_SIZE;
  return Math.max(1, Math.ceil(events.total / size));
}

/**
 * 命中记录：小标题和「原文只有你和管理员看得到」，每页 10 条，「上一页 / 下一页」翻页。
 * 换页时先留着上一页（变淡、标成忙），新的一页到了再换；这期间翻页按钮不能点。
 */
export function SecurityEventList({
  page,
  events,
  loadingPage,
  onPage,
}: {
  /** 要看的是第几页（从 1 开始） */
  page: number;
  events: Page<SecurityEvent>;
  /** 正在取另一页，显示的还是上一页 */
  loadingPage: boolean;
  onPage: (page: number) => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const pages = pageCount(events);
  const prevRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const turnedBy = useRef<"prev" | "next" | null>(null);

  // 翻到头（或到尾）后，刚点过那一边的按钮会禁用：把焦点交给还亮着的那一边，免得掉回页面最上面
  useEffect(() => {
    if (loadingPage) return;
    const dir = turnedBy.current;
    turnedBy.current = null;
    if (!dir || document.activeElement !== document.body) return;
    if (dir === "prev" && page <= 1 && page < pages) {
      nextRef.current?.focus();
    } else if (dir === "next" && page >= pages && page > 1) {
      prevRef.current?.focus();
    }
  }, [loadingPage, page, pages]);

  const turnPage = (dir: "prev" | "next", targetPage: number) => {
    if (loadingPage) return;
    turnedBy.current = dir;
    onPage(targetPage);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <h3
          id={titleId}
          className="m-0 text-[13px] font-extrabold leading-5 text-[var(--lk-ink-1)]"
        >
          {t("luchikey.securityRecords.eventsTitle")}
        </h3>
        <p className="m-0 text-[12px] leading-[17px] text-[var(--lk-ink-3)]">
          {t("luchikey.securityRecords.eventsHint")}
        </p>
      </div>
      {events.items.length === 0 ? (
        <p className="lk-row m-0 px-4 py-3 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
          {t("luchikey.securityRecords.eventsEmpty")}
        </p>
      ) : (
        <ul
          role="list"
          aria-labelledby={titleId}
          aria-busy={loadingPage || undefined}
          className={cn(
            "m-0 flex list-none flex-col gap-2 p-0 motion-safe:transition-opacity",
            loadingPage && "opacity-60",
          )}
        >
          {events.items.map((event) => (
            <SecurityEventItem key={event.id} event={event} />
          ))}
        </ul>
      )}
      {/* 翻到了已经不存在的页（记录变少了）也留着翻页，能翻回来 */}
      {(pages > 1 || page > 1) && (
        <nav
          aria-label={t("luchikey.securityRecords.pagination")}
          className="flex flex-wrap items-center justify-center gap-3"
        >
          <PillButton
            ref={prevRef}
            variant="outline"
            size="sm"
            icon={ChevronLeft}
            disabled={page <= 1}
            aria-disabled={loadingPage || page <= 1 || undefined}
            aria-busy={loadingPage || undefined}
            onClick={() => turnPage("prev", Math.min(page - 1, pages))}
          >
            {t("luchikey.securityRecords.previous")}
          </PillButton>
          <span
            aria-live="polite"
            className="lk-num text-[12.5px] font-semibold leading-5 text-[var(--lk-ink-2)]"
          >
            {t("luchikey.securityRecords.pageOf", { page, pages })}
          </span>
          <PillButton
            ref={nextRef}
            variant="outline"
            size="sm"
            trailingIcon={ChevronRight}
            disabled={page >= pages}
            aria-disabled={loadingPage || page >= pages || undefined}
            aria-busy={loadingPage || undefined}
            onClick={() => turnPage("next", page + 1)}
          >
            {t("luchikey.securityRecords.next")}
          </PillButton>
        </nav>
      )}
    </div>
  );
}
