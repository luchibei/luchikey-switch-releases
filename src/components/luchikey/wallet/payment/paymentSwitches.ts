import { useEffect, useLayoutEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { relayQueryKeys } from "../../account/queries";
import { isPaymentSwitchReason } from "./paymentText";

/**
 * 网关的支付开关可能刚变了：重新取公开设置和结账信息，各处「充值」「续费」「开通订阅」入口
 * （都看 useTopUpState）跟着变。公开设置平时缓存 10 分钟，不刷新就要等它过期。
 */
export function refreshPaymentSwitches(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({
    queryKey: relayQueryKeys.publicSettings,
  });
  void queryClient.invalidateQueries({
    queryKey: relayQueryKeys.paymentCheckout,
  });
}

/**
 * 下单、试算被网关以「在线支付 / 余额直充关了」（PAYMENT_DISABLED /
 * BALANCE_PAYMENT_DISABLED）拒绝：本地缓存的开关是旧的，重新取。
 */
export function refreshIfPaymentSwitched(
  queryClient: QueryClient,
  error: unknown,
): void {
  if (isPaymentSwitchReason(error)) refreshPaymentSwitches(queryClient);
}

/**
 * 充值对话框里看到开关变了的迹象就刷新一次，各处入口跟着变：
 * - 结账信息（缓存 1 分钟）已经说关了余额直充，公开设置（缓存 10 分钟）还说能充；
 * - 券试算被网关以开关拒绝（选了券时付款按钮会锁住，走不到下单那一步）。
 */
export function useRefreshOnPaymentSwitch({
  checkoutClosed,
  settingsOpen,
  quoteError,
}: {
  checkoutClosed: boolean;
  settingsOpen: boolean;
  quoteError: unknown;
}): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (checkoutClosed && settingsOpen) refreshPaymentSwitches(queryClient);
  }, [checkoutClosed, settingsOpen, queryClient]);
  useEffect(() => {
    refreshIfPaymentSwitched(queryClient, quoteError);
  }, [quoteError, queryClient]);
}

/**
 * 开关重新打开（`closed` 从 true 变回 false）时调用一次 `onReopen`：被开关拒单留下的
 * 「支付关了」那条原因到这时就过时了，调用方用它清掉，免得和能点的付款按钮同时出现。
 * 设置一直没读到「关」（读失败、还在读）时不调用，原因照常显示，用户总能看到一条为什么。
 * 用 layout effect：清掉的那次渲染在浏览器画出来之前完成，过时的提示不会闪一下。
 */
export function useOnPaymentReopen(
  closed: boolean,
  onReopen: () => void,
): void {
  const wasClosedRef = useRef(closed);
  useLayoutEffect(() => {
    const reopened = wasClosedRef.current && !closed;
    wasClosedRef.current = closed;
    if (reopened) onReopen();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在开关变化时调用
  }, [closed]);
}
