import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { RotateCcw, Send } from "lucide-react";
import {
  DialogActions,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  effectiveTicketBodyMax,
  getActiveTicketBan,
  isTicketsDisabled,
  type Ticket,
  type TicketSummary,
} from "@/lib/api/relayTickets";
import { relayQueryKeys } from "../account/queries";
import { useTicket } from "../account/supportQueries";
import { TicketMessages } from "./TicketMessages";
import { TicketsDisabledState } from "./TicketParts";
import { TicketReplyBox } from "./TicketReplyBox";
import {
  ClosedNotice,
  RefreshNote,
  ThreadHeader,
  ThreadPlaceholder,
} from "./TicketThreadParts";
import { useDialogTicketSummary, useOverviewSync } from "./ticketQueries";
import { isClosedStatus, ticketBanMessage } from "./ticketText";
import { useThreadActions } from "./useThreadActions";

interface TicketThreadViewProps {
  id: number;
  /** 列表里的那一行：对话还没取到时，顶部先显示它的标题、分类、状态 */
  preview: Ticket | null;
  /** 这张工单还没发出去的回复（对话框开着时切走再回来还在） */
  reply: string;
  onReplyChange: (text: string) => void;
  onBack: () => void;
  /** 已关闭的工单里点「提交新工单」 */
  onNewTicket: () => void;
  onClose: () => void;
  /** 正在发消息、关单或重开：对话壳锁住返回/关闭 */
  onBusyChange?: (busy: boolean) => void;
}

/**
 * 一张工单的对话：开着时每 30 秒看一次客服回了没有（`useTicket`），打开会清掉「有新回复」。
 * 回复框固定在下面；「关闭工单」要确认一次；关了的显示谁关的，可以重新打开。一件操作没做完时
 * 其余的（发送、关闭工单、重新打开）都灰着：同一时间只做一件，点了也不会做。
 */
export function TicketThreadView({
  id,
  preview,
  reply,
  onReplyChange,
  onBack,
  onNewTicket,
  onClose,
  onBusyChange,
}: TicketThreadViewProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const ticket = useTicket(id);
  const summary = useDialogTicketSummary();
  const detail = ticket.data;
  useOverviewSync(detail);
  const cachedSummary =
    summary.data ??
    queryClient.getQueryData<TicketSummary>(relayQueryKeys.ticketSummary);
  const ban = getActiveTicketBan(cachedSummary);
  const writeBlocked = ban !== null;
  const maxBodyChars = effectiveTicketBodyMax(cachedSummary);
  const actions = useThreadActions({
    id,
    onReplyChange,
    maxOpen: cachedSummary?.maxOpen,
    maxBodyChars,
  });
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    onBusyChange?.(actions.running);
  }, [actions.running, onBusyChange]);

  useEffect(() => {
    return () => onBusyChange?.(false);
  }, [onBusyChange]);

  const disabled = isTicketsDisabled(ticket.error);
  const closed = detail ? isClosedStatus(detail.ticket.status) : false;
  const ready = detail !== undefined && !disabled;
  const messages = useMemo(() => {
    if (!detail) return [];
    if (!actions.pendingMessage) return detail.messages;
    return [...detail.messages, actions.pendingMessage];
  }, [detail, actions.pendingMessage]);
  const send = () => {
    if (writeBlocked) return;
    void actions.send(reply);
  };

  return (
    <>
      <ThreadHeader
        id={id}
        ticket={detail?.ticket ?? preview ?? undefined}
        onBack={onBack}
        backDisabled={actions.running}
        closing={actions.busy === "close"}
        closeDisabled={actions.running}
        onCloseTicket={ready && !closed ? () => setConfirming(true) : undefined}
      />
      {disabled ? (
        <div className="min-h-0 flex-auto overflow-y-auto px-7">
          <TicketsDisabledState />
        </div>
      ) : detail ? (
        <>
          <TicketMessages
            messages={messages}
            ticketId={id}
            footer={<RefreshNote ticket={ticket} />}
          />
          {ban && (
            <div className="shrink-0 px-7 pt-2">
              <FormErrorAlert>
                {ticketBanMessage(t, ban, i18n.language)}
              </FormErrorAlert>
            </div>
          )}
          {closed ? (
            <ClosedNotice
              closedBy={detail.ticket.closedBy}
              onNewTicket={onNewTicket}
              error={actions.error}
            />
          ) : (
            <TicketReplyBox
              value={reply}
              onChange={actions.editReply}
              onSend={send}
              sending={actions.sending}
              disabled={writeBlocked}
              maxBodyChars={maxBodyChars}
              error={actions.error}
            />
          )}
        </>
      ) : (
        <ThreadPlaceholder ticket={ticket} />
      )}
      <DialogActions>
        <PillButton
          variant="muted"
          disabled={actions.running}
          onClick={onClose}
        >
          {t("luchikey.tickets.close")}
        </PillButton>
        {ready &&
          (closed ? (
            <PillButton
              icon={RotateCcw}
              loading={actions.busy === "reopen"}
              disabled={actions.running || writeBlocked}
              onClick={() => void actions.reopen()}
            >
              {t("luchikey.tickets.thread.reopen")}
            </PillButton>
          ) : (
            <PillButton
              icon={Send}
              loading={actions.sending}
              disabled={
                reply.trim() === "" ||
                actions.running ||
                actions.cooldownRemaining > 0 ||
                writeBlocked
              }
              onClick={send}
            >
              {actions.cooldownRemaining > 0
                ? t("luchikey.tickets.thread.sendCooldown", {
                    seconds: actions.cooldownRemaining,
                    defaultValue: `${actions.cooldownRemaining}s 后可发送`,
                  })
                : t("luchikey.tickets.thread.send")}
            </PillButton>
          ))}
      </DialogActions>
      <ConfirmDialog
        isOpen={confirming}
        title={t("luchikey.tickets.thread.closeTitle")}
        message={t("luchikey.tickets.thread.closeMessage")}
        confirmText={t("luchikey.tickets.thread.closeConfirm")}
        cancelText={t("luchikey.tickets.thread.keepOpen")}
        variant="info"
        // 别的操作还没做完时确认了也关不了：先灰着
        pending={actions.running}
        onConfirm={() => {
          setConfirming(false);
          void actions.close();
        }}
        onCancel={() => setConfirming(false)}
      />
    </>
  );
}
