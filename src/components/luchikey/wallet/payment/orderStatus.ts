import type { TFunction } from "i18next";
import type { StatusTone } from "@/components/luchikey/kit";
import type {
  CreatedOrder,
  PaymentOrder,
  PaymentOrderType,
} from "@/lib/api/relayPayment";
import {
  isCrediting,
  isCryptoMethod,
  orderPhase,
  type OrderPhase,
} from "@/lib/luchikey/payment";

/** 网关的订单状态（和网页控制台的状态表一致）：每个都有自己的说法 */
const KNOWN_STATUSES = new Set([
  "PENDING",
  "PAID",
  "RECHARGING",
  "COMPLETED",
  "EXPIRED",
  "CANCELLED",
  "FAILED",
  "REFUND_REQUESTED",
  "REFUNDING",
  "REFUND_PENDING",
  "REFUNDED",
  "PARTIALLY_REFUNDED",
  "REFUND_FAILED",
]);

const PHASE_TONE: Record<OrderPhase, StatusTone> = {
  paid: "ok",
  pending: "info",
  expired: "off",
  cancelled: "off",
  failed: "exhausted",
  refunding: "warn",
  refunded: "off",
  refundFailed: "exhausted",
};

/**
 * 订单状态的字：已付款（PAID）和入账中（RECHARGING）不说成「已到账」，部分退款不说成「已退款」；
 * 优惠券冲突、等人工核对的写「待人工核对」。网关以后加的新状态原样显示。
 */
export function orderStatusLabel(t: TFunction, order: PaymentOrder): string {
  if (order.reviewRequired) {
    return t("luchikey.coupons.orders.status.review");
  }
  const code = order.status.trim().toUpperCase();
  return KNOWN_STATUSES.has(code)
    ? t(`luchikey.coupons.orders.status.${code}`)
    : order.status;
}

/** 只有网关状态码时（券卡、用券记录里的 order_status）：认识的说人话，其余原样；空时 null */
export function orderStatusCodeLabel(
  t: TFunction,
  status: string | null,
): string | null {
  const code = (status ?? "").trim().toUpperCase();
  if (!code) return null;
  return KNOWN_STATUSES.has(code)
    ? t(`luchikey.coupons.orders.status.${code}`)
    : (status ?? "").trim();
}

export function orderStatusTone(order: PaymentOrder): StatusTone {
  if (order.reviewRequired) return "warn";
  // 付了、还没加到余额里：蓝色（在路上），不是绿色的「到账」
  if (isCrediting(order.status)) return "info";
  return PHASE_TONE[orderPhase(order.status)];
}

/** 取消订单时发现渠道其实已付款的提示：按订单类型区分余额、订阅与开票服务费 */
export function alreadyPaidMessage(
  t: TFunction,
  orderType: PaymentOrderType,
): string {
  if (orderType === "invoice_fee") {
    return t("luchikey.orders.alreadyPaidInvoiceFee", {
      defaultValue: "这笔开票服务费其实已经付了，发票将自动进入待审核队列",
    });
  }
  if (orderType === "subscription") {
    return t("luchikey.orders.alreadyPaidSubscription", {
      defaultValue: "这笔订阅订单其实已经付了，套餐额度会很快生效",
    });
  }
  return t("luchikey.orders.alreadyPaid");
}

/**
 * 待支付、本机没记下付款信息（换了电脑、清了缓存）时，用网关给的付款页 / 二维码继续付。
 * USDT 网关不再给金额和地址，不能这样接着付（只给二维码会让人付错数）。
 */
export function resumeFromServer(order: PaymentOrder): CreatedOrder | null {
  if (orderPhase(order.status) !== "pending") return null;
  if (isCryptoMethod(order.paymentType)) return null;
  if (!order.payUrl && !order.qrCode) return null;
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
    qrCode: order.qrCode,
    hasCardSecret: false,
    expiresAt: order.expiresAt,
    paymentMode: null,
    cryptoAmount: null,
    cryptoAddress: null,
    cryptoNetwork: null,
    cryptoToken: null,
  };
}
