/**
 * 充值的算账：手续费、充值优惠（赠送或折扣）、金额限制。照网页控制台
 * （`components/payment/fees.ts`、`utils/rechargeBonus.ts`、`PaymentView.vue`）和网关
 * （`quoteRechargeBonus`）的规则移植；网关下单时会再算一遍，这里只是预览。
 */

import { getCachedNumberFormat } from "./intlCache";

export const DEFAULT_PAY_CURRENCY = "CNY";

const ZERO_FRACTION = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "JPY",
  "KMF",
  "KRW",
  "MGA",
  "PYG",
  "RWF",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
  "ISK",
  "UGX",
]);
const THREE_FRACTION = new Set([
  "BHD",
  "IQD",
  "JOD",
  "KWD",
  "LYD",
  "OMR",
  "TND",
]);
const AMOUNT_EPSILON = 1e-9;
/** 充值页的金额快捷选项（和网页控制台一样） */
const AMOUNT_PRESETS = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000] as const;

export type BonusMode = "bonus" | "discount";

export interface BonusTier {
  /** 输入金额（支付币种）不低于这个数时生效 */
  minAmount: number;
  /** 赠送模式：多送百分之几；折扣模式：便宜百分之几 */
  percent: number;
}

/** 一种付款方式的限制和费率（来自 `checkout-info`） */
export interface PayMethodLimits {
  currency: string;
  feeRate: number;
  feeRateMin: number | null;
  feeRateMax: number | null;
  /** 0 = 不限；比的是含手续费的实付金额 */
  singleMin: number;
  singleMax: number;
}

export function normalizeCurrency(currency: string | null | undefined): string {
  const code = String(currency ?? "")
    .trim()
    .toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : DEFAULT_PAY_CURRENCY;
}

export function currencyDigits(currency: string | null | undefined): number {
  const code = normalizeCurrency(currency);
  if (ZERO_FRACTION.has(code)) return 0;
  if (THREE_FRACTION.has(code)) return 3;
  return 2;
}

/** 支付币种的金额：`¥50.00` */
export function formatPayAmount(
  amount: number,
  currency: string | null | undefined,
  locale?: string,
): string {
  const code = normalizeCurrency(currency);
  const digits = currencyDigits(code);
  const value = Number.isFinite(amount) ? amount : 0;
  try {
    return getCachedNumberFormat(
      locale,
      {
        style: "currency",
        currency: code,
        currencyDisplay: "narrowSymbol",
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      },
      `${locale ?? ""}::${code}::${digits}`,
    ).format(value);
  } catch {
    return `${code} ${value.toFixed(digits)}`;
  }
}

/** 支付币种的精简金额：整数不带小数位，小数保留币种位数（不用正则去 .00，免得点号千分位地区把 ¥1.000 削成 ¥1） */
export function formatShortPayAmount(
  amount: number,
  currency: string | null | undefined,
  locale?: string,
): string {
  const code = normalizeCurrency(currency);
  const digits = currencyDigits(code);
  const value = Number.isFinite(amount) ? roundAmount(amount, digits) : 0;
  const fractionDigits = Number.isInteger(value) ? 0 : digits;
  try {
    return getCachedNumberFormat(
      locale,
      {
        style: "currency",
        currency: code,
        currencyDisplay: "narrowSymbol",
        minimumFractionDigits: fractionDigits,
        maximumFractionDigits: fractionDigits,
      },
      `${locale ?? ""}::${code}::${fractionDigits}`,
    ).format(value);
  } catch {
    return `${code} ${value.toFixed(fractionDigits)}`;
  }
}

export function roundAmount(value: number, digits = 2): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  const scaled = value * factor;
  const rounded = Math.round(scaled + Math.sign(scaled) * 1e-9) / factor;
  return rounded === 0 ? 0 : rounded;
}

