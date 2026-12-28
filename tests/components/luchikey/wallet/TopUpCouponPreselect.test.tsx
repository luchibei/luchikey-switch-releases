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
import type { CouponQuote, UserCoupon } from "@/lib/api/relayCoupons";
import type {
  CheckoutInfo,
  CreatedOrder,
  PaymentOrder,
} from "@/lib/api/relayPayment";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const paymentApi = vi.hoisted(() => ({
  checkoutInfo: vi.fn(),
  config: vi.fn(),
  createTopUp: vi.fn(),
  order: vi.fn(),
  verify: vi.fn(),
  cancel: vi.fn(),
  submitTransaction: vi.fn(),
}));
const couponsApi = vi.hoisted(() => ({ mine: vi.fn(), quote: vi.fn() }));
const qrApi = vi.hoisted(() => ({ matrix: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
/** 网关公开设置：充值对话框看在线支付、余额直充开没开（useTopUpState） */
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const account = vi.hoisted(() => ({
  watchRecharge: vi.fn(),
  stopRechargeWatch: vi.fn(),
  reportError: vi.fn(),
}));

vi.mock("@/lib/api/relayPayment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPayment")>()),
  paymentApi,
}));
vi.mock("@/lib/api/relayCoupons", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayCoupons")>()),
  couponsApi,
}));
vi.mock("@/lib/api/relayQr", () => ({ qrApi }));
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
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => vi.fn(),
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { TopUpDialog } from "@/components/luchikey/wallet/payment/TopUpDialog";
import { couponKeys } from "@/components/luchikey/wallet/coupons/couponQueries";

const UUID = /^[0-9a-f-]{36}$/;

const CHECKOUT: CheckoutInfo = {
  methods: {
    alipay: {
      displayName: "",
      available: true,
      currency: "CNY",
      feeRate: 1,
      feeRateMin: null,
      feeRateMax: null,
      singleMin: 0,
      singleMax: 0,
    },
  },
  globalMin: 10,
  globalMax: 5000,
  balanceDisabled: false,
  multiplier: 0.14,
  globalFeeRate: 0,
  bonusTiers: [],
  bonusNotice: null,
  campaign: null,
  helpText: null,
  plans: [],
  subscriptionUsdToCnyRate: 7.2,
};

const coupon = (
  id: number,
  name: string,
  template: Partial<UserCoupon["template"]> = {},
): UserCoupon => ({
  id,
  name,
  template: {
    name,
    kind: "fixed",
    currency: "CNY",
    minAmount: 100,
    value: 10,
    maxDiscount: 0,
    stackable: true,
    ...template,
  },
  source: "admin",
  status: "available",
  orderId: null,
  orderStatus: null,
  discountAmount: 0,
  bonusAmount: 0,
  expiresAt: "2026-12-31T16:00:00Z",
  usedAt: null,
  createdAt: null,
});

const COUPONS = [
  coupon(41, "满100减10"),
  coupon(42, "美元券", { currency: "USD", minAmount: 0 }),
];

const quoteFor = (
  amount: number,
  discount = 10,
  extra: Partial<CouponQuote> = {},
): CouponQuote => ({
  couponId: 41,
  name: "满100减10",
  currency: "CNY",
  originalAmount: amount,
  payBase: amount - discount,
  payAmount: Math.round((amount - discount) * 101) / 100,
  credited: amount * 0.14,
  bonusAmount: 0,
  discountAmount: discount,
  couponBonus: 0,
  feeRate: 1,
  ...extra,
});

const CREATED: CreatedOrder = {
  orderId: 1001,
  outTradeNo: "LK20261203ABC",
  amount: 14,
  payAmount: 90.9,
  feeRate: 1,
  bonusAmount: 0,
  status: "PENDING",
  paymentType: "alipay",
  orderType: "balance",
  currency: "CNY",
  payUrl: null,
  qrCode: "https://qr.alipay.com/bax00000",
  hasCardSecret: false,
  expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
  paymentMode: null,
  cryptoAmount: null,
  cryptoAddress: null,
  cryptoNetwork: null,
  cryptoToken: null,
};

