import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { PaymentOrder } from "@/lib/api/relayPayment";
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
const support = vi.hoisted(() => ({ enabled: false, openTickets: vi.fn() }));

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
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => support,
}));

import { OrdersDialog } from "@/components/luchikey/wallet/payment/OrdersDialog";
import { RefundDialog } from "@/components/luchikey/wallet/payment/RefundDialog";

/** 金额各不相同，好按「充值 $N.00」找到那一行 */
const order = (
  amount: number,
  status: string,
  extra: Partial<PaymentOrder> = {},
): PaymentOrder => ({
  id: amount,
  outTradeNo: `LK202611240000${amount}`,
  amount,
  payAmount: amount * 7,
  feeRate: 0,
  bonusAmount: 0,
  currency: "CNY",
  paymentType: "alipay",
  orderType: "balance",
  status,
  createdAt: "2026-11-24T10:00:00Z",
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

const ORDERS = [
  order(1, "COMPLETED"),
  // 渠道不允许自助退款
  order(2, "COMPLETED", { providerInstanceId: "stripe-9" }),
  // 付了、还在入账
  order(3, "PAID"),
  order(4, "PENDING"),
  order(5, "REFUNDED"),
];

const NO_ORDERS = { items: [], total: 0, page: 1, pageSize: 20, pages: 0 };

function row(title: string): HTMLElement {
  const item = screen.getByText(title).closest("li");
  if (!item) throw new Error(`no row for ${title}`);
  return item;
}

function renderDialog(
  onOpenChange = vi.fn(),
  client: QueryClient = createTestQueryClient(),
  onTopUp = vi.fn(),
) {
  render(
    <QueryClientProvider client={client}>
      <OrdersDialog
        open
        onOpenChange={onOpenChange}
        onResume={vi.fn()}
        onTopUp={onTopUp}
      />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
  }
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
  paymentApi.myOrders.mockReset().mockResolvedValue({
    items: ORDERS,
    total: ORDERS.length,
    page: 1,
    pageSize: 20,
    pages: 1,
  });
  paymentApi.refundProviders.mockReset().mockResolvedValue(["alipay-1"]);
  invoicesApi.orders.mockReset().mockResolvedValue(NO_ORDERS);
  paymentApi.cancel.mockReset().mockResolvedValue({ alreadyPaid: false });
  paymentApi.requestRefund.mockReset().mockResolvedValue(undefined);
  account.reportError.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  support.enabled = false;
  support.openTickets.mockReset();
});

describe("OrdersDialog", () => {
  it("offers a refund only for completed top-ups on refund-eligible channels", async () => {
    const user = userEvent.setup();
    renderDialog();
    await screen.findByText("充值 $1.00");
    await waitFor(() =>
      expect(
        within(row("充值 $1.00")).getByRole("button", { name: "申请退款" }),
      ).toBeInTheDocument(),
    );
    for (const title of ["充值 $2.00", "充值 $3.00", "充值 $5.00"]) {
      expect(
        within(row(title)).queryByRole("button", { name: "申请退款" }),
      ).not.toBeInTheDocument();
    }
    expect(within(row("充值 $3.00")).getByText("已付款")).toBeInTheDocument();
    expect(within(row("充值 $5.00")).getByText("已退款")).toBeInTheDocument();

    await user.click(
      within(row("充值 $1.00")).getByRole("button", { name: "申请退款" }),
    );
    const refund = await screen.findByRole("dialog", { name: "申请退款" });
    await user.click(within(refund).getByRole("button", { name: "提交申请" }));
    expect(within(refund).getByRole("alert")).toHaveTextContent("请写一下原因");
    await user.type(within(refund).getByLabelText("原因"), "充错了");
    await user.click(within(refund).getByRole("button", { name: "提交申请" }));
    await waitFor(() =>
      expect(paymentApi.requestRefund).toHaveBeenCalledWith(1, "充错了"),
    );
    expect(toast.success).toHaveBeenCalledWith("退款申请已提交");
  });

  it("cancels an unpaid order only after confirming", async () => {
    const user = userEvent.setup();
    renderDialog();
    const pending = await screen.findByText("充值 $4.00");
    expect(within(row("充值 $4.00")).getByText("待支付")).toBeInTheDocument();
    await user.click(
      within(pending.closest("li") as HTMLElement).getByRole("button", {
        name: "取消",
      }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "取消这笔订单？",
    });
    expect(paymentApi.cancel).not.toHaveBeenCalled();

    // 「不取消」：什么都不发
    await user.click(within(confirm).getByRole("button", { name: "不取消" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "取消这笔订单？" }),
      ).not.toBeInTheDocument(),
    );
    expect(paymentApi.cancel).not.toHaveBeenCalled();

    await user.click(
      within(row("充值 $4.00")).getByRole("button", { name: "取消" }),
    );
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "取消这笔订单？" }),
      ).getByRole("button", { name: "取消订单" }),
    );
    await waitFor(() => expect(paymentApi.cancel).toHaveBeenCalledWith(4));
    expect(toast.success).toHaveBeenCalledWith("订单已取消");
  });

  it("refreshes the balance and the redeem history when the order turns out to be paid", async () => {
    paymentApi.cancel.mockResolvedValue({ alreadyPaid: true });
    // 钱包页上已经取过的余额和兑换记录
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.dashboard, { availableBalance: 1 });
    client.setQueryData(relayQueryKeys.redeemHistory, {
      pages: [],
      pageParams: [1],
    });
    const user = userEvent.setup();
    renderDialog(vi.fn(), client);
    await screen.findByText("充值 $4.00");
    await user.click(
      within(row("充值 $4.00")).getByRole("button", { name: "取消" }),
    );
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "取消这笔订单？" }),
      ).getByRole("button", { name: "取消订单" }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "这笔其实已经付了，余额会到账",
      ),
    );
    // 入账时网关兑换了一张兑换码：兑换记录里多一条，和余额一起刷新
    await waitFor(() =>
      expect(
        client.getQueryState(relayQueryKeys.redeemHistory)?.isInvalidated,
      ).toBe(true),
    );
    expect(client.getQueryState(relayQueryKeys.dashboard)?.isInvalidated).toBe(
      true,
    );
  });

  it("opens a prefilled ticket of the kind its button names; only completed orders are invoices", async () => {
    support.enabled = true;
    paymentApi.myOrders.mockResolvedValue({
      items: [
        order(1, "COMPLETED"),
        order(6, "FAILED"),
        order(7, "CANCELLED"),
        // 付了、还在入账：钱还没到余额里
        order(8, "RECHARGING"),
        order(9, "PAID"),
      ],
      total: 5,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    renderDialog(onOpenChange);
    await screen.findByText("充值 $1.00");
    // 自己取消的不用开工单
    expect(
      within(row("充值 $7.00")).queryByRole("button", {
        name: /开票|问题反馈/,
      }),
    ).not.toBeInTheDocument();
    expect(
      within(row("充值 $6.00")).getByRole("button", { name: "问题反馈" }),
    ).toBeInTheDocument();
    // 付了还没到账的是来问问题的，不是开票
    for (const title of ["充值 $8.00", "充值 $9.00"]) {
      expect(
        within(row(title)).getByRole("button", { name: "问题反馈" }),
      ).toBeInTheDocument();
      expect(
        within(row(title)).queryByRole("button", { name: "开票 / 售后" }),
      ).not.toBeInTheDocument();
    }
    await user.click(
      within(row("充值 $1.00")).getByRole("button", { name: "开票 / 售后" }),
    );
    // 先关掉订单，再开工单；订单号、金额、付款方式都预先填好
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(support.openTickets).toHaveBeenCalledTimes(1);
    const draft = support.openTickets.mock.calls[0][0];
    expect(draft.title).toBe("订单 LK2026112400001 开票 / 售后");
    expect(draft.body).toContain("订单号: LK2026112400001");
    expect(draft.body).toContain("付款方式: 支付宝");
    expect(draft.category).toBe("账户与充值");

    // 预填的和按钮上写的是同一种
    await user.click(
      within(row("充值 $8.00")).getByRole("button", { name: "问题反馈" }),
    );
    expect(support.openTickets).toHaveBeenCalledTimes(2);
    const crediting = support.openTickets.mock.calls[1][0];
    expect(crediting.title).toBe("订单 LK2026112400008 问题反馈");
    expect(crediting.body).toContain("订单状态: RECHARGING");
    expect(crediting.body.endsWith("请描述遇到的问题：")).toBe(true);
    expect(crediting.category).toBe("账户与充值");
  });

  it("does not offer tickets when the gateway has them switched off", async () => {
    renderDialog();
    await screen.findByText("充值 $1.00");
    expect(
      screen.queryByRole("button", { name: "开票 / 售后" }),
    ).not.toBeInTheDocument();
  });

  it("does not load anything while signed out", async () => {
    relayAccountApi.status.mockResolvedValue({
      signedIn: false,
      remembered: false,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: null,
    });
    renderDialog();
    await screen.findByRole("dialog", { name: "我的订单" });
    await waitFor(() => expect(relayAccountApi.status).toHaveBeenCalled());
    expect(paymentApi.myOrders).not.toHaveBeenCalled();
    expect(paymentApi.refundProviders).not.toHaveBeenCalled();
  });
});

