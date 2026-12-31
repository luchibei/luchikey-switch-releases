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
import { AFFILIATE_MESSAGES } from "@/i18n/luchikeyAffiliate";
import { INVOICES_MESSAGES } from "@/i18n/luchikeyInvoices";
import { PARITY_MESSAGES } from "@/i18n/luchikeyParity";
import { SUBSCRIPTIONS_MESSAGES } from "@/i18n/luchikeySubscriptions";
import { WALLET_BREAKDOWN_MESSAGES } from "@/i18n/luchikeyWalletBreakdown";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import type { CreatedOrder, PaymentOrder } from "@/lib/api/relayPayment";
import type {
  Invoice,
  InvoiceOrder,
  InvoiceSummary,
} from "@/lib/api/relayInvoices";
import type { RelaySubscription } from "@/lib/api/relaySubscriptions";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  dashboard: vi.fn(),
  redeem: vi.fn(),
}));
const affiliateApi = vi.hoisted(() => ({
  detail: vi.fn(),
  transfer: vi.fn(),
  agentGroups: vi.fn(),
  agentUpdateRate: vi.fn(),
  agentSettlements: vi.fn(),
  agentTotals: vi.fn(),
}));
const paymentApi = vi.hoisted(() => ({
  checkoutInfo: vi.fn(),
  config: vi.fn(),
  createTopUp: vi.fn(),
  createSubscription: vi.fn(),
  order: vi.fn(),
  verify: vi.fn(),
  binanceClaim: vi.fn(),
  cancel: vi.fn(),
  myOrders: vi.fn(),
  refundProviders: vi.fn(),
  requestRefund: vi.fn(),
}));
const invoicesApi = vi.hoisted(() => ({
  summary: vi.fn(),
  list: vi.fn(),
  orders: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  updateHeader: vi.fn(),
  payFee: vi.fn(),
  cancel: vi.fn(),
  listProfiles: vi.fn(),
  createProfile: vi.fn(),
  updateProfile: vi.fn(),
  deleteProfile: vi.fn(),
}));
const redeemHistoryApi = vi.hoisted(() => ({ history: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const profileApi = vi.hoisted(() => ({ get: vi.fn() }));
const fetchAutoCredit = vi.hoisted(() => vi.fn());
const fetchBalanceEvents = vi.hoisted(() => vi.fn());
const fetchShopBridgeOrders = vi.hoisted(() => vi.fn());
const subscriptionsApi = vi.hoisted(() => ({ list: vi.fn() }));
const openExternal = vi.hoisted(() => vi.fn());
const copyText = vi.hoisted(() => vi.fn());
const qrApi = vi.hoisted(() => ({ matrix: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
const account = vi.hoisted(() => ({
  signedIn: true,
  loading: false,
  status: {
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchi.cc",
    user: { id: 1, email: "user@example.com", username: "demo" },
  },
  openLogin: vi.fn(),
  reportError: vi.fn(),
  watchRecharge: vi.fn(),
  stopRechargeWatch: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayAffiliate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAffiliate")>()),
  affiliateApi,
}));
vi.mock("@/lib/api/relayPayment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPayment")>()),
  paymentApi,
}));
vi.mock("@/lib/api/relayInvoices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayInvoices")>()),
  invoicesApi,
}));
vi.mock("@/lib/api/relayRedeem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayRedeem")>()),
  redeemHistoryApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi,
}));
vi.mock("@/lib/api/relayBilling", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayBilling")>()),
  fetchAutoCredit,
  fetchBalanceEvents,
}));
vi.mock("@/lib/api/relayShopBridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayShopBridge")>()),
  fetchShopBridgeOrders,
}));
vi.mock("@/lib/api/relaySubscriptions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relaySubscriptions")>()),
  subscriptionsApi,
}));
vi.mock("@/lib/api/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/settings")>();
  return { ...actual, settingsApi: { ...actual.settingsApi, openExternal } };
});
vi.mock("@/lib/clipboard", () => ({ copyText }));
vi.mock("@/lib/api/relayQr", () => ({ qrApi }));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useOptionalRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => ({ enabled: true, openTickets: vi.fn() }),
}));
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => vi.fn(),
}));
vi.mock("@/components/luchikey/lottery/LotteryAfterCredit", () => ({
  LotteryAfterCredit: () => null,
}));
vi.mock("@/components/luchikey/lottery/LotteryRechargeHint", () => ({
  LotteryRechargeHint: () => null,
}));

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { provideAppNavigation } from "@/components/luchikey/appNavigation";
import { takeCreateKeyPayload } from "@/components/luchikey/keys/createKeyIntent";
import { SubscriptionBars } from "@/components/luchikey/wallet/subscriptions/SubscriptionBars";
import { SubscriptionItem } from "@/components/luchikey/wallet/subscriptions/SubscriptionItem";
import { SubscriptionCheckoutDialog } from "@/components/luchikey/wallet/subscriptions/SubscriptionCheckoutDialog";
import {
  redeemTypeLabel,
  redeemValue,
} from "@/components/luchikey/wallet/redeemHistoryText";
import { AffiliateDialog } from "@/components/luchikey/wallet/AffiliateDialog";
import { PayStep } from "@/components/luchikey/wallet/payment/PayStep";
import { PaidPanel } from "@/components/luchikey/wallet/payment/PaidPanel";
import { OrdersDialog } from "@/components/luchikey/wallet/payment/OrdersDialog";
import { OrderDetailDialog } from "@/components/luchikey/wallet/payment/OrderDetailDialog";
import { resumeFromServer } from "@/components/luchikey/wallet/payment/orderStatus";
import { ShopOrdersTab } from "@/components/luchikey/wallet/payment/ShopOrdersTab";
import { RedeemBox } from "@/components/luchikey/wallet/RedeemBox";
import { WalletHero } from "@/components/luchikey/wallet/WalletHero";
import { BillingLedgerDialog } from "@/components/luchikey/wallet/BillingLedgerDialog";
import { InvoicesPage } from "@/components/luchikey/invoices/InvoicesPage";
import { InvoiceDetailDialog } from "@/components/luchikey/invoices/InvoiceDetailDialog";
import { formatFeeRefundNote } from "@/components/luchikey/invoices/invoiceFormat";
import {
  subscribeInvoiceIntent,
  takeInvoiceIntent,
} from "@/components/luchikey/invoices/invoiceIntent";
import {
  getCalibratedNowMs,
  getPaymentClockOffsetMs,
  recordServerTime,
  resetPaymentClockOffset,
} from "@/lib/luchikey/paymentClock";
import {
  isSafeBinanceReceiveLink,
  isValidBinanceOrderId,
} from "@/components/luchikey/wallet/payment/UidTransferPayment";

