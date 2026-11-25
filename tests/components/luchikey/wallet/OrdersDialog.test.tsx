import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { PaymentOrder } from "@/lib/api/relayPayment";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const paymentApi = vi.hoisted(() => ({
  myOrders: vi.fn(),
  refundProviders: vi.fn(),
  cancel: vi.fn(),
  requestRefund: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const account = vi.hoisted(() => ({ reportError: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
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
vi.mock("@/lib/toast", () => ({ toast }));

import { OrdersDialog } from "@/components/luchikey/wallet/payment/OrdersDialog";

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

function row(title: string): HTMLElement {
  const item = screen.getByText(title).closest("li");
  if (!item) throw new Error(`no row for ${title}`);
  return item;
}

function renderDialog() {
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
  paymentApi.myOrders.mockReset().mockResolvedValue({
    items: ORDERS,
    total: ORDERS.length,
    page: 1,
    pageSize: 20,
    pages: 1,
  });
  paymentApi.refundProviders.mockReset().mockResolvedValue(["alipay-1"]);
  paymentApi.cancel.mockReset().mockResolvedValue({ alreadyPaid: false });
  paymentApi.requestRefund.mockReset().mockResolvedValue(undefined);
  account.reportError.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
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
    expect(within(row("充值 $3.00")).getByText("已到账")).toBeInTheDocument();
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