describe("OrdersDialog top-up", () => {
  it("offers 去充值 in the footer and on an empty list while top-up is available", async () => {
    usageApi.publicSettings.mockResolvedValue({
      errorRequestsVisible: false,
      paymentEnabled: true,
      paymentBalanceDisabled: false,
    });
    paymentApi.myOrders.mockResolvedValue(NO_ORDERS);
    const user = userEvent.setup();
    const onTopUp = vi.fn();
    const client = createTestQueryClient();
    renderDialog(vi.fn(), client, onTopUp);
    // 设置读到之后两个都还在：空列表里一个、页脚一个
    await waitFor(() =>
      expect(client.getQueryState(relayQueryKeys.publicSettings)?.status).toBe(
        "success",
      ),
    );
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "去充值" })).toHaveLength(2),
    );
    expect(screen.getByText("还没有订单")).toBeInTheDocument();
    for (const button of screen.getAllByRole("button", { name: "去充值" })) {
      await user.click(button);
    }
    expect(onTopUp).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["online payment", { paymentEnabled: false }],
    ["balance top-ups", { paymentEnabled: true, paymentBalanceDisabled: true }],
  ])(
    "leaves out 去充值 when the gateway turned %s off",
    async (_case, switches) => {
      usageApi.publicSettings.mockResolvedValue({
        errorRequestsVisible: false,
        ...switches,
      });
      paymentApi.myOrders.mockResolvedValue(NO_ORDERS);
      renderDialog();
      // 设置是异步读到的：读到之前按能充值放着，读到之后页脚和空列表里的都不能在
      await waitFor(() => {
        expect(screen.getByText("还没有订单")).toBeInTheDocument();
        expect(
          screen.queryAllByRole("button", { name: "去充值" }),
        ).toHaveLength(0);
      });
      expect(usageApi.publicSettings).toHaveBeenCalled();
      expect(paymentApi.myOrders).toHaveBeenCalled();
    },
  );
});

