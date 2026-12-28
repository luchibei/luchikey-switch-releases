import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { PaymentOrder } from "@/lib/api/relayPayment";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const paymentApi = vi.hoisted(() => ({
  myOrders: vi.fn(),
  refundProviders: vi.fn(),
  cancel: vi.fn(),
  requestRefund: vi.fn(),
  verify: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const invoicesApi = vi.hoisted(() => ({ orders: vi.fn() }));
const account = vi.hoisted(() => ({ reportError: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
const support = vi.hoisted(() => ({ enabled: true, openTickets: vi.fn() }));

vi.mock("@/lib/api/relayPayment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPayment")>()),
  paymentApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api/relayInvoices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayInvoices")>()),
  invoicesApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => support,
}));

import { OrdersDialog } from "@/components/luchikey/wallet/payment/OrdersDialog";
import { canVerifyOrder } from "@/components/luchikey/wallet/payment/useVerifyOrder";
import { invoiceQueryKeys } from "@/components/luchikey/invoices/invoiceQueries";
import { couponKeys } from "@/components/luchikey/wallet/coupons/couponQueries";

const order = (
  amount: number,
  status: string,
  extra: Partial<PaymentOrder> = {},
): PaymentOrder => ({
  id: amount,
  outTradeNo: `LK20261205000${amount}`,
  amount,
  payAmount: amount * 7,
  feeRate: 0,
  bonusAmount: 0,
  currency: "CNY",
  paymentType: "alipay",
  orderType: "balance",
  status,
  createdAt: "2026-12-05T10:00:00Z",
  expiresAt: null,
  paidAt: null,
  completedAt: null,
  refundAmount: null,
  refundReason: null,
  reviewRequired: false,
  coupon: null,
  payUrl: null,
  qrCode: null,
  providerInstanceId: "alipay-1",
  ...extra,
});

function rowFor(title: string): HTMLElement {
  const item = screen.getByText(title).closest("li");
  if (!item) throw new Error(`no row for ${title}`);
  return item;
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  support.enabled = true;
  support.openTickets.mockReset();
  account.reportError.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "a@b.com", username: "a", role: "user" },
  });
  usageApi.publicSettings.mockReset().mockResolvedValue({
    errorRequestsVisible: false,
    paymentEnabled: true,
    paymentBalanceDisabled: false,
  });
  paymentApi.refundProviders.mockReset().mockResolvedValue([]);
  paymentApi.verify.mockReset();
  invoicesApi.orders.mockReset().mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    pages: 0,
  });
});

