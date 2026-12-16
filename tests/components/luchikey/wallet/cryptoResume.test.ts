import { describe, expect, it } from "vitest";
import type { PaymentOrder } from "@/lib/api/relayPayment";
import type { CryptoCheckout } from "@/lib/api/relayPaymentCrypto";
import {
  cryptoCheckoutFallback,
  cryptoResumeFromCheckout,
} from "@/components/luchikey/wallet/payment/cryptoResume";

const baseOrder: PaymentOrder = {
  id: 42,
  outTradeNo: "LK202612050042",
  amount: 100,
  payAmount: 720,
  feeRate: 0,
  bonusAmount: 0,
  currency: "CNY",
  paymentType: "usdt",
  orderType: "balance",
  status: "PENDING",
  createdAt: "2026-12-05T10:00:00Z",
  expiresAt: "2026-12-05T10:30:00Z",
  paidAt: null,
  completedAt: null,
  refundAmount: null,
  refundReason: null,
  reviewRequired: false,
  coupon: null,
  payUrl: "https://pay.example.com/checkout/42",
  qrCode: null,
  providerInstanceId: "bepusdt-1",
};

const validCheckout: CryptoCheckout = {
  orderId: 42,
  outTradeNo: "LK202612050042",
  status: "PENDING",
  network: "TRC20",
  crypto: "USDT",
  address: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
  cryptoAmount: "100.25",
  fiatAmount: "720.00",
  currency: "CNY",
  expiresAt: "2026-12-05T10:30:00Z",
  confirming: false,
  transactionHash: null,
  networkStatus: null,
};

describe("cryptoResume", () => {
  it("maps PENDING checkout with address and amount into CreatedOrder", () => {
    const res = cryptoResumeFromCheckout(baseOrder, validCheckout);
    expect(res).not.toBeNull();
    expect(res?.cryptoAddress).toBe(validCheckout.address);
    expect(res?.cryptoAmount).toBe("100.25");
    expect(res?.cryptoNetwork).toBe("TRC20");
    expect(res?.cryptoToken).toBe("USDT");
    expect(res?.qrCode).toBeNull();
  });

  it("returns null when status is not PENDING, address is empty, or trade no mismatches", () => {
    expect(
      cryptoResumeFromCheckout(baseOrder, { ...validCheckout, status: "PAID" }),
    ).toBeNull();
    expect(
      cryptoResumeFromCheckout(baseOrder, { ...validCheckout, address: "" }),
    ).toBeNull();
    expect(
      cryptoResumeFromCheckout(baseOrder, {
        ...validCheckout,
        outTradeNo: "OTHER",
      }),
    ).toBeNull();
  });

  it("falls back to payUrl-only redirect order and returns null without safe payUrl", () => {
    const fb = cryptoCheckoutFallback(baseOrder);
    expect(fb).not.toBeNull();
    expect(fb?.payUrl).toBe("https://pay.example.com/checkout/42");
    expect(fb?.paymentMode).toBe("redirect");
    expect(fb?.qrCode).toBeNull();
    expect(fb?.cryptoAddress).toBeNull();

    expect(cryptoCheckoutFallback({ ...baseOrder, payUrl: null })).toBeNull();
  });
});
