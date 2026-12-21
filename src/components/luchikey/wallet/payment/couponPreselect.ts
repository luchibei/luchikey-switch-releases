import type { UserCoupon } from "@/lib/api/relayCoupons";
import type { PayMethod } from "@/lib/api/relayPayment";
import {
  currencyDigits,
  isCardMethod,
  isUidTransferMethod,
  normalizeCurrency,
  roundAmount,
} from "@/lib/luchikey/payment";

/**
 * 从券卡「去使用」打开充值时的初始付款方式和金额（纯函数，充值表单首次挂载时算一次）。
 * 银行卡要去网页控制台付，应用里选不了券，所以只挑非银行卡、币种和券相同的方式。
 */

type Methods = ReadonlyMap<string, PayMethod>;

const usableInApp = (name: string, methods: Methods) =>
  methods.get(name)?.available !== false &&
  !isCardMethod(name) &&
  !isUidTransferMethod(name);

const currencyOf = (name: string, methods: Methods) =>
  normalizeCurrency(methods.get(name)?.currency);

/**
 * 上次的方式能用、不是银行卡、币种和券一样就用它；否则第一个能用、非银行卡、币种一样的方式；
 * 都没有就照旧（上次的方式，选券区会写「仅限 USD 付款」）。
 */
export function initialMethodForCoupon(
  coupon: UserCoupon,
  names: readonly string[],
  methods: Methods,
  lastMethod: string | null,
): string | null {
  const wanted = normalizeCurrency(coupon.template.currency);
  const fits = (name: string) =>
    names.includes(name) &&
    usableInApp(name, methods) &&
    currencyOf(name, methods) === wanted;
  if (lastMethod && fits(lastMethod)) return lastMethod;
  return names.find(fits) ?? lastMethod;
}

/**
 * 金额写成输入框里的样子：按币种的小数位向上取（不会取到门槛以下），不带多余的 0（100、99.5）
 */
function amountText(value: number, currency: string): string {
  const factor = 10 ** currencyDigits(currency);
  // 先去掉浮点误差（99.5 × 100 = 9950.000000000002），再向上取
  return String(Math.ceil(roundAmount(value * factor, 6)) / factor);
}

/**
 * 券有门槛、所选方式币种和券一样，而上次金额为空、不是数或低于门槛时，填门槛金额；
 * 否则用上次的金额。方式自己的上下限照旧由表单提示。
 */
export function initialAmountForCoupon(
  coupon: UserCoupon,
  methodCurrency: string | null,
  lastAmount: string,
): string {
  const min = coupon.template.minAmount;
  const currency = normalizeCurrency(coupon.template.currency);
  if (min <= 0 || methodCurrency === null) return lastAmount;
  if (normalizeCurrency(methodCurrency) !== currency) return lastAmount;
  const trimmed = lastAmount.trim();
  const last = Number(trimmed);
  const valid = trimmed !== "" && Number.isFinite(last) && last > 0;
  return valid && last >= min ? lastAmount : amountText(min, currency);
}

/** 只能用银行卡付的币种（应用里付不了，选券要去网页控制台） */
export function cardOnlyCurrencies(
  names: readonly string[],
  methods: Methods,
): ReadonlySet<string> {
  const available = names.filter(
    (name) => methods.get(name)?.available !== false,
  );
  const currencies = new Set(
    available.map((name) => currencyOf(name, methods)),
  );
  return new Set(
    [...currencies].filter((currency) =>
      available
        .filter((name) => currencyOf(name, methods) === currency)
        .every(isCardMethod),
    ),
  );
}
