import { readFileSync } from "node:fs";
import path from "node:path";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { FIELD_CLASS, MemberCardMeter } from "@/components/luchikey/kit";
import { CheckinMilestones } from "@/components/luchikey/checkin/CheckinMilestones";
import { CopyValueButton } from "@/components/luchikey/keys/CopyValueButton";
import { GroupQuickChange } from "@/components/luchikey/keys/GroupQuickChange";
import { GroupSelector } from "@/components/luchikey/keys/GroupSelector";
import { V1DegradationDialog } from "@/components/luchikey/status/V1DegradationDialog";
import { V2BootstrapBanner } from "@/components/luchikey/status/V2BootstrapBanner";
import { V2MatrixControls } from "@/components/luchikey/status/V2MatrixControls";
import { AffiliateUnlockProgress } from "@/components/luchikey/wallet/affiliateSections";
import { AmountField } from "@/components/luchikey/wallet/payment/AmountField";
import { OrderFilterBar } from "@/components/luchikey/wallet/payment/OrderFilterBar";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import type { CheckinStatus } from "@/lib/api/relayCheckin";
import { statusApi } from "@/lib/api/relayStatus";
import { createTestQueryClient } from "../../utils/testQueryClient";

const mocks = vi.hoisted(() => ({
  copyText: vi.fn().mockResolvedValue(undefined),
  copySecret: vi.fn().mockResolvedValue({
    protection: "protected",
    clearAfterSecs: 60,
  }),
  account: {
    signedIn: false,
    loading: true,
    status: undefined,
    openLogin: vi.fn(),
    signOut: vi.fn(),
    reportError: vi.fn(),
  },
}));

vi.mock("@/lib/clipboard", () => ({
  copyText: (...args: unknown[]) => mocks.copyText(...args),
}));

vi.mock("@/lib/luchikey/secretClipboard", () => ({
  copySecret: (...args: unknown[]) => mocks.copySecret(...args),
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => mocks.account,
  useOptionalRelayAccount: () => mocks.account,
  useRelayAccountActions: () => mocks.account,
  useRelayErrorReporter: () => mocks.account.reportError,
  useRelayTransientState: () => ({
    loginOpen: false,
    loginNotice: null,
    gatewayError: null,
  }),
}));

vi.mock("@/components/luchikey/account/queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/luchikey/account/queries")
  >()),
  useRelaySignedIn: () => mocks.account.signedIn,
  useRelayKeys: () => ({ data: undefined, isLoading: false, isError: false }),
  useRelayGroups: () => ({ data: undefined, isLoading: false, isError: false }),
  usePublicSettings: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    isSuccess: false,
  }),
}));

vi.mock("@/components/luchikey/account/subscriptionQueries", () => ({
  useSubscriptions: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    isSuccess: false,
  }),
}));

import { AccountUsagePage } from "@/components/luchikey/usage/AccountUsagePage";

const ROOT = path.resolve(__dirname, "../../..");
const readSrc = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const SAMPLE_GROUP: RelayGroup = {
  id: 3,
  name: "Claude 标准",
  description: "",
  platform: "anthropic",
  rateMultiplier: 1,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
};

const SAMPLE_KEY: RelayApiKey = {
  id: 1,
  key: "sk-test-1234",
  name: "主力 Key",
  groupId: 3,
  groupIds: [3],
  status: "active",
  quota: 0,
  quotaUsed: 0,
  expiresAt: null,
  rateLimit5h: 0,
  usage5h: 0,
  reset5hAt: null,
  rateLimit1d: 0,
  usage1d: 0,
  rateLimit7d: 0,
  usage7d: 0,
  group: SAMPLE_GROUP,
};

const SAMPLE_CHECKIN: CheckinStatus = {
  currentDate: "2026-12-20",
  wheel: [],
  today: null,
  totalDays: 13,
  nextMilestoneDays: 15,
  weekRecords: [],
  temporaryExpiresAt: "2026-12-27T00:00:00Z",
};

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
});