/** 金额的小数位不超过币种允许的位数 */
export function hasAmountPrecision(amount: number, currency: string): boolean {
  if (!Number.isFinite(amount)) return false;
  return (
    Math.abs(roundAmount(amount, currencyDigits(currency)) - amount) <
    AMOUNT_EPSILON
  );
}

/** 手续费：费率是两位小数的百分比，按最小货币单位向上取整（和网关一致） */
export function quotePaymentFee(
  amount: number,
  ratePercent: number,
  digits: number,
): { fee: number; total: number } {
  if (
    !Number.isFinite(amount) ||
    amount <= 0 ||
    !Number.isFinite(ratePercent) ||
    !Number.isInteger(digits) ||
    digits < 0 ||
    digits > 6
  ) {
    return { fee: 0, total: 0 };
  }
  const factor = 10 ** digits;
  const scaled = Math.round(amount * factor);
  if (!Number.isSafeInteger(scaled)) {
    return { fee: Number.POSITIVE_INFINITY, total: Number.POSITIVE_INFINITY };
  }
  const minor = BigInt(scaled);
  const hundredths = BigInt(Math.round(Math.max(0, ratePercent) * 100));
  const feeMinor = (minor * hundredths + 9999n) / 10000n;
  return {
    fee: Number(feeMinor) / factor,
    total: Number(minor + feeMinor) / factor,
  };
}

/** 一种付款方式的费率范围（几个渠道费率不同时是一个范围） */
export function feeRange(
  method: PayMethodLimits,
  globalRate = 0,
): { min: number; max: number } {
  const fallback = method.feeRate || globalRate;
  const min = method.feeRateMin ?? fallback;
  const max = method.feeRateMax ?? min;
  return { min, max };
}