const PENDING: PaymentOrder = {
  id: 1001,
  outTradeNo: "LK20261203ABC",
  amount: 14,
  payAmount: 90.9,
  feeRate: 1,
  bonusAmount: 0,
  currency: "CNY",
  paymentType: "alipay",
  orderType: "balance",
  status: "PENDING",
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

function renderDialog(
  initialCoupon: UserCoupon | null = null,
  info: CheckoutInfo = CHECKOUT,
) {
  paymentApi.checkoutInfo.mockResolvedValue(info);
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <TopUpDialog
        open
        resume={null}
        initialCoupon={initialCoupon}
        onOpenChange={vi.fn()}
        onOpenOrders={vi.fn()}
      />
    </QueryClientProvider>,
  );
  return screen.findByTestId("lk-topup-dialog");
}

async function enterAmount(dialog: HTMLElement, value: string) {
  const user = userEvent.setup();
  // 没带券打开时先等充值信息加载完，金额框才出来
  const input = await within(dialog).findByPlaceholderText("¥10 – ¥5,000");
  await user.clear(input);
  await user.type(input, value);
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
  // 在线支付、余额直充都开着：券能用
  usageApi.publicSettings
    .mockReset()
    .mockResolvedValue({ paymentEnabled: true, paymentBalanceDisabled: false });
  paymentApi.checkoutInfo.mockReset().mockResolvedValue(CHECKOUT);
  paymentApi.config.mockReset().mockResolvedValue({
    bonusMode: "bonus",
    orderTimeoutMinutes: 30,
    maxPendingOrders: 3,
  });
  paymentApi.createTopUp.mockReset().mockResolvedValue(CREATED);
  paymentApi.order.mockReset().mockResolvedValue(PENDING);
  paymentApi.verify.mockReset().mockResolvedValue(PENDING);
  couponsApi.mine.mockReset().mockResolvedValue({
    items: COUPONS,
    total: COUPONS.length,
    page: 1,
    pageSize: 100,
    pages: 1,
  });
  couponsApi.quote
    .mockReset()
    .mockImplementation(async (_id: number, input: { amount: number }) =>
      quoteFor(input.amount),
    );
  qrApi.matrix
    .mockReset()
    .mockResolvedValue({ size: 21, path: "M0 0h7v1h-7z" });
  account.watchRecharge.mockReset();
  account.reportError.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

const amountBox = (dialog: HTMLElement) =>
  within(dialog).getByPlaceholderText("¥10 – ¥5,000");

describe("top-up opened from a coupon card", () => {
  it("picks the coupon, fills its minimum and orders with it", async () => {
    const user = userEvent.setup();
    const dialog = await renderDialog(COUPONS[0]);
    const radio = await within(dialog).findByRole("radio", {
      name: /满100减10/,
    });
    expect(radio).toBeChecked();
    expect(amountBox(dialog)).toHaveValue("100");
    await waitFor(() =>
      expect(couponsApi.quote).toHaveBeenCalledWith(41, {
        amount: 100,
        paymentType: "alipay",
      }),
    );
    await user.click(
      await within(dialog).findByRole("button", { name: "去付 ¥90.90" }),
    );
    expect(paymentApi.createTopUp).toHaveBeenCalledWith({
      amount: 100,
      paymentType: "alipay",
      couponId: 41,
      idempotencyKey: expect.stringMatching(UUID),
      relayBaseUrl: expect.any(String),
    });
  });

  it("waits for the coupon list before letting it pay", async () => {
    const user = userEvent.setup();
    let release!: (value: unknown) => void;
    couponsApi.mine.mockImplementation(
      () => new Promise((resolve) => (release = resolve)),
    );
    const dialog = await renderDialog(COUPONS[0]);
    expect(
      await within(dialog).findByText("正在加载优惠券…"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "去付款" }),
    ).toBeDisabled();
    expect(within(dialog).queryByText(/现在用不了/)).not.toBeInTheDocument();

    release({ items: COUPONS, total: 2, page: 1, pageSize: 100, pages: 1 });
    const pay = await within(dialog).findByRole("button", {
      name: "去付 ¥90.90",
    });
    expect(pay).toBeEnabled();
    await user.click(pay);
    expect(paymentApi.createTopUp).toHaveBeenCalledWith(
      expect.objectContaining({ couponId: 41 }),
    );
  });

  it("does not quietly pay full price when the coupon list fails to load", async () => {
    const user = userEvent.setup();
    couponsApi.mine.mockRejectedValueOnce({
      kind: "invalidRequest",
      status: 400,
      message: "boom",
    });
    const dialog = await renderDialog(COUPONS[0]);
    expect(
      await within(dialog).findByText(
        "优惠券没加载出来，选的券这次还用不上：请重新加载，或改成不用券按原价付",
      ),
    ).toBeInTheDocument();
    const pay = within(dialog).getByRole("button", { name: "去付款" });
    expect(pay).toBeDisabled();

    // 重新加载成功：预选的券又用上了
    await user.click(within(dialog).getByRole("button", { name: "重新加载" }));
    const withCoupon = await within(dialog).findByRole("button", {
      name: "去付 ¥90.90",
    });
    expect(withCoupon).toBeEnabled();
    expect(
      within(dialog).getByRole("radio", { name: /满100减10/ }),
    ).toBeChecked();
  });

  it("lets the user drop the coupon when the list stays unavailable", async () => {
    const user = userEvent.setup();
    couponsApi.mine.mockRejectedValue({
      kind: "invalidRequest",
      status: 400,
      message: "boom",
    });
    const dialog = await renderDialog(COUPONS[0]);
    await user.click(
      await within(dialog).findByRole("button", { name: "不用券" }),
    );
    expect(
      await within(dialog).findByText("优惠券没加载出来，可以先不用券充值"),
    ).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "去付 ¥101.00" }),
    );
    expect(paymentApi.createTopUp).toHaveBeenCalledWith({
      amount: 100,
      paymentType: "alipay",
      idempotencyKey: expect.stringMatching(UUID),
      relayBaseUrl: expect.any(String),
    });
  });

  it("scrolls a failed order's message into view", async () => {
    const user = userEvent.setup();
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      paymentApi.createTopUp.mockRejectedValue({
        kind: "invalidRequest",
        reason: "COUPON_UNAVAILABLE",
        status: 400,
        message: "",
      });
      const dialog = await renderDialog(COUPONS[0]);
      await user.click(
        await within(dialog).findByRole("button", { name: "去付 ¥90.90" }),
      );
      // 错误排在正文最下面（选券、明细、抽奖提示在上面）：要滚到看得见
      const alert = await within(dialog).findByText(/这张券已经不能用了/);
      await waitFor(() =>
        expect(scrolled.some((element) => element.contains(alert))).toBe(true),
      );
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("falls back to no coupon when the picked one is gone", async () => {
    const user = userEvent.setup();
    couponsApi.mine.mockResolvedValue({
      items: [COUPONS[1]],
      total: 1,
      page: 1,
      pageSize: 100,
      pages: 1,
    });
    const dialog = await renderDialog(COUPONS[0]);
    expect(
      await within(dialog).findByText(
        "「满100减10」现在用不了（可能已过期、被别的订单占用或已作废），这次按不用券算",
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("radio", { name: /不用券/ })).toBeChecked();
    await user.click(
      within(dialog).getByRole("button", { name: "去付 ¥101.00" }),
    );
    expect(paymentApi.createTopUp).toHaveBeenCalledWith({
      amount: 100,
      paymentType: "alipay",
      idempotencyKey: expect.stringMatching(UUID),
      relayBaseUrl: expect.any(String),
    });
  });

  it("picks a method in the coupon's currency", async () => {
    const usdCoupon = COUPONS[1];
    const info: CheckoutInfo = {
      ...CHECKOUT,
      methods: {
        ...CHECKOUT.methods,
        usdt_trc20: { ...CHECKOUT.methods.alipay, currency: "USD" },
      },
    };
    const dialog = await renderDialog(usdCoupon, info);
    const usdt = await within(dialog).findByRole("radio", { name: /TRC20/ });
    await waitFor(() => expect(usdt).toHaveAttribute("aria-checked", "true"));
    expect(
      await within(dialog).findByRole("radio", { name: /美元券/ }),
    ).toBeChecked();
  });
});

describe("coupon choices", () => {
  it("lists the coupons that expire first and says when they expire", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T04:00:00Z"));
    couponsApi.mine.mockResolvedValue({
      items: [
        { ...coupon(43, "晚到期"), expiresAt: "2026-12-31T04:00:00Z" },
        { ...coupon(44, "快到期"), expiresAt: "2026-12-05T04:00:00Z" },
      ],
      total: 2,
      page: 1,
      pageSize: 100,
      pages: 1,
    });
    const dialog = await renderDialog();
    await within(dialog).findByRole("radio", { name: /快到期/ });
    // 只看券的单选组（付款方式也是单选）
    const group = within(dialog).getByRole("radiogroup", { name: /^优惠券/ });
    const names = within(group)
      .getAllByRole("radio")
      .map((radio) => radio.closest("label")?.textContent ?? "");
    expect(names[1]).toContain("快到期");
    expect(names[1]).toContain("2 天后到期");
    expect(names[2]).toContain("晚到期");
    expect(names[2]).toContain("2026/12/31 到期");
  });

  it("says a coupon that does not stack drops the top-up bonus", async () => {
    const user = userEvent.setup();
    couponsApi.mine.mockResolvedValue({
      items: [coupon(45, "不叠加券", { stackable: false })],
      total: 1,
      page: 1,
      pageSize: 100,
      pages: 1,
    });
    const dialog = await renderDialog(null, {
      ...CHECKOUT,
      bonusTiers: [{ minAmount: 100, percent: 5 }],
    });
    await enterAmount(dialog, "100");
    await user.click(
      await within(dialog).findByRole("radio", { name: /不叠加券/ }),
    );
    expect(
      within(dialog).getByText("这张券不叠加充值赠送，用券时没有赠送"),
    ).toBeInTheDocument();
    expect(
      await within(dialog).findByRole("button", { name: /去付 ¥/ }),
    ).toBeEnabled();
  });

  it("refetches stale usable cache instead of immediately clearing a freshly clicked initialCoupon (W-P1-5)", async () => {
    const freshCoupon = coupon(99, "刚领的满100减10");
    const client = createTestQueryClient();
    // Pre-populate warm usable cache that does NOT contain freshCoupon (simulating 30s stale cache)
    client.setQueryData(couponKeys.usable, [COUPONS[1]]);
    couponsApi.mine.mockResolvedValue({
      items: [COUPONS[1], freshCoupon],
      total: 2,
      page: 1,
      pageSize: 100,
      pages: 1,
    });
    couponsApi.quote.mockResolvedValue(
      quoteFor(100, 10, { couponId: 99, name: "刚领的满100减10" }),
    );
    paymentApi.checkoutInfo.mockResolvedValue(CHECKOUT);

    render(
      <QueryClientProvider client={client}>
        <TopUpDialog
          open
          resume={null}
          initialCoupon={freshCoupon}
          onOpenChange={vi.fn()}
          onOpenOrders={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const dialog = await screen.findByTestId("lk-topup-dialog");
    const radio = await within(dialog).findByRole("radio", {
      name: /刚领的满100减10/,
    });
    expect(radio).toBeChecked();
    expect(within(dialog).queryByText(/现在用不了/)).not.toBeInTheDocument();
    expect(
      await within(dialog).findByRole("button", { name: "去付 ¥90.90" }),
    ).toBeEnabled();
  });
});