const t = i18n.t.bind(i18n);

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle(
    "zh",
    "translation",
    {
      luchikey: {
        ...AFFILIATE_MESSAGES.zh,
        ...SUBSCRIPTIONS_MESSAGES.zh,
        ...INVOICES_MESSAGES.zh,
        ...WALLET_BREAKDOWN_MESSAGES.zh,
        ...PARITY_MESSAGES.zh,
      },
    },
    true,
    true,
  );
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
  }
});

beforeEach(() => {
  localStorage.clear();
  resetPaymentClockOffset();
  takeInvoiceIntent();
  takeCreateKeyPayload();
  relayAccountApi.status.mockReset().mockResolvedValue(account.status);
  relayAccountApi.dashboard.mockReset().mockResolvedValue({
    balance: 100,
    availableBalance: 100,
    activeTemporaryBalance: 0,
    temporaryBalanceExpiresAt: null,
    totalApiKeys: 1,
    activeApiKeys: 1,
    todayRequests: 0,
    todayActualCost: 0,
    totalActualCost: 0,
  });
  relayAccountApi.redeem.mockReset();
  usageApi.publicSettings.mockReset().mockResolvedValue({
    paymentEnabled: true,
    paymentBalanceDisabled: false,
    invoiceEnabled: true,
    affiliateEnabled: true,
    agentResellerEnabled: true,
    subscriptionEnabled: true,
  });
  profileApi.get.mockReset().mockResolvedValue({
    id: 1,
    email: "user@example.com",
    username: "demo",
    balance: 100,
    frozenBalance: 0,
    concurrency: 5,
    totalRecharged: 30,
  });
  qrApi.matrix
    .mockReset()
    .mockResolvedValue({ size: 21, path: "M0 0h7v1h-7z" });
  copyText.mockReset().mockResolvedValue(undefined);
  openExternal.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
  account.reportError.mockReset();
  subscriptionsApi.list.mockReset().mockResolvedValue([]);
  fetchAutoCredit.mockReset().mockResolvedValue({
    enabled: false,
    outstanding: 0,
    entries: [],
    hasMore: false,
    nextBeforeId: null,
  });
  fetchBalanceEvents.mockReset().mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    pages: 0,
    totalRecharged: 0,
  });
  invoicesApi.orders.mockReset().mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    pages: 0,
  });
  paymentApi.refundProviders.mockReset().mockResolvedValue([]);
});

afterEach(() => {
  resetPaymentClockOffset();
});

describe("P0-1 & P0-3a: 1-day card SubscriptionBars & invoice_fee redeem formatting", () => {
  it("renders one-time quota expiry copy instead of midnight reset countdown on 1-day cards", () => {
    const sub: RelaySubscription = {
      id: 1,
      groupId: 10,
      status: "active",
      startsAt: "2026-12-20T18:00:00Z",
      expiresAt: "2026-12-21T18:00:00Z",
      dailyUsageUsd: 10,
      weeklyUsageUsd: 0,
      monthlyUsageUsd: 0,
      dailyWindowStart: "2026-12-20T18:00:00Z",
      weeklyWindowStart: null,
      monthlyWindowStart: null,
      group: {
        id: 10,
        name: "日卡",
        platform: "anthropic",
        dailyLimitUsd: 10,
        weeklyLimitUsd: null,
        monthlyLimitUsd: null,
        rateMultiplier: 1,
      },
    };
    render(
      <SubscriptionBars
        subscription={sub}
        nowMs={Date.parse("2026-12-21T02:00:00Z")}
      />,
    );
    expect(screen.getByText(/\$10\.00 \/ \$10\.00/)).toBeInTheDocument();
    expect(screen.getByText(/剩余有效期 .* 后到期/)).toBeInTheDocument();
    expect(screen.queryByText(/后重置/)).toBeNull();
  });

  it("formats invoice_fee and auto_credit redeem history rows as localized USD amounts", () => {
    expect(redeemTypeLabel(t, "invoice_fee")).toBe("开票手续费");
    expect(redeemTypeLabel(t, "auto_credit")).toBe("信用额抵扣");
    expect(
      redeemValue(
        t,
        {
          id: 1,
          code: "INV-FEE-1",
          type: "invoice_fee",
          value: -7,
          status: "used",
          usedAt: "2026-12-20T01:00:00Z",
          notes: null,
          groupName: null,
          validityDays: 0,
        },
        "zh-CN",
      ),
    ).toEqual({ text: "−$7.00", tone: "loss" });
    expect(
      redeemValue(
        t,
        {
          id: 2,
          code: "AC-1",
          type: "auto_credit",
          value: -3.5,
          status: "used",
          usedAt: "2026-12-20T01:00:00Z",
          notes: null,
          groupName: null,
          validityDays: 0,
        },
        "zh-CN",
      ),
    ).toEqual({ text: "−$3.50", tone: "loss" });
  });
});

