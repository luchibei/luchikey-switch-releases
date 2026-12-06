import { describe, expect, it } from "vitest";
import type { PayMethod } from "@/lib/api/relayPayment";
import {
  methodIssue,
  payableRange,
  pickFittingMethod,
  type MethodFitContext,
} from "@/lib/luchikey/methodFit";

function makeMethod(overrides: Partial<PayMethod> = {}): PayMethod {
  return {
    displayName: "",
    available: true,
    currency: "CNY",
    feeRate: 0,
    feeRateMin: null,
    feeRateMax: null,
    singleMin: 0,
    singleMax: 0,
    ...overrides,
  };
}

const CTX: MethodFitContext = {
  tiers: [],
  multiplier: 0.14,
  mode: "bonus",
  globalFeeRate: 0,
};

describe("methodFit", () => {
  it("reports unavailable, tooLow, tooHigh, and ignores card, precision, and zero", () => {
    expect(
      methodIssue(100, makeMethod({ available: false }), CTX, "alipay"),
    ).toEqual({
      kind: "unavailable",
    });
    expect(
      methodIssue(100, makeMethod({ singleMin: 500 }), CTX, "stripe"),
    ).toBeNull();
    expect(
      methodIssue(0, makeMethod({ singleMin: 10 }), CTX, "alipay"),
    ).toBeNull();
    expect(
      methodIssue(10.123, makeMethod({ singleMin: 100 }), CTX, "alipay"),
    ).toBeNull();
    expect(
      methodIssue(5, makeMethod({ singleMin: 10 }), CTX, "alipay"),
    ).toEqual({
      kind: "tooLow",
      min: 10,
    });
    expect(
      methodIssue(600, makeMethod({ singleMax: 500 }), CTX, "alipay"),
    ).toEqual({
      kind: "tooHigh",
      max: 500,
    });
  });

  it("pickFittingMethod skips cards and different currencies", () => {
    const methods = new Map<string, PayMethod>([
      ["alipay", makeMethod({ singleMax: 500 })],
      ["stripe", makeMethod({ currency: "USD" })],
      ["usdt_trc20", makeMethod({ currency: "USD", singleMin: 1 })],
      ["wxpay", makeMethod({ currency: "CNY", singleMax: 2000 })],
    ]);
    expect(
      pickFittingMethod(
        ["alipay", "stripe", "usdt_trc20", "wxpay"],
        methods,
        "alipay",
        1000,
        CTX,
      ),
    ).toBe("wxpay");
    expect(
      pickFittingMethod(
        ["alipay", "stripe", "usdt_trc20"],
        methods,
        "alipay",
        1000,
        CTX,
      ),
    ).toBeNull();
  });

  it("payableRange treats 0 as unlimited", () => {
    const methods = new Map<string, PayMethod>([
      ["alipay", makeMethod({ singleMin: 10, singleMax: 500 })],
      ["wxpay", makeMethod({ singleMin: 0, singleMax: 2000 })],
      ["stripe", makeMethod({ singleMin: 1, singleMax: 99999 })],
    ]);
    expect(payableRange(["alipay", "wxpay", "stripe"], methods)).toEqual({
      min: 0,
      max: 2000,
    });

    const bounded = new Map<string, PayMethod>([
      ["alipay", makeMethod({ singleMin: 10, singleMax: 500 })],
      ["wxpay", makeMethod({ singleMin: 20, singleMax: 0 })],
    ]);
    expect(payableRange(["alipay", "wxpay"], bounded)).toEqual({
      min: 10,
      max: 0,
    });

    const multiCurrency = new Map<string, PayMethod>([
      [
        "alipay",
        makeMethod({ currency: "CNY", singleMin: 10, singleMax: 5000 }),
      ],
      [
        "usdt_trc20",
        makeMethod({ currency: "USD", singleMin: 5, singleMax: 10000 }),
      ],
    ]);
    expect(
      payableRange(["alipay", "usdt_trc20"], multiCurrency, "CNY"),
    ).toEqual({
      min: 10,
      max: 5000,
    });
    expect(
      payableRange(["alipay", "usdt_trc20"], multiCurrency, "USD"),
    ).toEqual({
      min: 5,
      max: 10000,
    });
  });
});
