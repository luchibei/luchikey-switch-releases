import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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

async function openDialog() {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <TopUpDialog
        open
        resume={null}
        onOpenChange={vi.fn()}
        onOpenOrders={vi.fn()}
      />
    </QueryClientProvider>,
  );
  const dialog = await screen.findByTestId("lk-topup-dialog");
  await within(dialog).findByRole("radio", { name: /不用券/ });
  return dialog;
}

async function enterAmount(dialog: HTMLElement, value: string) {
  const user = userEvent.setup();
  const input = within(dialog).getByPlaceholderText("¥10 – ¥5,000");
  await user.clear(input);
  await user.type(input, value);
}

const keyOfCall = (index: number) =>
  (paymentApi.createTopUp.mock.calls[index][0] as { idempotencyKey: string })
    .idempotencyKey;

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

describe("top-up with a coupon", () => {
  it("quotes the chosen coupon and orders with it", async () => {
    const user = userEvent.setup();
    const dialog = await openDialog();
    expect(couponsApi.mine).toHaveBeenCalledWith({
      page: 1,
      pageSize: 100,
      status: "available",
    });
    await enterAmount(dialog, "100");
    // 币种不对的券灰着，写明原因
    const usd = within(dialog).getByRole("radio", { name: /美元券/ });
    expect(usd).toBeDisabled();
    expect(usd.closest("label")).toHaveTextContent("仅限 USD 付款");

    await user.click(within(dialog).getByRole("radio", { name: /满100减10/ }));
    const panel = await within(dialog).findByTestId("lk-coupon-quote");
    expect(couponsApi.quote).toHaveBeenLastCalledWith(41, {
      amount: 100,
      paymentType: "alipay",
    });
    expect(panel).toHaveTextContent("优惠券减免");
    expect(panel).toHaveTextContent("−¥10.00");
    expect(panel).toHaveTextContent("¥90.90");

    await user.click(
      within(dialog).getByRole("button", { name: "去付 ¥90.90" }),
    );
    expect(paymentApi.createTopUp).toHaveBeenCalledWith({
      amount: 100,
      paymentType: "alipay",
      couponId: 41,
      idempotencyKey: expect.stringMatching(UUID),
      relayBaseUrl: expect.any(String),
    });
  });

  it("quotes again when the amount changes and skips a coupon below its minimum", async () => {
    const user = userEvent.setup();
    const dialog = await openDialog();
    await enterAmount(dialog, "100");
    await user.click(within(dialog).getByRole("radio", { name: /满100减10/ }));
    await within(dialog).findByRole("button", { name: "去付 ¥90.90" });

    await enterAmount(dialog, "200");
    expect(
      await within(dialog).findByRole("button", { name: "去付 ¥191.90" }),
    ).toBeInTheDocument();
    expect(couponsApi.quote).toHaveBeenLastCalledWith(41, {
      amount: 200,
      paymentType: "alipay",
    });

    await enterAmount(dialog, "50");
    expect(
      await within(dialog).findByText(
        "「满100减10」这次用不了（满 ¥100 可用），这次不会使用它",
      ),
    ).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "去付 ¥50.50" }),
    );
    expect(paymentApi.createTopUp).toHaveBeenCalledWith({
      amount: 50,
      paymentType: "alipay",
      idempotencyKey: expect.stringMatching(UUID),
      relayBaseUrl: expect.any(String),
    });
  });

  it("re-quotes after COUPON_QUOTE_CHANGED and orders again with a new key", async () => {
    const user = userEvent.setup();
    paymentApi.createTopUp
      .mockRejectedValueOnce({
        kind: "conflict",
        reason: "COUPON_QUOTE_CHANGED",
        status: 409,
        message: "quote changed",
      })
      .mockResolvedValue(CREATED);
    // 网关那边优惠变小了：第一次试算减 10，重新试算后减 5
    couponsApi.quote
      .mockResolvedValueOnce(quoteFor(100))
      .mockResolvedValue(quoteFor(100, 5));
    const dialog = await openDialog();
    await enterAmount(dialog, "100");
    await user.click(within(dialog).getByRole("radio", { name: /满100减10/ }));
    await user.click(
      await within(dialog).findByRole("button", { name: "去付 ¥90.90" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "优惠刚刚变了，已经重新核算，请看一下新的金额再付",
    );

    // 重新试算后按钮上就是新的金额
    await user.click(
      await within(dialog).findByRole("button", { name: "去付 ¥95.95" }),
    );
    await waitFor(() =>
      expect(paymentApi.createTopUp).toHaveBeenCalledTimes(2),
    );
    expect(keyOfCall(0)).toMatch(UUID);
    expect(keyOfCall(1)).toMatch(UUID);
    expect(keyOfCall(1)).not.toBe(keyOfCall(0));
  });

  it("retries the same order with the same key after a network error", async () => {
    const user = userEvent.setup();
    paymentApi.createTopUp
      .mockRejectedValueOnce({ kind: "network", message: "offline" })
      .mockResolvedValue(CREATED);
    const dialog = await openDialog();
    await enterAmount(dialog, "100");
    // 明确选「不用券」按原价下单，验证网络错误重试复用幂等键
    await user.click(within(dialog).getByRole("radio", { name: /不用券/ }));
    const pay = within(dialog).getByRole("button", { name: "去付 ¥101.00" });
    await user.click(pay);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "不会重复下单",
    );
    // 出错的地方能直接联系客服
    expect(
      within(dialog).getAllByRole("button", { name: "联系客服" }).length,
    ).toBeGreaterThanOrEqual(1);

    await user.click(pay);
    await waitFor(() =>
      expect(paymentApi.createTopUp).toHaveBeenCalledTimes(2),
    );
    expect(keyOfCall(1)).toBe(keyOfCall(0));
  });

  it("auto-selects the best eligible coupon and offers 1-click threshold bump when below minimum (P1-7)", async () => {
    const user = userEvent.setup();
    const dialog = await openDialog();
    // 金额低于 ¥100 门槛：显示凑单提示与一键调整按钮
    await enterAmount(dialog, "60");
    const banner = await within(dialog).findByTestId("lk-coupon-unlock-banner");
    expect(banner).toHaveTextContent("¥40");
    await user.click(
      within(banner).getByRole("button", { name: /一键填入 ¥100/ }),
    );
    // 一键调到 ¥100 后自动勾选最优券「满100减10」
    expect(
      await within(dialog).findByTestId("lk-coupon-auto-applied"),
    ).toHaveTextContent("满100减10");
    expect(
      await within(dialog).findByRole("button", { name: "去付 ¥90.90" }),
    ).toBeInTheDocument();
  });

  it("says why a coupon gives nothing and does not let it pay", async () => {
    const user = userEvent.setup();
    couponsApi.quote.mockRejectedValue({
      kind: "invalidRequest",
      reason: "COUPON_NO_BENEFIT",
      status: 400,
      message: "no benefit",
    });
    const dialog = await openDialog();
    await enterAmount(dialog, "100");
    await user.click(within(dialog).getByRole("radio", { name: /满100减10/ }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "这个金额用这张券没有优惠",
    );
    expect(
      within(dialog).getByRole("button", { name: "去付款" }),
    ).toBeDisabled();

    // 换回「不用券」就能按原价付
    await user.click(within(dialog).getByRole("radio", { name: /不用券/ }));
    expect(
      within(dialog).getByRole("button", { name: "去付 ¥101.00" }),
    ).toBeEnabled();
  });
});
