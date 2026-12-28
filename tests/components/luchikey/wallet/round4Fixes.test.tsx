import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import i18n from "i18next";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { INVOICES_MESSAGES } from "@/i18n/luchikeyInvoices";
import { PARITY_MESSAGES } from "@/i18n/luchikeyParity";
import type { UserCoupon } from "@/lib/api/relayCoupons";
import type { CreatedOrder, PaymentOrder } from "@/lib/api/relayPayment";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayCallMock = vi.hoisted(() => vi.fn());
const relayStatusMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 42, email: "user@example.com", username: "u" },
  }),
);
const paymentApiMock = vi.hoisted(() => ({
  order: vi.fn(),
  verify: vi.fn(),
  binanceClaim: vi.fn(),
}));
const fetchBalanceEventsMock = vi.hoisted(() => vi.fn());
const fetchAutoCreditMock = vi.hoisted(() => vi.fn());
const forgetPaymentMock = vi.hoisted(() => vi.fn());
const openConsoleMock = vi.hoisted(() => vi.fn());
const usageApiMock = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const ticketsApiMock = vi.hoisted(() => ({ summary: vi.fn() }));
const affiliateApiMock = vi.hoisted(() => ({ detail: vi.fn() }));
const couponsApiMock = vi.hoisted(() => ({ mine: vi.fn(), quote: vi.fn() }));
const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
const accountMock = vi.hoisted(() => ({
  signedIn: true,
  status: {
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 42, email: "user@example.com", username: "u" },
  },
  reportError: vi.fn(),
  watchRecharge: vi.fn(),
  stopRechargeWatch: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/relayAccount")>();
  return {
    ...actual,
    relayAccountApi: { ...actual.relayAccountApi, status: relayStatusMock },
  };
});
vi.mock("@/lib/api/relayGateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/relayGateway")>();
  return { ...actual, relayCall: relayCallMock };
});
vi.mock("@/lib/api/relayPayment", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/relayPayment")>();
  return { ...actual, paymentApi: paymentApiMock };
});
vi.mock("@/lib/api/relayBilling", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/relayBilling")>();
  return {
    ...actual,
    fetchBalanceEvents: fetchBalanceEventsMock,
    fetchAutoCredit: fetchAutoCreditMock,
  };
});
vi.mock("@/lib/luchikey/paymentStore", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/luchikey/paymentStore")>();
  return { ...actual, forgetPayment: forgetPaymentMock };
});
vi.mock("@/lib/api/relayUsage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/relayUsage")>();
  return { ...actual, usageApi: usageApiMock };
});
vi.mock("@/lib/api/relayTickets", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/relayTickets")>();
  return { ...actual, ticketsApi: ticketsApiMock };
});
vi.mock("@/lib/api/relayAffiliate", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/relayAffiliate")>();
  return { ...actual, affiliateApi: affiliateApiMock };
});
vi.mock("@/lib/api/relayCoupons", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/relayCoupons")>();
  return { ...actual, couponsApi: couponsApiMock };
});
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => accountMock,
  useOptionalRelayAccount: () => accountMock,
  useRelayAccountActions: () => accountMock,
  useRelayErrorReporter: () => (() => accountMock)().reportError ?? (() => {}),
}));
vi.mock("@/components/luchikey/account/queries", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/components/luchikey/account/queries")
    >();
  return { ...actual, useRelaySignedIn: () => true };
});
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => openConsoleMock,
}));
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => ({ openTickets: vi.fn(), enabled: false }),
}));
vi.mock("@/lib/toast", () => ({ toast: toastMock }));

