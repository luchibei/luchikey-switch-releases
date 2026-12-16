import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Lock, MessagesSquare, RotateCw } from "lucide-react";
import {
  FormErrorAlert,
  IconCircleButton,
  PillButton,
} from "@/components/luchikey/kit";
import type { Ticket } from "@/lib/api/relayTickets";
import { copyText } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/luchikey/format";
import { toast } from "@/lib/toast";
import { TICKET_THREAD_POLL_MS, useTicket } from "../account/supportQueries";
import { RowsSkeleton, TicketStatusPill, TicketsHeader } from "./TicketParts";
import { ticketErrorMessage } from "./ticketText";

type TicketQuery = ReturnType<typeof useTicket>;

/**
 * 对话的顶部：返回、标题、「工单 #id」（可复制）· 分类 · 提交时间，右边是状态和「关闭工单」。
 * 对话还没取到时用列表里的那一行；从别处直接打开、什么都还没有时，标题先写「工单 #id」。
 */
export function ThreadHeader({
  id,
  ticket,
  onBack,
  backDisabled = false,
  onCloseTicket,
  closing,
  closeDisabled = false,
}: {
  id: number;
  /** 取到的工单，或者列表里的那一行 */
  ticket: Ticket | undefined;
  onBack: () => void;
  /** 正在发消息/关单/重开：锁住返回列表 */
  backDisabled?: boolean;
  /** 没给就不显示「关闭工单」（已关闭、还没取到） */
  onCloseTicket?: () => void;
  closing: boolean;
  /** 别的操作（回复、重新打开）还没做完：「关闭工单」先灰着，免得点了没反应 */
  closeDisabled?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const number = t("luchikey.tickets.thread.number", { id });
  const meta = ticket
    ? [
        number,
        ticket.category,
        t("luchikey.tickets.thread.createdAt", {
          time: formatDateTime(ticket.createdAt, i18n.language),
        }),
      ]
        .filter((part) => part !== "")
        .join(" · ")
    : number;

  const copyNumber = async () => {
    try {
      await copyText(`#${id}`);
      toast.success(t("luchikey.tickets.thread.copied"));
    } catch {
      toast.error(t("luchikey.tickets.thread.copyFailed"));
    }
  };

  return (
    <TicketsHeader
      icon={MessagesSquare}
      onBack={onBack}
      backDisabled={backDisabled}
      title={ticket?.title || number}
      description={meta}
      descriptionAside={
        <IconCircleButton
          icon={Copy}
          size={32}
          variant="ghost"
          aria-label={t("luchikey.tickets.thread.copyNumber")}
          className="-my-1.5"
          onClick={() => void copyNumber()}
        />
      }
      trailing={
        ticket && (
          <>
            <TicketStatusPill status={ticket.status} />
            {onCloseTicket && (
              <PillButton
                size="sm"
                variant="muted"
                loading={closing}
                disabled={closeDisabled}
                onClick={onCloseTicket}
              >
                {t("luchikey.tickets.thread.closeTicket")}
              </PillButton>
            )}
          </>
        )
      }
    />
  );
}

/** 已关闭：谁关的、还能怎么办；回复框收起来 */
export function ClosedNotice({
  closedBy,
  onNewTicket,
  error,
}: {
  closedBy: string | null;
  onNewTicket: () => void;
  error: string | null;
}) {
  const { t } = useTranslation();
  const who =
    closedBy === "user"
      ? t("luchikey.tickets.thread.closedByMe")
      : closedBy === "admin"
        ? t("luchikey.tickets.thread.closedByStaff")
        : t("luchikey.tickets.thread.closedPlain");
  return (
    <div className="flex shrink-0 flex-col gap-2 border-t border-[color:var(--lk-line-soft)] px-7 pt-3">
      <div className="flex items-start gap-2.5 rounded-[16px] bg-[var(--lk-notice-bg)] px-3 py-2.5 text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
        <Lock
          aria-hidden="true"
          className="lk-icon mt-px h-4 w-4 shrink-0 text-[var(--lk-ink-3)]"
        />
        <div className="min-w-0">
          <p className="m-0 font-bold text-[var(--lk-ink-1)]">{who}</p>
          <p className="m-0">
            {t("luchikey.tickets.thread.closedHint")}{" "}
            <button
              type="button"
              onClick={onNewTicket}
              className="rounded-[2px] font-bold text-[var(--lk-link)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t("luchikey.tickets.thread.newTicket")}
            </button>
          </p>
        </div>
      </div>
      {error && <FormErrorAlert>{error}</FormErrorAlert>}
    </div>
  );
}

/** 还没取到这张工单：转圈占位，或者说失败、给重试 */
export function ThreadPlaceholder({ ticket }: { ticket: TicketQuery }) {
  const { t } = useTranslation();
  return (
    <div className="min-h-0 flex-auto overflow-y-auto px-7 py-3">
      {ticket.isError ? (
        <div className="flex flex-col items-start gap-2">
          <FormErrorAlert>
            {t("luchikey.tickets.thread.loadFailed", {
              error: ticketErrorMessage(t, ticket.error),
            })}
          </FormErrorAlert>
          <PillButton
            variant="outline"
            size="sm"
            icon={RotateCw}
            loading={ticket.isFetching}
            onClick={() => void ticket.refetch()}
          >
            {t("luchikey.tickets.retry")}
          </PillButton>
        </div>
      ) : (
        <RowsSkeleton className="h-[72px]" />
      )}
    </div>
  );
}

function subscribeOnlineStatus(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

function readOnlineStatus(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine;
}

/** 对话最下面：「每 30 秒自动刷新 · 刷新」；离线、已关闭或刷新失败时明确说明 */
export function RefreshNote({ ticket }: { ticket: TicketQuery }) {
  const { t } = useTranslation();
  const online = useSyncExternalStore(
    subscribeOnlineStatus,
    readOnlineStatus,
    () => true,
  );
  const closed = ticket.data?.ticket.status === "closed";
  const seconds = Math.round(TICKET_THREAD_POLL_MS / 1000);
  const statusText = !online
    ? t("luchikey.tickets.thread.offline")
    : ticket.isRefetchError
      ? t("luchikey.tickets.thread.refreshFailed", {
          error: ticketErrorMessage(t, ticket.error),
        })
      : closed
        ? t("luchikey.tickets.thread.closedRefresh")
        : t("luchikey.tickets.thread.autoRefresh", { seconds });
  return (
    <p className="m-0 mt-4 text-center text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
      {statusText}
      {" · "}
      <button
        type="button"
        disabled={ticket.isFetching}
        onClick={() => void ticket.refetch()}
        className="rounded-[2px] font-semibold text-[var(--lk-link)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        {t("luchikey.tickets.refresh")}
      </button>
    </p>
  );
}