describe("OrdersDialog more filters, refresh, and refund facts", () => {
  it("supports more status filter, persists it, resets invalid saved filter, and clears empty filtered list", async () => {
    localStorage.setItem("luchikey-orders-filter", "BOGUS");
    paymentApi.myOrders.mockResolvedValue({
      items: ORDERS,
      total: ORDERS.length,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    const client = createTestQueryClient();
    const { unmount } = render(
      <QueryClientProvider client={client}>
        <OrdersDialog
          open
          onOpenChange={vi.fn()}
          onResume={vi.fn()}
          onTopUp={vi.fn()}
        />
      </QueryClientProvider>,
    );
    await screen.findByText("充值 $1.00");
    expect(paymentApi.myOrders).toHaveBeenCalledWith({
      page: 1,
      pageSize: 20,
      status: undefined,
    });

    const user = userEvent.setup();
    paymentApi.myOrders.mockResolvedValueOnce(NO_ORDERS);
    const trigger = screen.getByRole("combobox", { name: "更多状态" });
    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "已退款" }));

    await waitFor(() =>
      expect(paymentApi.myOrders).toHaveBeenCalledWith({
        page: 1,
        pageSize: 20,
        status: "REFUNDED",
      }),
    );
    expect(trigger).toHaveTextContent("已退款");
    expect(await screen.findByText("没有「已退款」的订单")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "看全部" }));
    await waitFor(() =>
      expect(screen.getByText("充值 $1.00")).toBeInTheDocument(),
    );

    localStorage.setItem("luchikey-orders-filter", "REFUNDED");
    unmount();
    renderDialog();
    await waitFor(() =>
      expect(paymentApi.myOrders).toHaveBeenLastCalledWith({
        page: 1,
        pageSize: 20,
        status: "REFUNDED",
      }),
    );
  });

  it("refreshes orders manually and keeps existing rows if refresh fails", async () => {
    paymentApi.myOrders.mockResolvedValueOnce({
      items: [order(10, "COMPLETED")],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    renderDialog();
    await screen.findByText("充值 $10.00");

    paymentApi.myOrders.mockRejectedValueOnce({
      kind: "forbidden",
      message: "denied",
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "刷新" }));

    await waitFor(() =>
      expect(screen.getByText(/订单没加载出来/)).toBeInTheDocument(),
    );
    expect(screen.getByText("充值 $10.00")).toBeInTheDocument();
  });

  it("shows order facts and reason placeholder in RefundDialog", async () => {
    paymentApi.myOrders.mockResolvedValue({
      items: [order(10, "COMPLETED", { payAmount: 100, bonusAmount: 1 })],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    paymentApi.refundProviders.mockResolvedValue(["alipay-1"]);
    renderDialog();
    await screen.findByText("充值 $10.00");

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "申请退款" }));

    const dialog = await screen.findByRole("dialog", { name: "申请退款" });
    expect(within(dialog).getByText("LK20261124000010")).toBeInTheDocument();
    expect(within(dialog).getByText("¥100.00 · 支付宝")).toBeInTheDocument();
    expect(
      within(dialog).getByPlaceholderText("请写一下为什么要退款"),
    ).toBeInTheDocument();
  });

  it("shows search empty state with clear-search button and returns focus on inline clear", async () => {
    paymentApi.myOrders
      .mockResolvedValueOnce({
        items: [order(10, "COMPLETED")],
        total: 1,
        page: 1,
        pageSize: 20,
        pages: 1,
      })
      .mockResolvedValueOnce(NO_ORDERS)
      .mockResolvedValueOnce({
        items: [order(10, "COMPLETED")],
        total: 1,
        page: 1,
        pageSize: 20,
        pages: 1,
      });
    const user = userEvent.setup();
    renderDialog();
    await screen.findByText("充值 $10.00");

    const search = screen.getByRole("searchbox", { name: "按订单号搜索" });
    await user.type(search, "LK-NOT-FOUND");

    expect(
      await screen.findByText("没有匹配「LK-NOT-FOUND」的订单"),
    ).toBeInTheDocument();
    expect(screen.queryByText("还没有订单")).not.toBeInTheDocument();

    // Clicking the inline clear button restores focus to the search input
    const clearButtons = screen.getAllByRole("button", { name: "清除搜索" });
    await user.click(clearButtons[0]);
    expect(search).toHaveFocus();
    expect(await screen.findByText("充值 $10.00")).toBeInTheDocument();
  });

  it("resets draft refund reason when switching orders and drops stale refund response", async () => {
    let resolveRefund!: () => void;
    paymentApi.requestRefund.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveRefund = resolve;
        }),
    );
    const onClose = vi.fn();
    const orderA = order(101, "COMPLETED");
    const orderB = order(102, "COMPLETED");
    const user = userEvent.setup();
    const client = createTestQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <RefundDialog order={orderA} onClose={onClose} />
      </QueryClientProvider>,
    );

    const textarea = screen.getByLabelText("原因");
    await user.type(textarea, "Order A reason");
    await user.click(screen.getByRole("button", { name: "提交申请" }));
    expect(paymentApi.requestRefund).toHaveBeenCalledWith(
      101,
      "Order A reason",
    );

    // Parent switches RefundDialog to order B while order A request is still in flight
    rerender(
      <QueryClientProvider client={client}>
        <RefundDialog order={orderB} onClose={onClose} />
      </QueryClientProvider>,
    );
    expect(screen.getByLabelText("原因")).toHaveValue("");

    resolveRefund();
    await Promise.resolve();
    await Promise.resolve();
    expect(onClose).not.toHaveBeenCalled();
  });
});
