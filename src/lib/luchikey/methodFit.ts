import type { PayMethod } from "@/lib/api/relayPayment";
import {
  amountProblem,
  effectiveMethodLimits,
  isCardMethod,
  normalizeCurrency,
  quoteTopUp,
  type BonusMode,
  type BonusTier,
  type GlobalAmountLimits,
} from "./payment";

export type MethodIssue =
  | { kind: "unavailable" }
  | { kind: "tooLow"; min: number }
  | { kind: "tooHigh"; max: number };

export interface MethodFitContext {
  tiers: readonly BonusTier[];
  multiplier: number;
  mode: BonusMode;
  globalFeeRate: number;
  globalMin?: number;
  globalMax?: number;
  rechargeFeeWaiverMin?: number;
  usdtRechargeFeeWaiverMin?: number;
}

/**
 * 某种付款方式能不能付这笔金额：不可用返回 unavailable，超限返回 tooLow/tooHigh；
 * 银行卡在网页里填金额，精度问题也不算方式问题，均返回 null。
 */
export function methodIssue(
  amount: number,
  method: PayMethod,
  ctx: MethodFitContext,
  name?: string,
): MethodIssue | null {
  if (method.available === false) return { kind: "unavailable" };
  if (name && isCardMethod(name)) return null;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const quote = quoteTopUp({
    amount,
    method,
    methodName: name,
    tiers: ctx.tiers,
    multiplier: ctx.multiplier,
    mode: ctx.mode,
    globalFeeRate: ctx.globalFeeRate,
    rechargeFeeWaiverMin: ctx.rechargeFeeWaiverMin,
    usdtRechargeFeeWaiverMin: ctx.usdtRechargeFeeWaiverMin,
  });
  const issue = amountProblem(amount, method, quote, {
    globalMin: ctx.globalMin,
    globalMax: ctx.globalMax,
  });
  if (!issue || issue.kind === "precision") return null;
  return issue;
}

/**
 * 按顺序挑一个能付这笔金额的非银行卡、同币种可用方式；当前方式本来就能付时保持不变。
 */
export function pickFittingMethod(
  names: readonly string[],
  methods: ReadonlyMap<string, PayMethod>,
  current: string | null,
  amount: number,
  ctx: MethodFitContext,
): string | null {
  const currentMethod = current ? methods.get(current) : undefined;
  if (
    current &&
    currentMethod &&
    methodIssue(amount, currentMethod, ctx, current) === null
  ) {
    return current;
  }
  const targetCurrency = currentMethod
    ? normalizeCurrency(currentMethod.currency)
    : null;
  for (const name of names) {
    const method = methods.get(name);
    if (!method || method.available === false || isCardMethod(name)) continue;
    if (
      targetCurrency &&
      normalizeCurrency(method.currency) !== targetCurrency
    ) {
      continue;
    }
    if (methodIssue(amount, method, ctx, name) === null) return name;
  }
  return null;
}

/**
 * 所有非银行卡可用方式的总可付范围：只要有一个方式下限或上限为 0，该侧就当作不限（0）。
 * 传入 `currency` 时仅统计同币种方式，避免跨币种混算上下限。
 */
export function payableRange(
  names: readonly string[],
  methods: ReadonlyMap<string, PayMethod>,
  currency?: string,
  globalLimits?: GlobalAmountLimits,
): { min: number; max: number } {
  const targetCurrency = currency ? normalizeCurrency(currency) : null;
  let min: number | null = null;
  let max: number | null = null;
  let unlimitedMin = false;
  let unlimitedMax = false;
  for (const name of names) {
    const method = methods.get(name);
    if (!method || method.available === false || isCardMethod(name)) continue;
    if (
      targetCurrency &&
      normalizeCurrency(method.currency) !== targetCurrency
    ) {
      continue;
    }
    const limits = effectiveMethodLimits(method, globalLimits);
    if (limits.min <= 0) {
      unlimitedMin = true;
    } else if (min === null || limits.min < min) {
      min = limits.min;
    }
    if (limits.max <= 0) {
      unlimitedMax = true;
    } else if (max === null || limits.max > max) {
      max = limits.max;
    }
  }
  return {
    min: unlimitedMin ? 0 : (min ?? 0),
    max: unlimitedMax ? 0 : (max ?? 0),
  };
}