/** 档位：去掉不合法的、同一门槛留第一个，按门槛从低到高 */
export function normalizeTiers(tiers: readonly BonusTier[]): BonusTier[] {
  const seen = new Set<string>();
  return tiers
    .filter(
      (tier) =>
        Number.isFinite(tier.minAmount) &&
        tier.minAmount >= 0 &&
        Number.isFinite(tier.percent) &&
        tier.percent >= 0,
    )
    .filter((tier) => {
      const key = roundAmount(tier.minAmount).toFixed(2);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.minAmount - b.minAmount);
}

/** 命中不超过输入金额的最高一档 */
export function matchTier(
  tiers: readonly BonusTier[],
  amount: number,
): BonusTier | null {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return tiers.reduce<BonusTier | null>((matched, tier) => {
    if (amount + AMOUNT_EPSILON < tier.minAmount) return matched;
    return !matched || tier.minAmount > matched.minAmount ? tier : matched;
  }, null);
}

export interface BonusQuote {
  mode: BonusMode;
  /** 命中档位的百分比；没命中或没有优惠时 0 */
  percent: number;
  /** 网关收款的基数（支付币种，不含手续费）；折扣模式是打折后的金额 */
  payBase: number;
  /** 到账基数（美元）：输入金额 × 倍率 */
  base: number;
  /** 白送的部分（美元） */
  bonus: number;
  /** 一共到账（美元） */
  credited: number;
}

/** 充值优惠：赠送模式多送，折扣模式少付；门槛按输入金额比 */
export function quoteRechargeBonus(
  tiers: readonly BonusTier[],
  amount: number,
  options: { multiplier: number; mode: BonusMode; digits: number },
): BonusQuote {
  const paid = Number.isFinite(amount) && amount > 0 ? amount : 0;
  const rate =
    Number.isFinite(options.multiplier) && options.multiplier > 0
      ? options.multiplier
      : 1;
  const base = roundAmount(paid * rate);
  const none: BonusQuote = {
    mode: options.mode,
    percent: 0,
    payBase: paid,
    base,
    bonus: 0,
    credited: base,
  };
  const tier = matchTier(tiers, paid);
  if (!tier || tier.percent <= 0) return none;
  if (options.mode === "discount") {
    if (tier.percent >= 100) return none;
    const payBase = roundAmount(
      (paid * (100 - tier.percent)) / 100,
      options.digits,
    );
    if (payBase <= 0 || payBase >= paid) return none;
    const paidCredit = roundAmount(payBase * rate);
    return {
      ...none,
      payBase,
      bonus: Math.max(0, roundAmount(base - paidCredit)),
      percent: tier.percent,
    };
  }
  const bonus = roundAmount((base * tier.percent) / 100);
  if (bonus <= 0) return none;
  return {
    ...none,
    bonus,
    credited: roundAmount(base + bonus),
    percent: tier.percent,
  };
}

export interface TopUpQuote extends BonusQuote {
  currency: string;
  /** 折扣模式省下的钱（支付币种） */
  discount: number;
  /** 手续费和实付：几个渠道费率不同时是一个范围 */
  fee: { min: number; max: number };
  total: { min: number; max: number };
  feeRate: { min: number; max: number };
  /** 是否命中余额充值免手续费门槛 */
  feeWaived?: boolean;
  /** 当前支付方式适用的免手续费门槛（0 表示未开启） */
  feeWaiverMin?: number;
}

/** 当前支付方式适用的余额充值免手续费门槛（与后端 `PaymentConfig.waivesRechargeFee` 对齐） */
export function feeWaiverMinForMethod(
  methodName: string | null | undefined,
  waivers?: {
    rechargeFeeWaiverMin?: number;
    usdtRechargeFeeWaiverMin?: number;
  },
): number {
  if (!waivers) return 0;
  const name = methodName ? visibleMethod(methodName).toLowerCase() : "";
  // 对齐网关 PaymentConfig.waivesRechargeFee：仅 binance_pay / okx_pay / usdt.* 走 USDT 免手续费门槛
  const isUsdtOrUid =
    name === "binance_pay" || name === "okx_pay" || name.startsWith("usdt.");
  const raw = isUsdtOrUid
    ? waivers.usdtRechargeFeeWaiverMin
    : waivers.rechargeFeeWaiverMin;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 0;
}

/** 选好金额和付款方式后的完整预览 */
export function quoteTopUp(input: {
  amount: number;
  method: PayMethodLimits;
  methodName?: string | null;
  tiers: readonly BonusTier[];
  multiplier: number;
  mode: BonusMode;
  globalFeeRate: number;
  rechargeFeeWaiverMin?: number;
  usdtRechargeFeeWaiverMin?: number;
}): TopUpQuote {
  const currency = normalizeCurrency(input.method.currency);
  const digits = currencyDigits(currency);
  const bonus = quoteRechargeBonus(input.tiers, input.amount, {
    multiplier: input.multiplier,
    mode: input.mode,
    digits,
  });
  const feeWaiverMin = feeWaiverMinForMethod(input.methodName, {
    rechargeFeeWaiverMin: input.rechargeFeeWaiverMin,
    usdtRechargeFeeWaiverMin: input.usdtRechargeFeeWaiverMin,
  });
  // 免手续费门槛按客户输入的原始充值金额判断（折前/券前/加赠前）
  const feeWaived =
    feeWaiverMin > 0 &&
    Number.isFinite(input.amount) &&
    input.amount + AMOUNT_EPSILON >= feeWaiverMin;
  const rates = feeWaived
    ? { min: 0, max: 0 }
    : feeRange(input.method, input.globalFeeRate);
  const low = quotePaymentFee(bonus.payBase, rates.min, digits);
  const high = quotePaymentFee(bonus.payBase, rates.max, digits);
  return {
    ...bonus,
    currency,
    discount: roundAmount(
      bonus.payBase > 0 ? input.amount - bonus.payBase : 0,
      digits,
    ),
    fee: { min: low.fee, max: high.fee },
    total: { min: low.total, max: high.total },
    feeRate: rates,
    feeWaived,
    feeWaiverMin,
  };
}

export type AmountProblem =
  | { kind: "precision"; digits: number }
  | { kind: "tooLow"; min: number }
  | { kind: "tooHigh"; max: number };

export interface GlobalAmountLimits {
  globalMin?: number;
  globalMax?: number;
}

/** 将渠道单笔上下限与全局上下限取交集（0 表示该侧不限），与网页端 PaymentView.vue 一致 */
export function effectiveMethodLimits(
  method: Pick<PayMethodLimits, "singleMin" | "singleMax">,
  globalLimits?: GlobalAmountLimits,
): { min: number; max: number } {
  const gMin =
    globalLimits?.globalMin &&
    Number.isFinite(globalLimits.globalMin) &&
    globalLimits.globalMin > 0
      ? globalLimits.globalMin
      : 0;
  const gMax =
    globalLimits?.globalMax &&
    Number.isFinite(globalLimits.globalMax) &&
    globalLimits.globalMax > 0
      ? globalLimits.globalMax
      : 0;
  const mMin =
    Number.isFinite(method.singleMin) && method.singleMin > 0
      ? method.singleMin
      : 0;
  const mMax =
    Number.isFinite(method.singleMax) && method.singleMax > 0
      ? method.singleMax
      : 0;

  const min = mMin > 0 && gMin > 0 ? Math.max(mMin, gMin) : mMin || gMin;
  const max = mMax > 0 && gMax > 0 ? Math.min(mMax, gMax) : mMax || gMax;
  return { min, max };
}

/** 金额对这种付款方式行不行：小数位、全局上下限（比不含手续费的输入金额）、单笔上下限（比含手续费的实付） */
export function amountProblem(
  amount: number,
  method: PayMethodLimits,
  quote: TopUpQuote,
  globalLimits?: GlobalAmountLimits,
): AmountProblem | null {
  if (amount <= 0) return null;
  if (!hasAmountPrecision(amount, quote.currency)) {
    return { kind: "precision", digits: currencyDigits(quote.currency) };
  }
  const gMin =
    globalLimits?.globalMin &&
    Number.isFinite(globalLimits.globalMin) &&
    globalLimits.globalMin > 0
      ? globalLimits.globalMin
      : 0;
  const gMax =
    globalLimits?.globalMax &&
    Number.isFinite(globalLimits.globalMax) &&
    globalLimits.globalMax > 0
      ? globalLimits.globalMax
      : 0;
  const mMin =
    Number.isFinite(method.singleMin) && method.singleMin > 0
      ? method.singleMin
      : 0;
  const mMax =
    Number.isFinite(method.singleMax) && method.singleMax > 0
      ? method.singleMax
      : 0;
  const { max: effectiveMax } = effectiveMethodLimits(method, globalLimits);
  if (!Number.isFinite(quote.total.min) || !Number.isFinite(quote.total.max)) {
    return {
      kind: "tooHigh",
      max:
        effectiveMax > 0
          ? effectiveMax
          : Math.floor(
              Number.MAX_SAFE_INTEGER / 10 ** currencyDigits(quote.currency),
            ),
    };
  }
  const tooLowGlobal = gMin > 0 && amount + AMOUNT_EPSILON < gMin;
  const tooLowMethod = mMin > 0 && quote.total.max + AMOUNT_EPSILON < mMin;
  if (tooLowGlobal || tooLowMethod) {
    const min =
      tooLowGlobal && tooLowMethod
        ? Math.max(gMin, mMin)
        : tooLowMethod
          ? mMin
          : gMin;
    return { kind: "tooLow", min };
  }
  const tooHighGlobal = gMax > 0 && amount - AMOUNT_EPSILON > gMax;
  const tooHighMethod = mMax > 0 && quote.total.min - AMOUNT_EPSILON > mMax;
  if (tooHighGlobal || tooHighMethod) {
    const max =
      tooHighGlobal && tooHighMethod
        ? Math.min(gMax, mMax)
        : tooHighMethod
          ? mMax
          : gMax;
    return { kind: "tooHigh", max };
  }
  return null;
}

/** 费率百分比格式化：去掉浮点误差与末尾的 0 */
export function formatRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "0";
  return String(Math.round(rate * 100) / 100);
}

