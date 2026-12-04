import type { CreatedOrder } from "@/lib/api/relayPayment";
import { usePaymentCenter } from "../payment/PaymentCenter";

/**
 * 从券卡、用券记录打开的订单详情里「继续支付」「我的订单」：先关掉详情和外层对话框，
 * 再回到充值对话框的付款这一步（没有付款中心时退回「我的订单」）。
 */
export function useCouponOrderActions(closeAll: () => void) {
  const { resumeOrder, openOrders } = usePaymentCenter();
  return {
    onResume: (order: CreatedOrder) => {
      closeAll();
      if (resumeOrder) resumeOrder(order);
      else openOrders();
    },
    onOpenOrders: () => {
      closeAll();
      openOrders();
    },
  };
}
