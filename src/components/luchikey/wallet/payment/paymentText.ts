import type { TFunction } from "i18next";
import { isRelayError } from "@/lib/api/relayAccount";
import type { CheckoutInfo, PayMethod } from "@/lib/api/relayPayment";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { visibleMethod } from "@/lib/luchikey/payment";

/** 用户看到的付款方式 → 网关给的限制（别名合并，正名优先） */
export function methodsByName(info: CheckoutInfo): Map<string, PayMethod> {
  return Object.entries(info.methods).reduce((byName, [type, limits]) => {
    const name = visibleMethod(type);
    if (byName.has(name) && name !== type) return byName;
    return new Map(byName).set(name, limits);
  }, new Map<string, PayMethod>());
}

/** 有中文名的付款方式（其余用网关给的显示名） */
const KNOWN_METHODS = new Set([
  "alipay",
  "wxpay",
  "stripe",
  "airwallex",
  "usdt_trc20",
  "usdt_bep20",
  "usdt_erc20",
  "usdt_polygon",
  "usdt_xlayer",
  "usdt_plasma",
]);

export function methodLabel(
  t: TFunction,
  type: string,
  displayName?: string | null,
): string {
  const name = visibleMethod(type);
  if (KNOWN_METHODS.has(name)) return t(`luchikey.pay.method.${name}`);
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

/** 付款相关的出错提示：认识的错误码说人话，其余照通用的说法 */
export function paymentErrorText(t: TFunction, error: unknown): string {
  if (isRelayError(error) && error.reason && KNOWN_REASONS.has(error.reason)) {
    return t(`luchikey.pay.reason.${error.reason}`);
  }
  return relayErrorMessage(t, error);
}

export function isTooManyPending(error: unknown): boolean {
  return isRelayError(error) && error.reason === "TOO_MANY_PENDING";
}
