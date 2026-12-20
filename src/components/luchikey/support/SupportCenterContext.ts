import { createContext, useContext } from "react";
import { useTicketsEnabled } from "../account/supportQueries";
import { useOpenRelayConsole } from "../useOpenRelayConsole";
import type { TicketPrefill } from "./ticketDraft";

export interface SupportCenter {
  /**
   * 打开「我的工单」。带 `prefill` 时直接进「提交工单」并把标题、内容（和分类）预先填好
   * （从失败的请求、订单过来时用）。
   */
  openTickets: (prefill?: TicketPrefill) => void;
  /** 网关开了工单（没开时各处不显示工单的入口） */
  enabled: boolean;
}

export const SupportCenterContext = createContext<SupportCenter | null>(null);

/**
 * 工单的入口。外面没有 `SupportCenterProvider` 时（单独渲染的测试）退回网页控制台的工单页。
 */
export function useSupportCenter(): SupportCenter {
  const center = useContext(SupportCenterContext);
  const openConsole = useOpenRelayConsole();
  const enabled = useTicketsEnabled();
  return (
    center ?? {
      openTickets: () => void openConsole("supportTickets"),
      enabled,
    }
  );
}
