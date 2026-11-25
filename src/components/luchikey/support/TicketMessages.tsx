import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TicketMessage } from "@/lib/api/relayTickets";
import { formatDateTime } from "@/lib/luchikey/format";
import { cn } from "@/lib/utils";
import { LinkifiedText } from "./TicketParts";
import { isSendingMessage } from "./ticketForm";

/**
 * 对话：从早到晚，自己的在右边（「我」），客服的在左边（「客服」）。消息是纯文本，原样换行，
 * 只有 http(s) 链接能点。有新消息（打开时、发出去、客服回了）滚到最下面。
 */
export function TicketMessages({
  messages,
  footer,
}: {
  messages: readonly TicketMessage[];
  /** 最下面的一行小字（自动刷新） */
  footer?: ReactNode;
}) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastId = messages.length > 0 ? messages[messages.length - 1].id : null;

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [lastId]);

  return (
    <div
      ref={scrollRef}
      role="log"
      aria-label={t("luchikey.tickets.thread.conversation")}
      className="min-h-0 flex-auto overflow-y-auto px-7 py-3"
    >
      {messages.length === 0 ? (
        <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
          {t("luchikey.tickets.thread.noMessages")}
        </p>
      ) : (
        <ol className="m-0 flex list-none flex-col gap-3 p-0">
          {messages.map((message) => (
            <MessageBubble key={message.id} message={message} />
          ))}
        </ol>
      )}
      {footer}
    </div>
  );
}

function MessageBubble({ message }: { message: TicketMessage }) {
  const { t, i18n } = useTranslation();
  const mine = !message.fromStaff;
  const sending = isSendingMessage(message);
  return (
    <li
      aria-busy={sending || undefined}
      className={cn("flex flex-col gap-1", mine ? "items-end" : "items-start")}
    >
      <span className="flex items-center gap-1.5 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
        <span
          className={cn(
            "font-bold",
            mine ? "text-[var(--lk-ink-2)]" : "text-[var(--lk-status-cyan-fg)]",
          )}
        >
          {mine
            ? t("luchikey.tickets.thread.me")
            : t("luchikey.tickets.thread.staff")}
        </span>
        {sending ? (
          <span>{t("luchikey.tickets.thread.sending")}</span>
        ) : (
          <time className="lk-num" dateTime={message.createdAt}>
            {formatDateTime(message.createdAt, i18n.language)}
          </time>
        )}
      </span>
      <p
        className={cn(
          "m-0 max-w-[85%] whitespace-pre-wrap break-words rounded-[18px] px-3.5 py-2.5 text-[13px] leading-5 text-[var(--lk-ink-1)]",
          mine
            ? "rounded-ee-[6px] bg-[var(--lk-soft)]"
            : "rounded-es-[6px] bg-[var(--lk-panel-2)] shadow-[inset_0_0_0_1px_var(--lk-line-soft)]",
          sending && "opacity-60",
        )}
      >
        <LinkifiedText text={message.body} />
      </p>
    </li>
  );
}