import {
  claimShopGuestOrder,
  ShopBridgeOrderSchema,
} from "@/lib/api/relayShopBridge";
import {
  estimateCouponBenefit,
  findBestEligibleCoupon,
} from "@/components/luchikey/wallet/payment/useTopUpCoupon";
import { useOrderWatch } from "@/components/luchikey/wallet/payment/useOrderWatch";
import { useVerifyOrder } from "@/components/luchikey/wallet/payment/useVerifyOrder";
import { BillingLedgerDialog } from "@/components/luchikey/wallet/BillingLedgerDialog";
import { ShopOrdersTab } from "@/components/luchikey/wallet/payment/ShopOrdersTab";
import { WalletMoreLinks } from "@/components/luchikey/wallet/WalletMoreLinks";
import { BinanceClaimForm } from "@/components/luchikey/wallet/payment/UidTransferPayment";
import { couponKeys } from "@/components/luchikey/wallet/coupons/couponQueries";
import { invoiceQueryKeys } from "@/components/luchikey/invoices/invoiceQueries";

function makeCoupon(
  overrides: Partial<UserCoupon["template"]> & { id: number },
): UserCoupon {
  const { id, ...tpl } = overrides;
  return {
    id,
    name: `Coupon ${id}`,
    source: "campaign",
    status: "available",
    expiresAt: "2027-12-31T00:00:00Z",
    usedAt: null,
    orderId: null,
    orderStatus: null,
    discountAmount: 0,
    bonusAmount: 0,
    createdAt: "2026-12-01T00:00:00Z",
    template: {
      name: `Coupon ${id}`,
      kind: "fixed",
      currency: "CNY",
      minAmount: 10,
      value: 5,
      maxDiscount: 0,
      stackable: true,
      ...tpl,
    },
  };
}

function makeOrder(overrides: Partial<PaymentOrder> = {}): PaymentOrder {
  return {
    id: 101,
    outTradeNo: "OUT-101",
    amount: 100,
    payAmount: 100,
    paymentType: "usdt_trc20",
    orderType: "balance",
    status: "PENDING",
    currency: "USDT",
    feeRate: 0,
    bonusAmount: 0,
    createdAt: "2026-12-25T00:00:00Z",
    paidAt: null,
    completedAt: null,
    expiresAt: null,
    refundAmount: 0,
    refundReason: null,
    failReason: null,
    providerInstanceId: "usdt-1",
    reviewRequired: false,
    coupon: null,
    payUrl: null,
    qrCode: null,
    cryptoAmount: null,
    cryptoAddress: null,
    cryptoNetwork: null,
    cryptoToken: null,
    ...overrides,
  };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle(
    "zh",
    "translation",
    { luchikey: { ...INVOICES_MESSAGES.zh, ...PARITY_MESSAGES.zh } },
    true,
    true,
  );
});

beforeEach(() => {
  relayCallMock.mockReset();
  paymentApiMock.order.mockReset();
  paymentApiMock.verify.mockReset();
  paymentApiMock.binanceClaim.mockReset();
  fetchBalanceEventsMock.mockReset();
  fetchAutoCreditMock.mockReset();
  forgetPaymentMock.mockReset();
  openConsoleMock.mockReset();
  usageApiMock.publicSettings.mockReset();
  ticketsApiMock.summary.mockReset().mockResolvedValue({
    unreadCount: 0,
    openCount: 0,
    maxOpen: 5,
    categories: [],
    notice: "",
  });
  affiliateApiMock.detail.mockReset().mockResolvedValue({
    code: "ABC",
    invitedCount: 0,
    available: 0,
    frozen: 0,
    lifetime: 0,
    ratePercent: 10,
    invitees: [],
  });
  couponsApiMock.mine.mockReset().mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    pages: 0,
  });
  toastMock.success.mockReset();
  toastMock.error.mockReset();
  accountMock.reportError.mockReset();
});

