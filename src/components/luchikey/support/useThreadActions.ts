import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  TICKET_BODY_MAX,
  ticketsApi,
  type TicketDetail,
} from "@/lib/api/relayTickets";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys } from "../account/queries";
import { replyProblem, sendingMessage } from "./ticketForm";
import { refreshTicketOverview } from "./ticketQueries";
import {
  summaryIsStale,
  threadIsStale,
  ticketErrorMessage,
} from "./ticketText";

type Busy = "close" | "reopen" | null;

interface ThreadActionsOptions {
  id: number;
  /** 改这张工单的回复草稿（发出去时清空，没发出去时放回去） */
  onReplyChange: (text: string) => void;
  /** 未关闭工单的上限（重新打开被拒时提示里写出来） */
  maxOpen: number | undefined;
}

/**
 * 对话里的操作：回复、关闭、重新打开。都用网关回的整份工单更新缓存（不再取一次），
 * 再刷新概况和各个列表。同一时间只做一件：`running` 时界面上的发送、关闭、重新打开都灰着
 * （不让人点了以后没反应），`working` 再挡一次连按。
 */
export function useThreadActions({
  id,
  onReplyChange,
  maxOpen,
}: ThreadActionsOptions) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { reportError } = useRelayAccount();
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const working = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const key = relayQueryKeys.ticket(id);

  /**
   * 定时刷新可能正带着旧的状态回来：先取消，再放网关刚回的这份。列表和概况也在这里刷新：
   * 回应到的时候用户可能已经回到列表了（对话那边的同步只在对话开着时做）。
   */
  const apply = async (
    detail: TicketDetail,
    target: ReturnType<typeof captureProfileTarget>,
  ) => {
    if (!isSameSessionTarget(queryClient, target)) return false;
    await queryClient.cancelQueries({ queryKey: key });
    if (!isSameSessionTarget(queryClient, target)) return false;
    queryClient.setQueryData(key, detail);
    refreshTicketOverview(queryClient, detail.ticket);
    return true;
  };

  const fail = (failure: unknown) => {
    if (mountedRef.current) {
      setError(ticketErrorMessage(t, failure, { maxOpen }));
    }
    // 登录失效时回到登录页（和别处一样）
    reportError(failure);
    if (threadIsStale(failure)) {
      void queryClient.invalidateQueries({ queryKey: key });
    }
    if (summaryIsStale(failure)) {
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.ticketSummary,
      });
    }
  };

  const send = async (text: string) => {
    const body = text.trim();
    const problem = replyProblem(body);
    // 空的不发（发送按钮本来就是灰的）
    if (problem === "required" || working.current) return;
    if (problem === "tooLong") {
      setError(
        t("luchikey.tickets.thread.replyTooLong", { max: TICKET_BODY_MAX }),
      );
      return;
    }
    working.current = true;
    setSending(true);
    setError(null);
    const target = captureProfileTarget(queryClient);
    await queryClient.cancelQueries({ queryKey: key });
    if (!isSameSessionTarget(queryClient, target)) {
      working.current = false;
      if (mountedRef.current) setSending(false);
      return;
    }
    const optimistic = sendingMessage(body, Date.now());
    queryClient.setQueryData<TicketDetail>(key, (current) =>
      current
        ? { ...current, messages: [...current.messages, optimistic] }
        : current,
    );
    if (mountedRef.current) onReplyChange("");
    try {
      const detail = await ticketsApi.reply(id, body);
      await apply(detail, target);
    } catch (failure) {
      if (!isSameSessionTarget(queryClient, target)) return;
      // 没发出去：去掉「发送中」那条，草稿放回输入框
      queryClient.setQueryData<TicketDetail>(key, (current) =>
        current
          ? {
              ...current,
              messages: current.messages.filter(
                (message) => message.id !== optimistic.id,
              ),
            }
          : current,
      );
      if (mountedRef.current) onReplyChange(text);
      fail(failure);
    } finally {
      working.current = false;
      if (mountedRef.current) setSending(false);
    }
  };

  const changeState = async (next: "close" | "reopen") => {
    if (working.current) return;
    working.current = true;
    setBusy(next);
    setError(null);
    const target = captureProfileTarget(queryClient);
    try {
      const detail = await (next === "close"
        ? ticketsApi.close(id)
        : ticketsApi.reopen(id));
      const applied = await apply(detail, target);
      if (!applied) return;
      toast.success(
        next === "close"
          ? t("luchikey.tickets.thread.closedToast")
          : t("luchikey.tickets.thread.reopened"),
      );
    } catch (failure) {
      if (!isSameSessionTarget(queryClient, target)) return;
      fail(failure);
    } finally {
      working.current = false;
      if (mountedRef.current) setBusy(null);
    }
  };

  /** 用户改了回复：上一次的出错提示（太长、发得太快……）跟着去掉，不留着误导人 */
  const editReply = (text: string) => {
    setError(null);
    onReplyChange(text);
  };

  return {
    sending,
    busy,
    /** 有操作还没做完（回复、关闭、重新打开） */
    running: sending || busy !== null,
    error,
    send,
    editReply,
    close: () => changeState("close"),
    reopen: () => changeState("reopen"),
  };
}
