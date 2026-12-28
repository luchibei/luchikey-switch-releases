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
}));
const couponsApi = vi.hoisted(() => ({ mine: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  dashboard: vi.fn(),
}));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const settingsApi = vi.hoisted(() => ({ openExternal: vi.fn() }));
const support = vi.hoisted(() => ({ enabled: true, openTickets: vi.fn() }));
const account = vi.hoisted(() => ({
  watchRecharge: vi.fn(),
  stopRechargeWatch: vi.fn(),
  reportError: vi.fn(),
  status: {
    signedIn: true,
    user: { id: 1, email: "alice@example.com", username: "" },
  },
}));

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
vi.mock("@/lib/api/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/settings")>()),
  settingsApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => support,
}));
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => vi.fn(),
}));

import { TopUpDialog } from "@/components/luchikey/wallet/payment/TopUpDialog";

const CHECKOUT: CheckoutInfo = {
  methods: {
    alipay: {
      displayName: "",
      available: true,
      currency: "CNY",
      feeRate: 0,
      feeRateMin: 1,
      feeRateMax: 2,
      singleMin: 0,
      singleMax: 0,
    },
    wxpay: {
      displayName: "",
      available: true,
      currency: "CNY",
      feeRate: 0,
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
  globalFeeRate: 1,
  bonusTiers: [{ minAmount: 100, percent: 5 }],
  bonusNotice: "**加送 10%** 查看 [活动](https://luchikey.com/promo)",
  campaign: null,
  helpText: null,
  plans: [],
  subscriptionUsdToCnyRate: 7.2,
};

function renderTopUp(onOpenOrders = vi.fn()) {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <TopUpDialog
        open
        resume={null}
        onOpenChange={vi.fn()}
        onOpenOrders={onOpenOrders}
      />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  support.enabled = true;
  account.status = {
    signedIn: true,
    user: { id: 1, email: "alice@example.com", username: "" },
  };
  relayAccountApi.status.mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "alice@example.com", username: "" },
  });
  relayAccountApi.dashboard.mockResolvedValue({
    availableBalance: 12.34,
    balance: 12.34,
    activeTemporaryBalance: 0,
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
  paymentApi.myOrders.mockResolvedValue({ items: [], total: 0 });
  couponsApi.mine.mockResolvedValue({ items: [], total: 0 });
  settingsApi.openExternal.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  localStorage.clear();
});

describe("TopUp Batch 2 parity features", () => {
  it("shows 9 presets with badge/second line, heading account/balance, markdown bonus notice, fee range quote, and invoice link", async () => {
    const onOpenOrders = vi.fn();
    const user = userEvent.setup();
    renderTopUp(onOpenOrders);

    const dialog = await screen.findByTestId("lk-topup-dialog");
    // #6: 打码邮箱与余额，不出现完整邮箱
    await waitFor(() =>
      expect(within(dialog).getByText(/现在可用 \$12\.34/)).toBeInTheDocument(),
    );
    expect(
      within(dialog).queryByText("alice@example.com"),
    ).not.toBeInTheDocument();

    // #1: 9 档可见，100 档有 +5% 角标与到账
    expect(
      within(dialog).getByRole("button", { name: /^¥1,000[，,]/ }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: /^¥2,000[，,]/ }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: /^¥5,000[，,]/ }),
    ).toBeInTheDocument();
    expect(within(dialog).getAllByText("+5%").length).toBeGreaterThan(0);

    // #7: Markdown 活动框
    const note = within(dialog).getByRole("note", { name: "充值活动" });
    expect(within(note).getByText("加送 10%").tagName).toBe("STRONG");
    await user.click(within(note).getByRole("link", { name: "活动" }));
    expect(settingsApi.openExternal).toHaveBeenCalledWith(
      "https://luchikey.com/promo",
    );

    // #11: wxpay 自身 feeRate=0 回退到全局 1%，alipay 为 1–2% 区间
    expect(within(dialog).getByText("手续费 1%")).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: /^¥100[，,]/ }),
    );
    expect(within(dialog).getByText("预计实付")).toBeInTheDocument();
    expect(
      within(dialog).getByText("按 1 CNY = 0.14 美元到账"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "不同付款渠道的手续费不同，最终手续费和实付以下单结果为准",
      ),
    ).toBeInTheDocument();

    // #17: 售后跳转订单列表（不再误导用户提交工单开票）
    await user.click(within(dialog).getByRole("button", { name: "售后工单" }));
    expect(onOpenOrders).toHaveBeenCalledTimes(1);
  });

  it("supports discount mode presets, hides empty bonus notice, and falls back to support link when tickets disabled", async () => {
    support.enabled = false;
    paymentApi.checkoutInfo.mockResolvedValue({
      ...CHECKOUT,
      bonusNotice: "   ",
    });
    paymentApi.config.mockResolvedValue({
      bonusMode: "discount",
      orderTimeoutMinutes: 30,
      maxPendingOrders: 3,
    });
    renderTopUp();

    const dialog = await screen.findByTestId("lk-topup-dialog");
    await waitFor(() =>
      expect(within(dialog).getAllByText("省 5%").length).toBeGreaterThan(0),
    );
    expect(within(dialog).getByText("实付 ¥95.00")).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("note", { name: "充值活动" }),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "联系客服" }),
    ).toBeInTheDocument();
  });
});
