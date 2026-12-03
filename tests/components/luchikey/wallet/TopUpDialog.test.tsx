import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { EDITION_MESSAGES } from "@/i18n/brand";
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
const qrApi = vi.hoisted(() => ({ matrix: vi.fn() }));
// 没有券：充值对话框里不显示选券（选券见 TopUpCoupons.test.tsx）
const couponsApi = vi.hoisted(() => ({ mine: vi.fn(), quote: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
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
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
}));
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => openConsole,
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { TopUpDialog } from "@/components/luchikey/wallet/payment/TopUpDialog";
import { useOrderWatch } from "@/components/luchikey/wallet/payment/useOrderWatch";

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

function renderDialog(
  resume: CreatedOrder | null = null,
  client: QueryClient = createTestQueryClient(),
) {
  const onOpenChange = vi.fn();
  const onOpenOrders = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <TopUpDialog
        open
        resume={resume}
        onOpenChange={onOpenChange}
        onOpenOrders={onOpenOrders}
      />
    </QueryClientProvider>,
  );
  return { onOpenChange, onOpenOrders };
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
});

afterEach(() => localStorage.clear());

describe("TopUpDialog", () => {
  it("quotes the amount and shows the QR in the app until the money arrives", async () => {
    const user = userEvent.setup();
    renderDialog();
    const dialog = await screen.findByTestId("lk-topup-dialog");

    // 第一个能在应用里付的方式默认选上
    const alipay = await within(dialog).findByRole("radio", { name: /支付宝/ });
    expect(alipay).toHaveAttribute("aria-checked", "true");
    await user.click(within(dialog).getByRole("button", { name: "¥50" }));
    // 50 × 0.14 = $7.00；1% 手续费
    expect(within(dialog).getByText("¥50.50")).toBeInTheDocument();
    expect(within(dialog).getByText("$7.00")).toBeInTheDocument();

    await user.click(
      within(dialog).getByRole("button", { name: "去付 ¥50.50" }),
    );
    // 每次下单带一个新的幂等键（UUID）；没选券时不带券
    expect(paymentApi.createTopUp).toHaveBeenCalledWith({
      amount: 50,
      paymentType: "alipay",
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(account.watchRecharge).toHaveBeenCalled();
    expect(
      await within(dialog).findByRole("img", { name: "支付宝付款二维码" }),
    ).toBeInTheDocument();
    expect(qrApi.matrix).toHaveBeenCalledWith("https://qr.alipay.com/bax00000");
    expect(within(dialog).getByRole("status")).toHaveTextContent("等待付款");

    // 「我已付款」：让网关去支付宝查一次，付了就到账
    await user.click(within(dialog).getByRole("button", { name: "我已付款" }));
    expect(paymentApi.verify).toHaveBeenCalledWith("LK20261124ABC");
    expect(await within(dialog).findByText("到账了")).toBeInTheDocument();
    // 只提示一次：钱包那边盯余额的不再弹
    expect(toast.success).toHaveBeenCalledWith("到账 $7.00");
    expect(account.stopRechargeWatch).toHaveBeenCalledTimes(1);
  });

  it("refreshes the redeem history once the money arrives", async () => {
    // 钱包页上已经取过的兑换记录（扫码付款时窗口一直在前台，不会因为切回来重新取）
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.redeemHistory, {
      pages: [],
      pageParams: [1],
    });
    const redeemHistoryStale = () =>
      client.getQueryState(relayQueryKeys.redeemHistory)?.isInvalidated;
    const user = userEvent.setup();
    renderDialog(null, client);
    const dialog = await screen.findByTestId("lk-topup-dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "¥50" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "去付 ¥50.50" }),
    );
    const paid = await within(dialog).findByRole("button", {
      name: "我已付款",
    });
    // 还没付：不动
    expect(redeemHistoryStale()).toBe(false);

    await user.click(paid);
    expect(await within(dialog).findByText("到账了")).toBeInTheDocument();
    // 入账时网关兑换了一张兑换码，兑换记录里多一条「+$7.00」：跟余额一起刷新
    await waitFor(() => expect(redeemHistoryStale()).toBe(true));
  });

  it("leaves the balance toast to the wallet while the payment is being credited", async () => {
    const user = userEvent.setup();
    paymentApi.verify.mockResolvedValue(order("PAID"));
    renderDialog();
    const dialog = await screen.findByTestId("lk-topup-dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "¥50" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "去付 ¥50.50" }),
    );
    const paid = await within(dialog).findByRole("button", {
      name: "我已付款",
    });
    // 之后每 3 秒查到的也是「已付、入账中」
    paymentApi.order.mockResolvedValue(order("PAID"));
    await user.click(paid);
    expect(await within(dialog).findByText("付款成功")).toBeInTheDocument();
    expect(
      within(dialog).getByText("$7.00 正在加到余额里，稍等几秒"),
    ).toBeInTheDocument();
    // 下单时一次、入账中再一次：真加上余额时由钱包提示
    expect(account.watchRecharge).toHaveBeenCalledTimes(2);
    expect(account.stopRechargeWatch).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("moves between methods with the arrow keys, skipping unavailable ones", async () => {
    paymentApi.checkoutInfo.mockResolvedValue({
      ...CHECKOUT,
      methods: {
        alipay: method(),
        wxpay: { ...method(), available: false },
        usdt_trc20: { ...method(), feeRate: 0 },
        usdt_bep20: { ...method(), feeRate: 0 },
      },
    });
    renderDialog();
    const dialog = await screen.findByTestId("lk-topup-dialog");
    const alipay = await within(dialog).findByRole("radio", { name: /支付宝/ });
    const trc20 = within(dialog).getByRole("radio", { name: /TRC20/ });
    const bep20 = within(dialog).getByRole("radio", { name: /BEP20/ });
    // Tab 只停在选中的那一项
    expect(alipay).toHaveAttribute("tabindex", "0");
    expect(trc20).toHaveAttribute("tabindex", "-1");

    alipay.focus();
    fireEvent.keyDown(alipay, { key: "ArrowRight" });
    // 微信不能用：跳过
    expect(trc20).toHaveAttribute("aria-checked", "true");
    expect(trc20).toHaveFocus();
    fireEvent.keyDown(trc20, { key: "End" });
    expect(bep20).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(bep20, { key: "ArrowRight" });
    expect(alipay).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(alipay, { key: "ArrowLeft" });
    expect(bep20).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(bep20, { key: "Home" });
    expect(alipay).toHaveAttribute("aria-checked", "true");
    expect(alipay).toHaveFocus();
  });

  it("counts a running cash-back campaign as one bonus tier", async () => {
    paymentApi.checkoutInfo.mockResolvedValue({
      ...CHECKOUT,
      campaign: { rate: 0.07 },
    });
    const user = userEvent.setup();
    renderDialog();
    const dialog = await screen.findByTestId("lk-topup-dialog");
    const amount = await within(dialog).findByPlaceholderText("或者输入金额");
    await user.clear(amount);
    await user.type(amount, "20");
    // 不管金额多少都送 7%（不是 7.000000000000001%）：20 × 0.14 = $2.80，送 $0.20
    expect(within(dialog).getByText("赠送 7%")).toBeInTheDocument();
    expect(within(dialog).getByText("+$0.20")).toBeInTheDocument();
  });

  it("shows the bonus tier and checks the method's minimum", async () => {
    // 支付宝单笔最少付 ¥10（含手续费）；总的上下限只用来挑快捷金额
    paymentApi.checkoutInfo.mockResolvedValue({
      ...CHECKOUT,
      methods: { ...CHECKOUT.methods, alipay: { ...method(), singleMin: 10 } },
    });
    const user = userEvent.setup();
    renderDialog();
    const dialog = await screen.findByTestId("lk-topup-dialog");
    const amount = await within(dialog).findByPlaceholderText("或者输入金额");

    await user.clear(amount);
    await user.type(amount, "100");
    // 100 × 0.14 = $14.00，满 100 送 5%（$0.70）
    expect(within(dialog).getByText("赠送 5%")).toBeInTheDocument();
    expect(within(dialog).getByText("+$0.70")).toBeInTheDocument();
    expect(within(dialog).getByText("$14.70")).toBeInTheDocument();

    await user.clear(amount);
    await user.type(amount, "5");
    // ¥5 + 1% 手续费 = ¥5.05，不到 ¥10
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "这种付款方式最少付 ¥10.00（含手续费）",
    );
    await user.click(within(dialog).getByRole("button", { name: "去付款" }));
    expect(paymentApi.createTopUp).not.toHaveBeenCalled();
  });

  it("shows unavailable methods but does not pick or pay with them", async () => {
    paymentApi.checkoutInfo.mockResolvedValue({
      ...CHECKOUT,
      methods: {
        alipay: { ...method(), available: false },
        usdt_trc20: { ...method(), feeRate: 0 },
      },
    });
    const user = userEvent.setup();
    renderDialog();
    const dialog = await screen.findByTestId("lk-topup-dialog");
    const alipay = await within(dialog).findByRole("radio", {
      name: /支付宝/,
    });
    expect(alipay).toHaveAttribute("aria-disabled", "true");
    expect(alipay).toHaveAttribute("aria-checked", "false");
    expect(alipay).toHaveTextContent("暂时不能用");
    // 默认选第一个能用的
    expect(
      within(dialog).getByRole("radio", { name: /USDT（TRC20）/ }),
    ).toHaveAttribute("aria-checked", "true");
    await user.click(alipay);
    expect(alipay).toHaveAttribute("aria-checked", "false");
  });

  it("sends card payments to the web console", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();
    const dialog = await screen.findByTestId("lk-topup-dialog");
    await user.click(
      await within(dialog).findByRole("radio", { name: /银行卡（Stripe）/ }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "去网页付款" }),
    );
    expect(paymentApi.createTopUp).not.toHaveBeenCalled();
    expect(account.watchRecharge).toHaveBeenCalled();
    expect(openConsole).toHaveBeenCalledWith("purchase");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("points at My orders when there are too many unpaid orders", async () => {
    const user = userEvent.setup();
    paymentApi.createTopUp.mockRejectedValue({
      kind: "rateLimited",
      reason: "TOO_MANY_PENDING",
      status: 429,
      message: "too many pending orders",
    });
    const { onOpenOrders } = renderDialog();
    const dialog = await screen.findByTestId("lk-topup-dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "¥20" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "去付 ¥20.20" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "待支付的订单太多了，先付掉或取消几笔",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "去「我的订单」看看" }),
    );
    expect(onOpenOrders).toHaveBeenCalled();
  });

  it("continues a stored USDT order with the exact amount and address", async () => {
    const user = userEvent.setup();
    const crypto: CreatedOrder = {
      ...CREATED,
      paymentType: "usdt_trc20",
      qrCode: "TQrZ8tKfjRrQ9u3LxF9cP5GQ9xY7pXr2Vb",
      cryptoAmount: "7.0123",
      cryptoAddress: "TQrZ8tKfjRrQ9u3LxF9cP5GQ9xY7pXr2Vb",
      cryptoNetwork: "TRC20",
      cryptoToken: "USDT",
    };
    paymentApi.order.mockResolvedValue({
      ...order("PENDING"),
      paymentType: "usdt_trc20",
    });
    paymentApi.submitTransaction.mockResolvedValue({
      accepted: true,
      canSubmit: false,
      retryAfter: null,
      message: "已收到，正在链上确认",
    });
    renderDialog(crypto);
    const dialog = await screen.findByTestId("lk-topup-dialog");
    expect(await within(dialog).findByText("7.0123 USDT")).toBeInTheDocument();
    expect(
      within(dialog).getByText("TQrZ8tKfjRrQ9u3LxF9cP5GQ9xY7pXr2Vb"),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/USDT · TRC20/)).toBeInTheDocument();

    const hash = within(dialog).getByLabelText(/交易哈希/);
    await user.type(hash, "abc");
    await user.click(within(dialog).getByRole("button", { name: "提交" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "这不像交易哈希",
    );
    expect(paymentApi.submitTransaction).not.toHaveBeenCalled();

    await user.clear(hash);
    await user.type(hash, "a".repeat(64));
    await user.click(within(dialog).getByRole("button", { name: "提交" }));
    await waitFor(() =>
      expect(paymentApi.submitTransaction).toHaveBeenCalledWith(
        1001,
        "a".repeat(64),
      ),
    );
    expect(
      await within(dialog).findByText("已收到，正在链上确认"),
    ).toBeInTheDocument();
  });

  it("shows payAmount and subPaidNotice on subscription PayStep orders", async () => {
    const user = userEvent.setup();
    const subCreated: CreatedOrder = {
      ...CREATED,
      amount: 98,
      payAmount: 98,
      feeRate: 0,
      orderType: "subscription",
    };
    paymentApi.order.mockResolvedValueOnce(
      order("PENDING", {
        amount: 98,
        payAmount: 98,
        orderType: "subscription",
      }),
    );
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "user@example.com", username: "" },
    });
    render(
      <QueryClientProvider client={client}>
        <TopUpDialog
          open
          resume={subCreated}
          onOpenChange={vi.fn()}
          onOpenOrders={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const dialog = await screen.findByTestId("lk-topup-dialog");
    expect(
      await within(dialog).findByText(/订阅购买 · ¥98\.00/),
    ).toBeInTheDocument();

    paymentApi.order.mockResolvedValue(
      order("COMPLETED", {
        amount: 98,
        payAmount: 98,
        orderType: "subscription",
      }),
    );
    await user.click(within(dialog).getByRole("button", { name: "我已付款" }));

    expect(
      await screen.findByText("订阅订单已到账，套餐额度已刷新"),
    ).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith(
      "订阅订单已到账，套餐额度已刷新",
    );
  });

  it("clears the verify interval in useOrderWatch after six checks", async () => {
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "user@example.com", username: "" },
    });
    client.setQueryData(relayQueryKeys.paymentOrder(1001), order("PENDING"));
    paymentApi.order.mockResolvedValue(order("PENDING"));
    paymentApi.verify.mockResolvedValue(order("PENDING"));

    vi.useFakeTimers();
    try {
      renderHook(() => useOrderWatch(1001, "LK20261124ABC", "alipay"), {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      });

      for (let i = 0; i < 6; i += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(15_000);
        });
      }
      expect(paymentApi.verify).toHaveBeenCalledTimes(6);

      for (let i = 0; i < 2; i += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(15_000);
        });
      }
      expect(paymentApi.verify).toHaveBeenCalledTimes(6);
    } finally {
      vi.useRealTimers();
    }
  });

  it("prevents duplicate submit calls and preserves watchRecharge if unmounted before resolve", async () => {
    const user = userEvent.setup();
    let resolveOrder!: (order: CreatedOrder) => void;
    paymentApi.createTopUp.mockImplementation(
      () =>
        new Promise<CreatedOrder>((resolve) => {
          resolveOrder = resolve;
        }),
    );
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "user@example.com", username: "" },
    });
    const onOpenChange = vi.fn();
    const { unmount } = render(
      <QueryClientProvider client={client}>
        <TopUpDialog
          open
          resume={null}
          onOpenChange={onOpenChange}
          onOpenOrders={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const dialog = await screen.findByTestId("lk-topup-dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "¥50" }),
    );
    const submitBtn = within(dialog).getByRole("button", {
      name: "去付 ¥50.50",
    });

    await user.click(submitBtn);
    await waitFor(() =>
      expect(paymentApi.createTopUp).toHaveBeenCalledTimes(1),
    );
    expect(
      within(dialog).getByRole("button", { name: "common.cancel" }),
    ).toBeDisabled();
    expect(within(dialog).getByPlaceholderText("或者输入金额")).toBeDisabled();

    // 提交进行中提交事件和关闭都被拦截
    fireEvent.submit(submitBtn.closest("form")!);
    expect(paymentApi.createTopUp).toHaveBeenCalledTimes(1);

    // 若窗口在接口返回前被外部卸载，同账号下的到账监听与选择仍需保留
    unmount();
    await act(async () => {
      resolveOrder(CREATED);
    });
    await waitFor(() => expect(account.watchRecharge).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem("luchikey-topup-last")).toContain("50");
  });
});
