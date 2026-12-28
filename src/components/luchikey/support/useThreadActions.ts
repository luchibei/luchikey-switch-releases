import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import {
  TICKET_BODY_MAX,
  ticketsApi,
  type TicketDetail,
  type TicketMessage,
} from "@/lib/api/relayTickets";
import { toast } from "@/lib/toast";
import { useRelayErrorReporter } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys } from "../account/queries";
import { useCooldown } from "../account/useCooldown";
import { replyProblem, sendingMessage } from "./ticketForm";
import { refreshTicketOverview } from "./ticketQueries";
import {
  summaryIsStale,
  threadIsStale,
  ticketErrorMessage,
  ticketTooFastRetrySeconds,
} from "./ticketText";

type Busy = "close" | "reopen" | null;

interface ThreadActionsOptions {
  id: number;
  /** 改这张工单的回复草稿（发出去时清空，没发出去时放回去） */
  onReplyChange: (text: string) => void;
  /** 未关闭工单的上限（重新打开被拒时提示里写出来） */
  maxOpen: number | undefined;
  /** 网关配置的单条消息字符上限（按码位数），默认 `TICKET_BODY_MAX` */
  maxBodyChars?: number;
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
  maxBodyChars = TICKET_BODY_MAX,
}: ThreadActionsOptions) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const reportError = useRelayErrorReporter();
  const [sending, setSending] = useState(false);
  const [pendingReply, setPendingReply] = useState<{
    ticketId: number;
    message: TicketMessage;
  } | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const cooldown = useCooldown();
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
    const retrySeconds = ticketTooFastRetrySeconds(failure);
    if (retrySeconds !== null && mountedRef.current) {
      cooldown.start(retrySeconds);
    }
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
    const maxChars =
      typeof maxBodyChars === "number" &&
      Number.isFinite(maxBodyChars) &&
      maxBodyChars > 0
        ? Math.floor(maxBodyChars)
        : TICKET_BODY_MAX;
    const problem = replyProblem(body, maxChars);
    // 空的不发（发送按钮本来就是灰的）
    if (problem === "required" || working.current || cooldown.remaining > 0) {
      return;
    }
    if (problem === "tooLong") {
      setError(t("luchikey.tickets.thread.replyTooLong", { max: maxChars }));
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
    if (mountedRef.current) {
      setPendingReply({ ticketId: id, message: optimistic });
      onReplyChange("");
    }
    try {
      const detail = await ticketsApi.reply(id, body);
      await apply(detail, target);
    } catch (failure) {
      if (!isSameSessionTarget(queryClient, target)) return;
      // 没发出去：去掉「发送中」那条，草稿放回输入框
      if (mountedRef.current) onReplyChange(text);
      fail(failure);
    } finally {
      working.current = false;
      if (mountedRef.current) {
        setSending(false);
        setPendingReply(null);
      }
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

  /** 用户改了回复：非限流冷却期间，上一次的出错提示跟着去掉，不留着误导人 */
  const editReply = (text: string) => {
    if (cooldown.remaining <= 0) setError(null);
    onReplyChange(text);
  };

  return {
    sending,
    /** 发送中的乐观消息（id < 0），独立于查询缓存，轮询或聚焦刷新时不会被冲掉 */
    pendingMessage:
      pendingReply && pendingReply.ticketId === id
        ? pendingReply.message
        : null,
    busy,
    cooldownRemaining: cooldown.remaining,
    /** 有操作还没做完（回复、关闭、重新打开） */
    running: sending || busy !== null,
    error,
    send,
    editReply,
    close: () => changeState("close"),
    reopen: () => changeState("reopen"),
  };
}
