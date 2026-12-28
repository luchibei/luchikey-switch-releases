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
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { couponKeys } from "@/components/luchikey/wallet/coupons/couponQueries";
import { lotteryQueryKeys } from "@/components/luchikey/lottery/lotteryQueries";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type {
  CheckoutInfo,
  CreatedOrder,
  PaymentOrder,
} from "@/lib/api/relayPayment";
import type { GatewaySettings } from "@/lib/api/relayUsage";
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
const qrApi = vi.hoisted(() => ({ matrix: vi.fn() }));
// 没有券：充值对话框里不显示选券（选券见 TopUpCoupons.test.tsx）
const couponsApi = vi.hoisted(() => ({ mine: vi.fn(), quote: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
/** 网关公开设置：充值对话框看在线支付、余额直充开没开（useTopUpState） */
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const account = vi.hoisted(() => ({
  watchRecharge: vi.fn(),
  stopRechargeWatch: vi.fn(),
  reportError: vi.fn(),
}));
const openConsole = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayPayment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPayment")>()),
  paymentApi,
}));
vi.mock("@/lib/api/relayQr", () => ({ qrApi }));
vi.mock("@/lib/api/relayCoupons", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayCoupons")>()),
  couponsApi,
}));
// 登录着：付款这一步才会每 3 秒查一次订单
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
  useOpenRelayConsole: () => openConsole,
}));
vi.mock("@/lib/toast", () => ({ toast }));

// 抽奖的两个组件由抽奖负责人实现：这里换成假的，只看放没放、参数对不对、点了先关对话框
const lottery = vi.hoisted(() => ({ afterCredit: vi.fn(), hint: vi.fn() }));
vi.mock("@/components/luchikey/lottery/LotteryAfterCredit", () => ({
  LotteryAfterCredit: (props: {
    variant: string;
    onBeforeOpen?: () => void;
  }) => {
    lottery.afterCredit(props);
    return (
      <button type="button" onClick={() => props.onBeforeOpen?.()}>
        {`fake-after-credit-${props.variant}`}
      </button>
    );
  },
}));
vi.mock("@/components/luchikey/lottery/LotteryRechargeHint", () => ({
  LotteryRechargeHint: (props: {
    source: string;
    onBeforeOpen?: () => void;
  }) => {
    lottery.hint(props);
    return (
      <button type="button" onClick={() => props.onBeforeOpen?.()}>
        {`fake-recharge-hint-${props.source}`}
      </button>
    );
  },
}));

import { TopUpDialog } from "@/components/luchikey/wallet/payment/TopUpDialog";

const method = (currency = "CNY") => ({
  displayName: "",
  available: true,
  currency,
  feeRate: 1,
  feeRateMin: null,
  feeRateMax: null,
  singleMin: 0,
  singleMax: 0,
});

const CHECKOUT: CheckoutInfo = {
  methods: {
    alipay: method(),
    stripe: { ...method("USD"), feeRate: 3 },
    usdt_trc20: { ...method("CNY"), feeRate: 0 },
  },
  globalMin: 10,
  globalMax: 5000,
  balanceDisabled: false,
  multiplier: 0.14,
  globalFeeRate: 0,
  bonusTiers: [{ minAmount: 100, percent: 5 }],
  bonusNotice: null,
  campaign: null,
  helpText: null,
  plans: [],
  subscriptionUsdToCnyRate: 7.2,
};

const CREATED: CreatedOrder = {
  orderId: 1001,
  outTradeNo: "LK20261124ABC",
  amount: 7,
  payAmount: 50.5,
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

const order = (
  status: string,
  extra: Partial<PaymentOrder> = {},
): PaymentOrder => ({
  id: 1001,
  outTradeNo: "LK20261124ABC",
  amount: 7,
  payAmount: 50.5,
  feeRate: 1,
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
  providerInstanceId: null,
  ...extra,
});

/** 网关的支付开关：默认在线支付、余额直充都开着 */
const PAYMENT_ON: Partial<GatewaySettings> = {
  paymentEnabled: true,
  paymentBalanceDisabled: false,
};

function renderDialog(
  resume: CreatedOrder | null = null,
  client: QueryClient = createTestQueryClient(),
) {
  const onOpenChange = vi.fn();
  const onOpenOrders = vi.fn();
  const { unmount } = render(
    <QueryClientProvider client={client}>
      <TopUpDialog
        open
        resume={resume}
        onOpenChange={onOpenChange}
        onOpenOrders={onOpenOrders}
      />
    </QueryClientProvider>,
  );
  return { onOpenChange, onOpenOrders, unmount };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  });
  usageApi.publicSettings.mockReset().mockResolvedValue(PAYMENT_ON);
  paymentApi.checkoutInfo.mockReset().mockResolvedValue(CHECKOUT);
  paymentApi.config.mockReset().mockResolvedValue({
    bonusMode: "bonus",
    orderTimeoutMinutes: 30,
    maxPendingOrders: 3,
  });
  paymentApi.createTopUp.mockReset().mockResolvedValue(CREATED);
  couponsApi.mine.mockReset().mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 100,
    pages: 0,
  });
  couponsApi.quote.mockReset();
  paymentApi.order.mockReset().mockResolvedValue(order("PENDING"));
  paymentApi.verify.mockReset().mockResolvedValue(order("COMPLETED"));
  paymentApi.cancel.mockReset();
  qrApi.matrix
    .mockReset()
    .mockResolvedValue({ size: 21, path: "M0 0h7v1h-7z" });
  account.watchRecharge.mockReset();
  account.stopRechargeWatch.mockReset();
  account.reportError.mockReset();
  openConsole.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
  lottery.afterCredit.mockReset();
  lottery.hint.mockReset();
});

