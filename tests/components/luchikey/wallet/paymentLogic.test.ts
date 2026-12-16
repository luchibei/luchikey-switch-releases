import { beforeAll, describe, expect, it } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { UserCoupon } from "@/lib/api/relayCoupons";
import type { PaymentOrder } from "@/lib/api/relayPayment";
import {
  afterFailure,
  nextAttempt,
  orderFingerprint,
} from "@/components/luchikey/wallet/payment/orderAttempt";
import {
  orderStatusLabel,
  orderStatusTone,
  resumeFromServer,
} from "@/components/luchikey/wallet/payment/orderStatus";
import {
  createOrderErrorText,
  isPaymentSwitchReason,
} from "@/components/luchikey/wallet/payment/paymentText";
import {
  couponErrorText,
  couponRuleText,
  couponUnusable,
  couponValueText,
  shortMoney,
  unusableText,
} from "@/components/luchikey/wallet/coupons/couponText";

const t = i18n.t.bind(i18n);

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const coupon = (
  template: Partial<UserCoupon["template"]> = {},
): UserCoupon => ({
  id: 41,
  name: "满100减10",
  template: {
    name: "满100减10",
    kind: "fixed",
    currency: "CNY",
    minAmount: 100,
    value: 10,
    maxDiscount: 0,
    stackable: true,
    ...template,
  },
  source: "admin",
  status: "available",
  orderId: null,
  orderStatus: null,
  discountAmount: 0,
  bonusAmount: 0,
  expiresAt: "2026-12-31T16:00:00Z",
  usedAt: null,
  createdAt: null,
});

const order = (
  status: string,
  extra: Partial<PaymentOrder> = {},
): PaymentOrder => ({
  id: 7,
  outTradeNo: "LK7",
  amount: 14,
  payAmount: 100,
  feeRate: 0,
  bonusAmount: 0,
  currency: "CNY",
  paymentType: "alipay",
  orderType: "balance",
  status,
  createdAt: "2026-12-03T12:00:00Z",
  expiresAt: "2026-12-03T12:30:00Z",
  paidAt: null,
  completedAt: null,
  refundAmount: null,
  refundReason: null,
  reviewRequired: false,
  coupon: null,
  payUrl: null,
  qrCode: null,
  providerInstanceId: null,
  ...extra,
});

describe("order idempotency keys", () => {
  const keys = ["key-1", "key-2", "key-3"];
  const keyMaker = () => {
    let index = 0;
    return () => keys[index++];
  };

  it("reuses the key only to retry the same order after no answer", () => {
    const newKey = keyMaker();
    const same = orderFingerprint({
      amount: 50,
      method: "alipay",
      couponId: 4,
    });
    const first = nextAttempt(null, same, newKey);
    expect(first.key).toBe("key-1");
    const timedOut = afterFailure(first, { kind: "timeout", message: "" });
    expect(nextAttempt(timedOut, same, newKey).key).toBe("key-1");
    // 网关说同一单还在处理：也用同一个键
    const busy = afterFailure(first, {
      kind: "conflict",
      reason: "IDEMPOTENCY_IN_PROGRESS",
      message: "",
    });
    expect(nextAttempt(busy, same, newKey).key).toBe("key-1");
  });

  it("makes a new key when the amount, method or coupon changes", () => {
    const newKey = keyMaker();
    const first = nextAttempt(
      null,
      orderFingerprint({ amount: 50, method: "alipay", couponId: null }),
      newKey,
    );
    const failed = afterFailure(first, { kind: "network", message: "" });
    const withCoupon = nextAttempt(
      failed,
      orderFingerprint({ amount: 50, method: "alipay", couponId: 4 }),
      newKey,
    );
    expect(withCoupon.key).toBe("key-2");
    const otherMethod = nextAttempt(
      afterFailure(withCoupon, { kind: "network", message: "" }),
      orderFingerprint({ amount: 50, method: "wxpay", couponId: 4 }),
      newKey,
    );
    expect(otherMethod.key).toBe("key-3");
  });

  it("makes a new key after the gateway refused the order", () => {
    const newKey = keyMaker();
    const same = orderFingerprint({
      amount: 50,
      method: "alipay",
      couponId: 4,
    });
    const first = nextAttempt(null, same, newKey);
    const changed = afterFailure(first, {
      kind: "conflict",
      reason: "COUPON_QUOTE_CHANGED",
      status: 409,
      message: "",
    });
    expect(changed.retryable).toBe(false);
    expect(nextAttempt(changed, same, newKey).key).toBe("key-2");
  });
});

