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
import type { CheckoutInfo } from "@/lib/api/relayPayment";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const paymentApi = vi.hoisted(() => ({
  checkoutInfo: vi.fn(),
  config: vi.fn(),
  myOrders: vi.fn(),
  createTopUp: vi.fn(),
}));
const couponsApi = vi.hoisted(() => ({ mine: vi.fn(), quote: vi.fn() }));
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

const method = (overrides = {}) => ({
  displayName: "",
  available: true,
  currency: "CNY",
  feeRate: 0,
  feeRateMin: null,
  feeRateMax: null,
  singleMin: 0,
  singleMax: 0,
  ...overrides,
});

const BASE_CHECKOUT: CheckoutInfo = {
  methods: {
    alipay: method({ singleMin: 10, singleMax: 500 }),
    wxpay: method({ singleMin: 10, singleMax: 2000 }),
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

function renderTopUp() {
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
  paymentApi.config.mockResolvedValue({
    bonusMode: "bonus",
    orderTimeoutMinutes: 30,
    maxPendingOrders: 3,
  });
  paymentApi.myOrders.mockResolvedValue({ items: [], total: 0 });
  couponsApi.mine.mockResolvedValue({ items: [], total: 0 });
  couponsApi.quote.mockResolvedValue({
    couponId: 99,
    name: "测试券",
    currency: "CNY",
    originalAmount: 1000,
    payBase: 990,
    payAmount: 990,
    credited: 140,
    bonusAmount: 0,
    discountAmount: 10,
    couponBonus: 0,
    feeRate: 0,
  });
});

afterEach(() => {
  localStorage.clear();
});

describe("TopUp method fit", () => {
  it("auto-switches from alipay to wxpay when amount exceeds alipay singleMax", async () => {
    paymentApi.checkoutInfo.mockResolvedValue(BASE_CHECKOUT);
    const user = userEvent.setup();
    renderTopUp();

    const dialog = await screen.findByTestId("lk-topup-dialog");
    const input = await within(dialog).findByRole("textbox", {
      name: "金额（CNY）",
    });
    await user.type(input, "1000");

    await waitFor(
      () => {
        expect(
          within(dialog).getByText("支付宝付不了这个金额，已换成微信支付"),
        ).toBeInTheDocument();
      },
      { timeout: 1500 },
    );
  });

  it("shows payable range and disables submit when all methods are over limit", async () => {
    paymentApi.checkoutInfo.mockResolvedValue(BASE_CHECKOUT);
    const user = userEvent.setup();
    renderTopUp();

    const dialog = await screen.findByTestId("lk-topup-dialog");
    const input = await within(dialog).findByRole("textbox", {
      name: "金额（CNY）",
    });
    await user.type(input, "3000");

    await waitFor(() =>
      expect(
        within(dialog).getByText(
          "这个金额没有能用的付款方式，可付 ¥10 – ¥2,000",
        ),
      ).toBeInTheDocument(),
    );
    expect(
      within(dialog).getByRole("button", { name: "去付款" }),
    ).toBeDisabled();
  });

  it("renders NoMethodsPanel when methods is empty", async () => {
    paymentApi.checkoutInfo.mockResolvedValue({
      ...BASE_CHECKOUT,
      methods: {},
    });
    renderTopUp();

    const dialog = await screen.findByTestId("lk-topup-dialog");
    await waitFor(() =>
      expect(
        within(dialog).getByText("暂时没有能用的付款方式"),
      ).toBeInTheDocument(),
    );
    expect(
      within(dialog).getByRole("button", { name: "去付款" }),
    ).toBeDisabled();
  });

  it("does not auto-switch when a coupon is selected", async () => {
    paymentApi.checkoutInfo.mockResolvedValue(BASE_CHECKOUT);
    couponsApi.mine.mockResolvedValue({
      items: [
        {
          id: 99,
          name: "测试券",
          status: "available",
          source: "admin",
          expiresAt: null,
          usedAt: null,
          createdAt: null,
          orderId: null,
          orderStatus: null,
          discountAmount: 0,
          bonusAmount: 0,
          template: {
            name: "测试券",
            kind: "fixed",
            value: 10,
            maxDiscount: 0,
            minAmount: 100,
            currency: "CNY",
            stackable: true,
          },
        },
      ],
      total: 1,
    });
    const user = userEvent.setup();
    renderTopUp();

    const dialog = await screen.findByTestId("lk-topup-dialog");
    const couponRadio = await within(dialog).findByRole("radio", {
      name: /测试券/,
    });
    await user.click(couponRadio);

    const input = within(dialog).getByRole("textbox", { name: "金额（CNY）" });
    await user.type(input, "1000");

    await new Promise((r) => setTimeout(r, 400));
    expect(within(dialog).queryByText(/已换成/)).not.toBeInTheDocument();
  });

  it("keeps browser/card submit enabled and clears allOverLimit when switching to stripe/binance_pay (W-P0-1, W-P0-2)", async () => {
    paymentApi.checkoutInfo.mockResolvedValue({
      ...BASE_CHECKOUT,
      methods: {
        ...BASE_CHECKOUT.methods,
        stripe: method({ currency: "USD" }),
        binance_pay: method({ currency: "USD" }),
      },
    });
    const user = userEvent.setup();
    renderTopUp();

    const dialog = await screen.findByTestId("lk-topup-dialog");
    const input = await within(dialog).findByRole("textbox", {
      name: "金额（CNY）",
    });
    await user.type(input, "3000");

    await waitFor(() =>
      expect(
        within(dialog).getByText(
          "这个金额没有能用的付款方式，可付 ¥10 – ¥2,000",
        ),
      ).toBeInTheDocument(),
    );
    expect(
      within(dialog).getByRole("button", { name: "去付款" }),
    ).toBeDisabled();

    // Switch to stripe (browser/card checkout): hides AmountField & error and enables submit
    await user.click(
      within(dialog).getByRole("radio", { name: /银行卡（Stripe）/ }),
    );
    expect(
      within(dialog).queryByText(/这个金额没有能用的付款方式/),
    ).not.toBeInTheDocument();
    const browserPay = within(dialog).getByRole("button", {
      name: "去网页付款",
    });
    expect(browserPay).toBeEnabled();

    // Switch to binance_pay (native UID transfer): keeps AmountField in-app, never mislabeled as card
    const binanceRadio = within(dialog).getByRole("radio", {
      name: /Binance Pay/,
    });
    expect(binanceRadio).not.toHaveTextContent("在网页里填卡");
    await user.click(binanceRadio);
    expect(
      within(dialog).getByTestId("lk-uid-method-hint"),
    ).toBeInTheDocument();

    // Back to stripe and click browserPay
    await user.click(
      within(dialog).getByRole("radio", { name: /银行卡（Stripe）/ }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "去网页付款" }),
    );
    expect(openConsole).toHaveBeenCalledWith("purchase");
  });
});
