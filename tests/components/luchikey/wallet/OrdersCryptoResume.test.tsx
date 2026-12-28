import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { CreatedOrder, PaymentOrder } from "@/lib/api/relayPayment";
import { rememberPayment } from "@/lib/luchikey/paymentStore";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const paymentApi = vi.hoisted(() => ({
  myOrders: vi.fn(),
  refundProviders: vi.fn(),
  cancel: vi.fn(),
  requestRefund: vi.fn(),
  verify: vi.fn(),
  order: vi.fn(),
}));
const fetchCryptoCheckout = vi.hoisted(() => vi.fn());
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const settingsApi = vi.hoisted(() => ({ openExternal: vi.fn() }));
const account = vi.hoisted(() => ({
  reportError: vi.fn(),
  watchRecharge: vi.fn(),
  stopRechargeWatch: vi.fn(),
}));

vi.mock("@/lib/api/relayPayment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPayment")>()),
  paymentApi,
}));
vi.mock("@/lib/api/relayPaymentCrypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPaymentCrypto")>()),
  fetchCryptoCheckout,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api/settings", () => ({ settingsApi }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useOptionalRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));

import { OrdersDialog } from "@/components/luchikey/wallet/payment/OrdersDialog";
import { PayStep } from "@/components/luchikey/wallet/payment/PayStep";

const usdtOrder = (extra: Partial<PaymentOrder> = {}): PaymentOrder => ({
  id: 88,
  outTradeNo: "LK202612050088",
  amount: 50,
  payAmount: 360,
  feeRate: 0,
  bonusAmount: 0,
  currency: "CNY",
  paymentType: "usdt_trc20",
  orderType: "balance",
  status: "PENDING",
  createdAt: "2026-12-05T10:00:00Z",
  expiresAt: "2099-12-05T10:30:00Z",
  paidAt: null,
  completedAt: null,
  refundAmount: null,
  refundReason: null,
  reviewRequired: false,
  coupon: null,
  payUrl: "https://pay.example.com/checkout/88",
  qrCode: null,
  providerInstanceId: "bepusdt-1",
  ...extra,
});

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  fetchCryptoCheckout.mockReset();
  settingsApi.openExternal.mockReset().mockResolvedValue(undefined);
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "a@b.com", username: "a", role: "user" },
  });
  usageApi.publicSettings.mockReset().mockResolvedValue({
    errorRequestsVisible: false,
    paymentEnabled: true,
    paymentBalanceDisabled: false,
  });
  paymentApi.refundProviders.mockReset().mockResolvedValue([]);
  paymentApi.order.mockReset().mockResolvedValue(usdtOrder());
});

