import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import type { CreatedOrder, PaymentOrder } from "@/lib/api/relayPayment";
import { rememberPayment } from "@/lib/luchikey/paymentStore";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const paymentApi = vi.hoisted(() => ({
  myOrders: vi.fn(),
  refundProviders: vi.fn(),
  cancel: vi.fn(),
  requestRefund: vi.fn(),
}));
const invoicesApi = vi.hoisted(() => ({
  orders: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const account = vi.hoisted(() => ({ reportError: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
const copyText = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/relayPayment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPayment")>()),
  paymentApi,
}));
vi.mock("@/lib/api/relayInvoices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayInvoices")>()),
  invoicesApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/lib/clipboard", () => ({ copyText }));
// 网关没开工单：出问题的订单给「联系客服」
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => ({ enabled: false, openTickets: vi.fn() }),
}));

import { OrdersDialog } from "@/components/luchikey/wallet/payment/OrdersDialog";
import { RefundDialog } from "@/components/luchikey/wallet/payment/RefundDialog";

const order = (
  amount: number,
  status: string,
  extra: Partial<PaymentOrder> = {},
): PaymentOrder => ({
  id: amount,
  outTradeNo: `LK2026120300${amount}`,
  amount,
  payAmount: amount * 7,
  feeRate: 0,
  bonusAmount: 0,
  currency: "CNY",
  paymentType: "alipay",
  orderType: "balance",
  status,
  createdAt: "2026-12-03T10:00:00Z",
  expiresAt: null,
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

function row(title: string): HTMLElement {
  const item = screen.getByText(title).closest("li");
  if (!item) throw new Error(`no row for ${title}`);
  return item;
}

function renderDialog(orders: PaymentOrder[], onResume = vi.fn()) {
  invoicesApi.orders.mockReset().mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    pages: 0,
  });
  paymentApi.myOrders.mockResolvedValue({
    items: orders,
    total: orders.length,
    page: 1,
    pageSize: 20,
    pages: 1,
  });
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <OrdersDialog
        open
        onOpenChange={vi.fn()}
        onResume={onResume}
        onTopUp={vi.fn()}
      />
    </QueryClientProvider>,
  );
  return { onResume };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  });
  usageApi.publicSettings.mockReset().mockResolvedValue({
    errorRequestsVisible: false,
    paymentBalanceDisabled: false,
  });
  paymentApi.myOrders.mockReset();
  paymentApi.refundProviders.mockReset().mockResolvedValue([]);
  copyText.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
});