describe("P1-1 & P2-4: Agent Reseller 4-endpoint UI & Chinese discount formatting", () => {
  it("switches to Agent Reseller tab, edits group sell multiplier, shows 8-decimal totals and settlements", async () => {
    const user = userEvent.setup();
    affiliateApi.detail.mockResolvedValue({
      code: "AGENT123",
      isAgent: true,
      invitedCount: 2,
      available: 0,
      frozen: 0,
      lifetime: 5,
      ratePercent: 10,
      inviterRechargeThresholdUsd: 80,
      inviteeRebateCapUsd: 300,
      inviteeCoupon: {
        templateId: 1,
        name: "9折券",
        kind: "percent",
        currency: "CNY",
        minAmount: 100,
        value: 10,
        maxDiscount: 50,
        validDays: 30,
        stackable: true,
      },
      invitees: [],
    });
    affiliateApi.agentGroups.mockResolvedValue([
      {
        groupId: 7,
        groupName: "Claude 直连",
        purchaseMultiplier: 1.2,
        sellMultiplier: 1.5,
        enabled: true,
      },
    ]);
    affiliateApi.agentTotals.mockResolvedValue({
      commission: 1.23456789,
      pending: 0.00045,
      settled: 1.23411789,
    });
    affiliateApi.agentSettlements.mockResolvedValue([
      {
        id: 90,
        kind: "usage",
        originalId: null,
        settlementBatchId: null,
        requestId: "req-1",
        userId: 42,
        userEmail: "buyer@example.com",
        groupId: 7,
        groupName: "Claude 直连",
        actualCost: 2.5,
        purchaseMultiplier: 1.2,
        sellMultiplier: 1.5,
        purchaseAmount: 2,
        commissionAmount: 0.5,
        status: "settled",
        createdAt: "2026-12-20T05:00:00Z",
        settledAt: "2026-12-20T06:00:00Z",
      },
      {
        id: 89,
        kind: "refund",
        originalId: 90,
        settlementBatchId: null,
        requestId: "req-2",
        userId: 42,
        userEmail: "buyer@example.com",
        groupId: 7,
        groupName: "Claude 直连",
        actualCost: 1,
        purchaseMultiplier: 1.2,
        sellMultiplier: 1.5,
        purchaseAmount: 0.8,
        commissionAmount: -0.2,
        status: "settled",
        createdAt: "2026-12-20T07:00:00Z",
        settledAt: null,
      },
    ]);
    affiliateApi.agentUpdateRate.mockResolvedValue({
      groupId: 7,
      sellMultiplier: 2.25,
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <AffiliateDialog open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );

    const dialog = await screen.findByTestId("lk-affiliate-dialog");
    // P2-4: dynamic $80 threshold + Chinese "9 折" formatting
    expect(await within(dialog).findByText(/9 折充值券/)).toBeInTheDocument();
    expect(within(dialog).getAllByText(/\$80\.00/).length).toBeGreaterThan(0);
    expect(within(dialog).getByText(/\$300\.00/)).toBeInTheDocument();

    // Switch to Agent Reseller tab
    await user.click(
      within(dialog).getByRole("button", { name: "代理商分销" }),
    );
    const agentPane = await within(dialog).findByTestId(
      "lk-agent-reseller-section",
    );
    expect(within(agentPane).getByText("$1.23456789")).toBeInTheDocument();
    expect(within(agentPane).getByText("$0.00045")).toBeInTheDocument();
    expect(within(agentPane).getByText("退款冲正")).toBeInTheDocument();

    const sellInput = within(agentPane).getByLabelText("对外售价倍率");
    await user.clear(sellInput);
    await user.type(sellInput, "0.5");
    expect(
      within(agentPane).getByText(/售价倍率需在 1\.2 至 100 之间/),
    ).toBeInTheDocument();

    await user.clear(sellInput);
    await user.type(sellInput, "2.25");
    await user.click(within(agentPane).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(affiliateApi.agentUpdateRate).toHaveBeenCalledWith(7, 2.25),
    );
    expect(toast.success).toHaveBeenCalledWith("分组售价倍率已更新");
  });
});

describe("P1-2, P1-4, P2-2 & UX-07: Binance Pay UID flow, clock calibration, QR copy & async cancel", () => {
  it("validates Binance receive links and order IDs, renders UID transfer & submits binanceClaim", async () => {
    expect(
      isSafeBinanceReceiveLink("https://app.binance.com/uni-qr/abc123"),
    ).toBe("https://app.binance.com/uni-qr/abc123");
    expect(isSafeBinanceReceiveLink("https://evil.example.com/qr")).toBeNull();
    expect(isValidBinanceOrderId("123456789012")).toBe(true);
    expect(isValidBinanceOrderId("12345")).toBe(false);
    expect(isValidBinanceOrderId("abc123456")).toBe(false);

    const user = userEvent.setup();
    const binanceOrder: CreatedOrder = {
      orderId: 501,
      outTradeNo: "BN20261220001",
      amount: 10,
      payAmount: 10,
      feeRate: 0,
      bonusAmount: 0,
      status: "PENDING",
      paymentType: "binance_pay",
      orderType: "balance",
      currency: "USD",
      payUrl: "https://sub2api.luchi.cc/payment/binance?order_id=501",
      qrCode: null,
      hasCardSecret: false,
      expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
      paymentMode: null,
      cryptoAmount: null,
      cryptoAddress: null,
      cryptoNetwork: null,
      cryptoToken: null,
      binancePay: {
        reference: "REF-501",
        receiverId: "88881234",
        exactAmount: "10.0321",
        receiveLink: "https://app.binance.com/uni-qr/pay501",
      },
    };
    const pendingServer: PaymentOrder = {
      id: 501,
      outTradeNo: "BN20261220001",
      amount: 10,
      payAmount: 10,
      feeRate: 0,
      bonusAmount: 0,
      currency: "USD",
      paymentType: "binance_pay",
      orderType: "balance",
      status: "PENDING",
      createdAt: new Date().toISOString(),
      expiresAt: binanceOrder.expiresAt,
      paidAt: null,
      completedAt: null,
      refundAmount: null,
      refundReason: null,
      reviewRequired: false,
      coupon: null,
      payUrl: binanceOrder.payUrl,
      qrCode: null,
      providerInstanceId: "binance-1",
      binancePay: binanceOrder.binancePay,
    };
    paymentApi.order.mockResolvedValue(pendingServer);
    paymentApi.binanceClaim.mockResolvedValue({
      ...pendingServer,
      status: "COMPLETED",
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <Dialog open>
          <DialogContent>
            <PayStep
              order={binanceOrder}
              onRestart={vi.fn()}
              onClose={vi.fn()}
              onOpenOrders={vi.fn()}
            />
          </DialogContent>
        </Dialog>
      </QueryClientProvider>,
    );

    const uidBox = await screen.findByTestId("lk-uid-transfer-details");
    expect(within(uidBox).getByText("10.0321 USDT")).toBeInTheDocument();
    expect(within(uidBox).getByText("88881234")).toBeInTheDocument();
    expect(within(uidBox).getByText("REF-501")).toBeInTheDocument();
    // Never auto-opens external browser for native UID flow
    expect(openExternal).not.toHaveBeenCalled();

    // Open Binance claim disclosure and submit receipt ID
    await user.click(
      within(uidBox).getByText(/已转账但未自动到账？填写币安订单号核验/),
    );
    const input = within(uidBox).getByPlaceholderText(/输入 6–32 位币安订单号/);
    await user.type(input, "12345678901234");
    await user.click(within(uidBox).getByRole("button", { name: "提交核验" }));
    await waitFor(() =>
      expect(paymentApi.binanceClaim).toHaveBeenCalledWith(
        501,
        "12345678901234",
        "sub2api.luchi.cc",
      ),
    );
    expect(toast.success).toHaveBeenCalledWith("已提交核验，订单状态已同步");
  });

  it("calibrates server clock skew, resumes cross-device USDT orders, and keeps cancel ConfirmDialog pending until resolved", async () => {
    const serverNow = Date.now() + 60_000;
    recordServerTime(new Date(serverNow).toISOString());
    expect(getPaymentClockOffsetMs()).toBeGreaterThan(50_000);
    expect(getCalibratedNowMs()).toBeGreaterThanOrEqual(serverNow - 500);

    const usdtOrder: PaymentOrder = {
      id: 601,
      outTradeNo: "USDT-601",
      amount: 10,
      payAmount: 10,
      feeRate: 0,
      bonusAmount: 0,
      currency: "USD",
      paymentType: "usdt_trc20",
      orderType: "balance",
      status: "PENDING",
      createdAt: "2026-12-20T00:00:00Z",
      expiresAt: "2026-12-20T00:30:00Z",
      paidAt: null,
      completedAt: null,
      refundAmount: null,
      refundReason: null,
      reviewRequired: false,
      coupon: null,
      payUrl: null,
      qrCode: null,
      providerInstanceId: "usdt-1",
      cryptoAddress: "TTestAddr1234567890",
      cryptoAmount: "10.0123",
      cryptoNetwork: "TRC20",
      cryptoToken: "USDT",
    };
    const resumed = resumeFromServer(usdtOrder);
    expect(resumed).toMatchObject({
      orderId: 601,
      cryptoAddress: "TTestAddr1234567890",
      cryptoAmount: "10.0123",
    });

    // UX-07 async ConfirmDialog on PayStep cancel
    const user = userEvent.setup();
    let resolveCancel!: (v: { alreadyPaid: boolean }) => void;
    paymentApi.cancel.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCancel = resolve;
        }),
    );
    const qrOrder: CreatedOrder = {
      orderId: 602,
      outTradeNo: "QR-602",
      amount: 10,
      payAmount: 70,
      feeRate: 0,
      bonusAmount: 0,
      status: "PENDING",
      paymentType: "alipay",
      orderType: "balance",
      currency: "CNY",
      payUrl: null,
      qrCode: "https://qr.alipay.com/bax602",
      hasCardSecret: false,
      expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
      paymentMode: null,
      cryptoAmount: null,
      cryptoAddress: null,
      cryptoNetwork: null,
      cryptoToken: null,
    };
    paymentApi.order.mockResolvedValue({
      ...usdtOrder,
      id: 602,
      outTradeNo: "QR-602",
      paymentType: "alipay",
      qrCode: qrOrder.qrCode,
      cryptoAddress: null,
      cryptoAmount: null,
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <Dialog open>
          <DialogContent>
            <PayStep
              order={qrOrder}
              onRestart={vi.fn()}
              onClose={vi.fn()}
              onOpenOrders={vi.fn()}
            />
          </DialogContent>
        </Dialog>
      </QueryClientProvider>,
    );

    // P2-2: copy payment link under QR
    await user.click(
      await screen.findByRole("button", { name: "复制付款链接" }),
    );
    expect(copyText).toHaveBeenCalledWith("https://qr.alipay.com/bax602");

    await user.click(screen.getByRole("button", { name: "取消订单" }));
    const confirm = await screen.findByRole("dialog", {
      name: "取消这笔订单？",
    });
    await user.click(within(confirm).getByRole("button", { name: "取消订单" }));
    // Stays open while cancel mutation is pending!
    expect(
      screen.getByRole("dialog", { name: "取消这笔订单？" }),
    ).toBeInTheDocument();
    resolveCancel({ alreadyPaid: false });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "取消这笔订单？" }),
      ).toBeNull(),
    );
  });
});

