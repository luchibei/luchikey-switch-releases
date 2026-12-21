import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { PaymentOrder } from "@/lib/api/relayPayment";
import {
  recordServerTime,
  resetPaymentClockOffset,
} from "@/lib/luchikey/paymentClock";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const paymentApi = vi.hoisted(() => ({
  myOrders: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
}));
const account = vi.hoisted(() => ({
  status: {
    signedIn: true,
    host: "sub2api.luchikey.com",
    effectiveOrigin: "https://sub2api.luchikey.com",
    user: { id: 42, email: "u@example.com", username: "" },
  },
}));

vi.mock("@/lib/api/relayPayment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPayment")>()),
  paymentApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
}));

import { usePendingTopUp } from "@/components/luchikey/wallet/payment/usePendingTopUp";

function makeOrder(overrides: Partial<PaymentOrder> = {}): PaymentOrder {
  return {
    id: 501,
    outTradeNo: "LK20261221SKEW",
    amount: 10,
    payAmount: 72,
    feeRate: 0,
    bonusAmount: 0,
    status: "PENDING",
    paymentType: "alipay",
    orderType: "balance",
    currency: "CNY",
    payUrl: "https://pay.example.test/order/501",
    qrCode: "https://qr.alipay.com/501",
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    createdAt: new Date().toISOString(),
    paidAt: null,
    completedAt: null,
    refundAmount: null,
    refundReason: null,
    coupon: null,
    providerInstanceId: null,
    reviewRequired: false,
    ...overrides,
  };
}

function createWrapper() {
  const client = createTestQueryClient();
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  };
}

beforeEach(() => {
  localStorage.clear();
  resetPaymentClockOffset();
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 42, email: "u@example.com", username: "" },
  });
  paymentApi.myOrders.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  resetPaymentClockOffset();
  localStorage.clear();
});

describe("usePendingTopUp clock skew calibration", () => {
  it("calibrates immediately when myOrders resolves on cold open with a +20m fast local clock", async () => {
    const localNow = Date.parse("2026-12-21T12:20:00Z");
    const serverNow = Date.parse("2026-12-21T12:00:00Z");
    vi.spyOn(Date, "now").mockReturnValue(localNow);

    // Order expires at serverNow + 15m (12:15Z), which is BEFORE skewed localNow (12:20Z)
    const activeOrder = makeOrder({
      id: 601,
      createdAt: new Date(serverNow - 60_000).toISOString(),
      expiresAt: new Date(serverNow + 15 * 60_000).toISOString(),
    });

    paymentApi.myOrders.mockImplementation(async () => {
      // Simulates OrderPageSchema calling recordServerTime(raw.server_time) upon response
      recordServerTime(new Date(serverNow).toISOString(), localNow);
      return {
        items: [activeOrder],
        total: 1,
        page: 1,
        pageSize: 10,
        pages: 1,
      };
    });

    const { result } = renderHook(() => usePendingTopUp(30), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current).not.toBeNull());
    expect(result.current?.latest.order.id).toBe(601);
    expect(result.current?.latest.minutesLeft).toBe(15);
    expect(result.current?.count).toBe(1);
  });

  it("drops server-expired orders immediately on cold open with a -20m slow local clock", async () => {
    const localNow = Date.parse("2026-12-21T11:40:00Z");
    const serverNow = Date.parse("2026-12-21T12:00:00Z");
    vi.spyOn(Date, "now").mockReturnValue(localNow);

    // Order expired at serverNow - 5m (11:55Z), which looks +15m in the future under slow localNow
    const expiredOrder = makeOrder({
      id: 602,
      createdAt: new Date(serverNow - 20 * 60_000).toISOString(),
      expiresAt: new Date(serverNow - 5 * 60_000).toISOString(),
    });

    paymentApi.myOrders.mockImplementation(async () => {
      recordServerTime(new Date(serverNow).toISOString(), localNow);
      return {
        items: [expiredOrder],
        total: 1,
        page: 1,
        pageSize: 10,
        pages: 1,
      };
    });

    const { result } = renderHook(() => usePendingTopUp(30), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(paymentApi.myOrders).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toBeNull();
  });
});
