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
import { createTestQueryClient } from "../../../utils/testQueryClient";

const couponsApi = vi.hoisted(() => ({ mine: vi.fn(), quote: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
/** 网关公开设置：「去充值」看支付开关（useTopUpState） */
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const payment = vi.hoisted(() => ({
  openTopUp: vi.fn(),
  openOrders: vi.fn(),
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
vi.mock("@/components/luchikey/wallet/payment/PaymentCenter", () => ({
  usePaymentCenter: () => payment,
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
  couponsApi.mine.mockReset().mockImplementation(async ({ status }) =>
    status === "available"
      ? pageOf([coupon(1), coupon(2, { name: "加赠券" })])
      : status === "used"
        ? pageOf([
            coupon(3, {
              status: "used",
              orderId: 88,
              usedAt: "2026-12-02T08:00:00Z",
              discountAmount: 10,
            }),
          ])
        : pageOf([]),
  );
  payment.openTopUp.mockReset();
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
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "去充值" }));
    expect(payment.openTopUp).toHaveBeenCalled();
  });

  it("leaves out 去充值 when the gateway turned balance top-ups off", async () => {
    usageApi.publicSettings.mockResolvedValue({
      paymentEnabled: true,
      paymentBalanceDisabled: true,
    });
    renderSection();
    expect(await screen.findAllByTestId("lk-coupon-card")).toHaveLength(2);
    // 设置是异步读到的：读到之后「去充值」不能在（点进去也充不了）
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "去充值" }),
      ).not.toBeInTheDocument(),
    );
    expect(usageApi.publicSettings).toHaveBeenCalled();
  });

  it("switches between available, used and expired", async () => {
    const user = userEvent.setup();
    renderSection();
    await screen.findAllByTestId("lk-coupon-card");
    const tabs = screen.getByRole("group", { name: "优惠券状态" });

    await user.click(within(tabs).getByRole("button", { name: "已使用" }));
    const used = await screen.findByTestId("lk-coupon-card");
    expect(used).toHaveTextContent("已使用");
    expect(used).toHaveTextContent("用于订单 #88");
    expect(used).toHaveTextContent("省了 ¥10");
    expect(screen.queryByRole("button", { name: "去充值" })).toBeNull();

    await user.click(within(tabs).getByRole("button", { name: "已过期" }));
    expect(await screen.findByText("没有过期的优惠券")).toBeInTheDocument();
    expect(couponsApi.mine).toHaveBeenLastCalledWith({
      page: 1,
      pageSize: 20,
      status: "expired",
    });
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

  it("scrolls to itself when asked before the wallet opened", async () => {
    requestCouponsView();
    renderSection();
    const heading = screen.getByRole("heading", { name: "我的优惠券" });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(heading).toHaveFocus();
    await screen.findAllByTestId("lk-coupon-card");
  });

  it("scrolls to itself when asked while the wallet is open", async () => {
    renderSection();
    await screen.findAllByTestId("lk-coupon-card");
    expect(scrollIntoView).not.toHaveBeenCalled();
    act(() => requestCouponsView());
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("heading", { name: "我的优惠券" })).toHaveFocus();
  });
});
