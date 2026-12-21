import { describe, expect, it } from "vitest";
import {
  amountPresets,
  amountProblem,
  canVerifyWithProvider,
  currencyDigits,
  feeRange,
  formatPayAmount,
  formatShortPayAmount,
  formatRate,
  hasAmountPrecision,
  isBinanceMethod,
  isCardMethod,
  isOkxMethod,
  isUidTransferMethod,
  matchTier,
  normalizeTiers,
  orderMethods,
  orderPhase,
  quotePaymentFee,
  quoteRechargeBonus,
  quoteTopUp,
  roundAmount,
  type PayMethodLimits,
} from "@/lib/luchikey/payment";

const alipay: PayMethodLimits = {
  currency: "CNY",
  feeRate: 1,
  feeRateMin: null,
  feeRateMax: null,
  singleMin: 0,
  singleMax: 0,
};

describe("quotePaymentFee", () => {
  it("rounds the fee up in minor units, like the gateway", () => {
    // 50 × 1% = 0.50
    expect(quotePaymentFee(50, 1, 2)).toEqual({ fee: 0.5, total: 50.5 });
    // 33.33 × 0.6% = 0.19998 → 0.20
    expect(quotePaymentFee(33.33, 0.6, 2)).toEqual({ fee: 0.2, total: 33.53 });
    // 0.01 × 1% → one cent (ceil)
    expect(quotePaymentFee(0.01, 1, 2)).toEqual({ fee: 0.01, total: 0.02 });
    // yen has no minor unit
    expect(quotePaymentFee(1000, 3.5, 0)).toEqual({ fee: 35, total: 1035 });
    expect(quotePaymentFee(0, 1, 2)).toEqual({ fee: 0, total: 0 });
    expect(quotePaymentFee(100, 0, 2)).toEqual({ fee: 0, total: 100 });
  });
});

describe("recharge bonus", () => {
  const tiers = normalizeTiers([
    { minAmount: 500, percent: 10 },
    { minAmount: 100, percent: 5 },
    { minAmount: 100, percent: 99 }, // 同一门槛的第二个不算
    { minAmount: -1, percent: 3 }, // 不合法
  ]);

  it("matches the highest threshold not above the amount", () => {
    expect(tiers).toEqual([
      { minAmount: 100, percent: 5 },
      { minAmount: 500, percent: 10 },
    ]);
    expect(matchTier(tiers, 99.99)).toBeNull();
    expect(matchTier(tiers, 100)?.percent).toBe(5);
    expect(matchTier(tiers, 1000)?.percent).toBe(10);
  });

  it("adds credit in bonus mode", () => {
    // 100 CNY × 0.14 = $14.00, +5% = $0.70
    expect(
      quoteRechargeBonus(tiers, 100, {
        multiplier: 0.14,
        mode: "bonus",
        digits: 2,
      }),
    ).toMatchObject({
      payBase: 100,
      base: 14,
      bonus: 0.7,
      credited: 14.7,
      percent: 5,
    });
  });

  it("lowers the price in discount mode and keeps the credit", () => {
    const quote = quoteRechargeBonus(tiers, 500, {
      multiplier: 0.14,
      mode: "discount",
      digits: 2,
    });
    expect(quote).toMatchObject({
      payBase: 450,
      base: 70,
      credited: 70,
      percent: 10,
    });
    expect(quote.bonus).toBeCloseTo(7, 6);
  });

  it("gives nothing below the first tier", () => {
    expect(
      quoteRechargeBonus(tiers, 50, {
        multiplier: 1,
        mode: "bonus",
        digits: 2,
      }),
    ).toMatchObject({
      payBase: 50,
      base: 50,
      bonus: 0,
      credited: 50,
      percent: 0,
    });
  });
});