afterEach(() => localStorage.clear());

/** 付了款但券冲突：网关把单置为失败（或超出恢复期的取消 / 过期），打上待核对标记 */
const reviewed = (status: string) =>
  order(status, {
    reviewRequired: true,
    coupon: {
      id: 41,
      name: "满100减10",
      discountAmount: 10,
      bonusAmount: 0,
      reviewRequired: true,
    },
  });

const sleep = (ms: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

describe("PayStep when a paid coupon order needs review", () => {
  it("says the payment arrived and is being checked instead of offering to pay again", async () => {
    const user = userEvent.setup();
    const client = createTestQueryClient();
    client.setQueryData(couponKeys.usable, []);
    paymentApi.order.mockResolvedValue(order("PENDING"));
    paymentApi.verify.mockResolvedValue(reviewed("FAILED"));
    const { onOpenOrders } = renderDialog(CREATED, client);
    const dialog = await screen.findByTestId("lk-topup-dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "我已付款" }),
    );

    expect(
      await within(dialog).findByText("付款已收到，正在人工核对"),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent("请不要再付一次");
    expect(dialog).toHaveTextContent("已付 ¥50.50 · 订单号 LK20261124ABC");
    expect(within(dialog).queryByText("付款没有成功")).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "重新充值" }),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "我已付款" }),
    ).not.toBeInTheDocument();
    // 不会马上到账：钱包不再盯余额，也不提示「到账」；券包要刷新（券被释放或冲突）
    expect(account.stopRechargeWatch).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(client.getQueryState(couponKeys.usable)?.isInvalidated).toBe(true),
    );

    // 停止查单：3 秒后不再问网关
    const calls = paymentApi.order.mock.calls.length;
    await sleep(3_500);
    expect(paymentApi.order).toHaveBeenCalledTimes(calls);

    await user.click(
      within(dialog).getByRole("button", { name: "去「我的订单」看看" }),
    );
    expect(onOpenOrders).toHaveBeenCalledTimes(1);
  });

  it("treats a cancelled order with a review flag the same way", async () => {
    paymentApi.order.mockResolvedValue(reviewed("CANCELLED"));
    renderDialog(CREATED);
    const dialog = await screen.findByTestId("lk-topup-dialog");
    expect(
      await within(dialog).findByText("付款已收到，正在人工核对"),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText("订单已取消")).not.toBeInTheDocument();
  });

  it("still says cancelled when the user cancelled the order here", async () => {
    const user = userEvent.setup();
    const client = createTestQueryClient();
    paymentApi.order.mockResolvedValue(order("PENDING"));
    paymentApi.cancel.mockResolvedValue({ alreadyPaid: false });
    renderDialog(CREATED, client);
    const dialog = await screen.findByTestId("lk-topup-dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "取消订单" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "取消这笔订单？",
    });
    await user.click(within(confirm).getByRole("button", { name: "取消订单" }));
    expect(await within(dialog).findByText("订单已取消")).toBeInTheDocument();

    // 之后再查到的订单带着待核对标记：本地取消成功的仍按「已取消」
    paymentApi.order.mockResolvedValue(reviewed("CANCELLED"));
    await act(() =>
      client.invalidateQueries({
        queryKey: relayQueryKeys.paymentOrder(1001),
      }),
    );
    expect(within(dialog).getByText("订单已取消")).toBeInTheDocument();
    expect(
      within(dialog).queryByText("付款已收到，正在人工核对"),
    ).not.toBeInTheDocument();
  });
});

/** 用了券、不用核对的单 */
const withCoupon = (status: string) =>
  order(status, {
    coupon: {
      id: 41,
      name: "满100减10",
      discountAmount: 10,
      bonusAmount: 0,
      reviewRequired: false,
    },
  });

