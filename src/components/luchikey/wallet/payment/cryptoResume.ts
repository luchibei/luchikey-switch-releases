import type { CreatedOrder, PaymentOrder } from "@/lib/api/relayPayment";
import type { CryptoCheckout } from "@/lib/api/relayPaymentCrypto";
import { safePaymentUrl } from "@/lib/luchikey/safeUrl";

export function baseCreatedOrder(order: PaymentOrder): CreatedOrder {
  return {
    orderId: order.id,
    outTradeNo: order.outTradeNo,
    amount: order.amount,
    payAmount: order.payAmount,
    feeRate: order.feeRate,
    bonusAmount: order.bonusAmount,
    status: order.status,
    paymentType: order.paymentType,
    orderType:
      order.orderType === "subscription"
        ? "subscription"
        : order.orderType === "invoice_fee"
          ? "invoice_fee"
          : "balance",
    invoiceId: order.invoiceId ?? null,
    invoiceNo: order.invoiceNo ?? null,
    currency: order.currency,
    payUrl: order.payUrl,
    qrCode: null,
    hasCardSecret: false,
    expiresAt: order.expiresAt,
    paymentMode: null,
    cryptoAmount: null,
    cryptoAddress: null,
    cryptoNetwork: null,
    cryptoToken: null,
  };
}

/**
 * 将 `payment.crypto` 返回的嵌入式收款详情映射为可续付的 `CreatedOrder`。
 * 仅当状态为 PENDING、地址与金额非空、且订单号一致时有效；否则返回 null。
 */
export function cryptoResumeFromCheckout(
  order: PaymentOrder,
  checkout: CryptoCheckout,
): CreatedOrder | null {
  if (checkout.status.trim().toUpperCase() !== "PENDING") return null;
  if (!checkout.address.trim() || !checkout.cryptoAmount.trim()) return null;
  if (checkout.outTradeNo !== order.outTradeNo) return null;
  return {
    ...baseCreatedOrder(order),
    cryptoAddress: checkout.address,
    cryptoAmount: checkout.cryptoAmount,
    cryptoNetwork: checkout.network,
    cryptoToken: checkout.crypto,
    expiresAt: checkout.expiresAt || order.expiresAt,
  };
}

/**
 * 拿不到嵌入式 crypto 详情时（如外部 BEpusdt 收银台返回 404），回退到外部收银台链接。
 * 不带 qrCode 与地址，让 PayStep 走 browser 模式并在收银台确认金额。
 */
export function cryptoCheckoutFallback(
  order: PaymentOrder,
  consoleOrigin?: string | null,
): CreatedOrder | null {
  const payUrl = safePaymentUrl(order.payUrl, consoleOrigin);
  if (!payUrl) return null;
  return {
    ...baseCreatedOrder(order),
    payUrl,
    paymentMode: "redirect",
  };
}