describe("quoteTopUp and amountProblem", () => {
  it("puts the fee on the discounted base", () => {
    const quote = quoteTopUp({
      amount: 500,
      method: alipay,
      tiers: [{ minAmount: 500, percent: 10 }],
      multiplier: 0.14,
      mode: "discount",
      globalFeeRate: 0,
    });
    expect(quote.discount).toBe(50);
    expect(quote.fee).toEqual({ min: 4.5, max: 4.5 });
    expect(quote.total).toEqual({ min: 454.5, max: 454.5 });
  });

  it("shows a fee range when channels charge differently", () => {
    const quote = quoteTopUp({
      amount: 100,
      method: { ...alipay, feeRateMin: 0.6, feeRateMax: 1.2 },
      tiers: [],
      multiplier: 1,
      mode: "bonus",
      globalFeeRate: 0,
    });
    expect(quote.fee).toEqual({ min: 0.6, max: 1.2 });
    expect(quote.total).toEqual({ min: 100.6, max: 101.2 });
  });

  it("checks precision and the per-payment limits on the amount with fee", () => {
    const limited = { ...alipay, singleMin: 10, singleMax: 200 };
    const quoteFor = (amount: number) =>
      quoteTopUp({
        amount,
        method: limited,
        tiers: [],
        multiplier: 1,
        mode: "bonus",
        globalFeeRate: 0,
      });
    // 9.8 + 0.10 fee = 9.90 < 10
    expect(amountProblem(9.8, limited, quoteFor(9.8))).toEqual({
      kind: "tooLow",
      min: 10,
    });
    // 9.95 + 1% fee = 10.05 ≥ 10
    expect(amountProblem(9.95, limited, quoteFor(9.95))).toBeNull();
    // 198.1 + 1.99 fee = 200.09 > 200
    expect(amountProblem(198.1, limited, quoteFor(198.1))).toEqual({
      kind: "tooHigh",
      max: 200,
    });
    expect(amountProblem(10.123, limited, quoteFor(10.123))).toEqual({
      kind: "precision",
      digits: 2,
    });
  });

  it("checks globalMin/globalMax on pre-fee amount and singleMin/singleMax on fee-inclusive total (W-P0-5)", () => {
    const withFee: PayMethodLimits = {
      ...alipay,
      feeRate: 3,
      singleMin: 0,
      singleMax: 0,
    };
    const quoteFor = (amount: number, method: PayMethodLimits = withFee) =>
      quoteTopUp({
        amount,
        method,
        tiers: [],
        multiplier: 1,
        mode: "bonus",
        globalFeeRate: 0,
      });

    // globalMax = 1000, singleMax = 0, fee = 3%: amount=1000 -> total=1030, backend accepts pre-fee 1000
    expect(
      amountProblem(1000, withFee, quoteFor(1000), {
        globalMin: 10,
        globalMax: 1000,
      }),
    ).toBeNull();

    // globalMin = 10, singleMin = 0, fee = 3%: amount=9.80 -> total=10.10, backend rejects pre-fee 9.80 < 10
    expect(
      amountProblem(9.8, withFee, quoteFor(9.8), {
        globalMin: 10,
        globalMax: 1000,
      }),
    ).toEqual({ kind: "tooLow", min: 10 });

    // singleMax = 200 still enforces fee-inclusive total
    const methodCapped: PayMethodLimits = {
      ...alipay,
      feeRate: 1,
      singleMin: 0,
      singleMax: 200,
    };
    expect(
      amountProblem(198.1, methodCapped, quoteFor(198.1, methodCapped), {
        globalMin: 10,
        globalMax: 1000,
      }),
    ).toEqual({ kind: "tooHigh", max: 200 });
  });
});

