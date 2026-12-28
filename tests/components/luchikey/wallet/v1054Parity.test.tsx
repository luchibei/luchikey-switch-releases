import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { INVOICES_MESSAGES } from "@/i18n/luchikeyInvoices";
import { PARITY_MESSAGES } from "@/i18n/luchikeyParity";
import type { CheckoutInfo, PaymentOrder } from "@/lib/api/relayPayment";
import {
  amountProblem,
  effectiveMethodLimits,
  isCardMethod,
  isUidTransferMethod,
  quoteTopUp,
} from "@/lib/luchikey/payment";
import { milestoneStates } from "@/components/luchikey/checkin/checkinBoard";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const openShopSsoMock = vi.hoisted(() => vi.fn());
const openExternalMock = vi.hoisted(() => vi.fn());
const relayCallMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
const accountMock = vi.hoisted(() => ({
  signedIn: true,
  status: {
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchi.cc",
    user: { id: 1, email: "user@example.com", username: "u" },
  },
  reportError: vi.fn(),
  watchRecharge: vi.fn(),
  stopRechargeWatch: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/relayAccount")>();
  return {
    ...actual,
    openShopSso: openShopSsoMock,
    relayAccountApi: {
      ...actual.relayAccountApi,
      status: vi.fn().mockResolvedValue(accountMock.status),
      dashboard: vi.fn().mockResolvedValue({
        balance: 0,
        availableBalance: 0,
        activeTemporaryBalance: 0,
        temporaryBalanceExpiresAt: null,
        totalApiKeys: 0,
        activeApiKeys: 0,
        todayRequests: 0,
        todayActualCost: 0,
        totalActualCost: 0,
      }),
      openShopSso: openShopSsoMock,
    },
  };
});
vi.mock("@/lib/api/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/settings")>();
  return {
    ...actual,
    settingsApi: { ...actual.settingsApi, openExternal: openExternalMock },
  };
});
vi.mock("@/lib/api/relayGateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/relayGateway")>();
  return { ...actual, relayCall: relayCallMock };
});
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => accountMock,
  useOptionalRelayAccount: () => accountMock,
  useRelayAccountActions: () => accountMock,
  useRelayErrorReporter: () => (() => accountMock)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast: toastMock }));

import { AmountForm } from "@/components/luchikey/wallet/payment/AmountForm";
import { OrderRow } from "@/components/luchikey/wallet/payment/OrderRow";
import { ShopOrdersTab } from "@/components/luchikey/wallet/payment/ShopOrdersTab";
import { BillingLedgerDialog } from "@/components/luchikey/wallet/BillingLedgerDialog";
import { CheckinMilestones } from "@/components/luchikey/checkin/CheckinMilestones";
import { openShop } from "@/components/luchikey/wallet/openShop";
import {
  clearRedeemFocusIntent,
  takeRedeemCodeRequest,
} from "@/components/luchikey/wallet/redeemIntent";
import {
  clearTicketIdempotencyState,
  ticketsApi,
} from "@/lib/api/relayTickets";

const t = i18n.t.bind(i18n);

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle(
    "zh",
    "translation",
    { luchikey: { ...INVOICES_MESSAGES.zh, ...PARITY_MESSAGES.zh } },
    true,
    true,
  );
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
  }
});

beforeEach(() => {
  openShopSsoMock.mockReset();
  openExternalMock.mockReset().mockResolvedValue(undefined);
  relayCallMock.mockReset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
  clearTicketIdempotencyState();
  clearRedeemFocusIntent();
});

