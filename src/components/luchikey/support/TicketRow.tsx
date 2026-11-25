import { useTranslation } from "react-i18next";
import { ChevronRight, MessageSquare } from "lucide-react";
import type { Ticket } from "@/lib/api/relayTickets";
import { formatDateTime } from "@/lib/luchikey/format";
import { CategoryChip, TicketStatusPill } from "./TicketParts";
import { relativeTime } from "./ticketText";

/**
 * 工单列表的一行：「有新回复」、标题、#号、分类、几条消息、最后更新（悬停看具体时间）、状态。
 * 整行可点，进对话（把这一行带过去：对话还没取到时顶部先用它）。
 */
export function TicketRow({
  ticket,
  onOpen,
}: {
  ticket: Ticket;
  onOpen: (ticket: Ticket) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(ticket)}
        className="lk-row group flex w-full min-w-0 items-center gap-3 px-3.5 py-2.5 text-start hover:bg-[var(--lk-fill-hover)] motion-safe:transition-colors"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-2">
            {ticket.unread && <UnreadMark />}
            <span className="truncate text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]">
              {ticket.title ||
                t("luchikey.tickets.thread.number", { id: ticket.id })}
            </span>
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] leading-[18px] text-[var(--lk-ink-3)]">
            <span className="lk-num">#{ticket.id}</span>
            {ticket.category && <CategoryChip name={ticket.category} />}
            <span className="inline-flex items-center gap-1">
              <MessageSquare aria-hidden="true" className="lk-icon h-3 w-3" />
              <span aria-hidden="true" className="lk-num">
                {ticket.messageCount}
              </span>
              <span className="sr-only">
                {t("luchikey.tickets.list.messages", {
                  n: ticket.messageCount,
                })}
              </span>
            </span>
            <time
              dateTime={ticket.lastMessageAt}
              title={t("luchikey.tickets.list.lastActivity", {
                time: formatDateTime(ticket.lastMessageAt, locale),
              })}
            >
              {relativeTime(t, ticket.lastMessageAt, locale)}
            </time>
          </span>
        </span>
        <TicketStatusPill status={ticket.status} />
        <ChevronRight
          aria-hidden="true"
          className="lk-icon h-4 w-4 shrink-0 text-[var(--lk-ink-3)] group-hover:text-[var(--lk-ink-1)]"
        />
      </button>
    </li>
  );
}

/** 客服回了、还没看：红点加文字（不只靠颜色） */
function UnreadMark() {
  const { t } = useTranslation();
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--lk-danger-bg)] pe-1.5 ps-1 text-[11px] font-bold leading-[18px] text-[var(--lk-danger-fg)]">
      <span
        aria-hidden="true"
        className="h-1.5 w-1.5 rounded-full bg-[var(--lk-danger)]"
      />
      {t("luchikey.tickets.list.unread")}
    </span>
  );
}
