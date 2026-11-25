import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { num, optionalStr, relayCall, str } from "./relayGateway";
import { checkinApi } from "./relayCheckin";
import { keyEditApi } from "./relayKeyEdit";
import { PAYMENT_RETURN_URL, paymentApi } from "./relayPayment";

beforeEach(() => invoke.mockReset());

describe("relayCall", () => {
  it("passes the endpoint and arguments, and reads the answer with the schema", async () => {
    invoke.mockResolvedValueOnce({ a: "2.5", b: null, c: "" });
    const value = await relayCall(
      "payment.order",
      z.object({ a: num(), b: str("x"), c: optionalStr() }),
      { path: { id: "7" } },
    );
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.order",
      args: { path: { id: "7" } },
    });
    expect(value).toEqual({ a: 2.5, b: "x", c: null });
  });

  it("reports an answer it cannot read as unexpectedResponse", async () => {
    invoke.mockResolvedValueOnce({ a: "abc" });
    await expect(
      relayCall("payment.order", z.object({ a: num() })),
    ).rejects.toMatchObject({ kind: "unexpectedResponse" });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.order",
      args: null,
    });
  });

  it("passes the gateway's errors through", async () => {
    const error = {
      kind: "rateLimited",
      reason: "TOO_MANY_PENDING",
      status: 429,
      message: "too many pending orders",
    };
    invoke.mockRejectedValueOnce(error);
    await expect(
      paymentApi.createTopUp({ amount: 50, paymentType: "alipay" }),
    ).rejects.toEqual(error);
  });
});

describe("typed console calls", () => {
  it("reads the check-in status in the app's terms", async () => {
    invoke.mockResolvedValueOnce({
      current_date: "2026-11-24T00:00:00+08:00",
      wheel: [{ reward: 0.1, weight: 50 }],
      today: null,
      total_days: 3,
      next_milestone_days: 7,
      week_records: null,
      temporary_expires_at: "2026-11-30T16:00:00Z",
    });
    expect(await checkinApi.status()).toEqual({
      currentDate: "2026-11-24",
      wheel: [{ reward: 0.1, weight: 50 }],
      today: null,
      totalDays: 3,
      nextMilestoneDays: 7,
      weekRecords: [],
      temporaryExpiresAt: "2026-11-30T16:00:00Z",
    });
  });

  it("takes today's result from a check-in answer", async () => {
    const record = {
      id: 9,
      signed_date: "2026-11-24",
      daily_reward: 0.3,
      milestone_days: 7,
      milestone_reward: 2,
      total_reward: 2.3,
      expires_at: "2026-11-30T16:00:00Z",
    };
    invoke.mockResolvedValueOnce({
      current_date: "2026-11-24",
      wheel: [],
      today: null,
      total_days: 6,
      next_milestone_days: 7,
      week_records: [record],
      temporary_expires_at: "2026-11-30T16:00:00Z",
      result: { record, total_days: 7 },
    });
    const status = await checkinApi.checkIn();
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "checkin.do",
      args: null,
    });
    expect(status.today).toMatchObject({
      dailyReward: 0.3,
      milestoneReward: 2,
    });
    expect(status.totalDays).toBe(7);
  });

  it("orders a top-up as a desktop client with the gateway's result page", async () => {
    invoke.mockResolvedValueOnce({
      order_id: 1,
      out_trade_no: "LK1",
      amount: 7,
      pay_amount: 50.5,
      fee_rate: 1,
      bonus_amount: 0,
      status: "PENDING",
      payment_type: "alipay",
      qr_code: "https://qr.alipay.com/x",
      expires_at: "2026-11-24T12:30:00Z",
      client_secret: "",
    });
    const order = await paymentApi.createTopUp({
      amount: 50,
      paymentType: "alipay",
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.createOrder",
      args: {
        body: {
          amount: 50,
          payment_type: "alipay",
          order_type: "balance",
          is_mobile: false,
          payment_source: "hosted_redirect",
          return_url: PAYMENT_RETURN_URL,
        },
      },
    });
    expect(order).toMatchObject({
      orderId: 1,
      qrCode: "https://qr.alipay.com/x",
      hasCardSecret: false,
      cryptoAddress: null,
      payUrl: null,
    });
  });

  it("treats already_paid on cancel as paid", async () => {
    invoke.mockResolvedValueOnce({ message: "already_paid" });
    expect(await paymentApi.cancel(3)).toEqual({ alreadyPaid: true });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.cancel",
      args: { path: { id: "3" } },
    });
    invoke.mockResolvedValueOnce({ message: "cancelled" });
    expect(await paymentApi.cancel(3)).toEqual({ alreadyPaid: false });
  });

  it("pages through my orders, filtered by status", async () => {
    invoke.mockResolvedValueOnce({
      items: [
        {
          id: 4,
          out_trade_no: "LK4",
          amount: 7,
          pay_amount: 50.5,
          fee_rate: 1,
          bonus_amount: 0,
          payment_type: "wxpay",
          order_type: "balance",
          status: "COMPLETED",
          created_at: "2026-11-24T10:00:00Z",
          provider_instance_id: 12,
        },
      ],
      total: 21,
      page: 2,
      page_size: 20,
      pages: 2,
    });
    const page = await paymentApi.myOrders({
      page: 2,
      pageSize: 20,
      status: "COMPLETED",
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "payment.myOrders",
      args: { query: { page: "2", page_size: "20", status: "COMPLETED" } },
    });
    expect(page).toMatchObject({ total: 21, page: 2, pageSize: 20, pages: 2 });
    expect(page.items[0]).toMatchObject({
      id: 4,
      providerInstanceId: "12",
      orderType: "balance",
    });
  });

  it("updates a key with only the given fields", async () => {
    invoke.mockResolvedValueOnce({ id: 5 });
    await keyEditApi.update(5, { status: "inactive", expiresAt: null });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "keys.update",
      args: { path: { id: "5" }, body: { status: "inactive", expires_at: "" } },
    });
  });
});
