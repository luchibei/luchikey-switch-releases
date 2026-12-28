import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { UserCoupon } from "@/lib/api/relayCoupons";
import type { PaymentOrder } from "@/lib/api/relayPayment";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const couponsApi = vi.hoisted(() => ({
  mine: vi.fn(),
  quote: vi.fn(),
  usage: vi.fn(),
}));
const paymentApi = vi.hoisted(() => ({ order: vi.fn(), cancel: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
/** 网关公开设置：「去充值」看支付开关（useTopUpState） */
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const payment = vi.hoisted(() => ({
  openTopUp: vi.fn(),
  openTopUpWithCoupon: vi.fn(),
  resumeOrder: vi.fn(),
  openOrders: vi.fn(),
}));
const account = vi.hoisted(() => ({
  reportError: vi.fn(),
  status: { user: { id: 1 } },
}));

vi.mock("@/lib/api/relayCoupons", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayCoupons")>()),
  couponsApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api/relayPayment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPayment")>()),
  paymentApi,
}));
vi.mock("@/components/luchikey/wallet/payment/PaymentCenter", () => ({
  usePaymentCenter: () => payment,
}));
// 订单详情里的那一行：工单没开时给「联系客服」
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => ({ enabled: false, openTickets: vi.fn() }),
}));

import { CouponsSection } from "@/components/luchikey/wallet/coupons/CouponsSection";
import {
  requestCouponsView,
  takeCouponsViewRequest,
} from "@/components/luchikey/wallet/coupons/couponsIntent";

const coupon = (id: number, extra: Partial<UserCoupon> = {}): UserCoupon => ({
  id,
  name: `券 ${id}`,
  template: {
    name: `券 ${id}`,
    kind: "fixed",
    currency: "CNY",
    minAmount: 100,
    value: 10,
    maxDiscount: 0,
    stackable: false,
  },
  source: "qq_checkin",
  status: "available",
  orderId: null,
  orderStatus: null,
  discountAmount: 0,
  bonusAmount: 0,
  expiresAt: "2026-12-31T16:00:00Z",
  usedAt: null,
  createdAt: null,
  ...extra,
});

const pageOf = (items: UserCoupon[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
  pages: items.length > 0 ? 1 : 0,
});

/** 锁在待支付订单里的券（「可用」下面的提示、「锁定中」标签） */
let reservedItems: UserCoupon[] = [];

const ORDER_88: PaymentOrder = {
  id: 88,
  outTradeNo: "LK2026120200088",
  amount: 14,
  payAmount: 90,
  feeRate: 0,
  bonusAmount: 0,
  currency: "CNY",
  paymentType: "alipay",
  orderType: "balance",
  status: "REFUNDED",
  createdAt: "2026-12-02T08:00:00Z",
  expiresAt: null,
  paidAt: null,
  completedAt: null,
  refundAmount: 90,
  refundReason: null,
  reviewRequired: false,
  coupon: {
    id: 3,
    name: "券 3",
    discountAmount: 10,
    bonusAmount: 0,
    reviewRequired: false,
  },
  payUrl: null,
  qrCode: null,
  providerInstanceId: null,
};

const scrollIntoView = vi.fn();

function renderSection() {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <CouponsSection />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  Element.prototype.scrollIntoView = scrollIntoView;
  scrollIntoView.mockReset();
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  });
  reservedItems = [];
  couponsApi.mine.mockReset().mockImplementation(async ({ status }) => {
    switch (status) {
      case "available":
        return pageOf([coupon(1), coupon(2, { name: "加赠券" })]);
      case "used":
        return pageOf([
          coupon(3, {
            status: "used",
            orderId: 88,
            orderStatus: "REFUNDED",
            usedAt: "2026-12-02T08:00:00Z",
            discountAmount: 10,
          }),
        ]);
      case "reserved":
        return pageOf(reservedItems);
      case null:
        return pageOf([
          coupon(1),
          coupon(5, { status: "revoked", name: "作废券" }),
        ]);
      default:
        return pageOf([]);
    }
  });
  couponsApi.usage.mockReset().mockResolvedValue(pageOf([]));
  paymentApi.order.mockReset().mockResolvedValue(ORDER_88);
  payment.openTopUp.mockReset();
  payment.openTopUpWithCoupon.mockReset();
  usageApi.publicSettings.mockReset().mockResolvedValue({});
});

