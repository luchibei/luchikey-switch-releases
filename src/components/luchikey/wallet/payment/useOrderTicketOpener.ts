import { useTranslation } from "react-i18next";
import type { PaymentOrder } from "@/lib/api/relayPayment";
import { formatPayAmount } from "@/lib/luchikey/payment";
import { useSupportCenter } from "../../support/SupportCenter";
import {
  draftFromOrder,
  type OrderTicketKind,
} from "../../support/ticketDraft";
import { methodLabel } from "./paymentText";

export type OrderTicketOpener = (
  order: PaymentOrder,
  kind: OrderTicketKind,
) => void;

/**
 * 开工单：先关掉当前对话框（onBeforeOpen），进应用里的「提交工单」，订单号、金额、付款方式
 * 都预先填好；开哪种是那一行按钮上写的那种（OrderRow 的 orderTicketKind 定的）。
 * 网关没开工单时 null（不显示按钮，出问题的订单改给「联系客服」）。
 */
export function useOrderTicketOpener(
  onBeforeOpen: () => void,
): OrderTicketOpener | null {
  const { t, i18n } = useTranslation();
  const support = useSupportCenter();
  if (!support.enabled) return null;
  return (order, kind) => {
    const draft = draftFromOrder(t, order, kind, {
      method: methodLabel(t, order.paymentType),
      amount: formatPayAmount(order.payAmount, order.currency, i18n.language),
    });
    onBeforeOpen();
    support.openTickets(draft);
  };
}
