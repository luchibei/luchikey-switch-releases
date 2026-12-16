import { afterEach, describe, expect, it } from "vitest";
import type { CreatedOrder } from "@/lib/api/relayPayment";
import {
  forgetPayment,
  recallPayment,
  rememberPayment,
} from "@/lib/luchikey/paymentStore";

const NOW = Date.parse("2026-11-24T12:00:00Z");
const MINUTE = 60_000;

const order = (overrides: Partial<CreatedOrder>): CreatedOrder => ({
  orderId: 1,
  outTradeNo: "LK1",
  amount: 7,
  payAmount: 50.5,
  feeRate: 1,
  bonusAmount: 0,
  status: "PENDING",
  paymentType: "alipay",
  orderType: "balance",
  currency: "CNY",
  payUrl: null,
  qrCode: "https://qr.alipay.com/x",
  hasCardSecret: false,
  expiresAt: new Date(NOW + 30 * MINUTE).toISOString(),
  paymentMode: null,
  cryptoAmount: null,
  cryptoAddress: null,
  cryptoNetwork: null,
  cryptoToken: null,
  ...overrides,
});

afterEach(() => localStorage.clear());

describe("paymentStore", () => {
  it("remembers payment instructions until the order expires", () => {
    rememberPayment(order({}), NOW);
    expect(recallPayment(1, NOW + 29 * MINUTE)?.qrCode).toBe(
      "https://qr.alipay.com/x",
    );
    expect(recallPayment(1, NOW + 31 * MINUTE)).toBeNull();
    expect(recallPayment(2, NOW)).toBeNull();
  });

  it("keeps USDT orders three hours longer, so a hash can still be sent", () => {
    rememberPayment(order({ orderId: 3, cryptoAddress: "TXabc" }), NOW);
    expect(recallPayment(3, NOW + 3 * 60 * MINUTE)?.cryptoAddress).toBe(
      "TXabc",
    );
    expect(recallPayment(3, NOW + 4 * 60 * MINUTE)).toBeNull();
  });

  it("replaces the same order, forgets finished ones and keeps at most 20", () => {
    rememberPayment(order({ qrCode: "old" }), NOW);
    rememberPayment(order({ qrCode: "new" }), NOW);
    expect(recallPayment(1, NOW)?.qrCode).toBe("new");
    forgetPayment(1);
    expect(recallPayment(1, NOW)).toBeNull();

    for (let id = 1; id <= 25; id += 1)
      rememberPayment(order({ orderId: id }), NOW);
    expect(recallPayment(25, NOW)).not.toBeNull();
    expect(recallPayment(5, NOW)).toBeNull();
  });

  it("survives broken storage", () => {
    localStorage.setItem("luchikey-payment-orders", "{not json");
    expect(recallPayment(1, NOW)).toBeNull();
    rememberPayment(order({}), NOW);
    expect(recallPayment(1, NOW)).not.toBeNull();
  });
});