/** 快捷金额：落在所有付款方式的总范围里的那几个 */
export function amountPresets(globalMin: number, globalMax: number): number[] {
  return AMOUNT_PRESETS.filter(
    (amount) =>
      (globalMin <= 0 || amount >= globalMin) &&
      (globalMax <= 0 || amount <= globalMax),
  );
}

/** 付款方式的显示顺序（和网页控制台一样）；没列出的排最后 */
const METHOD_ORDER = [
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
] as const;

/** 网关的方式名 → 用户看到的那一种（`alipay_direct` 也是支付宝） */
const METHOD_ALIASES: Record<string, string> = {
  alipay_direct: "alipay",
  wxpay_direct: "wxpay",
};

export function visibleMethod(type: string): string {
  const name = type.trim();
  return METHOD_ALIASES[name] ?? name;
}

/** 付款方式按显示顺序排（别名合并，正名优先） */
export function orderMethods(types: readonly string[]): string[] {
  const unique = [...new Set(types.map(visibleMethod))];
  const rank = (type: string) => {
    const index = (METHOD_ORDER as readonly string[]).indexOf(type);
    return index === -1 ? METHOD_ORDER.length : index;
  };
  return unique.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** 银行卡（Stripe、Airwallex）需在浏览器完成 3-D 验证，应用里不直接走二维码 */
export function isCardMethod(type: string): boolean {
  const name = visibleMethod(type).toLowerCase();
  return name === "stripe" || name === "airwallex";
}

/** 交易所 UID 转账方式（Binance Pay / OKX Pay 及旧 UID 别名）：应用内展示精确金额与收款 UID */
export function isUidTransferMethod(type: string): boolean {
  const name = visibleMethod(type).toLowerCase();
  return (
    name === "binance_pay" ||
    name === "okx_pay" ||
    name === "binance_uid" ||
    name === "okx_uid"
  );
}

export function isBinanceMethod(type: string): boolean {
  const name = visibleMethod(type).toLowerCase();
  return name === "binance_pay" || name === "binance_uid";
}

export function isOkxMethod(type: string): boolean {
  const name = visibleMethod(type).toLowerCase();
  return name === "okx_pay" || name === "okx_uid";
}

export function isCryptoMethod(type: string): boolean {
  return /^usdt[_.]|^usdc[.]|^tron\.|^ethereum\.|^bsc\.|^ton\./.test(type);
}

/** 网关的 `POST /payment/orders/verify` 支持对所有付款渠道主动核验 */
export function canVerifyWithProvider(type: string): boolean {
  return visibleMethod(type).length > 0;
}

/** 订单状态归成几类 */
export type OrderPhase =
  | "paid"
  | "pending"
  | "expired"
  | "cancelled"
  | "failed"
  | "refunding"
  | "refunded"
  | "refundFailed";

export function orderPhase(status: string): OrderPhase {
  switch (status.toUpperCase()) {
    case "COMPLETED":
    case "PAID":
    case "RECHARGING":
      return "paid";
    case "PENDING":
      return "pending";
    case "EXPIRED":
      return "expired";
    case "CANCELLED":
      return "cancelled";
    case "REFUND_REQUESTED":
    case "REFUNDING":
    case "REFUND_PENDING":
      return "refunding";
    case "REFUNDED":
    case "PARTIALLY_REFUNDED":
      return "refunded";
    case "REFUND_FAILED":
      return "refundFailed";
    default:
      return "failed";
  }
}

/** 付了、网关还在入账（PAID / RECHARGING）：余额还没加上，COMPLETED 才是已入账 */
export function isCrediting(status: string): boolean {
  const code = status.toUpperCase();
  return code === "PAID" || code === "RECHARGING";
}
