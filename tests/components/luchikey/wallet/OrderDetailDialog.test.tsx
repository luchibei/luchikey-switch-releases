import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { PaymentOrder } from "@/lib/api/relayPayment";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const paymentApi = vi.hoisted(() => ({
  order: vi.fn(),
  cancel: vi.fn(),
  refundProviders: vi.fn(),
  requestRefund: vi.fn(),
}));
const invoicesApi = vi.hoisted(() => ({ orders: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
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
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => ({ enabled: false, openTickets: vi.fn() }),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { OrderDetailDialog } from "@/components/luchikey/wallet/payment/OrderDetailDialog";

const order = (extra: Partial<PaymentOrder> = {}): PaymentOrder => ({
  id: 1001,
  outTradeNo: "LK20261203001",
  amount: 14,
  payAmount: 90.9,
  feeRate: 1,
  bonusAmount: 0,
  currency: "CNY",
  paymentType: "alipay",
  orderType: "balance",
  status: "COMPLETED",
  createdAt: "2026-12-03T10:00:00Z",
  expiresAt: null,
  paidAt: null,
  completedAt: null,
  refundAmount: null,
  refundReason: null,
  reviewRequired: false,
  coupon: {
    id: 41,
    name: "满100减10",
    discountAmount: 10,
    bonusAmount: 0,
    reviewRequired: false,
  },
  payUrl: null,
  qrCode: null,
  providerInstanceId: null,
  ...extra,
});

function renderDetail(orderId = 1001) {
  const onResume = vi.fn();
  const onOpenOrders = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <OrderDetailDialog
        orderId={orderId}
        onOpenChange={onOpenChange}
        onResume={onResume}
        onOpenOrders={onOpenOrders}
      />
    </QueryClientProvider>,
  );
  return { onResume, onOpenOrders, onOpenChange };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  relayAccountApi.status.mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  });
  usageApi.publicSettings.mockResolvedValue({});
  paymentApi.order.mockResolvedValue(order());
  paymentApi.refundProviders.mockResolvedValue([]);
  invoicesApi.orders.mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    pages: 0,
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("OrderDetailDialog", () => {
  it("shows the order by id with its coupon", async () => {
    renderDetail();
    const dialog = await screen.findByRole("dialog", { name: "订单 #1001" });
    expect(await within(dialog).findByText("已到账")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("券「满100减10」 减 ¥10.00");
    expect(paymentApi.order).toHaveBeenCalledWith(1001);
  });

  it("says an order is under review", async () => {
    paymentApi.order.mockResolvedValue(
      order({ status: "FAILED", reviewRequired: true }),
    );
    renderDetail();
    const dialog = await screen.findByRole("dialog", { name: "订单 #1001" });
    expect(await within(dialog).findByText("待人工核对")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("请不要再付一次");
  });

  it("continues or cancels an unpaid order", async () => {
    const user = userEvent.setup();
    paymentApi.order.mockResolvedValue(
      order({ status: "PENDING", qrCode: "https://qr.alipay.com/bax1" }),
    );
    paymentApi.cancel.mockResolvedValue({ alreadyPaid: false });
    const { onResume } = renderDetail();
    const dialog = await screen.findByRole("dialog", { name: "订单 #1001" });
    await user.click(
      await within(dialog).findByRole("button", { name: "继续支付" }),
    );
    expect(onResume).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: 1001,
        qrCode: "https://qr.alipay.com/bax1",
      }),
    );

    // 取消后再取一次订单：显示已取消（券退回）
    paymentApi.order.mockResolvedValue(order({ status: "CANCELLED" }));
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    const confirm = await screen.findByRole("dialog", {
      name: "取消这笔订单？",
    });
    await user.click(within(confirm).getByRole("button", { name: "取消订单" }));
    expect(paymentApi.cancel).toHaveBeenCalledWith(1001);
    expect(await within(dialog).findByText("已取消")).toBeInTheDocument();
  });

  it("says an order of another account was not found", async () => {
    paymentApi.order.mockRejectedValue({ kind: "notFound", message: "nope" });
    renderDetail(9);
    const dialog = await screen.findByRole("dialog", { name: "订单 #9" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "找不到订单 #9，可能不属于当前账号",
    );
    expect(
      within(dialog).queryByRole("button", { name: "common.retry" }),
    ).not.toBeInTheDocument();
  });

  it("retries other errors and opens My orders", async () => {
    const user = userEvent.setup();
    paymentApi.order
      .mockRejectedValueOnce({ kind: "unexpectedResponse", message: "bad" })
      .mockResolvedValue(order());
    const { onOpenOrders } = renderDetail();
    const dialog = await screen.findByRole("dialog", { name: "订单 #1001" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "订单没加载出来",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "common.retry" }),
    );
    expect(await within(dialog).findByText("已到账")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "我的订单" }));
    expect(onOpenOrders).toHaveBeenCalledTimes(1);
  });

  it("closes OrderDetailDialog and passes invoiceId/invoiceNo on invoice_fee viewInvoice (W-P1-3, W-P1-8)", async () => {
    const user = userEvent.setup();
    Object.assign(account, {
      status: {
        signedIn: true,
        host: "sub2api.luchikey.com",
        effectiveOrigin: "https://sub2api.luchikey.cn",
        user: { id: 1, email: "user@example.com", username: "" },
      },
    });
    try {
      paymentApi.order.mockResolvedValue(
        order({
          id: 2002,
          orderType: "invoice_fee",
          invoiceId: 77,
          invoiceNo: "INV-77",
        }),
      );
      const { onOpenChange } = renderDetail(2002);
      const dialog = await screen.findByRole("dialog", { name: "订单 #2002" });
      await user.click(
        await within(dialog).findByRole("button", { name: "查看发票" }),
      );
      expect(paymentApi.order).toHaveBeenCalledWith(
        2002,
        "https://sub2api.luchikey.cn",
      );
      expect(onOpenChange).toHaveBeenCalledWith(false);
    } finally {
      delete (account as { status?: unknown }).status;
    }
  });
});
