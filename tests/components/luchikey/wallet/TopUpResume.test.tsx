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
import type { CheckoutInfo, PaymentOrder } from "@/lib/api/relayPayment";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const paymentApi = vi.hoisted(() => ({
  checkoutInfo: vi.fn(),
  config: vi.fn(),
  myOrders: vi.fn(),
  cancel: vi.fn(),
  order: vi.fn(),
}));
const qrApi = vi.hoisted(() => ({ matrix: vi.fn() }));
const couponsApi = vi.hoisted(() => ({ mine: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const account = vi.hoisted(() => ({
  watchRecharge: vi.fn(),
  stopRechargeWatch: vi.fn(),
  reportError: vi.fn(),
  status: {
    signedIn: true,
    user: { id: 1, email: "u@example.com", username: "" },
  },
}));
const openConsole = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/relayPayment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPayment")>()),
  paymentApi,
}));
vi.mock("@/lib/api/relayQr", () => ({ qrApi }));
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
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => openConsole,
}));

import { TopUpDialog } from "@/components/luchikey/wallet/payment/TopUpDialog";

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

function makeOrder(overrides: Partial<PaymentOrder> = {}): PaymentOrder {
  return {
    id: 201,
    outTradeNo: "LK20261205PEND",
    amount: 7,
    payAmount: 50.5,
    feeRate: 1,
    bonusAmount: 0,
    status: "PENDING",
    paymentType: "alipay",
    orderType: "balance",
    currency: "CNY",
    payUrl: null,
    qrCode: "https://qr.alipay.com/pending",
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    createdAt: new Date().toISOString(),
    paidAt: null,
    completedAt: null,
    refundAmount: null,
    refundReason: null,
    coupon: null,
    providerInstanceId: null,
    reviewRequired: false,
    ...overrides,
  };
}

function renderTopUp() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <TopUpDialog
        open
        resume={null}
        onOpenChange={vi.fn()}
        onOpenOrders={vi.fn()}
      />
    </QueryClientProvider>,
  );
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
    user: { id: 1, email: "u@example.com", username: "" },
  });
  usageApi.publicSettings.mockResolvedValue({
    paymentEnabled: true,
    paymentBalanceDisabled: false,
  });
  paymentApi.checkoutInfo.mockResolvedValue(CHECKOUT);
  paymentApi.config.mockResolvedValue({
    bonusMode: "bonus",
    orderTimeoutMinutes: 30,
    maxPendingOrders: 3,
  });
  paymentApi.order.mockResolvedValue(makeOrder());
  qrApi.matrix.mockResolvedValue([[true]]);
  couponsApi.mine.mockResolvedValue({ items: [], total: 0 });
});

afterEach(() => {
  localStorage.clear();
});

describe("TopUp pending order resume banner", () => {
  it("shows banner for a pending balance order, resumes to PayStep, and dismisses without cancelling", async () => {
    paymentApi.myOrders.mockResolvedValue({
      items: [makeOrder()],
      total: 1,
    });
    const user = userEvent.setup();
    const { unmount } = renderTopUp();

    const dialog = await screen.findByTestId("lk-topup-dialog");
    expect(
      await within(dialog).findByRole("button", { name: "接着付" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(/还有一笔没付完的订单：¥50\.50（支付宝）/),
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "不用了" }));
    expect(
      within(dialog).queryByRole("button", { name: "接着付" }),
    ).not.toBeInTheDocument();
    expect(paymentApi.cancel).not.toHaveBeenCalled();

    // 重新打开后点击「接着付」进入付款步骤
    unmount();
    renderTopUp();
    const resumeBtn2 = await screen.findByRole("button", { name: "接着付" });
    await user.click(resumeBtn2);
    await waitFor(() =>
      expect(screen.getByText("用 支付宝 付款")).toBeInTheDocument(),
    );
  });

  it("ignores subscription, expired, and reviewRequired orders, and handles myOrders failure silently", async () => {
    paymentApi.myOrders.mockResolvedValue({
      items: [
        makeOrder({ id: 1, orderType: "subscription" }),
        makeOrder({
          id: 2,
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        }),
        makeOrder({ id: 3, reviewRequired: true }),
      ],
      total: 3,
    });
    const { unmount } = renderTopUp();
    const dialog = await screen.findByTestId("lk-topup-dialog");
    await within(dialog).findByPlaceholderText("¥10 – ¥5,000");
    expect(
      within(dialog).queryByRole("button", { name: "接着付" }),
    ).not.toBeInTheDocument();

    unmount();
    paymentApi.myOrders.mockRejectedValue(new Error("network"));
    renderTopUp();
    const dialog2 = await screen.findByTestId("lk-topup-dialog");
    await within(dialog2).findByPlaceholderText("¥10 – ¥5,000");
    expect(
      within(dialog2).queryByRole("button", { name: "接着付" }),
    ).not.toBeInTheDocument();
  });
});