describe("checkinBoard milestone claimed & policy parity (#497 P0-2)", () => {
  it("never marks reached-but-unclaimed milestones as claimed when claimedMilestones is present", () => {
    const states = milestoneStates({
      totalDays: 15,
      claimedMilestones: [7],
      nextMilestoneDays: 26,
    });
    expect(states[0]).toMatchObject({ days: 7, claimed: true, reached: true });
    expect(states[1]).toMatchObject({
      days: 15,
      claimed: false,
      reached: true,
    });
    expect(states[2]).toMatchObject({
      days: 26,
      claimed: false,
      reached: false,
      isNext: true,
    });
  });

  it("renders 50% hybrid policy card and reached-unclaimed cap state", () => {
    render(
      <CheckinMilestones
        locale="zh"
        status={{
          currentDate: "2026-12-20",
          wheel: [{ reward: 0.5, weight: 100 }],
          today: {
            id: 1,
            signedDate: "2026-12-20",
            dailyReward: 0,
            drawnDailyReward: 0.5,
            milestoneDays: null,
            milestoneReward: null,
            totalReward: 0,
            expiresAt: "2026-12-27T00:00:00Z",
          },
          totalDays: 15,
          nextMilestoneDays: 26,
          weekRecords: [],
          claimedMilestones: [7],
          temporaryExpiresAt: "2026-12-27T00:00:00Z",
          policy: {
            enforced: true,
            hybridEnabled: true,
            matchPercent: 50,
            hybridRemainingCapUsd: 12.5,
            netPaidCny: 30,
            minNetPaidCny: 20,
            lifetimeCapPercent: 50,
            lifetimeCapUsd: 25,
            lifetimeGrantedUsd: 10,
            remainingLifetimeUsd: 15,
            recentUsageUsd: 3,
            recentUsageMinUsd: 1,
            recentUsageWindowDays: 7,
            recentUsageQualifies: true,
            milestones: [
              {
                days: 7,
                standardReward: 1,
                desiredReward: 1,
                reward: 1,
                reached: true,
                claimed: true,
                paidEligible: true,
                fallback: false,
                capLimited: false,
              },
              {
                days: 15,
                standardReward: 2,
                desiredReward: 2,
                reward: 0,
                reached: true,
                claimed: false,
                paidEligible: true,
                fallback: false,
                capLimited: true,
              },
              {
                days: 26,
                standardReward: 5,
                desiredReward: 5,
                reward: 5,
                reached: false,
                claimed: false,
                paidEligible: true,
                fallback: false,
                capLimited: false,
              },
            ],
          },
        }}
      />,
    );

    expect(screen.getByTestId("lk-checkin-policy")).toHaveTextContent(
      "50% 混合额度匹配",
    );
    expect(screen.getByText("受上限限制")).toBeInTheDocument();
  });
});

describe("AmountForm global clamping & UID browser fallback (#497 P0-5)", () => {
  it("intersects method limits with globalMin/globalMax and routes binance_uid/okx_uid to browser", () => {
    const limits = effectiveMethodLimits(
      { singleMin: 10, singleMax: 5000 },
      { globalMin: 50, globalMax: 200 },
    );
    expect(limits).toEqual({ min: 50, max: 200 });

    const method = {
      currency: "CNY",
      feeRate: 0,
      feeRateMin: null,
      feeRateMax: null,
      singleMin: 10,
      singleMax: 5000,
    };
    const quoteOver = quoteTopUp({
      amount: 300,
      method,
      tiers: [],
      multiplier: 1,
      mode: "bonus",
      globalFeeRate: 0,
    });
    expect(
      amountProblem(300, method, quoteOver, { globalMin: 50, globalMax: 200 }),
    ).toEqual({ kind: "tooHigh", max: 200 });

    expect(isCardMethod("binance_uid")).toBe(false);
    expect(isCardMethod("okx_uid")).toBe(false);
    expect(isUidTransferMethod("binance_uid")).toBe(true);
    expect(isUidTransferMethod("okx_uid")).toBe(true);
    expect(isCardMethod("alipay")).toBe(false);
  });

  it("clamps AmountForm presets and rejects amounts above globalMax even when method.singleMax is larger", async () => {
    const user = userEvent.setup();
    const info: CheckoutInfo = {
      methods: {
        alipay: {
          displayName: "支付宝",
          available: true,
          currency: "CNY",
          feeRate: 0,
          feeRateMin: null,
          feeRateMax: null,
          singleMin: 10,
          singleMax: 5000,
        },
      },
      globalMin: 50,
      globalMax: 200,
      balanceDisabled: false,
      multiplier: 1,
      globalFeeRate: 0,
      bonusTiers: [],
      bonusMode: "bonus",
      bonusNotice: null,
      campaign: null,
      helpText: null,
      helpImage: null,
      plans: [],
      subscriptionUsdToCnyRate: 0,
    };

    relayCallMock.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      pages: 0,
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <Dialog open>
          <DialogContent>
            <AmountForm
              info={info}
              configMode="bonus"
              onCreated={vi.fn()}
              onClose={vi.fn()}
              onCreatingChange={vi.fn()}
              onOpenOrders={vi.fn()}
            />
          </DialogContent>
        </Dialog>
      </QueryClientProvider>,
    );

    // 快捷金额不应包含超出 globalMax=200 的 ¥500
    expect(screen.queryByRole("button", { name: /^¥500/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^¥200/ })).toBeInTheDocument();

    const input = screen.getByPlaceholderText("¥50 – ¥200");
    await user.clear(input);
    await user.type(input, "300");

    expect(await screen.findByRole("alert")).toHaveTextContent(/200/);
  });
});