describe("coupon texts", () => {
  it("describes the benefit and the threshold", () => {
    expect(couponValueText(t, coupon().template, "zh")).toBe("减 ¥10");
    expect(couponRuleText(t, coupon().template, "zh")).toBe("满 ¥100 可用");
    const percent = coupon({ kind: "percent", value: 5, maxDiscount: 20 });
    expect(couponValueText(t, percent.template, "zh")).toBe("减 5%");
    expect(couponRuleText(t, percent.template, "zh")).toBe(
      "满 ¥100 可用，最多减 ¥20",
    );
    const bonus = coupon({ kind: "bonus", value: 7.5, minAmount: 0 });
    expect(couponValueText(t, bonus.template, "zh")).toBe("加赠 7.5%");
    expect(couponRuleText(t, bonus.template, "zh")).toBe("无门槛");
  });

  it("drops only the zero cents, never a thousands group", () => {
    expect(shortMoney(1000, "CNY", "en")).toBe("¥1,000");
    expect(shortMoney(1000.5, "CNY", "en")).toBe("¥1,000.50");
    // 没有小数的币种：「¥1,000」不能被当成小数削成「¥1」
    expect(shortMoney(1000, "JPY", "en")).toBe("¥1,000");
    expect(shortMoney(10000, "KRW", "en")).toBe("₩10,000");
  });

  it("explains why a coupon cannot be used for this amount", () => {
    const low = couponUnusable(coupon(), 50, "CNY");
    expect(low).toEqual({ kind: "minAmount", min: 100, currency: "CNY" });
    expect(low && unusableText(t, low, "zh")).toBe("满 ¥100 可用");
    const usd = couponUnusable(coupon(), 200, "USD");
    expect(usd && unusableText(t, usd, "zh")).toBe("仅限 CNY 付款");
    expect(couponUnusable(coupon(), 100, "cny")).toBeNull();
    // 金额还没填：先能选
    expect(couponUnusable(coupon(), null, "CNY")).toBeNull();
  });

  it("puts the gateway's coupon errors in plain words", () => {
    const error = (reason: string) => ({
      kind: "invalidRequest" as const,
      reason,
      status: 400,
      message: reason,
    });
    expect(couponErrorText(t, error("COUPON_UNAVAILABLE"))).toContain(
      "这张券已经不能用了",
    );
    expect(couponErrorText(t, error("COUPON_MIN_AMOUNT"))).toContain(
      "没到这张券的门槛",
    );
    expect(couponErrorText(t, error("COUPON_CURRENCY_MISMATCH"))).toContain(
      "币种用不了这张券",
    );
    expect(couponErrorText(t, error("COUPON_NO_BENEFIT"))).toContain(
      "没有优惠",
    );
  });

  it("says a changed quote, a busy order and a lost answer differently", () => {
    expect(
      createOrderErrorText(t, {
        kind: "conflict",
        reason: "COUPON_QUOTE_CHANGED",
        status: 409,
        message: "",
      }),
    ).toBe("优惠刚刚变了，已经重新核算，请看一下新的金额再付");
    expect(
      createOrderErrorText(t, {
        kind: "conflict",
        reason: "IDEMPOTENCY_IN_PROGRESS",
        status: 409,
        retryAfter: 3,
        message: "",
      }),
    ).toContain("不会重复下单");
    const lost = createOrderErrorText(t, { kind: "timeout", message: "" });
    expect(lost).toMatch(/^没下成单：/);
    expect(lost).toContain("再点一次付款会接着刚才那一单");
  });
});

describe("payment switched off by the gateway", () => {
  const refused = (reason: string) => ({
    kind: "forbidden" as const,
    reason,
    status: 403,
    message: reason,
  });

  it("recognizes the gateway's two payment switch reasons", () => {
    expect(isPaymentSwitchReason(refused("PAYMENT_DISABLED"))).toBe(true);
    expect(isPaymentSwitchReason(refused("BALANCE_PAYMENT_DISABLED"))).toBe(
      true,
    );
  });

  it("ignores other reasons and errors that are not from the gateway", () => {
    expect(isPaymentSwitchReason(refused("PAYMENT_BALANCE_DISABLED"))).toBe(
      false,
    );
    expect(isPaymentSwitchReason(refused("SUBSCRIPTION_DISABLED"))).toBe(false);
    expect(
      isPaymentSwitchReason({ kind: "forbidden", status: 403, message: "" }),
    ).toBe(false);
    expect(isPaymentSwitchReason({ reason: "PAYMENT_DISABLED" })).toBe(false);
    expect(isPaymentSwitchReason(new Error("PAYMENT_DISABLED"))).toBe(false);
    expect(isPaymentSwitchReason("PAYMENT_DISABLED")).toBe(false);
    expect(isPaymentSwitchReason(undefined)).toBe(false);
  });

  it("explains a refused order with the switch that is off", () => {
    const paymentOff = createOrderErrorText(t, refused("PAYMENT_DISABLED"));
    expect(paymentOff).toContain("在线支付暂时关闭了，可以改用兑换码");
    // 网关明确拒了：不提示「再点一次」
    expect(paymentOff).not.toContain("再点一次");
    expect(
      createOrderErrorText(t, refused("BALANCE_PAYMENT_DISABLED")),
    ).toContain("站点当前仅开放购买订阅套餐，已关闭余额直充");
  });
});

describe("order statuses", () => {
  it("names every gateway status the way the web console does", () => {
    const label = (status: string) => orderStatusLabel(t, order(status));
    expect(label("PAID")).toBe("已付款");
    expect(label("RECHARGING")).toBe("入账中");
    expect(label("COMPLETED")).toBe("已到账");
    expect(label("PARTIALLY_REFUNDED")).toBe("部分退款");
    expect(label("REFUND_REQUESTED")).toBe("退款申请中");
    expect(label("REFUND_PENDING")).toBe("退款处理中");
    expect(label("SOMETHING_NEW")).toBe("SOMETHING_NEW");
    expect(orderStatusLabel(t, order("PAID", { reviewRequired: true }))).toBe(
      "待人工核对",
    );
    expect(orderStatusTone(order("RECHARGING"))).toBe("info");
    expect(orderStatusTone(order("COMPLETED"))).toBe("ok");
  });

  it("continues an unpaid order from the gateway's pay link", () => {
    expect(
      resumeFromServer(order("PENDING", { qrCode: "https://qr.alipay.com/x" })),
    ).toMatchObject({ orderId: 7, qrCode: "https://qr.alipay.com/x" });
    expect(resumeFromServer(order("PENDING"))).toBeNull();
    expect(
      resumeFromServer(order("COMPLETED", { payUrl: "https://pay/x" })),
    ).toBeNull();
    // USDT 没有金额和地址：不能这样接着付
    expect(
      resumeFromServer(
        order("PENDING", { paymentType: "usdt_trc20", qrCode: "T..." }),
      ),
    ).toBeNull();
  });
});