describe("useTopUpCoupon benefit & non-stackable rules (#822 P1-4)", () => {
  it("ignores maxDiscount cap for bonus coupons", () => {
    const bonus = makeCoupon({
      id: 1,
      kind: "bonus",
      value: 20,
      maxDiscount: 5,
    });
    expect(estimateCouponBenefit(bonus, 100)).toBe(20);
  });

  it("skips non-stackable coupon when forfeited bonus >= coupon benefit and picks higher net gain", () => {
    const smallNonStack = makeCoupon({
      id: 1,
      kind: "fixed",
      value: 10,
      stackable: false,
    });
    const bigNonStack = makeCoupon({
      id: 2,
      kind: "fixed",
      value: 25,
      stackable: false,
    });
    const smallStack = makeCoupon({
      id: 3,
      kind: "fixed",
      value: 8,
      stackable: true,
    });

    expect(
      findBestEligibleCoupon([smallNonStack], 100, "CNY", {
        forfeitedBonus: 10,
      }),
    ).toBeNull();
    // smallStack net = 8, bigNonStack net = 25 - 10 = 15
    expect(
      findBestEligibleCoupon(
        [smallNonStack, smallStack, bigNonStack],
        100,
        "CNY",
        {
          forfeitedBonus: 10,
        },
      )?.id,
    ).toBe(2);
    // forfeitedBonus = 20 => bigNonStack net = 5 < smallStack net = 8
    expect(
      findBestEligibleCoupon([smallStack, bigNonStack], 100, "CNY", {
        forfeitedBonus: 20,
      })?.id,
    ).toBe(3);
  });
});

describe("relayShopBridge payment_fee_amount & claimShopGuestOrder (#822 P1-1, P2-5)", () => {
  it("parses payment_fee_amount and defaults missing values to 0", () => {
    const parsed = ShopBridgeOrderSchema.parse({
      order_no: "DJ-1",
      created_at: "2026-12-25T00:00:00Z",
      status: "completed",
      currency: "CNY",
      total_amount: "102.50",
      payment_fee_amount: "2.50",
      online_paid_amount: "102.50",
      wallet_paid_amount: "0",
      refunded_amount: "0",
      has_refund_record: false,
      products: [],
      invoice_eligible: false,
    });
    expect(parsed.paymentFeeAmount).toBe(2.5);

    const noFee = ShopBridgeOrderSchema.parse({
      order_no: "DJ-2",
      created_at: "2026-12-25T00:00:00Z",
      status: "completed",
      currency: "CNY",
      total_amount: "100",
      online_paid_amount: "100",
      wallet_paid_amount: "0",
      refunded_amount: "0",
      has_refund_record: false,
      products: [],
      invoice_eligible: false,
    });
    expect(noFee.paymentFeeAmount).toBe(0);
  });

  it("trims orderNo, lowercases email, and preserves guestPassword verbatim for shopBridge.claimGuestOrder", async () => {
    relayCallMock.mockImplementation(
      (_endpoint: string, schema: { parse: (v: unknown) => unknown }) =>
        Promise.resolve(schema.parse({ order_no: "DJ-9", claimed: true })),
    );
    const res = await claimShopGuestOrder({
      orderNo: "  DJ-9 ",
      guestEmail: "  Guest@Example.COM ",
      guestPassword: "  secret123  ",
    });
    expect(res).toEqual({ orderNo: "DJ-9", claimed: true });
    expect(relayCallMock).toHaveBeenCalledWith(
      "shopBridge.claimGuestOrder",
      expect.anything(),
      {
        body: {
          order_no: "DJ-9",
          guest_email: "guest@example.com",
          guest_password: "  secret123  ",
        },
      },
    );
  });
});