describe("PayStep refreshes the coupons when a coupon order ends", () => {
  it("refreshes after the user cancels the order here", async () => {
    const user = userEvent.setup();
    const client = createTestQueryClient();
    client.setQueryData(couponKeys.usable, []);
    paymentApi.order.mockResolvedValue(order("PENDING"));
    paymentApi.cancel.mockResolvedValue({ alreadyPaid: false });
    renderDialog(CREATED, client);
    const dialog = await screen.findByTestId("lk-topup-dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "取消订单" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "取消这笔订单？",
    });
    await user.click(within(confirm).getByRole("button", { name: "取消订单" }));
    expect(await within(dialog).findByText("订单已取消")).toBeInTheDocument();
    // 网关取消时把占着的券退回来：券包和选券列表要刷新
    await waitFor(() =>
      expect(client.getQueryState(couponKeys.usable)?.isInvalidated).toBe(true),
    );
  });

  it("refreshes once a coupon order expires or is paid", async () => {
    for (const status of ["EXPIRED", "COMPLETED"]) {
      const client = createTestQueryClient();
      client.setQueryData(couponKeys.usable, []);
      paymentApi.order.mockResolvedValue(withCoupon(status));
      const { unmount } = renderDialog(CREATED, client);
      const dialog = await screen.findByTestId("lk-topup-dialog");
      expect(
        await within(dialog).findByText(
          status === "EXPIRED" ? "订单已过期" : "到账了",
        ),
      ).toBeInTheDocument();
      await waitFor(() =>
        expect(client.getQueryState(couponKeys.usable)?.isInvalidated).toBe(
          true,
        ),
      );
      unmount();
    }
  });

  it("leaves the coupons alone for an order without a coupon", async () => {
    const client = createTestQueryClient();
    client.setQueryData(couponKeys.usable, []);
    paymentApi.order.mockResolvedValue(order("EXPIRED"));
    renderDialog(CREATED, client);
    const dialog = await screen.findByTestId("lk-topup-dialog");
    expect(await within(dialog).findByText("订单已过期")).toBeInTheDocument();
    expect(client.getQueryState(couponKeys.usable)?.isInvalidated).toBe(false);
  });
});

describe("lottery hooks in the top-up dialog", () => {
  it("offers the lottery once a balance top-up is credited and closes first", async () => {
    const user = userEvent.setup();
    const client = createTestQueryClient();
    client.setQueryData(lotteryQueryKeys.pools, []);
    paymentApi.verify.mockResolvedValue(order("COMPLETED"));
    const { onOpenChange } = renderDialog(CREATED, client);
    const dialog = await screen.findByTestId("lk-topup-dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "我已付款" }),
    );
    expect(await within(dialog).findByText("到账了")).toBeInTheDocument();
    // 到账时网关同一个事务里发了抽奖次数：抽奖一起刷新
    await waitFor(() =>
      expect(client.getQueryState(lotteryQueryKeys.pools)?.isInvalidated).toBe(
        true,
      ),
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "fake-after-credit-recharge",
      }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("does not offer the lottery while the payment is still being credited", async () => {
    const client = createTestQueryClient();
    client.setQueryData(lotteryQueryKeys.pools, []);
    paymentApi.order.mockResolvedValue(order("PAID"));
    paymentApi.verify.mockResolvedValue(order("PAID"));
    renderDialog(CREATED, client);
    const dialog = await screen.findByTestId("lk-topup-dialog");
    expect(await within(dialog).findByText("付款成功")).toBeInTheDocument();
    expect(lottery.afterCredit).not.toHaveBeenCalled();
    expect(client.getQueryState(lotteryQueryKeys.pools)?.isInvalidated).toBe(
      false,
    );
  });

  it("does not offer the lottery for a subscription order", async () => {
    const client = createTestQueryClient();
    client.setQueryData(lotteryQueryKeys.pools, []);
    paymentApi.order.mockResolvedValue(
      order("COMPLETED", { orderType: "subscription" }),
    );
    renderDialog({ ...CREATED, orderType: "subscription" }, client);
    const dialog = await screen.findByTestId("lk-topup-dialog");
    expect(await within(dialog).findByText("到账了")).toBeInTheDocument();
    expect(lottery.afterCredit).not.toHaveBeenCalled();
    expect(client.getQueryState(lotteryQueryKeys.pools)?.isInvalidated).toBe(
      false,
    );
  });

  it("puts the recharge lottery hint in the amount form and closes first", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();
    const dialog = await screen.findByTestId("lk-topup-dialog");
    const hint = await within(dialog).findByRole("button", {
      name: "fake-recharge-hint-recharge",
    });
    await user.click(hint);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("leaves the hint out while online payment is off", async () => {
    usageApi.publicSettings.mockResolvedValue({ paymentEnabled: false });
    renderDialog();
    const dialog = await screen.findByTestId("lk-topup-dialog");
    expect(await within(dialog).findByText(/在线支付/)).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(dialog).queryByRole("button", {
          name: "fake-recharge-hint-recharge",
        }),
      ).not.toBeInTheDocument(),
    );
  });
});
