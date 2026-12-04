import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { couponsApi } from "./relayCoupons";
import { PAYMENT_RETURN_URL, paymentApi } from "./relayPayment";

beforeEach(() => invoke.mockReset());

const TEMPLATE = {
  id: 3,
  name: "满100减10",
  kind: "fixed",
  currency: "cny",
  min_amount: 100,
  value: 10,
  max_discount: 0,
  valid_days: 30,
  stackable: true,
  enabled: true,
  max_issues: 0,
  per_user_limit: 0,
  issued_count: 5,
};

const COUPON = {
  id: 41,
  template_id: 3,
  user_id: 9,
  snapshot: TEMPLATE,
  source: "qq_checkin",
  status: "available",
  order_id: null,
  order_status: "",
  discount_amount: 0,
  bonus_amount: 0,
  expires_at: "2026-12-31T16:00:00Z",
  used_at: null,
  created_at: "2026-12-01T00:00:00Z",
};

const CREATED = {
  order_id: 7,
  out_trade_no: "LK7",
  amount: 14,
  pay_amount: 90.9,
  fee_rate: 1,
  bonus_amount: 0,
  status: "PENDING",
  payment_type: "alipay",
  expires_at: "2026-12-03T12:30:00Z",
};

describe("couponsApi", () => {
  it("lists my coupons by status and reads them in the app's terms", async () => {
    invoke.mockResolvedValueOnce({
      items: [
        COUPON,
        { ...COUPON, id: 42, snapshot: { ...TEMPLATE, kind: "lucky" } },
      ],
      total: 2,
      page: 1,
      page_size: 20,
      pages: 1,
    });
    const page = await couponsApi.mine({
      page: 1,
      pageSize: 20,
      status: "available",
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.coupons",
      args: { query: { page: "1", page_size: "20", status: "available" } },
    });
    expect(page.items[0]).toMatchObject({
      id: 41,
      name: "满100减10",
      status: "available",
      orderId: null,
      orderStatus: null,
      source: "qq_checkin",
      template: { kind: "fixed", currency: "CNY", minAmount: 100, value: 10 },
    });
    // 网关以后加的新种类：不认识也不报错
    expect(page.items[1].template.kind).toBeNull();
  });

  it("never asks for more than 100 coupons a page", async () => {
    invoke.mockResolvedValueOnce({ items: [], total: 0, page: 1, pages: 0 });
    await couponsApi.mine({ page: 0, pageSize: 500, status: "used" });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.coupons",
      args: { query: { page: "1", page_size: "100", status: "used" } },
    });
  });

  it("rejects a coupon list it cannot read", async () => {
    invoke.mockResolvedValueOnce({ items: [{ ...COUPON, id: "x" }] });
    await expect(
      couponsApi.mine({ page: 1, pageSize: 20, status: "available" }),
    ).rejects.toMatchObject({ kind: "unexpectedResponse" });
  });

  it("quotes a coupon for an amount and method", async () => {
    invoke.mockResolvedValueOnce({
      coupon_id: 41,
      name: "满100减10",
      currency: "CNY",
      original_amount: 100,
      pay_base: 90,
      pay_amount: 90.9,
      credited: 14,
      bonus_amount: 0.7,
      discount_amount: 10,
      coupon_bonus: 0,
      fee_rate: 1,
    });
    const quote = await couponsApi.quote(41, {
      amount: 100,
      paymentType: "alipay",
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.couponQuote",
      args: {
        path: { id: "41" },
        body: { amount: 100, payment_type: "alipay" },
      },
    });
    expect(quote).toMatchObject({
      payBase: 90,
      payAmount: 90.9,
      discountAmount: 10,
      credited: 14,
      bonusAmount: 0.7,
      couponBonus: 0,
    });
  });
});

const USAGE = {
  order_id: 1001,
  coupon_id: 41,
  user_id: 9,
  user_email: "someone@example.com",
  name: "满100减10",
  status: "used",
  order_status: " completed ",
  original_amount: 100,
  discount_amount: 10,
  bonus_amount: 0,
  currency: "cny",
  created_at: "2026-12-03T10:00:00Z",
  used_at: null,
};

