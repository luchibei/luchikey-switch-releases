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
  screen,
  waitFor,
} from "@testing-library/react";
import i18n from "i18next";
import {
  QueryClientProvider,
  type UseQueryResult,
} from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { Invoice } from "@/lib/api/relayInvoices";
import type { UsageStats } from "@/lib/api/relayUsage";
import type { UserCoupon } from "@/lib/api/relayCoupons";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../utils/testQueryClient";

const invoicesApi = vi.hoisted(() => ({
  get: vi.fn(),
  payFee: vi.fn(),
}));
const statusApi = vi.hoisted(() => ({
  v1DegradationChecks: vi.fn(),
}));
const settingsApi = vi.hoisted(() => ({
  openExternal: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("@/lib/api/relayInvoices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayInvoices")>()),
  invoicesApi,
}));
vi.mock("@/lib/api/relayStatus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayStatus")>()),
  statusApi,
}));
vi.mock("@/lib/api/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/settings")>();
  return {
    ...actual,
    settingsApi: {
      ...actual.settingsApi,
      openExternal: settingsApi.openExternal,
    },
  };
});
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: true,
    status: {
      signedIn: true,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "u@example.com", username: "" },
    },
    reportError: vi.fn(),
  }),
  useOptionalRelayAccount: () => null,
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { ProfileSchema } from "@/lib/api/relayProfile";
import { AccountJumpBar } from "@/components/luchikey/accountPage/AccountJumpBar";
import { InvoiceFeePayDialog } from "@/components/luchikey/invoices/InvoiceFeePayDialog";
import { V1DegradationDialog } from "@/components/luchikey/status/V1DegradationDialog";
import { UsageStatTiles } from "@/components/luchikey/usage/UsageStatTiles";
import { CouponCard } from "@/components/luchikey/wallet/coupons/CouponCard";
import { couponSourceLabel } from "@/components/luchikey/wallet/coupons/couponText";
import { AmountField } from "@/components/luchikey/wallet/payment/AmountField";
import { MethodBadge } from "@/components/luchikey/wallet/payment/MethodBadge";

beforeAll(() => {
  for (const lang of ["zh", "zh-TW", "en"] as const) {
    i18n.addResourceBundle(
      lang,
      "translation",
      EDITION_MESSAGES[lang],
      true,
      true,
    );
  }
});