beforeEach(() => {
  mocks.copyText.mockClear();
  mocks.copySecret.mockClear();
  mocks.account.signedIn = false;
  mocks.account.loading = true;
});

describe("v1.0.72 LuchiKey UI & Motion polish (A1/A2/A3/A9/A10/#2)", () => {
  it("A1: GroupQuickChange Popover uses --lk-raised instead of constant-white --lk-paper", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <GroupQuickChange
          apiKey={SAMPLE_KEY}
          groups={[SAMPLE_GROUP]}
          inUseBy={[]}
        >
          Claude 标准
        </GroupQuickChange>
      </QueryClientProvider>,
    );
    await user.click(
      screen.getByRole("button", { name: "更换「主力 Key」的分组" }),
    );
    const popover = document.querySelector(
      "[data-radix-popper-content-wrapper] > div",
    );
    expect(popover?.className).toContain("bg-[var(--lk-raised)]");
    expect(popover?.className).not.toContain("bg-[var(--lk-paper)]");
  });

  it("A2 + A3: FIELD_CLASS includes border and all 11 custom controls use --lk-control-border", () => {
    expect(FIELD_CLASS).toMatch(
      /\bborder\s+border-\[color:var\(--lk-control-border\)\]/,
    );

    // AmountField has --lk-control-border + focus:border-ring + aria-[invalid=true]:border-danger
    render(
      <AmountField
        currency="CNY"
        globalMin={10}
        globalMax={5000}
        min={10}
        max={5000}
        tiers={[]}
        mode="bonus"
        multiplier={1}
        value=""
        problem="请输入金额"
        disabled={false}
        onChange={vi.fn()}
      />,
    );
    const amountInput = screen.getByRole("textbox", { name: "金额（CNY）" });
    expect(amountInput.className).toContain(
      "border-[color:var(--lk-control-border)]",
    );
    expect(amountInput.className).toContain("focus:border-ring");
    expect(amountInput.className).toContain(
      "aria-[invalid=true]:border-danger",
    );

    // GroupSelector unselected radio circle uses --lk-control-border
    const { container: groupContainer } = render(
      <GroupSelector
        groups={[SAMPLE_GROUP, { ...SAMPLE_GROUP, id: 4, name: "GPT 通用" }]}
        value="3"
        onChange={vi.fn()}
      />,
    );
    const unselectedBtn = groupContainer.querySelector(
      '[data-testid="lk-group-option-4"]',
    );
    const circle = unselectedBtn?.querySelector('span[aria-hidden="true"]');
    expect(circle?.className).toContain(
      "border-[color:var(--lk-control-border)]",
    );

    // V2MatrixControls & OrderFilterBar triggers use --lk-control-border
    render(
      <V2MatrixControls
        groupBy="platform_group"
        onGroupByChange={vi.fn()}
        mode="overall"
        onModeChange={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("combobox", { name: "展示维度" }).className,
    ).toContain("border-[color:var(--lk-control-border)]");

    render(
      <OrderFilterBar
        filter=""
        onFilterChange={vi.fn()}
        refreshing={false}
        onRefresh={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("combobox", { name: "更多状态" }).className,
    ).toContain("border-[color:var(--lk-control-border)]");

    // Verify remaining A3 files use --lk-control-border
    for (const rel of [
      "src/components/luchikey/wallet/RedeemBox.tsx",
      "src/components/luchikey/hub/AllFeaturesPage.tsx",
      "src/components/luchikey/prices/PriceFilters.tsx",
      "src/components/luchikey/prices/AvailableChannelsView.tsx",
      "src/components/luchikey/invoices/InvoicesPage.tsx",
      "src/components/luchikey/status/V1DegradationDialog.tsx",
    ]) {
      expect(readSrc(rel), rel).toContain(
        "border-[color:var(--lk-control-border)]",
      );
    }
  });

  it("A10: migrates all 5 native <select> elements to Radix <Select>", () => {
    for (const rel of [
      "src/components/luchikey/invoices/InvoiceApplyDialog.tsx",
      "src/components/luchikey/invoices/InvoicesPage.tsx",
      "src/components/luchikey/lottery/LotteryRecords.tsx",
      "src/components/luchikey/status/V1DegradationDialog.tsx",
      "src/components/luchikey/wallet/coupons/CouponUsageDialog.tsx",
    ]) {
      const src = readSrc(rel);
      expect(src, `${rel} should not contain native <select>`).not.toMatch(
        /<select\b/,
      );
      expect(src, `${rel} should use Radix SelectTrigger`).toContain(
        "<SelectTrigger",
      );
    }
  });

  it("A10: renders GPU scaleX + origin-left + motion-safe:transition-transform on progress bars", () => {
    const { container: meterContainer } = render(
      <MemberCardMeter percent={42} label="订阅额度" />,
    );
    const meterFill = meterContainer.querySelector(
      '[role="progressbar"] > span',
    ) as HTMLElement;
    expect(meterFill.style.transform).toBe("scaleX(0.42)");
    expect(meterFill.className).toContain("origin-left");
    expect(meterFill.className).toContain("motion-safe:transition-transform");

    const { container: checkinContainer } = render(
      <CheckinMilestones status={SAMPLE_CHECKIN} locale="zh" />,
    );
    const checkinFill = checkinContainer.querySelector(
      '[role="meter"] > div',
    ) as HTMLElement;
    expect(checkinFill.style.transform).toBe("scaleX(0.5)");
    expect(checkinFill.className).toContain("origin-left");
    expect(checkinFill.className).toContain("motion-safe:transition-transform");

    const { container: bootContainer } = render(
      <V2BootstrapBanner
        coverage={{
          requestedStart: "2026-12-20T00:00:00Z",
          requestedEnd: null,
          coverageStart: null,
          dataThrough: "2026-12-20T10:00:00Z",
          coverageComplete: false,
          bucketSeconds: 300,
          bootstrap: { active: true, progressPercent: 75 },
        }}
      />,
    );
    const bootFill = bootContainer.querySelector(
      '[role="progressbar"] > span',
    ) as HTMLElement;
    expect(bootFill.style.transform).toBe("scaleX(0.75)");
    expect(bootFill.className).toContain("origin-left");
    expect(bootFill.className).toContain("motion-safe:transition-transform");

    const { container: affContainer } = render(
      <AffiliateUnlockProgress totalRecharged={15} thresholdUsd={30} />,
    );
    const affFill = affContainer.querySelector(
      '[role="progressbar"] > div',
    ) as HTMLElement;
    expect(affFill.style.transform).toBe("scaleX(0.5)");
    expect(affFill.className).toContain("origin-left");
    expect(affFill.className).toContain("motion-safe:transition-transform");
  });

  it("A10: enforces wide-screen max-w containers and guards AccountUsagePage while auth is loading", () => {
    for (const rel of [
      "src/components/luchikey/home/HomePage.tsx",
      "src/components/luchikey/usage/AccountUsagePage.tsx",
      "src/components/luchikey/status/StatusPage.tsx",
      "src/components/luchikey/pelican/PelicanPage.tsx",
    ]) {
      expect(readSrc(rel), rel).toContain("mx-auto flex w-full max-w-[1360px]");
    }
    expect(
      readSrc("src/components/luchikey/hub/AllFeaturesPage.tsx"),
    ).toContain("mx-auto flex w-full max-w-[1160px]");

    // !signedIn && loading renders loading placeholder instead of signed-in filters or signed-out prompt
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <AccountUsagePage switcher={<span>switch</span>} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("lk-usage-auth-loading")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "登录" })).toBeNull();
  });

  it("Micro-interaction #2: CopyValueButton stacks Copy & Check glyphs and flips data-copied without remounting", async () => {
    const user = userEvent.setup();
    render(
      <CopyValueButton value="https://sub2api.luchikey.com" label="复制地址" />,
    );
    const btn = screen.getByRole("button", { name: "复制地址" });
    expect(btn).toHaveClass("lk-copy-btn");
    expect(btn).toHaveAttribute("data-copied", "false");
    const morphBefore = btn.querySelector("[data-lk-copy-morph]");
    expect(btn.querySelector('[data-lk-copy-glyph="copy"]')).not.toBeNull();
    expect(btn.querySelector('[data-lk-copy-glyph="check"]')).not.toBeNull();

    await user.click(btn);
    await waitFor(() => expect(btn).toHaveAttribute("data-copied", "true"));
    expect(btn.querySelector("[data-lk-copy-morph]")).toBe(morphBefore);
    expect(mocks.copyText).toHaveBeenCalledWith("https://sub2api.luchikey.com");

    // KeyRowActions & ApplyKeyStep also wire CopyMorphGlyph + lk-copy-btn
    for (const rel of [
      "src/components/luchikey/keys/KeyRowActions.tsx",
      "src/components/luchikey/keys/ApplyKeyStep.tsx",
    ]) {
      const src = readSrc(rel);
      expect(src, rel).toContain("icon={CopyMorphGlyph}");
      expect(src, rel).toContain('className="lk-copy-btn"');
    }
  });

  it("A10: V1DegradationDialog filters checks via Radix Select with collision-safe sentinel", async () => {
    mocks.account.signedIn = true;
    mocks.account.loading = false;
    const spy = vi.spyOn(statusApi, "v1DegradationChecks").mockResolvedValue({
      items: [
        {
          id: 1,
          model: "claude-sonnet-4-6",
          status: "succeeded",
          health: "ok",
          latencyMs: 500,
          checkedAt: "2026-12-20T10:00:00Z",
          reason: null,
          errorMessage: null,
          message: null,
          questionTitle: "Sonnet Check",
          questionPrompt: null,
          responseText: null,
          responseBytes: 0,
          outputTruncated: false,
          isDegraded: false,
        },
        {
          id: 2,
          model: "claude-opus-4-6",
          status: "degraded",
          health: "degraded",
          latencyMs: 1200,
          checkedAt: "2026-12-20T10:01:00Z",
          reason: "slow",
          errorMessage: null,
          message: null,
          questionTitle: "Opus Check",
          questionPrompt: null,
          responseText: null,
          responseBytes: 0,
          outputTruncated: false,
          isDegraded: true,
        },
      ],
      total: 2,
    });
    const user = userEvent.setup();
    try {
      render(
        <QueryClientProvider client={createTestQueryClient()}>
          <V1DegradationDialog
            open
            locale="zh"
            onOpenChange={vi.fn()}
            item={{
              id: 12,
              name: "Claude V1",
              provider: "anthropic",
              groupName: "Claude 标准",
              primaryModel: "claude-sonnet-4-6",
              health: "ok",
              primaryLatencyMs: 800,
              primaryPingLatencyMs: null,
              availability7d: 99.8,
              healthReason: null,
              extraModels: [],
              timeline: [],
              todayCacheRate: null,
              degradationCheckEnabled: true,
              degradationLastCheckedAt: null,
              degradationCheckModels: ["claude-sonnet-4-6", "claude-opus-4-6"],
            }}
          />
        </QueryClientProvider>,
      );

      expect(await screen.findByText("Sonnet Check")).toBeInTheDocument();
      expect(screen.getByText("Opus Check")).toBeInTheDocument();

      const modelSelect = screen.getByRole("combobox", { name: "按模型筛选" });
      expect(modelSelect.className).toContain(
        "border-[color:var(--lk-control-border)]",
      );
      await user.click(modelSelect);
      await user.click(
        await screen.findByRole("option", { name: "claude-opus-4-6" }),
      );
      expect(screen.queryByText("Sonnet Check")).toBeNull();
      expect(screen.getByText("Opus Check")).toBeInTheDocument();

      await user.click(modelSelect);
      await user.click(await screen.findByRole("option", { name: "全部模型" }));
      expect(screen.getByText("Sonnet Check")).toBeInTheDocument();
      expect(screen.getByText("Opus Check")).toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });
});