describe("couponsApi status filter and usage log", () => {
  it("asks for every status when the status is null", async () => {
    invoke.mockResolvedValueOnce({ items: [], total: 0, page: 1, pages: 0 });
    await couponsApi.mine({ page: 1, pageSize: 20, status: null });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.coupons",
      args: { query: { page: "1", page_size: "20" } },
    });
  });

  it("leaves out an empty status and search and caps the page size", async () => {
    invoke.mockResolvedValueOnce({ items: [], total: 0, page: 1, pages: 0 });
    await couponsApi.usage({
      page: 1,
      pageSize: 500,
      status: null,
      search: "  ",
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.couponUsage",
      args: { query: { page: "1", page_size: "100" } },
    });
  });

  it("sends the status and search when given", async () => {
    invoke.mockResolvedValueOnce({ items: [], total: 0, page: 2, pages: 2 });
    await couponsApi.usage({
      page: 2,
      pageSize: 20,
      status: "conflict",
      search: "1024",
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.couponUsage",
      args: {
        query: {
          page: "2",
          page_size: "20",
          status: "conflict",
          search: "1024",
        },
      },
    });
  });

  it("reads usage rows in the app's terms", async () => {
    invoke.mockResolvedValueOnce({
      items: [USAGE, { ...USAGE, order_id: 1002, status: "frozen" }],
      total: 2,
      page: 1,
      page_size: 20,
      pages: 1,
    });
    const page = await couponsApi.usage({
      page: 1,
      pageSize: 20,
      status: null,
      search: "",
    });
    expect(page.items[0]).toEqual({
      orderId: 1001,
      couponId: 41,
      name: "满100减10",
      status: "used",
      rawStatus: "used",
      orderStatus: "COMPLETED",
      originalAmount: 100,
      discountAmount: 10,
      bonusAmount: 0,
      currency: "CNY",
      createdAt: "2026-12-03T10:00:00Z",
      usedAt: null,
    });
    // 网关以后加的新状态：不认识就是 null，界面写原文
    expect(page.items[1].status).toBeNull();
    expect(page.items[1].rawStatus).toBe("frozen");
  });

  it("rejects a usage row without an order id", async () => {
    const { order_id: _omit, ...withoutOrder } = USAGE;
    invoke.mockResolvedValueOnce({
      items: [withoutOrder],
      total: 1,
      page: 1,
      pages: 1,
    });
    await expect(
      couponsApi.usage({ page: 1, pageSize: 20, status: null, search: "" }),
    ).rejects.toMatchObject({ kind: "unexpectedResponse" });
  });
});

describe("ordering with a coupon and an idempotency key", () => {
  it("sends coupon_id and the key with a top-up", async () => {
    invoke.mockResolvedValueOnce(CREATED);
    const key = "6f1c1d2e-3a4b-4c5d-8e9f-0a1b2c3d4e5f";
    await paymentApi.createTopUp({
      amount: 100,
      paymentType: "alipay",
      couponId: 41,
      idempotencyKey: key,
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.createOrder",
      args: {
        body: {
          amount: 100,
          payment_type: "alipay",
          order_type: "balance",
          is_mobile: false,
          payment_source: "hosted_redirect",
          return_url: PAYMENT_RETURN_URL,
          coupon_id: 41,
        },
        idempotencyKey: key,
      },
    });
  });

  it("gives every subscription order its own key", async () => {
    invoke.mockResolvedValue(CREATED);
    const input = {
      planId: 11,
      price: 99,
      paymentType: "alipay",
      renewalMode: "extend" as const,
    };
    await paymentApi.createSubscription(input);
    await paymentApi.createSubscription(input);
    const keys = invoke.mock.calls.map(
      ([, payload]) =>
        (payload as { args: { idempotencyKey: string } }).args.idempotencyKey,
    );
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("reads the coupon, review flag and pay link of an order", async () => {
    invoke.mockResolvedValueOnce({
      id: 7,
      out_trade_no: "LK7",
      amount: 14,
      pay_amount: 90.9,
      fee_rate: 1,
      bonus_amount: 0,
      currency: "CNY",
      payment_type: "alipay",
      order_type: "balance",
      status: "PENDING",
      created_at: "2026-12-03T12:00:00Z",
      refund_amount: 0,
      payment_review_required: false,
      coupon: {
        id: 41,
        name: "满100减10",
        discount_amount: 10,
        bonus_amount: 0,
        review_required: true,
      },
      pay_url: "https://pay.example.com/x",
      qr_code: "",
    });
    const order = await paymentApi.order(7);
    expect(order).toMatchObject({
      reviewRequired: true,
      coupon: { name: "满100减10", discountAmount: 10 },
      payUrl: "https://pay.example.com/x",
      qrCode: null,
      refundReason: null,
    });
  });
});