describe("Orders verify status", () => {
  it("shows verify button only on eligible orders and invalidates queries on COMPLETED", async () => {
    const client = createTestQueryClient();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");
    const pending = order(10, "PENDING");
    const completed = order(20, "COMPLETED");
    paymentApi.myOrders.mockResolvedValue({
      items: [pending, completed],
      total: 2,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    paymentApi.verify.mockResolvedValue({ ...pending, status: "COMPLETED" });

    render(
      <QueryClientProvider client={client}>
        <OrdersDialog
          open
          onOpenChange={vi.fn()}
          onResume={vi.fn()}
          onTopUp={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByText("充值 $10.00");
    const pendingRow = rowFor("充值 $10.00");
    const completedRow = rowFor("充值 $20.00");
    expect(
      within(completedRow).queryByRole("button", { name: "核验状态" }),
    ).toBeNull();

    const user = userEvent.setup();
    const btn = within(pendingRow).getByRole("button", { name: "核验状态" });
    await user.click(btn);

    await waitFor(() =>
      expect(paymentApi.verify).toHaveBeenCalledWith(pending.outTradeNo),
    );
    expect(toast.success).toHaveBeenCalledWith("已到账");
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.dashboard,
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["luchikey-relay", "payment-orders"],
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["luchikey-relay", "billing"],
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: invoiceQueryKeys.summary,
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: invoiceQueryKeys.ordersAll,
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.checkin,
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: couponKeys.all,
    });
    expect(btn).toBeDisabled();
  });

  it("shows inline hint with ticket button when PENDING, or contact link when tickets disabled", async () => {
    const pending = order(15, "PENDING");
    paymentApi.myOrders.mockResolvedValue({
      items: [pending],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    paymentApi.verify.mockResolvedValue(pending);

    const client = createTestQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <OrdersDialog
          open
          onOpenChange={vi.fn()}
          onResume={vi.fn()}
          onTopUp={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByText("充值 $15.00");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "核验状态" }));

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("还没查到这笔付款");
    expect(
      within(status).getByRole("button", { name: "问题反馈" }),
    ).toBeInTheDocument();

    support.enabled = false;
    rerender(
      <QueryClientProvider client={client}>
        <OrdersDialog
          open
          onOpenChange={vi.fn()}
          onResume={vi.fn()}
          onTopUp={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(within(status).getByText(/联系客服/)).toBeInTheDocument();
  });

  it("shows not-found message on 404", async () => {
    const pending = order(25, "PENDING");
    paymentApi.myOrders.mockResolvedValue({
      items: [pending],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    paymentApi.verify.mockRejectedValue({
      kind: "notFound",
      reason: "NOT_FOUND",
      status: 404,
      message: "not found",
    });

    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <OrdersDialog
          open
          onOpenChange={vi.fn()}
          onResume={vi.fn()}
          onTopUp={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByText("充值 $25.00");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "核验状态" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "没找到这笔订单",
    );
  });

  it("allows expired >24h orders and cancelled binance/okx orders in canVerifyOrder and branches verify copy by orderType (W-P1-3)", async () => {
    expect(
      canVerifyOrder(
        order(30, "EXPIRED", {
          expiresAt: "2020-01-01T00:00:00Z",
        }),
      ),
    ).toBe(true);
    expect(
      canVerifyOrder(order(31, "CANCELLED", { paymentType: "binance_pay" })),
    ).toBe(true);
    expect(
      canVerifyOrder(order(32, "CANCELLED", { paymentType: "okx_pay" })),
    ).toBe(true);
    expect(
      canVerifyOrder(order(33, "CANCELLED", { paymentType: "alipay" })),
    ).toBe(true);

    const feeOrder = order(40, "PENDING", {
      orderType: "invoice_fee",
      invoiceId: 12,
      invoiceNo: "INV-12",
    });
    paymentApi.myOrders.mockResolvedValue({
      items: [feeOrder],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    paymentApi.verify.mockResolvedValue({ ...feeOrder, status: "COMPLETED" });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <OrdersDialog
          open
          onOpenChange={vi.fn()}
          onResume={vi.fn()}
          onTopUp={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByText("开票服务费 · INV-12");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "核验状态" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("开票服务费已支付"),
    );
  });

  it("propagates relayBaseUrl to paymentApi.myOrders and verify on mirror origins (W-P1-8)", async () => {
    const prevAccount = { ...account };
    Object.assign(account, {
      status: {
        signedIn: true,
        host: "sub2api.luchikey.com",
        effectiveOrigin: "https://sub2api.luchikey.cn",
        user: { id: 1, email: "a@b.com", username: "a", role: "user" },
      },
    });
    try {
      const pending = order(50, "PENDING");
      paymentApi.myOrders.mockResolvedValue({
        items: [pending],
        total: 1,
        page: 1,
        pageSize: 20,
        pages: 1,
      });
      paymentApi.verify.mockResolvedValue(pending);

      render(
        <QueryClientProvider client={createTestQueryClient()}>
          <OrdersDialog
            open
            onOpenChange={vi.fn()}
            onResume={vi.fn()}
            onTopUp={vi.fn()}
          />
        </QueryClientProvider>,
      );

      await screen.findByText("充值 $50.00");
      expect(paymentApi.myOrders).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, pageSize: 20 }),
        "https://sub2api.luchikey.cn",
      );
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "核验状态" }));
      await waitFor(() =>
        expect(paymentApi.verify).toHaveBeenCalledWith(
          pending.outTradeNo,
          "https://sub2api.luchikey.cn",
        ),
      );
    } finally {
      delete (account as { status?: unknown }).status;
      Object.assign(account, prevAccount);
    }
  });
});
