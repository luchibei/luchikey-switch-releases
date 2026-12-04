import { describe, expect, it } from "vitest";
import type { UserCoupon } from "@/lib/api/relayCoupons";
import type { PayMethod } from "@/lib/api/relayPayment";
import {
  cardOnlyCurrencies,
  initialAmountForCoupon,
  initialMethodForCoupon,
} from "@/components/luchikey/wallet/payment/couponPreselect";

const method = (currency: string, available = true): PayMethod => ({
  displayName: "",
  available,
  currency,
  feeRate: 0,
  feeRateMin: null,
  feeRateMax: null,
  singleMin: 0,
  singleMax: 0,
});

const coupon = (currency: string, minAmount: number): UserCoupon => ({
  id: 41,
  name: "券",
  template: {
    name: "券",
    kind: "fixed",
    currency,
    minAmount,
    value: 10,
    maxDiscount: 0,
    stackable: true,
  },
  source: "admin",
  status: "available",
  orderId: null,
  orderStatus: null,
  discountAmount: 0,
  bonusAmount: 0,
  expiresAt: null,
  usedAt: null,
  createdAt: null,
});

const METHODS = new Map<string, PayMethod>([
  ["alipay", method("CNY")],
  ["stripe", method("USD")],
  ["usdt_trc20", method("USD")],
  ["wxpay", method("CNY", false)],
]);
const NAMES = ["alipay", "wxpay", "usdt_trc20", "stripe"];

describe("initialMethodForCoupon", () => {
  it("keeps the last method when it fits the coupon", () => {
    expect(
      initialMethodForCoupon(coupon("CNY", 0), NAMES, METHODS, "alipay"),
    ).toBe("alipay");
  });

  it("switches to the first usable non-card method in the coupon's currency", () => {
    // 上次用支付宝（人民币）、券是美元：换成 USDT（银行卡不算，应用里选不了券）
    expect(
      initialMethodForCoupon(coupon("USD", 0), NAMES, METHODS, "alipay"),
    ).toBe("usdt_trc20");
  });

  it("keeps the last method when nothing fits", () => {
    expect(
      initialMethodForCoupon(coupon("EUR", 0), NAMES, METHODS, "alipay"),
    ).toBe("alipay");
    expect(
      initialMethodForCoupon(coupon("EUR", 0), NAMES, METHODS, null),
    ).toBeNull();
  });
});

describe("initialAmountForCoupon", () => {
  it("fills the minimum when the last amount is below it", () => {
    expect(initialAmountForCoupon(coupon("CNY", 100), "CNY", "50")).toBe("100");
  });

  it("fills the minimum when there is no usable last amount", () => {
    expect(initialAmountForCoupon(coupon("CNY", 99.5), "CNY", "")).toBe("99.5");
    expect(initialAmountForCoupon(coupon("CNY", 100), "CNY", "abc")).toBe(
      "100",
    );
  });

  it("keeps the last amount when it reaches the minimum", () => {
    expect(initialAmountForCoupon(coupon("CNY", 100), "CNY", "200")).toBe(
      "200",
    );
  });

  it("keeps the last amount when the method pays in another currency", () => {
    expect(initialAmountForCoupon(coupon("USD", 100), "CNY", "50")).toBe("50");
    expect(initialAmountForCoupon(coupon("USD", 100), null, "")).toBe("");
  });

  it("rounds the minimum up to the currency's digits", () => {
    // 日元没有小数：1000.4 向上取成 1001，不会填出低于门槛的数
    expect(initialAmountForCoupon(coupon("JPY", 1000.4), "JPY", "")).toBe(
      "1001",
    );
    expect(initialAmountForCoupon(coupon("CNY", 99.999), "CNY", "")).toBe(
      "100",
    );
  });
});

describe("cardOnlyCurrencies", () => {
  it("lists currencies that only cards can pay", () => {
    const methods = new Map<string, PayMethod>([
      ["alipay", method("CNY")],
      ["stripe", method("EUR")],
      ["airwallex", method("USD")],
      ["usdt_trc20", method("USD")],
    ]);
    const result = cardOnlyCurrencies(
      ["alipay", "stripe", "airwallex", "usdt_trc20"],
      methods,
    );
    expect([...result]).toEqual(["EUR"]);
  });
});
