import { createContext, useContext } from "react";
import type { UserCoupon } from "@/lib/api/relayCoupons";
import type { CreatedOrder } from "@/lib/api/relayPayment";
import { useOpenRelayConsole } from "../../useOpenRelayConsole";
import { useRelayAccountActions } from "../../account/RelayAccountProvider";

export interface PaymentCenter {
  /** 打开充值对话框（常直接当点击回调用：不要加参数） */
  openTopUp: () => void;
  /** 打开充值对话框并预选这张券（券卡上的「去使用」） */
  openTopUpWithCoupon: (coupon: UserCoupon) => void;
  /** 用已有待支付订单（例如订阅购买）继续支付 */
  resumeOrder?: (order: CreatedOrder) => void;
  /** 打开「我的订单」 */
  openOrders: () => void;
}

export const PaymentCenterContext = createContext<PaymentCenter | null>(null);

/**
 * 充值、订单的入口。外面没有 `PaymentCenterProvider` 时（单独渲染的测试）退回网页控制台。
 */
export function usePaymentCenter(): PaymentCenter {
  const center = useContext(PaymentCenterContext);
  const openConsole = useOpenRelayConsole();
  const { watchRecharge } = useRelayAccountActions();
  return (
    center ?? {
      openTopUp: () => {
        watchRecharge();
        void openConsole("purchase");
      },
      openTopUpWithCoupon: () => {
        watchRecharge();
        void openConsole("purchase");
      },
      openOrders: () => void openConsole("orders"),
    }
  );
}
