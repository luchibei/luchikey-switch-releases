import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown, ExternalLink, Paperclip } from "lucide-react";
import type { TicketAttachment, TicketMessage } from "@/lib/api/relayTickets";
import { formatDateTime } from "@/lib/luchikey/format";
import { cn } from "@/lib/utils";
import { useOpenRelayConsolePath } from "../useOpenRelayConsole";
import { LinkifiedText } from "./TicketParts";
import { isSendingMessage } from "./ticketForm";

const NEAR_BOTTOM_PX = 40;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** 附件体积展示：整数不带 `.0` */
function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb >= 100 ? Math.round(kb) : Number(kb.toFixed(1))} KB`;
  }
  const mb = kb / 1024;
  return `${mb >= 100 ? Math.round(mb) : Number(mb.toFixed(1))} MB`;
}

function isNearBottom(node: HTMLElement): boolean {
  return (
    node.scrollHeight - node.scrollTop - node.clientHeight <= NEAR_BOTTOM_PX
  );
}

/**
 * 对话：从早到晚，自己的在右边（「我」），客服的在左边（「客服」）。消息是纯文本，原样换行，
 * 只有 http(s) 链接能点。贴近底部或自己刚发送时自动滚到底；上翻看历史时不打断并提示「有新消息 ↓」。
 */
export function TicketMessages({
  messages,
  ticketId,
  footer,
}: {
  messages: readonly TicketMessage[];
  /** 当前工单编号：附件芯片通过网页控制台安全打开原图 */
  ticketId?: number;
  /** 最下面的一行小字（自动刷新） */
  footer?: ReactNode;
}) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const [hasNewMessages, setHasNewMessages] = useState(false);
  const latest = messages.length > 0 ? messages[messages.length - 1] : null;
  const lastId = latest ? latest.id : null;
  const latestMine = latest ? !latest.fromStaff : false;
  const prevLastIdRef = useRef<number | null>(null);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const isInitial =
      prevLastIdRef.current === null || prevLastIdRef.current === lastId;
    prevLastIdRef.current = lastId;
    if (isInitial || pinnedRef.current || latestMine) {
      node.scrollTop = node.scrollHeight;
      pinnedRef.current = true;
      setHasNewMessages(false);
    } else if (lastId !== null) {
      setHasNewMessages(true);
    }
  }, [lastId, latestMine]);

  const handleScroll = () => {
    const node = scrollRef.current;
    if (!node) return;
    const near = isNearBottom(node);
    pinnedRef.current = near;
    if (near) setHasNewMessages(false);
  };

  const jumpToBottom = () => {
    const node = scrollRef.current;
    if (!node) return;
    if (typeof node.scrollTo === "function") {
      node.scrollTo({
        top: node.scrollHeight,
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    } else {
      node.scrollTop = node.scrollHeight;
    }
    pinnedRef.current = true;
    setHasNewMessages(false);
  };

  return (
    <div className="relative flex min-h-0 flex-auto flex-col">
      <div
        ref={scrollRef}
        role="log"
        aria-label={t("luchikey.tickets.thread.conversation")}
        onScroll={handleScroll}
        className="min-h-0 flex-auto overflow-y-auto px-7 py-3"
      >
        {messages.length === 0 ? (
          <p className="m-0 py-6 text-center text-[13px] text-[var(--lk-ink-3)]">
            {t("luchikey.tickets.thread.noMessages")}
          </p>
        ) : (
          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            {messages.map((message) => (
              <MessageBubble
                key={message.id}
                message={message}
                ticketId={ticketId}
              />
            ))}
          </ol>
        )}
        {footer}
      </div>
      {hasNewMessages && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <button
            type="button"
            onClick={jumpToBottom}
            className="lk-shadow-card pointer-events-auto inline-flex items-center gap-1 rounded-full bg-[var(--lk-navy)] px-3 py-1.5 text-[12px] font-bold text-[var(--lk-navy-fg)] hover:bg-[var(--lk-navy-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ArrowDown aria-hidden="true" className="lk-icon h-3.5 w-3.5" />
            {t("luchikey.tickets.thread.newMessages")}
          </button>
        </div>
      )}
    </div>
  );
}

function MessageBubble({
  message,
  ticketId,
}: {
  message: TicketMessage;
  ticketId?: number;
}) {
  const { t, i18n } = useTranslation();
  const mine = !message.fromStaff;
  const sending = isSendingMessage(message);
  const attachments = message.attachments ?? [];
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
      {attachments.length > 0 && (
        <ul
          aria-label={t("luchikey.tickets.thread.attachments")}
          className={cn(
            "m-0 flex max-w-[85%] list-none flex-wrap gap-1.5 p-0",
            mine ? "justify-end" : "justify-start",
          )}
        >
          {attachments.map((attachment) => (
            <AttachmentChip
              key={attachment.id}
              attachment={attachment}
              ticketId={ticketId ?? attachment.ticketId}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/** 附件只展示文件名与大小，并引导在网页控制台安全鉴权查看原图（不向外部浏览器泄露鉴权 API 地址） */
function AttachmentChip({
  attachment,
  ticketId,
}: {
  attachment: TicketAttachment;
  ticketId?: number;
}) {
  const { t } = useTranslation();
  const openConsolePath = useOpenRelayConsolePath();
  const sizeLabel = formatAttachmentSize(attachment.sizeBytes);
  const consolePath =
    ticketId !== undefined && Number.isInteger(ticketId) && ticketId > 0
      ? `/support-tickets/${ticketId}`
      : "/support-tickets";
  return (
    <li className="inline-flex max-w-full items-center gap-1.5 rounded-[12px] bg-[var(--lk-panel-2)] px-2.5 py-1.5 text-[12px] leading-4 text-[var(--lk-ink-1)] shadow-[inset_0_0_0_1px_var(--lk-line-soft)]">
      <Paperclip
        aria-hidden="true"
        className="lk-icon h-3.5 w-3.5 shrink-0 text-[var(--lk-ink-3)]"
      />
      <span
        className="max-w-[180px] truncate font-medium"
        title={attachment.fileName}
      >
        {attachment.fileName}
      </span>
      {sizeLabel && (
        <span className="lk-num shrink-0 text-[11px] text-[var(--lk-ink-3)]">
          {sizeLabel}
        </span>
      )}
      <button
        type="button"
        aria-label={t("luchikey.tickets.thread.viewAttachmentInConsole", {
          name: attachment.fileName,
        })}
        onClick={() => void openConsolePath(consolePath)}
        className="inline-flex shrink-0 items-center gap-0.5 rounded-[4px] font-semibold text-[var(--lk-link)] hover:text-[var(--lk-link-hover)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span>{t("luchikey.tickets.thread.openInConsole")}</span>
        <ExternalLink aria-hidden="true" className="lk-icon h-3 w-3" />
      </button>
    </li>
  );
}