describe("OrderRow invoice_fee refund suppression (#497 P0-5)", () => {
  it("hides refund & normal invoice ticket actions on invoice_fee orders and links to invoices", async () => {
    const user = userEvent.setup();
    const onOpenInvoices = vi.fn();
    const onRefund = vi.fn();
    const onTicket = vi.fn();

    const feeOrder: PaymentOrder = {
      id: 901,
      outTradeNo: "FEE20261220001",
      amount: 0,
      payAmount: 7.53,
      feeRate: 0,
      bonusAmount: 0,
      currency: "CNY",
      paymentType: "alipay",
      orderType: "invoice_fee",
      invoiceId: 88,
      invoiceNo: "INV202612200001",
      status: "COMPLETED",
      createdAt: "2026-12-20T03:00:00Z",
      expiresAt: null,
      paidAt: "2026-12-20T03:01:00Z",
      completedAt: "2026-12-20T03:01:00Z",
      refundAmount: null,
      refundReason: null,
      reviewRequired: false,
      coupon: null,
      payUrl: null,
      qrCode: null,
      providerInstanceId: "alipay-1",
    };

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <ul>
          <OrderRow
            order={feeOrder}
            canRefund={true}
            onOpenInvoices={onOpenInvoices}
            onResume={vi.fn()}
            onRefund={onRefund}
            onTicket={onTicket}
            onCancellingChange={vi.fn()}
          />
        </ul>
      </QueryClientProvider>,
    );

    expect(
      screen.getByText("开票服务费 · INV202612200001"),
    ).toBeInTheDocument();
    // 严格禁止显示退款与「开票 / 售后」工单
    expect(screen.queryByRole("button", { name: "申请退款" })).toBeNull();
    expect(screen.queryByRole("button", { name: "开票 / 售后" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "查看发票" }));
    expect(onOpenInvoices).toHaveBeenCalledWith({
      invoiceId: 88,
      invoiceNo: "INV202612200001",
    });
    expect(onRefund).not.toHaveBeenCalled();
  });

  it("formats invoice_fee refundAmount in CNY instead of USD (W-P0-4)", () => {
    const refundedFeeOrder: PaymentOrder = {
      id: 902,
      outTradeNo: "FEE20261220002",
      amount: 0,
      payAmount: 7,
      feeRate: 0,
      bonusAmount: 0,
      currency: "CNY",
      amountCurrency: "CNY",
      paymentType: "alipay",
      orderType: "invoice_fee",
      invoiceId: 89,
      invoiceNo: "INV202612200002",
      status: "REFUNDED",
      createdAt: "2026-12-20T03:00:00Z",
      expiresAt: null,
      paidAt: "2026-12-20T03:01:00Z",
      completedAt: "2026-12-20T03:01:00Z",
      refundAmount: 7,
      refundReason: null,
      reviewRequired: false,
      coupon: null,
      payUrl: null,
      qrCode: null,
      providerInstanceId: "alipay-1",
    };

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <ul>
          <OrderRow
            order={refundedFeeOrder}
            canRefund={false}
            onResume={vi.fn()}
            onRefund={vi.fn()}
            onTicket={null}
            onCancellingChange={vi.fn()}
          />
        </ul>
      </QueryClientProvider>,
    );

    expect(screen.getByText(/已退 ¥7\.00/)).toBeInTheDocument();
    expect(screen.queryByText(/已退 \$7\.00/)).toBeNull();
  });
});

