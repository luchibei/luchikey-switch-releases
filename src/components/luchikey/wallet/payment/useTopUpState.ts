import { usePublicSettings } from "@/components/luchikey/account/queries";

/**
 * 余额充值现在能不能用，各处「充值」入口（钱包栏、钱包页、首页余额提醒、抽奖、订单、优惠券）
 * 都看它决定放不放：
 * - "paymentOff"：网关关了整个在线支付（payment_enabled=false），订阅也买不了；
 * - "balanceOff"：只关了余额直充（payment_balance_disabled），还能买订阅；
 * - "available"：能充。设置还没读到时也算能充：先放着，充值对话框读到设置后会说明情况，
 *   下单被网关拒了（PAYMENT_DISABLED / BALANCE_PAYMENT_DISABLED）也会重新取设置。
 * 点进去也付不了的按钮不放，免得用户走进死胡同。
 */
export function useTopUpState(): "available" | "paymentOff" | "balanceOff" {
  const settings = usePublicSettings().data;
  if (settings?.paymentEnabled === false) return "paymentOff";
  if (settings?.paymentBalanceDisabled) return "balanceOff";
  return "available";
}