afterEach(() => {
  takeCouponsViewRequest();
});

describe("CouponsSection", () => {
  it("shows the usable coupons with their benefit, threshold and source", async () => {
    renderSection();
    const cards = await screen.findAllByTestId("lk-coupon-card");
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent("减 ¥10");
    expect(cards[0]).toHaveTextContent("满减");
    expect(cards[0]).toHaveTextContent("满 ¥100 可用");
    expect(cards[0]).toHaveTextContent("来源：QQ 签到");
    expect(couponsApi.mine).toHaveBeenCalledWith({
      page: 1,
      pageSize: 20,
      status: "available",
    });
    expect(cards[0]).toHaveTextContent("#1");
    // 每张可用的券上都有「去使用」：打开充值并预选这张券（底部不再有通用的「去充值」）
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "用「券 1」充值" }));
    expect(payment.openTopUpWithCoupon).toHaveBeenCalledWith(coupon(1));
    expect(payment.openTopUp).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "去充值" })).toBeNull();
  });

  it("leaves out 去使用 when the gateway turned balance top-ups off", async () => {
    usageApi.publicSettings.mockResolvedValue({
      paymentEnabled: true,
      paymentBalanceDisabled: true,
    });
    renderSection();
    expect(await screen.findAllByTestId("lk-coupon-card")).toHaveLength(2);
    // 设置是异步读到的：读到之后「去使用」不能在（点进去也充不了）
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /^用「/ }),
      ).not.toBeInTheDocument(),
    );
    expect(usageApi.publicSettings).toHaveBeenCalled();
  });

  it("switches between the status filters", async () => {
    const user = userEvent.setup();
    renderSection();
    await screen.findAllByTestId("lk-coupon-card");
    const tabs = screen.getByRole("group", { name: "优惠券状态" });
    expect(
      within(tabs)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["可用", "锁定中", "已使用", "已过期", "已作废", "全部"]);
    expect(within(tabs).getByRole("button", { name: "可用" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(within(tabs).getByRole("button", { name: "已使用" }));
    const used = await screen.findByTestId("lk-coupon-card");
    expect(used).toHaveTextContent("已使用");
    // 那一单现在的状态也写上（退款不退券）
    expect(used).toHaveTextContent("用于订单 #88 · 已退款");
    expect(used).toHaveTextContent("省了 ¥10");
    expect(
      within(used).getByRole("button", { name: "查看订单 #88" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^用「/ })).toBeNull();

    await user.click(within(tabs).getByRole("button", { name: "已过期" }));
    expect(await screen.findByText("没有过期的优惠券")).toBeInTheDocument();
    expect(couponsApi.mine).toHaveBeenLastCalledWith({
      page: 1,
      pageSize: 20,
      status: "expired",
    });
  });

  it("shows coupons held by unpaid orders and every status", async () => {
    const user = userEvent.setup();
    reservedItems = [
      coupon(7, { status: "reserved", orderId: 77, name: "锁着的券" }),
    ];
    renderSection();
    await screen.findAllByTestId("lk-coupon-card");
    const tabs = screen.getByRole("group", { name: "优惠券状态" });

    await user.click(within(tabs).getByRole("button", { name: "锁定中" }));
    await waitFor(() =>
      expect(couponsApi.mine).toHaveBeenCalledWith({
        page: 1,
        pageSize: 20,
        status: "reserved",
      }),
    );
    const held = await screen.findByTestId("lk-coupon-card");
    expect(held).toHaveTextContent("锁定中");
    expect(held).toHaveTextContent("锁在待支付订单 #77");
    expect(
      within(held).getByRole("button", { name: "查看订单 #77" }),
    ).toBeInTheDocument();

    await user.click(within(tabs).getByRole("button", { name: "全部" }));
    await waitFor(() =>
      expect(couponsApi.mine).toHaveBeenCalledWith({
        page: 1,
        pageSize: 20,
        status: null,
      }),
    );
    const revoked = (await screen.findAllByTestId("lk-coupon-card"))[1];
    expect(revoked).toHaveTextContent("已作废");
    expect(within(revoked).queryByRole("button")).toBeNull();
    // 「全部」里可用的券也能去使用
    expect(
      screen.getByRole("button", { name: "用「券 1」充值" }),
    ).toBeInTheDocument();
  });

  it("points at coupons held by unpaid orders from the available tab", async () => {
    const user = userEvent.setup();
    reservedItems = [coupon(7, { status: "reserved", orderId: 77 })];
    renderSection();
    const notice = await screen.findByText(
      "另有 1 张券锁在待支付订单里：付款后核销，取消订单或超时会退回",
    );
    // 只取一条看总数
    expect(couponsApi.mine).toHaveBeenCalledWith({
      page: 1,
      pageSize: 1,
      status: "reserved",
    });
    await user.click(
      within(notice.closest("[role=status]") as HTMLElement).getByRole(
        "button",
        { name: "查看" },
      ),
    );
    const tabs = screen.getByRole("group", { name: "优惠券状态" });
    expect(
      within(tabs).getByRole("button", { name: "锁定中" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("does not point at held coupons when there are none", async () => {
    renderSection();
    await screen.findAllByTestId("lk-coupon-card");
    await waitFor(() =>
      expect(couponsApi.mine).toHaveBeenCalledWith({
        page: 1,
        pageSize: 1,
        status: "reserved",
      }),
    );
    expect(screen.queryByText(/锁在待支付订单里/)).not.toBeInTheDocument();
  });

  it("opens the order a used coupon went to", async () => {
    const user = userEvent.setup();
    renderSection();
    await screen.findAllByTestId("lk-coupon-card");
    const tabs = screen.getByRole("group", { name: "优惠券状态" });
    await user.click(within(tabs).getByRole("button", { name: "已使用" }));
    const view = await screen.findByRole("button", { name: "查看订单 #88" });
    await user.click(view);
    const detail = await screen.findByRole("dialog", { name: "订单 #88" });
    expect(paymentApi.order).toHaveBeenCalledWith(88);
    expect(await within(detail).findByText("已退款")).toBeInTheDocument();

    // 关掉后焦点回到点开它的「查看订单」（不落到 <body>）
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "订单 #88" }),
      ).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(view).toHaveFocus());
  });

  it("opens the usage log and gives focus back when it closes", async () => {
    const user = userEvent.setup();
    renderSection();
    await screen.findAllByTestId("lk-coupon-card");
    const open = screen.getByRole("button", { name: "用券记录" });
    await user.click(open);
    const dialog = await screen.findByRole("dialog", {
      name: "优惠券使用记录",
    });
    expect(
      await within(dialog).findByText("还没有使用记录"),
    ).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "common.close" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "优惠券使用记录" }),
      ).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(open).toHaveFocus());
  });

  it("says there are no coupons yet and where they come from", async () => {
    couponsApi.mine.mockResolvedValue(pageOf([]));
    renderSection();
    expect(await screen.findByText("还没有可用的优惠券")).toBeInTheDocument();
    expect(
      screen.getByText("签到、邀请和活动送的券会出现在这里"),
    ).toBeInTheDocument();
  });

  it("says why the coupons did not load and retries", async () => {
    const user = userEvent.setup();
    couponsApi.mine.mockRejectedValueOnce({
      kind: "unexpectedResponse",
      message: "bad",
    });
    renderSection();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "优惠券没加载出来",
    );
    await user.click(screen.getByRole("button", { name: "common.retry" }));
    expect(await screen.findAllByTestId("lk-coupon-card")).toHaveLength(2);
  });

  it("scrolls only the wallet's own scroll area when asked before the wallet opened", async () => {
    const rects = placeSectionInPage();
    try {
      requestCouponsView();
      const { sheet, scroller } = renderInPage();
      const heading = screen.getByRole("heading", { name: "我的优惠券" });
      // 节的上沿（420）滚到滚动区上沿（100）下面 16px 处
      expect(scroller.scrollTop).toBe(420 - 100 - 16);
      // 外壳的白纸（overflow-hidden）一点没动：页头还在，底下不会空出一截
      expect(sheet.scrollTop).toBe(0);
      expect(scrollIntoView).not.toHaveBeenCalled();
      expect(heading).toHaveFocus();
      await screen.findAllByTestId("lk-coupon-card");
    } finally {
      rects.mockRestore();
    }
  });

  it("scrolls to itself when asked while the wallet is open", async () => {
    const rects = placeSectionInPage();
    try {
      const { sheet, scroller } = renderInPage();
      await screen.findAllByTestId("lk-coupon-card");
      expect(scroller.scrollTop).toBe(0);
      act(() => requestCouponsView());
      await waitFor(() => expect(scroller.scrollTop).toBe(420 - 100 - 16));
      expect(sheet.scrollTop).toBe(0);
      expect(scrollIntoView).not.toHaveBeenCalled();
      expect(screen.getByRole("heading", { name: "我的优惠券" })).toHaveFocus();
    } finally {
      rects.mockRestore();
    }
  });

  it("still focuses the heading outside a page scroll area", () => {
    requestCouponsView();
    renderSection();
    expect(screen.getByRole("heading", { name: "我的优惠券" })).toHaveFocus();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("retries with refetch() instead of no-op fetchNextPage() when 1-page refetch fails (W-P1-4)", async () => {
    const user = userEvent.setup();
    const client = createTestQueryClient();
    let calls = 0;
    couponsApi.mine.mockImplementation(async ({ status }) => {
      if (status !== "available") return pageOf([]);
      calls += 1;
      if (calls === 1) return pageOf([coupon(1)]);
      if (calls === 2) {
        throw { kind: "unexpectedResponse", message: "refetch boom" };
      }
      return pageOf([coupon(1), coupon(2)]);
    });

    render(
      <QueryClientProvider client={client}>
        <CouponsSection />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("券 1")).toBeInTheDocument();
    // Trigger background refetch failure on single-page list (hasNextPage === false)
    await act(async () => {
      await client.invalidateQueries({
        queryKey: ["luchikey-relay", "coupons"],
      });
    });

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "common.retry" }));
    expect(await screen.findByText("券 2")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("closes open order detail dialog when switching accounts", async () => {
    account.status = { user: { id: 1 } };
    try {
      couponsApi.mine.mockResolvedValue(
        pageOf([coupon(1, { status: "used", orderId: 88 })]),
      );
      paymentApi.order.mockResolvedValue(ORDER_88);
      const user = userEvent.setup();
      const client = createTestQueryClient();
      const { rerender } = render(
        <QueryClientProvider client={client}>
          <CouponsSection />
        </QueryClientProvider>,
      );

      await user.click(await screen.findByRole("button", { name: "已使用" }));
      await user.click(await screen.findByRole("button", { name: /查看订单/ }));
      expect(await screen.findByRole("dialog")).toBeInTheDocument();

      account.status = { user: { id: 2 } };
      rerender(
        <QueryClientProvider client={client}>
          <CouponsSection />
        </QueryClientProvider>,
      );

      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
    } finally {
      account.status = { user: { id: 1 } };
    }
  });
});

/** 照外壳摆：白纸 main（overflow-hidden）里是钱包页的滚动区，「我的优惠券」在滚动区里 */
function renderInPage() {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <main data-testid="lk-sheet" className="lk-sheet overflow-hidden">
        <div data-testid="lk-page-scroll" className="lk-page-scroll">
          <CouponsSection />
        </div>
      </main>
    </QueryClientProvider>,
  );
  return {
    sheet: screen.getByTestId("lk-sheet"),
    scroller: screen.getByTestId("lk-page-scroll"),
  };
}

/** jsdom 不排版：滚动区的上沿放在 y=100，「我的优惠券」这一节放在 y=420 */
function placeSectionInPage() {
  return vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Element) {
      const top = this.matches("[data-testid='lk-wallet-coupons']")
        ? 420
        : this.classList.contains("lk-page-scroll")
          ? 100
          : 0;
      return DOMRect.fromRect({ x: 0, y: top, width: 600, height: 200 });
    });
}