describe("useOrderWatch.checkNow concurrency guard & checking state (#822 P1-2)", () => {
  it("exposes checking=true during verify and deduplicates overlapping checkNow calls", async () => {
    let resolveVerify!: (value: PaymentOrder) => void;
    paymentApiMock.order.mockResolvedValue(
      makeOrder({ paymentType: "alipay" }),
    );
    paymentApiMock.verify.mockImplementation(
      () =>
        new Promise<PaymentOrder>((resolve) => {
          resolveVerify = resolve;
        }),
    );
    const qc = createTestQueryClient();
    const { result } = renderHook(
      () => useOrderWatch(101, "OUT-101", "alipay"),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={qc}>{children}</QueryClientProvider>
        ),
      },
    );

    await waitFor(() => expect(result.current.order).not.toBeNull());

    let p1!: Promise<void>;
    let p2!: Promise<void>;
    act(() => {
      p1 = result.current.checkNow();
      p2 = result.current.checkNow();
    });

    expect(result.current.checking).toBe(true);
    expect(paymentApiMock.verify).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveVerify(makeOrder({ paymentType: "alipay", status: "COMPLETED" }));
      await Promise.all([p1, p2]);
    });

    expect(result.current.checking).toBe(false);
    expect(result.current.credited).toBe(true);
  });

  it("awaits in-flight background verify on checkNow, sets checking=true, falls back to refetch on failure/pending, and never lets a stale order block a new one", async () => {
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
    });
    try {
      let resolveBgVerify!: (value: PaymentOrder) => void;
      paymentApiMock.order.mockImplementation((id: number) =>
        Promise.resolve(
          makeOrder({
            id,
            outTradeNo: `OUT-${id}`,
            paymentType: "alipay",
            status: "PENDING",
          }),
        ),
      );
      paymentApiMock.verify.mockImplementationOnce(
        () =>
          new Promise<PaymentOrder>((resolve) => {
            resolveBgVerify = resolve;
          }),
      );

      const qc = createTestQueryClient();
      const { result, rerender } = renderHook(
        ({ id, outNo }: { id: number; outNo: string }) =>
          useOrderWatch(id, outNo, "alipay"),
        {
          initialProps: { id: 101, outNo: "OUT-101" },
          wrapper: ({ children }) => (
            <QueryClientProvider client={qc}>{children}</QueryClientProvider>
          ),
        },
      );

      await waitFor(() => expect(result.current.order?.id).toBe(101));
      const orderCallsBefore = paymentApiMock.order.mock.calls.length;

      // Trigger silent background verify at 15s
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(paymentApiMock.verify).toHaveBeenCalledTimes(1);
      expect(result.current.checking).toBe(false);

      // Manual checkNow while bg verify is in-flight must await it and turn checking=true
      let manualPromise!: Promise<void>;
      act(() => {
        manualPromise = result.current.checkNow();
      });
      expect(result.current.checking).toBe(true);
      expect(paymentApiMock.verify).toHaveBeenCalledTimes(1);

      // Resolving still PENDING falls back to query.refetch()
      await act(async () => {
        resolveBgVerify(
          makeOrder({ id: 101, outTradeNo: "OUT-101", status: "PENDING" }),
        );
        await manualPromise;
      });
      expect(result.current.checking).toBe(false);
      expect(paymentApiMock.order.mock.calls.length).toBeGreaterThan(
        orderCallsBefore,
      );

      // Stale order 101 in-flight must NOT block checkNow for order 202
      let resolveStale!: (value: PaymentOrder) => void;
      paymentApiMock.verify
        .mockImplementationOnce(
          () =>
            new Promise<PaymentOrder>((resolve) => {
              resolveStale = resolve;
            }),
        )
        .mockResolvedValueOnce(
          makeOrder({ id: 202, outTradeNo: "OUT-202", status: "COMPLETED" }),
        );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(paymentApiMock.verify).toHaveBeenCalledTimes(2);

      rerender({ id: 202, outNo: "OUT-202" });
      await waitFor(() => expect(result.current.order?.id).toBe(202));

      await act(async () => {
        await result.current.checkNow();
      });
      expect(paymentApiMock.verify).toHaveBeenCalledTimes(3);
      expect(paymentApiMock.verify).toHaveBeenLastCalledWith(
        "OUT-202",
        "sub2api.luchikey.com",
      );
      expect(result.current.credited).toBe(true);

      // Resolving stale order 101 must not affect order 202
      await act(async () => {
        resolveStale(
          makeOrder({ id: 101, outTradeNo: "OUT-101", status: "FAILED" }),
        );
      });
      expect(result.current.order?.id).toBe(202);
      expect(result.current.credited).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("useVerifyOrder expired crypto & coupon invalidation (#822 P2-10)", () => {
  it("keeps resume state for expired crypto orders and invalidates coupons on exit from pending", async () => {
    const qc = createTestQueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    paymentApiMock.verify.mockResolvedValue(
      makeOrder({ paymentType: "usdt_trc20", status: "EXPIRED" }),
    );
    const order = makeOrder({ paymentType: "usdt_trc20", status: "PENDING" });
    const { result } = renderHook(() => useVerifyOrder(order), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      ),
    });

    await act(async () => {
      await result.current.run();
    });

    expect(forgetPaymentMock).not.toHaveBeenCalled();
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: couponKeys.all });
  });
});

