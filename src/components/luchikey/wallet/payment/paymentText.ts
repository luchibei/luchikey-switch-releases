import type { TFunction } from "i18next";
import { isRelayError } from "@/lib/api/relayAccount";
import type { CheckoutInfo, PayMethod } from "@/lib/api/relayPayment";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { visibleMethod } from "@/lib/luchikey/payment";
import { couponErrorText, isCouponReason } from "../coupons/couponText";
import { isUnsettledError } from "./orderAttempt";

/** 用户看到的付款方式 → 网关给的限制（别名合并，正名优先） */
export function methodsByName(info: CheckoutInfo): Map<string, PayMethod> {
  const byName = new Map<string, PayMethod>();
  for (const [type, limits] of Object.entries(info.methods)) {
    const name = visibleMethod(type);
    if (byName.has(name) && name !== type) continue;
    byName.set(name, limits);
  }
  return byName;
}

/** 有中文名的付款方式（其余用网关给的显示名） */
const KNOWN_METHODS = new Set([
  "alipay",
  "wxpay",
  "stripe",
  "airwallex",
  "binance_pay",
  "okx_pay",
  "usdt_trc20",
  "usdt_bep20",
  "usdt_erc20",
  "usdt_polygon",
  "usdt_xlayer",
  "usdt_plasma",
]);

const METHOD_DEFAULTS: Partial<Record<string, string>> = {
  binance_pay: "币安支付（Binance Pay）",
  okx_pay: "欧易支付（OKX Pay）",
};

export function methodLabel(
  t: TFunction,
  type: string,
  displayName?: string | null,
): string {
  const name = visibleMethod(type);
  if (KNOWN_METHODS.has(name)) {
    const fallback = METHOD_DEFAULTS[name];
    return fallback
      ? t(`luchikey.pay.method.${name}`, { defaultValue: fallback })
      : t(`luchikey.pay.method.${name}`);
  }
  return displayName?.trim() || type;
}

/** 网关的下单、取消、退款错误码里，有专门说法的 */
const KNOWN_REASONS = new Set([
  "TOO_MANY_PENDING",
  "DAILY_LIMIT_EXCEEDED",
  "CANCEL_RATE_LIMITED",
  "INVALID_AMOUNT",
  "NO_AVAILABLE_INSTANCE",
  "PAYMENT_GATEWAY_ERROR",
  "INVALID_STATUS",
  "PAYMENT_NOT_CANCELLABLE",
  "TRANSACTION_HASH_RATE_LIMITED",
  "INVALID_TRANSACTION_HASH",
  "TRANSACTION_HASH_REJECTED",
  "ORDER_NOT_SUBMITTABLE",
  "USER_REFUND_DISABLED",
  "BALANCE_NOT_ENOUGH",
]);

/** 付款相关的出错提示：认识的错误码说人话（带 min/max 等元数据时优先精细插值），其余照通用的说法 */
export function paymentErrorText(t: TFunction, error: unknown): string {
  if (isRelayError(error) && error.reason && KNOWN_REASONS.has(error.reason)) {
    const meta = error.metadata;
    if (
      (error.reason === "INVALID_AMOUNT" && (meta?.min || meta?.max)) ||
      (error.reason === "TOO_MANY_PENDING" && meta?.max)
    ) {
      return relayErrorMessage(t, error);
    }
    return t(`luchikey.pay.reason.${error.reason}`);
  }
  return relayErrorMessage(t, error);
}

export function isTooManyPending(error: unknown): boolean {
  return isRelayError(error) && error.reason === "TOO_MANY_PENDING";
}

/** 网关下单时才说关了：整个在线支付、或只关余额直充（本地缓存的设置还是旧的） */
const PAYMENT_SWITCH_REASONS: ReadonlySet<string> = new Set([
  "PAYMENT_DISABLED",
  "BALANCE_PAYMENT_DISABLED",
]);

export function isPaymentSwitchReason(error: unknown): boolean {
  return (
    isRelayError(error) &&
    !!error.reason &&
    PAYMENT_SWITCH_REASONS.has(error.reason)
  );
}

/** 下单幂等键的错误码（网关 409 / 503）里有专门说法的 */
const IDEMPOTENCY_REASONS = new Set([
  "IDEMPOTENCY_IN_PROGRESS",
  "IDEMPOTENCY_RETRY_BACKOFF",
  "IDEMPOTENCY_KEY_CONFLICT",
  "IDEMPOTENCY_STORE_UNAVAILABLE",
]);

/**
 * 下单失败的提示：券的问题直接说券（不带「没下成单」）；同一单还在处理的说稍等再点；
 * 断网、超时的告诉用户再点一次不会重复下单。
 */
export function createOrderErrorText(t: TFunction, error: unknown): string {
  if (isCouponReason(error)) return couponErrorText(t, error);
  if (
    isRelayError(error) &&
    error.reason &&
    IDEMPOTENCY_REASONS.has(error.reason)
  ) {
    return t(`luchikey.coupons.orderErrors.${error.reason}`);
  }
  const failed = t("luchikey.pay.createFailed", {
    error: paymentErrorText(t, error),
  });
  return isUnsettledError(error)
    ? `${failed} ${t("luchikey.coupons.orderErrors.unsettled")}`
    : failed;
}
