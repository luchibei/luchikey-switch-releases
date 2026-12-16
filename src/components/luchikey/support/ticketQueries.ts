import { useEffect, useRef } from "react";
import {
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import type { Page } from "@/lib/api/relayGateway";
import {
  isTicketsDisabled,
  ticketsApi,
  type Ticket,
  type TicketDetail,
} from "@/lib/api/relayTickets";
import {
  relayQueryKeys,
  retryTransient,
  useRelaySignedIn,
} from "../account/queries";
import { isSendingMessage } from "./ticketForm";

/** 各个筛选的工单列表（`relayQueryKeys.ticketList(filter)` 都以它开头） */
export const TICKET_LISTS_KEY = [...relayQueryKeys.tickets, "list"] as const;

/** 和 `useTicketSummary` 一样：一分钟内算新鲜 */
const SUMMARY_STALE_MS = 60_000;

/**
 * 对话框里用的工单概况（未关闭数、上限、分类、提交须知），和 `useTicketSummary` 是同一份缓存。
 * 不看公开设置里的工单开关：用户已经打开了工单，直接问网关；网关关了工单会回
 * `SUPPORT_TICKET_DISABLED`（界面说「工单暂未开放」），公开设置没取到时也不会一直转圈。
 */
export function useDialogTicketSummary() {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: relayQueryKeys.ticketSummary,
    queryFn: () => ticketsApi.summary(),
    enabled: signedIn,
    staleTime: SUMMARY_STALE_MS,
    refetchOnWindowFocus: true,
    retry: (count, error) =>
      !isTicketsDisabled(error) && retryTransient(count, error),
  });
}

/** 各个列表里这张工单的那一行换成 `ticket`（不在某个列表里的不动） */
function patchListedTicket(queryClient: QueryClient, ticket: Ticket): void {
  queryClient.setQueriesData<InfiniteData<Page<Ticket>>>(
    { queryKey: TICKET_LISTS_KEY },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          items: page.items.map((item) =>
            item.id === ticket.id ? ticket : item,
          ),
        })),
      },
  );
}

/**
 * 工单有了变化（打开过、回复、关闭、重开）：各个列表里这一行先换成刚取到的样子（看过了就没有
 * 「有新回复」，状态、消息数马上对上，回到列表不用等），再让概况（未读数、未关闭数）和各个列表
 * 重新取（顺序、筛选以网关为准）。那张工单本身不动：它刚从网关取回来，或者刚用网关的回应更新过。
 */
export function refreshTicketOverview(
  queryClient: QueryClient,
  ticket: Ticket,
): void {
  patchListedTicket(queryClient, { ...ticket, unread: false });
  void queryClient.invalidateQueries({
    queryKey: relayQueryKeys.ticketSummary,
  });
  void queryClient.invalidateQueries({ queryKey: TICKET_LISTS_KEY });
}

/**
 * 打开的工单取到了、或者定时刷新到的内容变了（新消息、状态变了）：打开会清掉「有新回复」，
 * 所以概况和列表跟着刷新。内容没变的定时刷新、还在发的回复不触发。
 */
export function useOverviewSync(detail: TicketDetail | undefined): void {
  const queryClient = useQueryClient();
  const synced = useRef<string | null>(null);
  const ticket = detail?.ticket;
  const delivered = detail
    ? detail.messages.filter((message) => !isSendingMessage(message)).length
    : 0;
  const signature = ticket
    ? `${ticket.status}|${delivered}|${ticket.lastMessageAt}`
    : null;
  useEffect(() => {
    if (!ticket || signature === synced.current) return;
    synced.current = signature;
    refreshTicketOverview(queryClient, ticket);
  }, [ticket, signature, queryClient]);
}