beforeEach(async () => {
  await i18n.changeLanguage("zh");
  invoicesApi.get.mockReset();
  invoicesApi.payFee.mockReset();
  statusApi.v1DegradationChecks.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Cycle 2 frontend live-contract & visual regressions", () => {
  it("P2-4: InvoiceFeePayDialog runs final status check on countdown expiry and keeps manual check button", async () => {
    vi.useFakeTimers();
    const baseNow = new Date("2026-12-20T12:00:00.000Z").getTime();
    vi.setSystemTime(baseNow);

    const invoice: Invoice = {
      id: 77,
      invoiceNo: "INV-2026-0077",
      sourceType: "shop",
      status: "awaiting_fee_payment",
      type: "normal",
      entity: "LuchiKey",
      taxLabel: "1%",
      feeRate: 0.01,
      orderAmount: 100,
      amount: 100,
      fee: 1,
      includeFee: false,
      feePaymentMode: "direct",
      feePaymentOrderNo: "FEE-77",
      feePaidAt: null,
      feeExpiresAt: new Date(baseNow + 2000).toISOString(),
      feeRefundedAt: null,
      feeRefundStatus: "none",
      feeRefundRef: null,
      feeRefundNote: null,
      orderCount: 1,
      title: "测试公司",
      taxNo: "91110000MA0000000X",
      itemName: "云服务费",
      spec: "",
      unit: "",
      remark: "",
      officialNo: "",
      reason: "",
      files: [],
      issuedAt: null,
      closedAt: null,
      createdAt: new Date(baseNow).toISOString(),
      updatedAt: new Date(baseNow).toISOString(),
      payUrl: "https://pay.luchi.cc/checkout/77",
      qrCode: null,
      orders: [],
      externalOrders: [],
    };
    invoicesApi.get.mockResolvedValue({ ...invoice });

    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <InvoiceFeePayDialog
          invoice={invoice}
          onClose={vi.fn()}
          onPaid={vi.fn()}
        />
      </QueryClientProvider>,
    );

    // Advance past countdown expiry
    await act(async () => {
      vi.advanceTimersByTime(3000);
      await Promise.resolve();
    });

    // Final verification request triggered automatically on countdown 0
    expect(invoicesApi.get).toHaveBeenCalledWith(77);
    // Manual check button remains available while status is still awaiting_fee_payment
    const checkBtn = screen.getByRole("button", { name: "我已支付，检查状态" });
    expect(checkBtn).toBeInTheDocument();

    fireEvent.click(checkBtn);
    await act(async () => {
      await Promise.resolve();
    });
    expect(invoicesApi.get).toHaveBeenCalledTimes(2);
  });

  it("P1-2: V1DegradationDialog renders succeeded as ok and shows error_message on failed rows", async () => {
    statusApi.v1DegradationChecks.mockResolvedValue({
      total: 2,
      items: [
        {
          id: 1,
          model: "claude-sonnet-4-6",
          status: "succeeded",
          health: "ok",
          reason: null,
          errorMessage: null,
          latencyMs: 650,
          checkedAt: "2026-12-20T10:00:00Z",
          message: null,
          questionTitle: "Pelican SVG",
          responseBytes: 1200,
        },
        {
          id: 2,
          model: "gpt-5.2",
          status: "failed",
          health: "down",
          reason: null,
          errorMessage: "upstream timeout after 30s",
          latencyMs: 30000,
          checkedAt: "2026-12-20T09:50:00Z",
          message: "upstream timeout after 30s",
          questionTitle: null,
          responseBytes: null,
        },
      ],
    });

    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "u@example.com", username: "" },
    });

    render(
      <QueryClientProvider client={client}>
        <V1DegradationDialog
          open
          locale="zh"
          onOpenChange={vi.fn()}
          item={{
            id: 5,
            name: "Claude Primary",
            provider: "anthropic",
            groupName: "Claude",
            primaryModel: "claude-sonnet-4-6",
            health: "ok",
            primaryLatencyMs: 650,
            primaryPingLatencyMs: 80,
            availability7d: 99.9,
            healthReason: null,
            extraModels: [],
            timeline: [],
            todayCacheRate: null,
            degradationCheckEnabled: true,
            degradationLastCheckedAt: "2026-12-20T10:00:00Z",
          }}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Pelican SVG")).toBeInTheDocument();
    expect(screen.getByText("正常")).toBeInTheDocument();
    expect(screen.queryByText("无流量 / 样本不足")).toBeNull();
    expect(screen.getByText("upstream timeout after 30s")).toBeInTheDocument();
  });

  it("P1-4 (MethodBadge): uses WCAG AA >= 4.5:1 dark fills for alipay, wxpay, and crypto badges and supports compact size=20", () => {
    const { container } = render(
      <div>
        <MethodBadge method="alipay" />
        <MethodBadge method="wxpay" />
        <MethodBadge method="usdt_trc20" />
        <MethodBadge method="alipay" size={20} />
      </div>,
    );
    const badges = container.querySelectorAll(".lk-method-badge");
    expect(badges).toHaveLength(4);
    expect(badges[0].className).toContain("bg-[#1263d6]");
    expect(badges[1].className).toContain("bg-[#047c3d]");
    expect(badges[2].className).toContain("bg-[#1a7d5e]");
    expect(badges[3].className).toContain("h-5 w-5");
  });

  it("P2-5 (AmountField / AmountPresetButton): suppresses noisy duplicate badges on uniform bonus with notice and keeps badges inside corner on tiered bonuses", () => {
    const { container, rerender } = render(
      <AmountField
        currency="CNY"
        globalMin={10}
        globalMax={1000}
        min={10}
        max={1000}
        tiers={[{ minAmount: 0, percent: 10 }]}
        mode="bonus"
        multiplier={1}
        hasBonusNotice
        value=""
        problem={null}
        disabled={false}
        onChange={vi.fn()}
      />,
    );
    // Uniform 10% + top BonusNoticeCard -> no repeated +10% floating badges
    expect(container.textContent).not.toContain("+10%");

    // Tiered bonus -> badges shown tucked inside button corner (right-1.5 top-1, NOT -right-1.5 -top-2)
    rerender(
      <AmountField
        currency="CNY"
        globalMin={10}
        globalMax={1000}
        min={10}
        max={1000}
        tiers={[
          { minAmount: 100, percent: 5 },
          { minAmount: 500, percent: 15 },
        ]}
        mode="bonus"
        multiplier={1}
        hasBonusNotice
        value=""
        problem={null}
        disabled={false}
        onChange={vi.fn()}
      />,
    );
    expect(container.textContent).toContain("+5%");
    expect(container.textContent).toContain("+15%");
    expect(container.innerHTML).not.toContain("-right-1.5");
  });

  it("P2-6 (CouponCard & couponText): localizes campaign/lottery/invite/system and avoids orphan leading dot spans", () => {
    const t = i18n.getFixedT("zh");
    expect(couponSourceLabel(t, "campaign")).toBe("活动赠送");
    expect(couponSourceLabel(t, "lottery")).toBe("抽奖获得");
    expect(couponSourceLabel(t, "invite")).toBe("邀请奖励");
    expect(couponSourceLabel(t, "system")).toBe("系统发放");

    const coupon: UserCoupon = {
      id: 402,
      name: "春日活动券",
      source: "campaign",
      status: "available",
      expiresAt: "2027-01-01T00:00:00Z",
      usedAt: null,
      createdAt: null,
      orderId: null,
      orderStatus: null,
      discountAmount: 0,
      bonusAmount: 0,
      template: {
        name: "春日活动券",
        kind: "fixed",
        currency: "CNY",
        minAmount: 100,
        value: 15,
        maxDiscount: 0,
        stackable: true,
      },
    };
    const { container } = render(<CouponCard coupon={coupon} />);
    expect(container).toHaveTextContent("活动赠送");
    expect(container).not.toHaveTextContent("campaign");
    // No child element starting with "· " that could wrap as a leading orphan dot
    const orphanSpans = Array.from(
      container.querySelectorAll("span, p"),
    ).filter(
      (el) =>
        el.childElementCount === 0 && (el.textContent ?? "").startsWith("· "),
    );
    expect(orphanSpans).toHaveLength(0);
  });

  it("P2-9 (AccountJumpBar): includes QQ binding jump item when enabled and highlights active section", async () => {
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "u@example.com", username: "" },
    });
    client.setQueryData(relayQueryKeys.publicSettings, { mcpEnabled: false });
    client.setQueryData(relayQueryKeys.qqBinding, {
      enabled: true,
      binding: null,
    });

    render(
      <QueryClientProvider client={client}>
        <AccountJumpBar />
      </QueryClientProvider>,
    );

    const qqBtn = await screen.findByRole("button", { name: "QQ 绑定" });
    expect(qqBtn).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "个人资料" })).toHaveAttribute(
      "aria-current",
      "location",
    );

    fireEvent.click(qqBtn);
    await waitFor(() =>
      expect(qqBtn).toHaveAttribute("aria-current", "location"),
    );
  });

  it("P2-3 (UsageStatTiles): uses balanced 240px 3-col grid and stacks cost hints without dangling middle dot", () => {
    const client = createTestQueryClient();
    const query = {
      data: {
        requests: 120,
        inputTokens: 5000,
        outputTokens: 2000,
        cacheCreationTokens: 0,
        cacheReadTokens: 1000,
        totalTokens: 8000,
        standardCost: 137.5,
        actualCost: 48.66,
        averageDurationMs: 1200,
      },
      isError: false,
      isFetching: false,
      refetch: vi.fn(),
    } as unknown as UseQueryResult<UsageStats, unknown>;

    const { container } = render(
      <QueryClientProvider client={client}>
        <UsageStatTiles query={query} />
      </QueryClientProvider>,
    );
    const grid = container.querySelector(".lk-panel.grid") as HTMLElement;
    expect(grid.style.gridTemplateColumns).toContain("240px");
    const standardCostNode = screen.getByText(/标准价/);
    expect(standardCostNode.parentElement?.textContent).not.toContain("·");
  });

  it("P2-3 (Checkin) & P2-7 (usageErrors singular + zh-TW okx_pay): verifies accurate 3-locale copy", async () => {
    for (const lang of ["zh", "zh-TW", "en"] as const) {
      const localT = i18n.getFixedT(lang);
      const devMsg = localT("luchikey.checkinPolicy.blockedDevice");
      const payMsg = localT("luchikey.checkinPolicy.blockedPayment");
      expect(devMsg).not.toMatch(/今日|today/i);
      expect(payMsg).not.toMatch(/今日|today/i);
    }

    const enT = i18n.getFixedT("en");
    expect(
      enT("luchikey.usageErrors.countTitle", { count: 1, formatted: "1" }),
    ).toBe("1 failed request in this period");
    expect(
      enT("luchikey.usageErrors.countTitle", { count: 2, formatted: "2" }),
    ).toBe("2 failed requests in this period");

    const zhTwT = i18n.getFixedT("zh-TW");
    expect(zhTwT("luchikey.pay.method.okx_pay")).toBe("歐易支付（OKX Pay）");
  });

  it("P0-1 (ProfileSchema): reads qq bound status from live nested identities.qq.bound", () => {
    const parsed = ProfileSchema.parse({
      id: 9,
      email: "qq@example.com",
      username: "qq-user",
      role: "user",
      status: "active",
      balance: 10,
      concurrency: 5,
      email_bound: true,
      identities: {
        qq: { bound: true },
        linuxdo: { bound: false },
      },
    });
    expect(parsed.thirdParty.qq).toBe(true);
    expect(parsed.thirdParty.linuxdo).toBe(false);
  });
});