describe("Orders crypto resume", () => {
  it("resumes with address and amount when crypto endpoint succeeds", async () => {
    const order = usdtOrder();
    paymentApi.myOrders.mockResolvedValue({
      items: [order],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    fetchCryptoCheckout.mockResolvedValue({
      orderId: 88,
      outTradeNo: "LK202612050088",
      status: "PENDING",
      network: "TRC20",
      crypto: "USDT",
      address: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
      cryptoAmount: "50.12",
      fiatAmount: "360.00",
      currency: "CNY",
      expiresAt: "2099-12-05T10:30:00Z",
      confirming: false,
      transactionHash: null,
      networkStatus: null,
    });

    const onResume = vi.fn();
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "a@b.com", username: "a", role: "user" },
    });
    render(
      <QueryClientProvider client={client}>
        <OrdersDialog
          open
          onOpenChange={vi.fn()}
          onResume={onResume}
          onTopUp={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const btn = await screen.findByRole("button", { name: "继续支付" });
    const user = userEvent.setup();
    await user.click(btn);
    expect(onResume).toHaveBeenCalledWith(
      expect.objectContaining({
        cryptoAddress: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
        cryptoAmount: "50.12",
      }),
    );
  });

  it("falls back to checkout URL on 404 and PayStep shows warning", async () => {
    const order = usdtOrder();
    paymentApi.myOrders.mockResolvedValue({
      items: [order],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    fetchCryptoCheckout.mockRejectedValue({
      kind: "notFound",
      reason: "ORDER_NOT_FOUND",
      status: 404,
      message: "not found",
    });

    let resumed: CreatedOrder | null = null;
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "a@b.com", username: "a", role: "user" },
    });
    render(
      <QueryClientProvider client={client}>
        <OrdersDialog
          open
          onOpenChange={vi.fn()}
          onResume={(o) => {
            resumed = o;
          }}
          onTopUp={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const btn = await screen.findByRole("button", { name: "继续支付" });
    const user = userEvent.setup();
    await user.click(btn);
    expect(resumed).not.toBeNull();

    render(
      <QueryClientProvider client={client}>
        <Dialog open>
          <DialogContent>
            <PayStep
              order={resumed!}
              onRestart={vi.fn()}
              onClose={vi.fn()}
              onOpenOrders={vi.fn()}
            />
          </DialogContent>
        </Dialog>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText(/为避免转错数量或网络，这里不显示收款地址/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "打开收银台" }),
    ).toBeInTheDocument();
  });

  it("shows checkoutGone and hides resume when 404 and no payUrl", async () => {
    const order = usdtOrder({ payUrl: null });
    paymentApi.myOrders.mockResolvedValue({
      items: [order],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    fetchCryptoCheckout.mockRejectedValue({
      kind: "notFound",
      status: 404,
      message: "not found",
    });

    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "a@b.com", username: "a", role: "user" },
    });
    render(
      <QueryClientProvider client={client}>
        <OrdersDialog
          open
          onOpenChange={vi.fn()}
          onResume={vi.fn()}
          onTopUp={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText("这笔订单的收银台链接已不可用，请取消后重新下单"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "继续支付" })).toBeNull();
  });

  it("does not call crypto endpoint when payment is stored locally", async () => {
    const order = usdtOrder();
    rememberPayment(
      {
        orderId: order.id,
        outTradeNo: order.outTradeNo,
        amount: order.amount,
        payAmount: order.payAmount,
        feeRate: 0,
        bonusAmount: 0,
        status: "PENDING",
        paymentType: "usdt_trc20",
        orderType: "balance",
        currency: "CNY",
        payUrl: null,
        qrCode: null,
        hasCardSecret: false,
        expiresAt: order.expiresAt,
        paymentMode: null,
        cryptoAmount: "50.00",
        cryptoAddress: "TLocalAddr",
        cryptoNetwork: "TRC20",
        cryptoToken: "USDT",
      },
      Date.now(),
      1,
    );
    paymentApi.myOrders.mockResolvedValue({
      items: [order],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });

    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "a@b.com", username: "a", role: "user" },
    });
    render(
      <QueryClientProvider client={client}>
        <OrdersDialog
          open
          onOpenChange={vi.fn()}
          onResume={vi.fn()}
          onTopUp={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByRole("button", { name: "继续支付" });
    expect(fetchCryptoCheckout).not.toHaveBeenCalled();
  });

  it("allows submitting tx hash for expired USDT order when local cache is missing and crypto endpoint returns 404", async () => {
    const expiredOrder = usdtOrder({
      status: "EXPIRED",
      expiresAt: "2020-01-01T00:00:00Z",
      payUrl: null,
    });
    paymentApi.myOrders.mockResolvedValue({
      items: [expiredOrder],
      total: 1,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    fetchCryptoCheckout.mockRejectedValue({
      kind: "notFound",
      status: 404,
      message: "not found",
    });

    const onResume = vi.fn();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <OrdersDialog
          open
          onOpenChange={vi.fn()}
          onResume={onResume}
          onTopUp={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const submitHashBtn = await screen.findByRole("button", {
      name: "补交哈希",
    });
    await user.click(submitHashBtn);
    expect(onResume).toHaveBeenCalledTimes(1);
    const resumedOrder: CreatedOrder = onResume.mock.calls[0][0];
    expect(resumedOrder.orderId).toBe(expiredOrder.id);

    paymentApi.order.mockResolvedValue(expiredOrder);
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <Dialog open onOpenChange={vi.fn()}>
          <DialogContent>
            <PayStep
              order={resumedOrder}
              onRestart={vi.fn()}
              onClose={vi.fn()}
              onOpenOrders={vi.fn()}
            />
          </DialogContent>
        </Dialog>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByPlaceholderText(/交易哈希|0x/i),
    ).toBeInTheDocument();
    expect(settingsApi.openExternal).not.toHaveBeenCalled();
  });
});