describe("Shop SSO (#497 P0-3) & Ticket Idempotency-Key (#497 P1-4)", () => {
  it("uses openShopSso first and falls back to plain shop URL when SSO fails", async () => {
    openShopSsoMock.mockResolvedValueOnce(undefined);
    openShop(t, "zh", "https://sub2api.luchi.cc");
    await waitFor(() =>
      expect(openShopSsoMock).toHaveBeenCalledWith("light", "zh-CN"),
    );
    expect(openExternalMock).not.toHaveBeenCalled();

    openShopSsoMock.mockRejectedValueOnce(new Error("not signed in"));
    openShop(t, "en", "https://sub2api.luchi.cc");
    await waitFor(() =>
      expect(openExternalMock).toHaveBeenCalledWith(
        "https://shop.luchi.cc/?src=cc&theme=light&lang=en-US",
      ),
    );
  });

  it("reuses UUID Idempotency-Key on unsettled ticket create retries and rotates after business error", async () => {
    const ticketDetail = {
      ticket: {
        id: 1,
        category: "账户与充值",
        title: "测试",
        status: "pending",
        messageCount: 1,
        lastMessageAt: "2026-12-20T00:00:00Z",
        lastFromStaff: false,
        unread: false,
        createdAt: "2026-12-20T00:00:00Z",
        closedAt: null,
        closedBy: null,
      },
      messages: [],
    };
    relayCallMock
      .mockRejectedValueOnce({ kind: "timeout", message: "timeout" })
      .mockRejectedValueOnce({
        kind: "invalidRequest",
        reason: "SUPPORT_TICKET_TITLE_TOO_LONG",
        message: "too long",
      })
      .mockResolvedValueOnce(ticketDetail);

    const payload = { category: "账户与充值", title: "测试", body: "内容" };
    await expect(ticketsApi.create(payload)).rejects.toMatchObject({
      kind: "timeout",
    });
    const key1 = relayCallMock.mock.calls[0][2].idempotencyKey;
    expect(key1).toMatch(/^[0-9a-f-]{36}$/i);

    await expect(ticketsApi.create(payload)).rejects.toMatchObject({
      reason: "SUPPORT_TICKET_TITLE_TOO_LONG",
    });
    const key2 = relayCallMock.mock.calls[1][2].idempotencyKey;
    expect(key2).toBe(key1);

    await ticketsApi.create(payload);
    const key3 = relayCallMock.mock.calls[2][2].idempotencyKey;
    expect(key3).not.toBe(key1);
  });
});

