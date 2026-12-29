import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { CouponUsage } from "@/lib/api/relayCoupons";
import type { PaymentOrder } from "@/lib/api/relayPayment";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const couponsApi = vi.hoisted(() => ({
  mine: vi.fn(),
  quote: vi.fn(),
  usage: vi.fn(),
}));
const paymentApi = vi.hoisted(() => ({
  order: vi.fn(),
  cancel: vi.fn(),
  refundProviders: vi.fn(),
}));
const invoicesApi = vi.hoisted(() => ({ orders: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const account = vi.hoisted(() => ({ reportError: vi.fn() }));
const payment = vi.hoisted(() => ({
  openTopUp: vi.fn(),
  openTopUpWithCoupon: vi.fn(),
  resumeOrder: vi.fn(),
  openOrders: vi.fn(),
}));

vi.mock("@/lib/api/relayCoupons", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayCoupons")>()),
  couponsApi,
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
vi.mock("@/components/luchikey/wallet/payment/PaymentCenter", () => ({
  usePaymentCenter: () => payment,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => ({ enabled: false, openTickets: vi.fn() }),
}));

import { CouponUsageDialog } from "@/components/luchikey/wallet/coupons/CouponUsageDialog";

const usage = (
  orderId: number,
  extra: Partial<CouponUsage> = {},
): CouponUsage => ({
  orderId,
  couponId: 41,
  name: "满100减10",
  status: "used",
  rawStatus: "used",
  orderStatus: "COMPLETED",
  originalAmount: 100,
  discountAmount: 10,
  bonusAmount: 0,
  currency: "CNY",
  createdAt: "2026-12-03T10:00:00Z",
  usedAt: "2026-12-03T10:05:00Z",
  ...extra,
});

const pageOf = (items: CouponUsage[], page = 1, pages = 1, total?: number) => ({
  items,
  total: total ?? items.length,
  page,
  pageSize: 20,
  pages,
});

const ORDER: PaymentOrder = {
  id: 1001,
  outTradeNo: "LK20261203001",
  amount: 14,
  payAmount: 90,
  feeRate: 0,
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
  coupon: null,
  payUrl: null,
  qrCode: null,
  providerInstanceId: null,
};

function renderDialog() {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <CouponUsageDialog open onOpenChange={vi.fn()} />
    </QueryClientProvider>,
  );
  return screen.findByRole("dialog", { name: "优惠券使用记录" });
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
});

beforeEach(() => {
  relayAccountApi.status.mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  });
  usageApi.publicSettings.mockResolvedValue({});
  couponsApi.usage.mockResolvedValue(
    pageOf([
      usage(1001),
      usage(1002, {
        status: "conflict",
        rawStatus: "conflict",
        orderStatus: "FAILED",
        usedAt: null,
      }),
    ]),
  );
  paymentApi.order.mockResolvedValue(ORDER);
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

describe("CouponUsageDialog", () => {
  it("lists each use with the coupon, order, status and saving", async () => {
    const dialog = await renderDialog();
    expect(await within(dialog).findByText("共 2 条")).toBeInTheDocument();
    const rows = within(dialog).getAllByTestId("lk-coupon-usage");
    expect(rows[0]).toHaveTextContent("满100减10");
    expect(rows[0]).toHaveTextContent("#41");
    expect(rows[0]).toHaveTextContent("订单 #1001");
    expect(rows[0]).toHaveTextContent("已到账");
    expect(rows[0]).toHaveTextContent("−¥10.00");
    expect(rows[0]).toHaveTextContent("已使用");
    expect(couponsApi.usage).toHaveBeenCalledWith({
      page: 1,
      pageSize: 20,
      status: null,
      search: "",
    });
  });

  it("says a conflicting use is under review, not failed", async () => {
    const dialog = await renderDialog();
    await within(dialog).findByText("共 2 条");
    const conflict = within(dialog).getAllByTestId("lk-coupon-usage")[1];
    expect(within(conflict).getAllByText("待人工核对").length).toBeGreaterThan(
      0,
    );
    expect(conflict).toHaveTextContent(
      "付款已收到，优惠券冲突正在人工核对，请不要再付一次",
    );
    expect(conflict).not.toHaveTextContent("失败");
  });

  it("filters by status and searches by a whole id", async () => {
    const user = userEvent.setup();
    const dialog = await renderDialog();
    await within(dialog).findByText("共 2 条");
    await user.click(within(dialog).getByRole("combobox", { name: "状态" }));
    await user.click(await screen.findByRole("option", { name: "待人工核对" }));
    await waitFor(() =>
      expect(couponsApi.usage).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "conflict", search: "" }),
      ),
    );

    const search = within(dialog).getByLabelText("按券 ID 或订单 ID 搜索");
    await user.type(search, "#1024");
    await waitFor(() =>
      expect(couponsApi.usage).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "conflict", search: "1024" }),
      ),
    );

    const calls = couponsApi.usage.mock.calls.length;
    await user.clear(search);
    await user.type(search, "abc");
    expect(
      await within(dialog).findByText(
        "只能按完整的券 ID 或订单 ID 搜索（数字）",
      ),
    ).toBeInTheDocument();
    // 停够 300ms 也不发：不合法的搜索词不交给网关（清空那一下除外）
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(couponsApi.usage.mock.calls.slice(calls)).not.toContainEqual([
      expect.objectContaining({ search: "abc" }),
    ]);
  });

  it("tells an empty log from an empty search and clears the filters", async () => {
    const user = userEvent.setup();
    couponsApi.usage.mockResolvedValue(pageOf([]));
    const dialog = await renderDialog();
    expect(
      await within(dialog).findByText("还没有使用记录"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText("用券充值后，占用、退回和核销都会记在这里"),
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole("combobox", { name: "状态" }));
    await user.click(await screen.findByRole("option", { name: "已释放" }));
    expect(
      await within(dialog).findByText("没有符合条件的记录"),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "清除筛选" }));
    expect(
      await within(dialog).findByText("还没有使用记录"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("combobox", { name: "状态" }),
    ).toHaveTextContent("全部状态");
  });

  it("retries after a failed load", async () => {
    const user = userEvent.setup();
    couponsApi.usage
      .mockRejectedValueOnce({ kind: "unexpectedResponse", message: "bad" })
      .mockResolvedValue(pageOf([usage(1001)]));
    const dialog = await renderDialog();
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "使用记录没加载出来",
    );
    expect(
      within(dialog).getByRole("button", { name: "联系客服" }),
    ).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "common.retry" }),
    );
    expect(await within(dialog).findByText("共 1 条")).toBeInTheDocument();
  });

  it("loads more and drops rows it already has", async () => {
    const user = userEvent.setup();
    couponsApi.usage.mockImplementation(async ({ page }: { page: number }) =>
      page === 1
        ? pageOf([usage(1001), usage(1002)], 1, 2, 3)
        : pageOf([usage(1002), usage(1003)], 2, 2, 3),
    );
    const dialog = await renderDialog();
    await within(dialog).findByText("共 3 条");
    await user.click(within(dialog).getByRole("button", { name: "加载更多" }));
    await waitFor(() =>
      expect(within(dialog).getAllByTestId("lk-coupon-usage")).toHaveLength(3),
    );
    expect(couponsApi.usage).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2 }),
    );
  });

  it("opens the order behind a row", async () => {
    const user = userEvent.setup();
    const dialog = await renderDialog();
    await within(dialog).findByText("共 2 条");
    await user.click(
      within(dialog).getByRole("button", { name: "查看订单 #1001" }),
    );
    const detail = await screen.findByRole("dialog", { name: "订单 #1001" });
    expect(paymentApi.order).toHaveBeenCalledWith(1001);
    expect(await within(detail).findByText("已到账")).toBeInTheDocument();
  });

  it("gives focus back to the row's button when the order closes", async () => {
    const user = userEvent.setup();
    const dialog = await renderDialog();
    await within(dialog).findByText("共 2 条");
    const view = within(dialog).getByRole("button", { name: "查看订单 #1001" });
    await user.click(view);
    const detail = await screen.findByRole("dialog", { name: "订单 #1001" });
    await within(detail).findByText("已到账");
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "订单 #1001" }),
      ).not.toBeInTheDocument(),
    );
    // 外层的使用记录还开着，焦点回到那一行的按钮（不落到外框上）
    expect(
      screen.getByRole("dialog", { name: "优惠券使用记录" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(view).toHaveFocus());
  });
});