describe("P1-3, P1-7/UX-13, P1-11 & P2-3: Orders search, refund retry, OrderDetailDialog, PaidPanel & ShopOrdersTab", () => {
  it("supports debounced keyword search, shows refund eligibility retry bar, and renders failReason + refund in OrderDetailDialog", async () => {
    const user = userEvent.setup();
    const completedOrder: PaymentOrder = {
      id: 701,
      outTradeNo: "LK701SEARCH",
      amount: 20,
      payAmount: 140,
      feeRate: 0,
      bonusAmount: 0,
      currency: "CNY",
      paymentType: "alipay",
      orderType: "balance",
      status: "COMPLETED",
      createdAt: "2026-12-20T05:00:00Z",
      expiresAt: null,
      paidAt: "2026-12-20T05:01:00Z",
      completedAt: "2026-12-20T05:01:00Z",
      refundAmount: null,
      refundReason: null,
      failReason: "上游通道超时",
      reviewRequired: false,
      coupon: null,
      payUrl: null,
      qrCode: null,
      providerInstanceId: "ali-1",
    };
    paymentApi.myOrders.mockResolvedValue({
      items: [completedOrder],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    paymentApi.refundProviders
      .mockRejectedValueOnce(new Error("providers down"))
      .mockResolvedValue(["ali-1"]);

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <OrdersDialog
          open
          onOpenChange={vi.fn()}
          onResume={vi.fn()}
          onTopUp={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const dialog = await screen.findByTestId("lk-orders-dialog");
    expect(
      await within(dialog).findByText(/失败原因：上游通道超时/),
    ).toBeInTheDocument();
    // P1-3: refund eligibility retry bar
    const retryBar = await within(dialog).findByTestId(
      "lk-refund-eligibility-error",
    );
    await user.click(within(retryBar).getByRole("button", { name: "重试" }));
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "申请退款" }),
      ).toBeInTheDocument(),
    );

    // P1-3: keyword search
    const searchInput = within(dialog).getByLabelText("按订单号搜索");
    await user.type(searchInput, "LK701SEARCH");
    await waitFor(
      () =>
        expect(paymentApi.myOrders).toHaveBeenLastCalledWith(
          expect.objectContaining({ keyword: "LK701SEARCH" }),
          "sub2api.luchi.cc",
        ),
      { timeout: 1500 },
    );

    // P2-3: OrderDetailDialog exposes refund button
    paymentApi.order.mockResolvedValue(completedOrder);
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <OrderDetailDialog
          orderId={701}
          onOpenChange={vi.fn()}
          onResume={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const detailDialog = await screen.findByTestId("lk-order-detail-dialog");
    expect(
      await within(detailDialog).findByRole("button", { name: "申请退款" }),
    ).toBeInTheDocument();
  });

  it("shows post-pay '去开票' CTA in PaidPanel and SMS/guest-orders in ShopOrdersTab", async () => {
    const user = userEvent.setup();
    const intents: unknown[] = [];
    const off = subscribeInvoiceIntent(() => {
      intents.push(takeInvoiceIntent());
    });
    const onClose = vi.fn();
    const paidOrder: CreatedOrder = {
      orderId: 801,
      outTradeNo: "LK801",
      amount: 10,
      payAmount: 70,
      feeRate: 0,
      bonusAmount: 0,
      status: "COMPLETED",
      paymentType: "alipay",
      orderType: "balance",
      currency: "CNY",
      payUrl: null,
      qrCode: null,
      hasCardSecret: false,
      expiresAt: null,
      paymentMode: null,
      cryptoAmount: null,
      cryptoAddress: null,
      cryptoNetwork: null,
      cryptoToken: null,
    };

    const { unmount: unmountPaid } = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <Dialog open>
          <DialogContent>
            <PaidPanel
              order={paidOrder}
              credited
              onClose={onClose}
              onOpenOrders={vi.fn()}
            />
          </DialogContent>
        </Dialog>
      </QueryClientProvider>,
    );

    const goInvoice = await screen.findByRole("button", { name: "去开票" });
    await user.click(goInvoice);
    expect(onClose).toHaveBeenCalled();
    expect(intents).toContainEqual({ source: "gateway", orderId: 801 });
    off();
    unmountPaid();

    // P1-11: ShopOrdersTab SMS activation + multi-product + copy all + guest/orders
    fetchShopBridgeOrders.mockResolvedValue({
      items: [
        {
          orderNo: "SH-SMS-1",
          createdAt: "2026-12-20T01:00:00Z",
          paidAt: "2026-12-20T01:01:00Z",
          status: "completed",
          currency: "CNY",
          totalAmount: 99,
          onlinePaidAmount: 99,
          walletPaidAmount: 0,
          refundedAmount: 0,
          hasRefundRecord: false,
          products: [
            {
              productId: 1,
              slug: "sms-card",
              title: "接码卡",
              quantity: 2,
              unitPrice: 30,
              skuName: null,
            },
            {
              productId: 2,
              slug: "bonus",
              title: "加量包",
              quantity: 1,
              unitPrice: 39,
              skuName: null,
            },
          ],
          fulfillmentPayload: "CODE-1\nCODE-2",
          redemptionUrl: "https://sms.vip996.pro/activate?t=1",
          redemptionKind: "sms",
          invoiceEligible: false,
          invoiceBlockedReason: "",
          invoiceNo: null,
          invoiceStatus: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <ShopOrdersTab onClose={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("接码卡 ×2 / 加量包")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "前往接码激活" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "复制全部卡密（2）" }));
    expect(copyText).toHaveBeenCalledWith("CODE-1\nCODE-2");

    await user.click(screen.getByRole("button", { name: "游客查单" }));
    expect(openExternal).toHaveBeenCalledWith(
      "https://shop.luchi.cc/guest/orders?src=cc&theme=light&lang=zh-CN",
    );
  });
});

describe("P1-5, P1-6, P1-14, P2-1 & UX-09: Invoices pruning, prefill, search, copyText & refund note", () => {
  it("localizes backend English manual-refund notes (P2-1)", () => {
    expect(
      formatFeeRefundNote(t, "automatic refund failed; manual refund required"),
    ).toBe("自动退款失败，已转人工处理");
    expect(formatFeeRefundNote(t, "fee payment provider unavailable")).toBe(
      "自动退款失败，已转人工处理",
    );
  });

  it("uses copyText in InvoiceDetailDialog and copies face amount & feePaymentOrderNo (UX-09, P1-14)", async () => {
    const user = userEvent.setup();
    const inv: Invoice = {
      id: 91,
      invoiceNo: "INV-91",
      sourceType: "shop",
      status: "issued",
      type: "normal",
      entity: "永兴县闪匙互联网店",
      taxLabel: "普票",
      feeRate: 7,
      orderAmount: 100,
      amount: 107,
      fee: 7,
      includeFee: true,
      feePaymentMode: "direct",
      feePaymentOrderNo: "FEE-ORDER-91",
      feePaidAt: "2026-12-20T02:00:00Z",
      feeExpiresAt: null,
      feeRefundedAt: null,
      feeRefundStatus: "none",
      feeRefundRef: null,
      feeRefundNote: null,
      orderCount: 1,
      title: "示例公司",
      taxNo: "91110000MA0012345X",
      itemName: "技术服务费",
      spec: "",
      unit: "",
      remark: "",
      officialNo: "264320000091",
      reason: "",
      files: [],
      issuedAt: "2026-12-20T03:00:00Z",
      closedAt: null,
      createdAt: "2026-12-20T01:00:00Z",
      updatedAt: "2026-12-20T03:00:00Z",
      payUrl: null,
      qrCode: null,
      orders: [],
      externalOrders: [],
    };
    invoicesApi.get.mockResolvedValue(inv);

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <InvoiceDetailDialog
          invoiceId={inv.id}
          summaryRow={inv}
          onClose={vi.fn()}
          onPayFee={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const dialog = await screen.findByTestId("lk-invoice-detail-dialog");
    expect(within(dialog).getByText("FEE-ORDER-91")).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "复制手续费单号" }),
    );
    expect(copyText).toHaveBeenCalledWith("FEE-ORDER-91");
    await user.click(
      within(dialog).getByRole("button", { name: "复制票面金额" }),
    );
    expect(copyText).toHaveBeenCalledWith("107.00");
  });

  it("shows start-date cutoff banner, searches by invoice_no, prunes unavailable orders and preserves batch selection (P1-5, P1-6, P1-14)", async () => {
    const user = userEvent.setup();
    const summary: InvoiceSummary = {
      enabled: true,
      maxOrders: 100,
      balance: 200,
      config: {
        startAt: "2026-12-19T22:27:00+08:00",
        shopStartAt: "2026-12-20T00:00:00+08:00",
        entities: ["永兴县闪匙互联网店"],
        types: ["normal"],
        taxOptions: [{ label: "普票", feeRate: 0 }],
        minAmount: 20,
        items: ["技术服务费"],
        cycleText: "2–3 个工作日",
        notice: "",
      },
    };
    const order1: InvoiceOrder = {
      id: 101,
      outTradeNo: "LK-101",
      paymentType: "alipay",
      orderType: "balance",
      status: "COMPLETED",
      payAmount: 100,
      currency: "CNY",
      createdAt: "2026-12-20T01:00:00Z",
      paidAt: "2026-12-20T01:01:00Z",
      eligible: true,
      blockedReason: "",
      invoiceId: null,
      invoiceNo: null,
      invoiceStatus: null,
    };
    const order2: InvoiceOrder = {
      ...order1,
      id: 102,
      outTradeNo: "LK-102",
      payAmount: 50,
    };
    invoicesApi.summary.mockResolvedValue(summary);
    invoicesApi.listProfiles.mockResolvedValue([]);
    invoicesApi.list.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      pages: 0,
    });
    invoicesApi.orders
      .mockResolvedValueOnce({
        items: [order1, order2],
        total: 2,
        page: 1,
        pageSize: 20,
        pages: 1,
      })
      .mockResolvedValue({
        items: [
          { ...order1, eligible: false, blockedReason: "already_invoiced" },
          order2,
        ],
        total: 2,
        page: 1,
        pageSize: 20,
        pages: 1,
      });
    invoicesApi.create.mockRejectedValueOnce({
      kind: "conflict",
      reason: "INVOICE_ORDER_UNAVAILABLE",
      message: "order unavailable",
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <InvoicesPage />
      </QueryClientProvider>,
    );

    // Start-date cutoff banner
    expect(
      await screen.findByTestId("lk-invoice-start-at-banner"),
    ).toBeInTheDocument();

    // Select both orders and submit -> INVOICE_ORDER_UNAVAILABLE prunes order1 and keeps order2
    await user.click(await screen.findByRole("checkbox", { name: "LK-101" }));
    await user.click(screen.getByRole("checkbox", { name: "LK-102" }));
    await user.click(screen.getByRole("button", { name: "合并开票" }));
    const apply = await screen.findByTestId("lk-invoice-apply-dialog");
    await user.type(within(apply).getByLabelText(/发票抬头/), "测试公司");
    await user.click(within(apply).getByRole("button", { name: "提交审核" }));

    expect(
      await within(apply).findByTestId("lk-invoice-pruned-notice"),
    ).toHaveTextContent(/已自动移除暂不可开票的订单（LK-101）/);

    // Close dialog & test invoice_no search
    await user.click(
      within(apply).getByRole("button", { name: /取消|cancel/i }),
    );
    const search = screen.getByLabelText("按申请单号搜索");
    await user.type(search, "INV-42");
    await waitFor(
      () =>
        expect(invoicesApi.list).toHaveBeenLastCalledWith(
          expect.objectContaining({ invoiceNo: "INV-42" }),
        ),
      { timeout: 1500 },
    );
  });
});