describe("BillingLedgerDialog valid backend event filters & concurrency formatting", () => {
  it("uses only valid sub2api balance-event types and formats concurrency events as integers", async () => {
    const user = userEvent.setup();
    relayCallMock.mockResolvedValue({
      items: [
        {
          id: 1,
          type: "balance",
          amount: 12.5,
          value: 12.5,
          status: "used",
          code: null,
          notes: "支付宝充值",
          groupId: null,
          groupName: null,
          createdAt: "2026-12-20T01:00:00Z",
          usedAt: "2026-12-20T01:00:00Z",
        },
        {
          id: 2,
          type: "admin_concurrency",
          amount: 5,
          value: 5,
          status: "used",
          code: null,
          notes: "提额",
          groupId: null,
          groupName: null,
          createdAt: "2026-12-20T02:00:00Z",
          usedAt: "2026-12-20T02:00:00Z",
        },
      ],
      total: 2,
      page: 1,
      pageSize: 20,
      pages: 1,
      totalRecharged: 12.5,
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <BillingLedgerDialog open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("+$12.50")).toBeInTheDocument();
    expect(screen.getByText("+5")).toBeInTheDocument();
    expect(screen.queryByText("+$5.00")).toBeNull();
    expect(screen.getByText("管理员并发")).toBeInTheDocument();

    // Click valid backend filter "管理员调额" -> sends type="admin_balance"
    await user.click(screen.getByRole("button", { name: "管理员调额" }));
    await waitFor(() =>
      expect(relayCallMock).toHaveBeenCalledWith(
        "user.balanceEvents",
        expect.anything(),
        { query: { page: "1", page_size: "20", type: "admin_balance" } },
      ),
    );
  });

  it("shows inline error + retry when refresh fails with non-empty billing list (W-P1-6)", async () => {
    const user = userEvent.setup();
    relayCallMock
      .mockResolvedValueOnce({
        items: [
          {
            id: 1,
            type: "balance",
            amount: 12.5,
            value: 12.5,
            status: "used",
            code: null,
            notes: "支付宝充值",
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
        totalRecharged: 12.5,
      })
      .mockRejectedValueOnce({ kind: "unexpectedResponse", message: "boom" })
      .mockResolvedValueOnce({
        items: [
          {
            id: 1,
            type: "balance",
            amount: 12.5,
            value: 12.5,
            status: "used",
            code: null,
            notes: "支付宝充值",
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
        totalRecharged: 12.5,
      });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <BillingLedgerDialog open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("+$12.50")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("账单加载失败");

    await user.click(screen.getByRole("button", { name: "common.retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});

describe("ShopOrdersTab localized statuses, 503 degradation, and safe multi-code/external activation", () => {
  it("renders localized statuses, splits multi-line balance codes, and gates external redemption kinds safely", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    relayCallMock.mockResolvedValue({
      items: [
        {
          orderNo: "SH-BAL-1",
          createdAt: "2026-12-20T01:00:00Z",
          paidAt: "2026-12-20T01:01:00Z",
          status: "delivered",
          currency: "CNY",
          totalAmount: 100,
          onlinePaidAmount: 100,
          walletPaidAmount: 0,
          refundedAmount: 0,
          hasRefundRecord: false,
          products: [
            {
              productId: 1,
              slug: "card",
              title: "官方充值卡",
              quantity: 2,
              unitPrice: 50,
              skuName: null,
            },
          ],
          fulfillmentPayload: "CARD-AAA-1111\nCARD-BBB-2222",
          redemptionUrl: null,
          redemptionKind: null,
          invoiceEligible: true,
          invoiceBlockedReason: "",
          invoiceNo: null,
          invoiceStatus: null,
        },
        {
          orderNo: "SH-RC-2",
          createdAt: "2026-12-20T02:00:00Z",
          paidAt: "2026-12-20T02:01:00Z",
          status: "completed",
          currency: "CNY",
          totalAmount: 140,
          onlinePaidAmount: 140,
          walletPaidAmount: 0,
          refundedAmount: 0,
          hasRefundRecord: false,
          products: [
            {
              productId: 2,
              slug: "claude-pro",
              title: "Claude Pro 官方代充",
              quantity: 1,
              unitPrice: 140,
              skuName: null,
            },
          ],
          fulfillmentPayload: "RC-CLAUDE-999",
          redemptionUrl:
            "https://recharge.example.com/?lang=zh#product=claude&card=RC-CLAUDE-999",
          redemptionKind: "recharge_card",
          invoiceEligible: true,
          invoiceBlockedReason: "",
          invoiceNo: null,
          invoiceStatus: null,
        },
        {
          orderNo: "SH-REF-3",
          createdAt: "2026-12-20T03:00:00Z",
          paidAt: "2026-12-20T03:01:00Z",
          status: "partially_refunded",
          currency: "CNY",
          totalAmount: 68,
          onlinePaidAmount: 68,
          walletPaidAmount: 0,
          refundedAmount: 20,
          hasRefundRecord: true,
          products: [
            {
              productId: 3,
              slug: "sms-vip",
              title: "接码会员卡",
              quantity: 1,
              unitPrice: 68,
              skuName: null,
            },
          ],
          fulfillmentPayload: "SMS-ACTIVATION-777",
          redemptionUrl: "https://activate.example.com/redeem?token=abc",
          redemptionKind: "sms_vip996",
          invoiceEligible: false,
          invoiceBlockedReason: "",
          invoiceNo: null,
          invoiceStatus: null,
        },
      ],
      total: 3,
      page: 1,
      pageSize: 20,
      pages: 1,
    });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <ShopOrdersTab onClose={onClose} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("已发货")).toBeInTheDocument();
    expect(screen.getByText("已完成")).toBeInTheDocument();
    expect(screen.getByText("部分退款")).toBeInTheDocument();
    expect(screen.queryByText("delivered")).toBeNull();
    expect(screen.queryByText("completed")).toBeNull();
    expect(screen.queryByText("partially_refunded")).toBeNull();
    // Refunded amount displayed for partially_refunded order
    expect(screen.getByText("已退 ¥20.00")).toBeInTheDocument();

    // Card codes are masked by default and gated to fulfilled orders (SH-REF-3 never renders SMS-ACTIVATION-777)
    expect(screen.queryByText("CARD-AAA-1111")).toBeNull();
    expect(screen.queryByText("SMS-ACTIVATION-777")).toBeNull();
    const revealBtns = screen.getAllByRole("button", { name: "显示卡密" });
    expect(revealBtns).toHaveLength(3);
    for (const btn of revealBtns) {
      await user.click(btn);
    }
    expect(screen.getByText("CARD-AAA-1111")).toBeInTheDocument();
    expect(screen.getByText("CARD-BBB-2222")).toBeInTheDocument();
    expect(screen.getByText("RC-CLAUDE-999")).toBeInTheDocument();
    expect(screen.queryByText("SMS-ACTIVATION-777")).toBeNull();

    const redeemBtns = screen.getAllByRole("button", { name: "一键兑换" });
    expect(redeemBtns).toHaveLength(2);

    await user.click(redeemBtns[1]);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(takeRedeemCodeRequest()).toBe("CARD-BBB-2222");

    // Only fulfilled (completed/delivered) external order renders "前往充值激活" (not partially_refunded)
    expect(screen.getByText("官方充值卡 ×2")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "复制全部卡密（2）" }),
    ).toBeInTheDocument();
    const activationBtns = screen.getAllByRole("button", {
      name: "前往充值激活",
    });
    expect(activationBtns).toHaveLength(1);
    await user.click(activationBtns[0]);
    expect(openExternalMock).toHaveBeenCalledWith(
      "https://recharge.example.com/?lang=zh#product=claude&card=RC-CLAUDE-999",
    );

    // openExternal error shows toast instead of failing silently
    openExternalMock.mockRejectedValueOnce(new Error("blocked"));
    await user.click(activationBtns[0]);
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        expect.stringContaining("无法打开激活链接"),
      ),
    );
  });

  it("maps paid to 待发货, shows walletPaid, supports invoicableOnly filter, and surfaces inline retry error (W-P1-2, W-P2-3)", async () => {
    const user = userEvent.setup();
    relayCallMock
      .mockResolvedValueOnce({
        items: [
          {
            orderNo: "SH-PAID-1",
            createdAt: "2026-12-20T01:00:00Z",
            paidAt: "2026-12-20T01:01:00Z",
            status: "paid",
            currency: "CNY",
            totalAmount: 100,
            onlinePaidAmount: 70,
            walletPaidAmount: 30,
            refundedAmount: 0,
            hasRefundRecord: false,
            products: [
              {
                productId: 1,
                slug: "card",
                title: "待发货订单",
                quantity: 1,
                unitPrice: 100,
                skuName: null,
              },
            ],
            fulfillmentPayload: "SECRET-SHOULD-NOT-SHOW",
            redemptionUrl: null,
            redemptionKind: null,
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
      })
      .mockRejectedValueOnce({ kind: "unexpectedResponse", message: "boom" })
      .mockResolvedValueOnce({
        items: [],
        total: 0,
        page: 1,
        pageSize: 20,
        pages: 0,
      });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <ShopOrdersTab onClose={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("待发货")).toBeInTheDocument();
    expect(screen.getByText("钱包支付 ¥30.00")).toBeInTheDocument();
    // paid (not delivered/completed) never exposes fulfillment payload
    expect(screen.queryByText("显示卡密")).toBeNull();
    expect(screen.queryByText("SECRET-SHOULD-NOT-SHOW")).toBeNull();
    // Copy-order button carries accessible action label
    expect(
      screen.getByRole("button", { name: "复制订单号 SH-PAID-1" }),
    ).toBeInTheDocument();

    // Refresh failure with non-empty list shows inline alert + retry
    await user.click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "商店订单加载失败",
    );

    // Filter chip triggers invoicable_only query param
    await user.click(screen.getByRole("button", { name: "仅看可开票" }));
    await waitFor(() =>
      expect(relayCallMock).toHaveBeenCalledWith(
        "shopBridge.orders",
        expect.anything(),
        { query: { page: "1", page_size: "20", invoicable_only: "true" } },
      ),
    );
  });

  it("renders graceful degraded card with direct-shop guidance on 503 SHOP_BRIDGE_UNAVAILABLE", async () => {
    const user = userEvent.setup();
    relayCallMock.mockRejectedValue({
      kind: "server",
      status: 503,
      reason: "SHOP_BRIDGE_UNAVAILABLE",
      message: "shop bridge down",
    });
    openShopSsoMock.mockResolvedValueOnce(undefined);

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <ShopOrdersTab onClose={vi.fn()} />
      </QueryClientProvider>,
    );

    const card = await screen.findByTestId("lk-shop-orders-unavailable");
    expect(card).toHaveTextContent("官方代充商店服务暂时不可用");
    expect(card).toHaveTextContent("查看历史订单");
    expect(screen.queryByRole("alert")).toBeNull();

    await user.click(screen.getByRole("button", { name: "前往官方商店" }));
    await waitFor(() =>
      expect(openShopSsoMock).toHaveBeenCalledWith("light", "zh-CN"),
    );
  });

  it("remasks card code when refresh replaces the fulfillment payload at the same index", async () => {
    const user = userEvent.setup();
    const baseOrder = {
      orderNo: "SH-REVEAL-1",
      createdAt: "2026-12-20T00:00:00Z",
      paidAt: "2026-12-20T00:00:00Z",
      status: "delivered",
      currency: "CNY",
      totalAmount: 10,
      onlinePaidAmount: 10,
      walletPaidAmount: 0,
      refundedAmount: 0,
      hasRefundRecord: false,
      products: [
        {
          productId: 1,
          slug: "card",
          title: "Card",
          quantity: 1,
          unitPrice: 10,
          skuName: null,
        },
      ],
      redemptionUrl: null,
      redemptionKind: null,
      invoiceEligible: false,
      invoiceBlockedReason: "",
      invoiceNo: null,
      invoiceStatus: null,
    };
    relayCallMock
      .mockResolvedValueOnce({
        items: [{ ...baseOrder, fulfillmentPayload: "CODE-OLD-1111" }],
        total: 1,
        page: 1,
        pageSize: 20,
        pages: 1,
      })
      .mockResolvedValueOnce({
        items: [{ ...baseOrder, fulfillmentPayload: "CODE-NEW-2222" }],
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

    await user.click(await screen.findByRole("button", { name: "显示卡密" }));
    expect(screen.getByText("CODE-OLD-1111")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => {
      expect(screen.queryByText("CODE-OLD-1111")).toBeNull();
      expect(screen.queryByText("CODE-NEW-2222")).toBeNull();
      expect(screen.getByRole("button", { name: "显示卡密" })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
    });
  });
});
