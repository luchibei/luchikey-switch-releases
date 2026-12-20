import type { QueryClient } from "@tanstack/react-query";
import type { PaymentOrder } from "@/lib/api/relayPayment";
import { relayQueryKeys } from "../../account/queries";
import { invoiceQueryKeys } from "../../invoices/invoiceQueries";
import { lotteryQueryKeys } from "../../lottery/lotteryQueries";
import { couponKeys } from "../coupons/couponQueries";

/**
 * 订单已付款/已入账后的共享查询刷新：取消发现已付或核验返回已付/已到账时共用。
 */
export function refreshAfterOrderPaid(
  queryClient: QueryClient,
  order: Pick<PaymentOrder, "id" | "orderType">,
): void {
  const keys: ReadonlyArray<readonly unknown[]> = [
    ["luchikey-relay", "payment-orders"],
    relayQueryKeys.paymentOrder(order.id),
    relayQueryKeys.dashboard,
    relayQueryKeys.redeemHistory,
    relayQueryKeys.profile,
    ["luchikey-relay", "billing"],
    couponKeys.all,
    ...(order.orderType === "subscription"
      ? [relayQueryKeys.subscriptions, relayQueryKeys.platformQuotas]
      : order.orderType === "invoice_fee"
        ? [invoiceQueryKeys.all]
        : [
            lotteryQueryKeys.all,
            invoiceQueryKeys.summary,
            invoiceQueryKeys.ordersAll,
            relayQueryKeys.checkin,
          ]),
  ];
  keys.forEach((queryKey) => void queryClient.invalidateQueries({ queryKey }));
}