describe("P1-8, P1-9, P1-10 & P2-6: RedeemBox recovery, Subscriptions, Wallet Auto-Credit & Billing status", () => {
  it("handles REDEEM_CODE_ALREADY_REDEEMED_BY_SELF and timeout recovery in RedeemBox, and shows membership guard", async () => {
    const user = userEvent.setup();
    relayAccountApi.redeem
      .mockRejectedValueOnce({
        kind: "conflict",
        reason: "REDEEM_CODE_ALREADY_REDEEMED_BY_SELF",
        status: 409,
        message: "already redeemed by self",
        metadata: { used_at: "2026-12-20T08:00:00Z" },
      })
      .mockRejectedValueOnce({
        kind: "timeout",
        message: "request timed out",
      });
    redeemHistoryApi.history.mockResolvedValue({
      items: [
        {
          id: 11,
          code: "RECOVER-99",
          type: "balance",
          value: 10,
          status: "used",
          usedAt: "2026-12-20T09:00:00Z",
          createdAt: "2026-12-20T09:00:00Z",
          notes: null,
          groupName: null,
          validityDays: 0,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <RedeemBox />
      </QueryClientProvider>,
    );

    expect(
      screen.getByTestId("lk-redeem-membership-guard"),
    ).toBeInTheDocument();
    const input = screen.getByRole("textbox", { name: "兑换码" });
    await user.type(input, "SELF-USED");
    await user.click(screen.getByRole("button", { name: "兑换" }));
    expect(
      await screen.findByTestId("lk-redeem-info-notice"),
    ).toHaveTextContent(/你已于 .* 兑换过该兑换码/);
    expect(input).toHaveValue("");
    expect(screen.queryByRole("alert")).toBeNull();

    // Uncertain timeout verifies against history and recovers cleanly
    await user.type(input, "RECOVER-99");
    await user.click(screen.getByRole("button", { name: "兑换" }));
    expect(
      await screen.findByTestId("lk-redeem-info-notice"),
    ).toHaveTextContent(/核实到该兑换码刚刚已成功入账/);
    expect(input).toHaveValue("");
  });

  it("renders peak rate, description, create-key CTA & rebuy CTA on SubscriptionItem, and full plan metadata in checkout", async () => {
    const user = userEvent.setup();
    const navigated: string[] = [];
    const unprovide = provideAppNavigation((page) => navigated.push(page));
    const activeSub: RelaySubscription = {
      id: 1,
      groupId: 12,
      status: "active",
      startsAt: "2026-12-01T00:00:00Z",
      expiresAt: "2027-12-31T00:00:00Z",
      dailyUsageUsd: 1,
      weeklyUsageUsd: 5,
      monthlyUsageUsd: 10,
      dailyWindowStart: "2026-12-20T00:00:00Z",
      weeklyWindowStart: "2026-12-15T00:00:00Z",
      monthlyWindowStart: "2026-12-01T00:00:00Z",
      group: {
        id: 12,
        name: "Pro 专享",
        platform: "anthropic",
        description: "高优先级独享通道",
        dailyLimitUsd: 20,
        weeklyLimitUsd: 100,
        monthlyLimitUsd: 300,
        rateMultiplier: 0.8,
        peakRateEnabled: true,
        peakStart: "20:00",
        peakEnd: "23:00",
        peakRateMultiplier: 1.2,
      },
    };
    const revokedSub: RelaySubscription = {
      ...activeSub,
      id: 2,
      status: "revoked",
    };

    render(
      <>
        <SubscriptionItem subscription={activeSub} onRenew={vi.fn()} />
        <SubscriptionItem subscription={revokedSub} onRenew={vi.fn()} />
      </>,
    );

    expect(screen.getAllByText("高优先级独享通道").length).toBe(2);
    expect(screen.getAllByText(/峰时 1\.2x（20:00–23:00）/).length).toBe(2);
    expect(
      screen.getByRole("button", { name: "重新购买" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "创建 API Key" }));
    expect(navigated).toEqual(["lkKeys"]);
    expect(takeCreateKeyPayload()).toEqual({ groupId: 12 });
    unprovide();

    // Checkout dialog with full plan metadata + renewal hints + UID note
    subscriptionsApi.list.mockResolvedValue([activeSub]);
    paymentApi.checkoutInfo.mockResolvedValue({
      methods: {
        binance_pay: {
          displayName: "Binance Pay",
          available: true,
          currency: "USD",
          feeRate: 0,
          feeRateMin: null,
          feeRateMax: null,
          singleMin: 0,
          singleMax: 0,
        },
      },
      globalMin: 1,
      globalMax: 5000,
      balanceDisabled: false,
      multiplier: 1,
      globalFeeRate: 0,
      bonusTiers: [],
      bonusNotice: null,
      campaign: null,
      helpText: null,
      plans: [
        {
          id: 10,
          groupId: 12,
          groupPlatform: "anthropic",
          groupName: "Pro 专享",
          rateMultiplier: 0.8,
          peakRateEnabled: true,
          peakStart: "20:00",
          peakEnd: "23:00",
          peakRateMultiplier: 1.2,
          dailyLimitUsd: 20,
          weeklyLimitUsd: 100,
          monthlyLimitUsd: 300,
          supportedModelScopes: ["claude-sonnet", "claude-opus"],
          name: "Pro 月卡",
          description: "包含全部 Claude 旗舰模型",
          productName: "Pro 月卡",
          price: 99,
          originalPrice: 129,
          currency: "CNY",
          validityDays: 30,
          validityUnit: "day",
          effectiveDays: 30,
          features: ["高速专线", "优先队列"],
        },
      ],
      subscriptionUsdToCnyRate: 7.2,
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <SubscriptionCheckoutDialog
          open
          initialGroupId={12}
          onOpenChange={vi.fn()}
          onOrderCreated={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("当前已订阅")).toBeInTheDocument();
    expect(screen.getByText("¥129.00")).toBeInTheDocument();
    expect(screen.getByText("包含全部 Claude 旗舰模型")).toBeInTheDocument();
    expect(screen.getByText("日限 $20.00")).toBeInTheDocument();
    expect(screen.getByText("高速专线")).toBeInTheDocument();
    expect(screen.getByText(/在当前到期时间基础上顺延/)).toBeInTheDocument();
    expect(
      screen.getByText(/提交后将在应用内显示收款 UID/),
    ).toBeInTheDocument();
  });

  it("shows Auto-Credit arrears banner on WalletHero and localized status pill in BillingLedgerDialog (P1-10)", async () => {
    const user = userEvent.setup();
    fetchAutoCredit.mockResolvedValue({
      enabled: true,
      outstanding: 5.5,
      entries: [
        {
          id: 1,
          amount: 5.5,
          status: "pending",
          createdAt: "2026-12-20T01:00:00Z",
          settledAt: null,
        },
      ],
      hasMore: false,
      nextBeforeId: null,
    });
    fetchBalanceEvents.mockResolvedValue({
      items: [
        {
          id: 1,
          type: "balance",
          amount: 10,
          value: 10,
          status: "used",
          code: null,
          notes: "充值",
          groupId: null,
          groupName: null,
          createdAt: "2026-12-20T01:00:00Z",
          usedAt: "2026-12-20T01:00:00Z",
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
      totalRecharged: 10,
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <WalletHero />
      </QueryClientProvider>,
    );

    const banner = await screen.findByTestId("lk-auto-credit-banner");
    expect(banner).toHaveTextContent("$5.50");
    await user.click(
      within(banner).getByRole("button", { name: "查看抵扣记录" }),
    );
    const ledger = await screen.findByTestId("lk-billing-ledger-dialog");
    expect(
      await within(ledger).findByText("已启用自动抵扣"),
    ).toBeInTheDocument();

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <BillingLedgerDialog open onOpenChange={vi.fn()} initialTab="balance" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("已入账")).toBeInTheDocument();
  });
});
