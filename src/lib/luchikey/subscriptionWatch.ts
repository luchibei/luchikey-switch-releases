import { focusManager, type QueryClient } from "@tanstack/react-query";
import { relayQueryKeys } from "@/components/luchikey/account/queries";

const SUBSCRIPTION_WATCH_MS = 10 * 60_000;
const SUBSCRIPTION_POLL_MS = 20_000;

let activeStop: (() => void) | null = null;

/** 停止订阅购后状态刷新（登出、切换账号或订单已在客户端确认到账时调用）。 */
export function stopSubscriptionWatch(): void {
  activeStop?.();
  activeStop = null;
}

/**
 * 订阅下单或外跳银行卡支付后，在有限窗口内于窗口回到前台或短暂轮询时刷新
 * 订阅列表、平台限额与支付订单（不轮询钱包余额，避免误弹余额到账提示）。
 */
export function scheduleSubscriptionWatch(queryClient: QueryClient): void {
  stopSubscriptionWatch();
  if (typeof window === "undefined") return;
  const until = Date.now() + SUBSCRIPTION_WATCH_MS;
  let timer: ReturnType<typeof setInterval> | null = null;
  let unsubscribeFocus: (() => void) | null = null;

  const refresh = () => {
    if (Date.now() > until) {
      stopSubscriptionWatch();
      return;
    }
    if (
      !focusManager.isFocused() ||
      (typeof document !== "undefined" && document.hidden)
    ) {
      return;
    }
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.subscriptions,
    });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.platformQuotas,
    });
    void queryClient.invalidateQueries({
      queryKey: ["luchikey-relay", "payment-orders"],
    });
  };

  timer = setInterval(refresh, SUBSCRIPTION_POLL_MS);
  unsubscribeFocus = focusManager.subscribe((focused) => {
    if (focused !== false) refresh();
  });

  activeStop = () => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    unsubscribeFocus?.();
    unsubscribeFocus = null;
  };
}