describe("OrdersDialog details", () => {
  it("names each gateway status exactly", async () => {
    renderDialog([
      order(1, "RECHARGING"),
      order(2, "PARTIALLY_REFUNDED", { refundAmount: 0.5 }),
      order(3, "REFUND_PENDING"),
      order(4, "PAID", { reviewRequired: true }),
    ]);
    await screen.findByText("充值 $1.00");
    expect(within(row("充值 $1.00")).getByText("入账中")).toBeInTheDocument();
    expect(within(row("充值 $2.00")).getByText("部分退款")).toBeInTheDocument();
    expect(
      within(row("充值 $2.00")).getByText("已退 $0.50"),
    ).toBeInTheDocument();
    expect(
      within(row("充值 $3.00")).getByText("退款处理中"),
    ).toBeInTheDocument();
    const review = row("充值 $4.00");
    expect(within(review).getByText("待人工核对")).toBeInTheDocument();
    expect(review).toHaveTextContent("请不要再付一次");
    // 没开工单：出了问题的订单能直接联系客服
    expect(
      within(review).getByRole("button", { name: "联系客服" }),
    ).toBeInTheDocument();
  });

  it("shows the fee, bonus and coupon of an order and copies its number", async () => {
    const user = userEvent.setup();
    renderDialog([
      order(5, "COMPLETED", {
        feeRate: 1,
        bonusAmount: 0.25,
        coupon: {
          id: 41,
          name: "满100减10",
          discountAmount: 10,
          bonusAmount: 0,
          reviewRequired: false,
        },
      }),
    ]);
    await screen.findByText("充值 $5.00");
    const item = row("充值 $5.00");
    expect(item).toHaveTextContent("含手续费 1%");
    expect(item).toHaveTextContent("赠送 $0.25");
    expect(item).toHaveTextContent("券「满100减10」 减 ¥10.00");

    await user.click(
      within(item).getByRole("button", {
        name: "复制订单号 LK20261203005",
      }),
    );
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("LK20261203005"));
    expect(toast.success).toHaveBeenCalledWith("订单号已复制");
  });

  it("continues an unpaid order from the gateway's pay link", async () => {
    const user = userEvent.setup();
    const { onResume } = renderDialog([
      order(6, "PENDING", { qrCode: "https://qr.alipay.com/bax6" }),
    ]);
    await screen.findByText("充值 $6.00");
    await user.click(
      within(row("充值 $6.00")).getByRole("button", { name: "继续支付" }),
    );
    expect(onResume).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: 6,
        qrCode: "https://qr.alipay.com/bax6",
      }),
    );
  });

  it("does not offer to pay again or submit a hash while an order is under review", async () => {
    // 两笔过期的 USDT 单，本机都记着付款信息；其中一笔付了款但券冲突、等人工核对
    const stored = (orderId: number): CreatedOrder => ({
      orderId,
      outTradeNo: `LK2026120300${orderId}`,
      amount: orderId,
      payAmount: orderId * 7,
      feeRate: 0,
      bonusAmount: 0,
      status: "PENDING",
      paymentType: "usdt_trc20",
      orderType: "balance",
      currency: "CNY",
      payUrl: null,
      qrCode: null,
      hasCardSecret: false,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      paymentMode: null,
      cryptoAmount: "1.000001",
      cryptoAddress: "TXabc",
      cryptoNetwork: "TRC20",
      cryptoToken: "USDT",
    });
    rememberPayment(stored(8), Date.now(), 1);
    rememberPayment(stored(9), Date.now(), 1);
    renderDialog([
      order(8, "EXPIRED", { paymentType: "usdt_trc20", reviewRequired: true }),
      order(9, "EXPIRED", { paymentType: "usdt_trc20" }),
    ]);
    await screen.findByText("充值 $8.00");
    // 没在核对的那一笔照常能补交哈希（说明本机确实记着）
    expect(
      within(row("充值 $9.00")).getByRole("button", { name: "补交哈希" }),
    ).toBeInTheDocument();
    const review = row("充值 $8.00");
    expect(within(review).getByText("待人工核对")).toBeInTheDocument();
    expect(
      within(review).queryByRole("button", { name: "补交哈希" }),
    ).not.toBeInTheDocument();
    expect(
      within(review).queryByRole("button", { name: "继续支付" }),
    ).not.toBeInTheDocument();
    expect(
      within(review).getByRole("button", { name: "联系客服" }),
    ).toBeInTheDocument();
  });

  it("offers support when the orders did not load", async () => {
    paymentApi.myOrders.mockRejectedValue({
      kind: "unexpectedResponse",
      message: "bad",
    });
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
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "订单没加载出来",
    );
    expect(
      screen.getByRole("button", { name: "联系客服" }),
    ).toBeInTheDocument();
  });

  it("invalidates paymentOrder query after submitting a refund", async () => {
    const user = userEvent.setup();
    const targetOrder = order(42, "COMPLETED");
    paymentApi.requestRefund.mockResolvedValue({ ok: true });
    const client = createTestQueryClient();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");
    render(
      <QueryClientProvider client={client}>
        <RefundDialog order={targetOrder} onClose={vi.fn()} />
      </QueryClientProvider>,
    );

    await user.type(screen.getByRole("textbox"), "不需要了");
    await user.click(screen.getByRole("button", { name: "提交申请" }));

    await waitFor(() =>
      expect(paymentApi.requestRefund).toHaveBeenCalledWith(42, "不需要了"),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.paymentOrder(42),
    });
  });
});
