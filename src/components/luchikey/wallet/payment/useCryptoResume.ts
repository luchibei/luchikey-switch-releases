import { useQuery } from "@tanstack/react-query";
import type { CreatedOrder, PaymentOrder } from "@/lib/api/relayPayment";
import {
  fetchCryptoCheckout,
  isValidCryptoTradeNo,
} from "@/lib/api/relayPaymentCrypto";
import { isCryptoMethod, orderPhase } from "@/lib/luchikey/payment";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  baseCreatedOrder,
  cryptoCheckoutFallback,
  cryptoResumeFromCheckout,
} from "./cryptoResume";

/**
 * 加密货币订单本机无记录时：尝试拉取 `payment.crypto`；
 * 取不到（线上外部收银台多半 404）则静默回退到 `payUrl` 收银台（仅 pending 可用，过期单不能靠收银台补交哈希）。
 */
export function useCryptoResume(
  order: PaymentOrder,
  hasStored: boolean,
): {
  loading: boolean;
  resolved: CreatedOrder | null;
  unavailable: boolean;
} {
  const { status } = useRelayAccount();
  const consoleOrigin = status?.effectiveOrigin ?? status?.host;
  const phase = orderPhase(order.status);
  const crypto = isCryptoMethod(order.paymentType);
  const expiredCrypto = !order.reviewRequired && phase === "expired" && crypto;
  const needRemote =
    !hasStored &&
    !order.reviewRequired &&
    crypto &&
    (phase === "pending" || expiredCrypto);

  const query = useQuery({
    queryKey: ["luchikey-relay", "payment-crypto", order.outTradeNo],
    queryFn: () => fetchCryptoCheckout(order.outTradeNo),
    enabled: needRemote && isValidCryptoTradeNo(order.outTradeNo),
    staleTime: 60_000,
    retry: false,
  });

  if (!needRemote) {
    return { loading: false, resolved: null, unavailable: false };
  }
  if (query.isLoading) {
    return { loading: true, resolved: null, unavailable: false };
  }
  const fromCheckout = query.data
    ? cryptoResumeFromCheckout(order, query.data)
    : null;
  const resolved =
    fromCheckout ??
    (phase === "pending"
      ? cryptoCheckoutFallback(order, consoleOrigin)
      : expiredCrypto
        ? (cryptoCheckoutFallback(order, consoleOrigin) ??
          baseCreatedOrder(order))
        : null);
  return {
    loading: false,
    resolved,
    unavailable: phase === "pending" && resolved === null,
  };
}