describe("helpers", () => {
  it("knows currency digits and formats amounts", () => {
    expect(currencyDigits("cny")).toBe(2);
    expect(currencyDigits("JPY")).toBe(0);
    expect(currencyDigits("KWD")).toBe(3);
    expect(currencyDigits("bad")).toBe(2);
    expect(formatPayAmount(50, "CNY", "zh-CN")).toBe("¥50.00");
    expect(hasAmountPrecision(10.5, "JPY")).toBe(false);
    expect(hasAmountPrecision(10.55, "CNY")).toBe(true);
  });

  it("orders methods like the console and merges aliases", () => {
    expect(
      orderMethods([
        "usdt_trc20",
        "wxpay_direct",
        "okx_pay",
        "stripe",
        "binance_pay",
        "alipay",
        "alipay_direct",
        "zzz",
      ]),
    ).toEqual([
      "alipay",
      "wxpay",
      "stripe",
      "binance_pay",
      "okx_pay",
      "usdt_trc20",
      "zzz",
    ]);
    expect(isCardMethod("stripe")).toBe(true);
    expect(isCardMethod("airwallex")).toBe(true);
    expect(isCardMethod("binance_pay")).toBe(false);
    expect(isCardMethod("okx_pay")).toBe(false);
    expect(isCardMethod("binance_uid")).toBe(false);
    expect(isCardMethod("okx_uid")).toBe(false);
    expect(isUidTransferMethod("binance_pay")).toBe(true);
    expect(isUidTransferMethod("okx_pay")).toBe(true);
    expect(isUidTransferMethod("binance_uid")).toBe(true);
    expect(isUidTransferMethod("okx_uid")).toBe(true);
    expect(isBinanceMethod("binance_uid")).toBe(true);
    expect(isOkxMethod("okx_uid")).toBe(true);
    expect(isUidTransferMethod("stripe")).toBe(false);
    expect(isCardMethod("alipay")).toBe(false);
    expect(canVerifyWithProvider("alipay")).toBe(true);
    expect(canVerifyWithProvider("usdt_trc20")).toBe(true);
    expect(canVerifyWithProvider("binance_pay")).toBe(true);
    expect(canVerifyWithProvider("   ")).toBe(false);
  });

  it("formats short pay amounts without stripping dot thousands separators (W-P2-1)", () => {
    expect(formatShortPayAmount(1000, "CNY", "zh-CN")).toBe("¥1,000");
    expect(formatShortPayAmount(1000.5, "CNY", "zh-CN")).toBe("¥1,000.50");
    // 德语地区千分位是点号：1.000 不能被误当成小数削成 1
    expect(formatShortPayAmount(1000, "CNY", "de-DE")).toContain("1.000");
    expect(formatShortPayAmount(1000, "JPY", "de-DE")).toContain("1.000");
  });

  it("keeps presets inside the allowed range", () => {
    expect(amountPresets(0, 0)).toEqual([
      10, 20, 50, 100, 200, 500, 1000, 2000, 5000,
    ]);
    expect(amountPresets(50, 1000)).toEqual([50, 100, 200, 500, 1000]);
  });

  it("formats fee rates and falls back to globalFeeRate when method fee is 0", () => {
    expect(formatRate(0.6000000001)).toBe("0.6");
    expect(formatRate(2)).toBe("2");
    expect(feeRange({ ...alipay, feeRate: 0 }, 1)).toEqual({ min: 1, max: 1 });
  });

  it("groups order statuses", () => {
    expect(orderPhase("COMPLETED")).toBe("paid");
    expect(orderPhase("recharging")).toBe("paid");
    expect(orderPhase("PENDING")).toBe("pending");
    expect(orderPhase("REFUND_REQUESTED")).toBe("refunding");
    expect(orderPhase("REFUNDING")).toBe("refunding");
    expect(orderPhase("REFUNDED")).toBe("refunded");
    expect(orderPhase("PARTIALLY_REFUNDED")).toBe("refunded");
    expect(orderPhase("REFUND_FAILED")).toBe("refundFailed");
    expect(orderPhase("EXPIRED")).toBe("expired");
    expect(orderPhase("CANCELLED")).toBe("cancelled");
    expect(orderPhase("FAILED")).toBe("failed");
    expect(orderPhase("SOMETHING_NEW")).toBe("failed");
  });
});

describe("quotePaymentFee overflow and invalid guards", () => {
  it("returns Infinity on safe-integer overflow and zero for invalid inputs", () => {
    expect(quotePaymentFee(Number.MAX_SAFE_INTEGER, 1, 2)).toEqual({
      fee: Number.POSITIVE_INFINITY,
      total: Number.POSITIVE_INFINITY,
    });
    expect(quotePaymentFee(100, 1, -1)).toEqual({ fee: 0, total: 0 });
    expect(quotePaymentFee(100, 1, 7)).toEqual({ fee: 0, total: 0 });
    expect(quotePaymentFee(100, Number.NaN, 2)).toEqual({ fee: 0, total: 0 });
  });

  it("rounds half-up without float drift and flags overflow in amountProblem", () => {
    expect(roundAmount(35.855, 2)).toBe(35.86);
    expect(roundAmount(-35.855, 2)).toBe(-35.86);
    expect(roundAmount(-0, 2)).toBe(0);
    const quote = quoteTopUp({
      amount: 99_999_999_999_999,
      method: alipay,
      tiers: [],
      multiplier: 1,
      mode: "bonus",
      globalFeeRate: 0,
    });
    expect(amountProblem(99_999_999_999_999, alipay, quote)?.kind).toBe(
      "tooHigh",
    );
  });
});