describe("BillingLedgerDialog masks redeem codes (#822 P2-9)", () => {
  it("renders maskRedeemCode(ev.code) instead of the full code", async () => {
    fetchBalanceEventsMock.mockResolvedValue({
      items: [
        {
          id: 1,
          code: "SECRET-CODE-9999",
          type: "balance",
          value: 10,
          status: "completed",
          notes: "兑换",
          groupId: null,
          groupName: null,
          createdAt: "2026-12-25T00:00:00Z",
          usedAt: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    fetchAutoCreditMock.mockResolvedValue({
      enabled: false,
      totalUsed: 0,
      repaidTotal: 0,
      debt: 0,
      entries: [],
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <BillingLedgerDialog open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByText("SECRET-C…")).toBeInTheDocument(),
    );
    expect(screen.queryByText("SECRET-CODE-9999")).not.toBeInTheDocument();
  });
});

describe("ShopOrdersTab fee display & ClaimGuestOrderDialog (#822 P1-1, P2-5)", () => {
  it("shows paymentFeeAmount and submits guest order claim clearing password", async () => {
    const user = userEvent.setup();
    const qc = createTestQueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    relayCallMock.mockImplementation(
      (endpoint: string, schema: { parse: (v: unknown) => unknown }) => {
        if (endpoint === "shopBridge.orders") {
          return Promise.resolve(
            schema.parse({
              items: [
                {
                  order_no: "DJ-10",
                  created_at: "2026-12-25T00:00:00Z",
                  status: "completed",
                  currency: "CNY",
                  total_amount: "102.50",
                  payment_fee_amount: "2.50",
                  online_paid_amount: "102.50",
                  wallet_paid_amount: "0",
                  refunded_amount: "0",
                  has_refund_record: false,
                  products: [
                    { product_id: 1, slug: "p", title: "Pro", quantity: 1 },
                  ],
                  invoice_eligible: false,
                },
              ],
              total: 1,
              page: 1,
              page_size: 20,
              pages: 1,
            }),
          );
        }
        if (endpoint === "shopBridge.claimGuestOrder") {
          return Promise.resolve(
            schema.parse({ order_no: "DJ-CLAIM-1", claimed: true }),
          );
        }
        return Promise.reject(new Error(`unexpected ${endpoint}`));
      },
    );

    render(
      <QueryClientProvider client={qc}>
        <ShopOrdersTab onClose={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getByText(/含支付渠道费/)).toBeInTheDocument(),
    );

    await user.click(screen.getByRole("button", { name: "认领游客订单" }));
    const dialog = await screen.findByTestId("lk-claim-guest-order-dialog");
    const form = dialog.querySelector("form");
    expect(form).toHaveAttribute("novalidate");
    const orderNoInput = within(dialog).getByLabelText("商店订单号");
    const emailInput = within(dialog).getByLabelText("下单邮箱");
    const pwdInput = within(dialog).getByLabelText("查单密码");
    expect(pwdInput).toHaveAttribute("type", "password");

    // Empty submit links all 3 inputs to the error alert via aria-invalid / aria-describedby
    await user.click(within(dialog).getByRole("button", { name: "确认认领" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert.id).toBeTruthy();
    for (const input of [orderNoInput, emailInput, pwdInput]) {
      expect(input).toHaveAttribute("aria-invalid", "true");
      expect(input).toHaveAttribute("aria-describedby", alert.id);
    }

    await user.type(orderNoInput, "DJ-CLAIM-1");
    await user.type(emailInput, "Guest@Example.COM");
    await user.type(pwdInput, "pw-1234");
    await user.click(within(dialog).getByRole("button", { name: "确认认领" }));

    await waitFor(() => {
      expect(relayCallMock).toHaveBeenCalledWith(
        "shopBridge.claimGuestOrder",
        expect.anything(),
        {
          body: {
            order_no: "DJ-CLAIM-1",
            guest_email: "guest@example.com",
            guest_password: "pw-1234",
          },
        },
      );
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["luchikey-relay", "shop-bridge", "orders"],
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: invoiceQueryKeys.shopOrdersAll,
    });
    await waitFor(() =>
      expect(
        screen.queryByTestId("lk-claim-guest-order-dialog"),
      ).not.toBeInTheDocument(),
    );
  });
});

describe("WalletMoreLinks catfkEnabled gate (#822 P2-6)", () => {
  it("shows catfk shortcut only when catfkEnabled is true and opens console page", async () => {
    const user = userEvent.setup();
    usageApiMock.publicSettings.mockResolvedValue({
      errorRequestsVisible: false,
      supportTicketsEnabled: false,
      affiliateEnabled: false,
      paymentEnabled: true,
      paymentBalanceDisabled: false,
      catfkEnabled: true,
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <WalletMoreLinks />
      </QueryClientProvider>,
    );

    const btn = await screen.findByRole("button", { name: /卡网充值/ });
    await user.click(btn);
    expect(openConsoleMock).toHaveBeenCalledWith("catfk");
  });

  it("hides catfk shortcut when catfkEnabled is false", async () => {
    usageApiMock.publicSettings.mockResolvedValue({
      errorRequestsVisible: false,
      supportTicketsEnabled: false,
      affiliateEnabled: false,
      paymentEnabled: true,
      paymentBalanceDisabled: false,
      catfkEnabled: false,
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <WalletMoreLinks />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(usageApiMock.publicSettings).toHaveBeenCalled());
    expect(
      screen.queryByRole("button", { name: /卡网充值/ }),
    ).not.toBeInTheDocument();
  });
});

describe("BinanceClaimForm mutex & paid refresh (#822 P1-3)", () => {
  it("blocks duplicate concurrent submits and refreshes paid caches", async () => {
    const user = userEvent.setup();
    const qc = createTestQueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    let resolveClaim!: (value: PaymentOrder) => void;
    paymentApiMock.binanceClaim.mockImplementation(
      () =>
        new Promise<PaymentOrder>((resolve) => {
          resolveClaim = resolve;
        }),
    );

    const order: CreatedOrder = {
      orderId: 505,
      outTradeNo: "OUT-505",
      status: "PENDING",
      paymentType: "binance_pay",
      paymentMode: null,
      orderType: "balance",
      amount: 100,
      payAmount: 100,
      currency: "USDT",
      feeRate: 0,
      bonusAmount: 0,
      payUrl: null,
      qrCode: null,
      cryptoAmount: null,
      cryptoAddress: null,
      cryptoNetwork: null,
      cryptoToken: null,
      hasCardSecret: false,
      expiresAt: null,
    };

    render(
      <QueryClientProvider client={qc}>
        <BinanceClaimForm order={order} defaultOpen />
      </QueryClientProvider>,
    );

    const input = screen.getByRole("textbox");
    await user.type(input, "1234567890");
    await user.keyboard("{Enter}");
    await user.keyboard("{Enter}");
    expect(paymentApiMock.binanceClaim).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveClaim(
        makeOrder({ id: 505, outTradeNo: "OUT-505", status: "COMPLETED" }),
      );
    });

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["luchikey-relay", "dashboard"],
      });
    });
  });
});
