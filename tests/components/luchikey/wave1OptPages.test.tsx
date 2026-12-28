import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Globe } from "lucide-react";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { PricingGroup, PricingModel } from "@/lib/api/relayPricing";
import type { RelayApiKey } from "@/lib/api/relayAccount";
import type { RelaySubscription } from "@/lib/api/relaySubscriptions";
import type { TicketMessage } from "@/lib/api/relayTickets";
import type { V2SnapshotData } from "@/lib/api/relayStatus";
import { createTestQueryClient } from "../../utils/testQueryClient";

const ROOT = path.resolve(__dirname, "../../..");

const platformQuotasApi = vi.hoisted(() => ({ list: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const qqBotApi = vi.hoisted(() => ({ binding: vi.fn() }));
const usageApi = vi.hoisted(() => ({
  publicSettings: vi.fn(),
  displaySettings: vi.fn(),
}));
const mirrorState = vi.hoisted(() => ({
  switching: false,
  preferredOrigin: null as string | null,
  availableOrigins: [
    "https://sub2api.luchikey.com",
    "https://luchikeyai.com",
  ] as string[],
  selectMirror: vi.fn(async () => undefined),
}));

vi.mock("@/lib/api/relayPlatformQuotas", () => ({
  platformQuotasApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayQqBot", () => ({
  qqBotApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: true,
    loading: false,
    status: {
      signedIn: true,
      user: { id: 1, email: "u@example.com", username: "u" },
      host: "sub2api.luchikey.com",
      effectiveOrigin: "https://sub2api.luchikey.com",
    },
    openLogin: vi.fn(),
    signOut: vi.fn(),
    reportError: vi.fn(),
  }),
  useOptionalRelayAccount: () => ({
    signedIn: true,
    status: {
      signedIn: true,
      user: { id: 1, email: "u@example.com", username: "u" },
      host: "sub2api.luchikey.com",
      effectiveOrigin: "https://sub2api.luchikey.com",
    },
  }),
  useRelayAccountActions: () => ({
    signedIn: true,
    loading: false,
    status: {
      signedIn: true,
      user: { id: 1, email: "u@example.com", username: "u" },
      host: "sub2api.luchikey.com",
      effectiveOrigin: "https://sub2api.luchikey.com",
    },
    openLogin: vi.fn(),
    signOut: vi.fn(),
    reportError: vi.fn(),
  }),
  useRelayErrorReporter: () =>
    (() => ({
      signedIn: true,
      loading: false,
      status: {
        signedIn: true,
        user: { id: 1, email: "u@example.com", username: "u" },
        host: "sub2api.luchikey.com",
        effectiveOrigin: "https://sub2api.luchikey.com",
      },
      openLogin: vi.fn(),
      signOut: vi.fn(),
      reportError: vi.fn(),
    }))().reportError ?? (() => {}),
}));
vi.mock("@/components/luchikey/shell/MirrorOriginMenu", () => ({
  useMirrorOriginSwitch: () => mirrorState,
}));
vi.mock("@/components/luchikey/wallet/payment/PaymentCenter", () => ({
  usePaymentCenter: () => ({
    openTopUp: vi.fn(),
    openOrders: vi.fn(),
  }),
}));
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => ({
    enabled: false,
    openTickets: vi.fn(),
  }),
}));
vi.mock("@/components/luchikey/support/contact/ContactCenter", () => ({
  useContactSupport: () => ({
    open: vi.fn(),
  }),
}));
vi.mock("@/components/luchikey/studio/useOpenStudio", () => ({
  useOpenStudio: () => ({
    open: vi.fn(),
    openPlain: vi.fn(),
  }),
}));
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => vi.fn(),
  useOpenRelayConsolePath: () => vi.fn(),
}));
vi.mock("@/components/luchikey/notices/NoticeCenterDialog", () => ({
  NoticeCenterDialog: () => null,
}));

import { AccountJumpBar } from "@/components/luchikey/accountPage/AccountJumpBar";
import { AccountSection } from "@/components/luchikey/accountPage/parts";
import { useHubRunner } from "@/components/luchikey/hub/useHubRunner";
import type { HubFeature } from "@/components/luchikey/hub/hubTypes";
import { KeyDenseRow } from "@/components/luchikey/keys/KeyDenseRow";
import { DrawResultDialog } from "@/components/luchikey/lottery/DrawResultDialog";
import { PriceFilters } from "@/components/luchikey/prices/PriceFilters";
import { PriceGroupCard } from "@/components/luchikey/prices/PriceGroupCard";
import { V2SnapshotTiles } from "@/components/luchikey/status/V2SnapshotTiles";
import { TicketMessages } from "@/components/luchikey/support/TicketMessages";
import { PlatformQuotasSection } from "@/components/luchikey/wallet/PlatformQuotasSection";
import { SubscriptionItem } from "@/components/luchikey/wallet/subscriptions/SubscriptionItem";

function installMatchMedia(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const mql = {
    get matches() {
      return matches;
    },
    media: "(prefers-reduced-motion: reduce)",
    onchange: null,
    addEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => {
      listeners.add(cb);
    },
    removeEventListener: (
      _type: string,
      cb: (e: MediaQueryListEvent) => void,
    ) => {
      listeners.delete(cb);
    },
    addListener: (cb: (e: MediaQueryListEvent) => void) => {
      listeners.add(cb);
    },
    removeListener: (cb: (e: MediaQueryListEvent) => void) => {
      listeners.delete(cb);
    },
    dispatchEvent: () => true,
  };
  const spy = vi
    .spyOn(window, "matchMedia")
    .mockImplementation(() => mql as unknown as MediaQueryList);
  return {
    setMatches(next: boolean) {
      matches = next;
      const event = { matches: next } as MediaQueryListEvent;
      for (const listener of listeners) listener(event);
    },
    restore: () => spy.mockRestore(),
  };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle(
    "zh",
    "translation",
    { common: { close: "关闭" } },
    true,
    true,
  );
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "u@example.com", username: "u" },
  });
  usageApi.publicSettings.mockReset().mockResolvedValue({ mcpEnabled: false });
  usageApi.displaySettings.mockReset().mockResolvedValue({
    showCacheRate: true,
    showUpstreamResponseModel: false,
    showLongContextBadge: true,
  });
  qqBotApi.binding.mockReset().mockResolvedValue({
    enabled: false,
    binding: null,
  });
  platformQuotasApi.list.mockReset().mockResolvedValue([
    {
      platform: "anthropic",
      dailyUsageUsd: 3,
      dailyLimitUsd: 10,
      weeklyUsageUsd: 0,
      weeklyLimitUsd: null,
      monthlyUsageUsd: 0,
      monthlyLimitUsd: null,
    },
  ]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Wave 1 opt-lk-pages contracts (A1, A4, A5, A6, A7, B3)", () => {
  it("A1 + B3-4: useHubRunner dialogs have DialogActions close buttons, mirror list scrolls, and subscriptions scroll respects reduced-motion", async () => {
    const user = userEvent.setup();
    const mm = installMatchMedia(true);
    const scrollIntoView = vi.fn();
    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((cb) => {
        cb(0);
        return 1;
      });
    const fakeSection = document.createElement("div");
    fakeSection.setAttribute("data-testid", "lk-subscriptions-section");
    fakeSection.scrollIntoView = scrollIntoView;
    document.body.appendChild(fakeSection);

    function Harness() {
      const runner = useHubRunner(vi.fn());
      const makeActionFeature = (
        action: "networkSelfCheck" | "switchMirror" | "subscriptions",
      ): HubFeature => ({
        id: action,
        group: "tools",
        icon: Globe,
        tone: "blue",
        labelKey: `luchikey.hub.f.${action}.name`,
        hintKey: `luchikey.hub.f.${action}.hint`,
        keywords: [],
        kind: "native",
        access: "public",
        target: { type: "action", action },
      });
      return (
        <div>
          <button
            type="button"
            onClick={() => runner.run(makeActionFeature("networkSelfCheck"))}
          >
            open-self-check
          </button>
          <button
            type="button"
            onClick={() => runner.run(makeActionFeature("switchMirror"))}
          >
            open-mirror
          </button>
          <button
            type="button"
            onClick={() => runner.run(makeActionFeature("subscriptions"))}
          >
            go-subs
          </button>
          {runner.dialogs}
        </div>
      );
    }

    try {
      render(
        <QueryClientProvider client={createTestQueryClient()}>
          <Harness />
        </QueryClientProvider>,
      );

      // Network self-check dialog has clickable close button
      await user.click(screen.getByRole("button", { name: "open-self-check" }));
      const selfCheckDialog = await screen.findByTestId(
        "lk-hub-network-self-check-dialog",
      );
      const selfCheckClose = within(selfCheckDialog).getByRole("button", {
        name: "关闭",
      });
      await user.click(selfCheckClose);
      await waitFor(() =>
        expect(
          screen.queryByTestId("lk-hub-network-self-check-dialog"),
        ).toBeNull(),
      );

      // Mirror picker dialog has scrollable body + close button
      await user.click(screen.getByRole("button", { name: "open-mirror" }));
      const mirrorDialog = await screen.findByTestId(
        "lk-hub-mirror-picker-dialog",
      );
      const mirrorBtn = within(mirrorDialog).getByRole("button", {
        name: /sub2api\.luchikey\.com/,
      });
      expect(mirrorBtn.parentElement?.className).toContain("min-h-0");
      expect(mirrorBtn.parentElement?.className).toContain("flex-auto");
      expect(mirrorBtn.parentElement?.className).toContain("overflow-y-auto");
      await user.click(
        within(mirrorDialog).getByRole("button", { name: "关闭" }),
      );
      await waitFor(() =>
        expect(screen.queryByTestId("lk-hub-mirror-picker-dialog")).toBeNull(),
      );

      // Subscriptions scroll respects prefers-reduced-motion
      await user.click(screen.getByRole("button", { name: "go-subs" }));
      expect(scrollIntoView).toHaveBeenLastCalledWith({
        block: "start",
        behavior: "auto",
      });

      mm.setMatches(false);
      await user.click(screen.getByRole("button", { name: "go-subs" }));
      expect(scrollIntoView).toHaveBeenLastCalledWith({
        block: "start",
        behavior: "smooth",
      });
    } finally {
      fakeSection.remove();
      rafSpy.mockRestore();
      mm.restore();
    }
  });

  it("A4: V2SnapshotTiles uses container-adaptive grid for both 3-tile and 5-tile views", () => {
    const data: V2SnapshotData = {
      metrics: {
        hasSamples: true,
        errorRate: 0.01,
        successRate: 0.99,
        cacheRate: 0.4,
        ttft: { p50Ms: 320, avgMs: 410, p90Ms: 600, p95Ms: 700 },
        rpm: 12,
        tpm: 3000,
      },
      health: {
        overall: "ok",
        errorRateHealth: "ok",
        ttftHealth: "ok",
        cacheHealth: "ok",
      },
    } as unknown as V2SnapshotData;

    const { rerender, container } = render(
      <V2SnapshotTiles
        query={{ data, isLoading: false, isPlaceholderData: false }}
        range="90m"
        filtered={false}
        showThroughput
      />,
    );
    const section5 = container.querySelector("section");
    expect(section5?.className).toContain(
      "grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]",
    );
    expect(section5?.className).not.toContain("xl:grid-cols-5");

    rerender(
      <V2SnapshotTiles
        query={{ data, isLoading: false, isPlaceholderData: false }}
        range="90m"
        filtered={false}
        showThroughput={false}
      />,
    );
    const section3 = container.querySelector("section");
    expect(section3?.className).toContain(
      "grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]",
    );
  });

  it("A5: PriceFilters collapses rate/billingMode/sort/unit behind 更多筛选 drawer with active count", async () => {
    const user = userEvent.setup();
    render(
      <PriceFilters
        mode="byGroup"
        onModeChange={vi.fn()}
        platforms={["anthropic"]}
        platform="all"
        onPlatformChange={vi.fn()}
        groupOptions={[{ id: 1, label: "Claude", disabled: false }]}
        groupId="all"
        onGroupIdChange={vi.fn()}
        rateOptions={[
          { value: "0.5", label: "0.5×", disabled: false },
          { value: "1", label: "1×", disabled: false },
        ]}
        rate="0.5"
        onRateChange={vi.fn()}
        hasImageModels={false}
        imageOnly={false}
        onImageOnlyChange={vi.fn()}
        billingMode="all"
        onBillingModeChange={vi.fn()}
        availableBillingModes={["token", "image"]}
        sortBy="priceAsc"
        onSortByChange={vi.fn()}
        tokenUnit="1M"
        onTokenUnitChange={vi.fn()}
        hasActiveFilters
        onResetFilters={vi.fn()}
        search=""
        onSearchChange={vi.fn()}
      />,
    );

    // Drawer collapsed initially, badge shows 2 active extra filters (rate + sortBy)
    expect(screen.queryByTestId("lk-price-more-filters")).toBeNull();
    const toggle = screen.getByRole("button", { name: "更多筛选 · 2" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const drawer = screen.getByTestId("lk-price-more-filters");
    expect(
      within(drawer).getByRole("combobox", { name: "倍率" }),
    ).toBeInTheDocument();
    expect(
      within(drawer).getByRole("combobox", { name: "计费模式" }),
    ).toBeInTheDocument();
    expect(
      within(drawer).getByRole("combobox", { name: "排序" }),
    ).toBeInTheDocument();
    expect(
      within(drawer).getByRole("button", { name: "/ 1K" }),
    ).toBeInTheDocument();
  });

  it("A5: AccountJumpBar is sticky with reduced-transparency fallback and AccountSection uses scroll-mt-14", () => {
    const { container } = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <AccountJumpBar />
        <AccountSection id="sec-profile" title="个人资料">
          <div>body</div>
        </AccountSection>
      </QueryClientProvider>,
    );
    const nav = container.querySelector("nav");
    expect(nav?.className).toContain("sticky");
    expect(nav?.className).toContain("top-0");
    expect(nav?.className).toContain("z-10");
    expect(nav?.className).toContain(
      "[@media(prefers-reduced-transparency:reduce)]:bg-[var(--lk-page)]",
    );

    const heading = screen.getByRole("heading", { name: "个人资料" });
    expect(heading.className).toContain("scroll-mt-14");
  });

  it("A6 + A5 + A7 + B3-5: enforces page max-width, PricesPage pt-6, single invoice link in AmountForm, KeyDenseRow alignment, and deletes duplicate reduced-motion hook", () => {
    for (const rel of [
      "src/components/luchikey/wallet/WalletPage.tsx",
      "src/components/luchikey/keys/KeysPage.tsx",
      "src/components/luchikey/lottery/LotteryPage.tsx",
      "src/components/luchikey/invoices/InvoicesPage.tsx",
      "src/components/luchikey/prices/PricesPage.tsx",
    ]) {
      const src = readFileSync(path.join(ROOT, rel), "utf8");
      expect(src, rel).toContain("mx-auto flex w-full max-w-[1160px]");
    }
    const accountSrc = readFileSync(
      path.join(ROOT, "src/components/luchikey/accountPage/AccountPage.tsx"),
      "utf8",
    );
    expect(accountSrc).toContain("mx-auto flex w-full max-w-[960px]");

    const pricesSrc = readFileSync(
      path.join(ROOT, "src/components/luchikey/prices/PricesPage.tsx"),
      "utf8",
    );
    expect(pricesSrc).toContain('className="px-[30px] pt-6"');
    expect(pricesSrc).not.toContain('className="px-[30px] pt-5"');

    // A7: AmountForm removed duplicate top invoiceShortcut, keeps footer invoiceFooterAction
    const amountFormSrc = readFileSync(
      path.join(ROOT, "src/components/luchikey/wallet/payment/AmountForm.tsx"),
      "utf8",
    );
    expect(amountFormSrc).not.toContain("invoiceShortcut");
    expect(amountFormSrc).toContain("invoiceFooterAction");

    // B3-5: duplicate usage/usePrefersReducedMotion.ts deleted
    expect(
      existsSync(
        path.join(
          ROOT,
          "src/components/luchikey/usage/usePrefersReducedMotion.ts",
        ),
      ),
    ).toBe(false);

    // A7: KeyDenseRow wraps default vertical bar in w-4 flex justify-center
    const defaultKey: RelayApiKey = {
      id: 77,
      key: "sk-default-0001abcd",
      name: "默认平台",
      groupId: null,
      groupIds: null,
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
      group: null,
    };
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <KeyDenseRow
          apiKey={defaultKey}
          groups={[]}
          usage={undefined}
          inUseBy={[]}
          applying={null}
          compact={false}
          onUseFor={vi.fn()}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
          onShowUsage={vi.fn()}
          onToggleStatus={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const article = screen.getByTestId("lk-key-77");
    const wrapper = article.querySelector("span.w-4.shrink-0.justify-center");
    expect(wrapper).not.toBeNull();
    expect(wrapper?.querySelector("span.w-1\\.5")).not.toBeNull();
  });

  it("B3-1: PriceGroupCard sinks 60s peak clock to leaf GroupPeakBadge and only re-renders when crossing peak boundary", () => {
    vi.useFakeTimers();
    // 13:59 UTC -> outside 14:00-18:00 peak
    vi.setSystemTime(new Date("2026-12-20T13:59:00Z"));
    const setIntervalSpy = vi.spyOn(window, "setInterval");

    const model: PricingModel = {
      name: "claude-sonnet-4",
      platform: "anthropic",
      pricing: {
        billingMode: "token",
        inputPrice: 0.000003,
        outputPrice: 0.000015,
        cacheWritePrice: null,
        cacheWrite1hPrice: null,
        cacheWrite12hPrice: null,
        cacheReadPrice: null,
        imageInputPrice: null,
        imageOutputPrice: null,
        imageMinimumCharge: null,
        perRequestPrice: null,
        reasoningEffortMultipliers: {},
        maxReasoningEffortMultiplier: null,
        intervals: [],
      },
      officialPricing: null,
      longContextBasis: null,
      timePricing: null,
    };
    const peakGroup: PricingGroup = {
      id: 10,
      name: "高峰订阅组",
      description: "",
      platform: "anthropic",
      subscriptionType: "subscription",
      rateMultiplier: 1,
      userRateMultiplier: null,
      peakRateEnabled: true,
      peakStart: "14:00",
      peakEnd: "18:00",
      peakRateMultiplier: 2,
      isExclusive: false,
      imageRateIndependent: false,
      imageRateMultiplier: 1,
      videoRateIndependent: false,
      videoRateMultiplier: 1,
      longContextPricingEnabled: true,
      allowImageGeneration: false,
      models: [model],
    };

    const { unmount } = render(
      <>
        <PriceGroupCard
          group={peakGroup}
          models={[model]}
          usdToCnyRate={7.2}
          currencyMeta={null}
          serverTimezone="UTC"
          copiedModel={null}
          onCopyModel={vi.fn()}
        />
        <PriceGroupCard
          group={{ ...peakGroup, id: 11, name: "高峰订阅组2" }}
          models={[model]}
          usdToCnyRate={7.2}
          currencyMeta={null}
          serverTimezone="UTC"
          copiedModel={null}
          onCopyModel={vi.fn()}
        />
      </>,
    );

    // Multiple peak cards share ONE 60s interval
    const minuteIntervals = setIntervalSpy.mock.calls.filter(
      ([, ms]) => ms === 60_000,
    );
    expect(minuteIntervals).toHaveLength(1);
    expect(screen.queryByText(/当前高峰时段/)).toBeNull();

    // Advance 60s -> 14:00 UTC crosses into peak window -> leaf badges flip live
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getAllByText(/当前高峰时段/).length).toBeGreaterThanOrEqual(
      2,
    );

    unmount();
  });

  it("B3-2: multiple SubscriptionItem cards and PlatformQuotasSection share ONE 60s interval and ONE visibilitychange listener", async () => {
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    const addDocListenerSpy = vi.spyOn(document, "addEventListener");
    const removeDocListenerSpy = vi.spyOn(document, "removeEventListener");

    const makeSub = (id: number): RelaySubscription => ({
      id,
      groupId: id,
      status: "active",
      startsAt: null,
      expiresAt: new Date(Date.now() + 5 * 24 * 3_600_000).toISOString(),
      dailyUsageUsd: 1,
      weeklyUsageUsd: 2,
      monthlyUsageUsd: 3,
      dailyWindowStart: null,
      weeklyWindowStart: null,
      monthlyWindowStart: null,
      group: {
        id,
        name: `订阅 ${id}`,
        platform: "anthropic",
        dailyLimitUsd: 10,
        weeklyLimitUsd: null,
        monthlyLimitUsd: null,
        rateMultiplier: 1,
        peakRateEnabled: false,
        peakStart: "",
        peakEnd: "",
        peakRateMultiplier: 1,
        description: "",
      },
    });

    const { unmount } = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <SubscriptionItem subscription={makeSub(1)} />
        <SubscriptionItem subscription={makeSub(2)} />
        <SubscriptionItem subscription={makeSub(3)} />
        <PlatformQuotasSection />
      </QueryClientProvider>,
    );

    await screen.findByText("日额度 $3.00 / $10.00");

    const minuteIntervals = setIntervalSpy.mock.calls.filter(
      ([, ms]) => ms === 60_000,
    );
    const visAdds = addDocListenerSpy.mock.calls.filter(
      ([type]) => type === "visibilitychange",
    );
    expect(minuteIntervals).toHaveLength(1);
    expect(visAdds).toHaveLength(1);

    unmount();
    const visRemoves = removeDocListenerSpy.mock.calls.filter(
      ([type]) => type === "visibilitychange",
    );
    expect(visRemoves).toHaveLength(1);
  });

  it("B3-4: TicketMessages jumpToBottom respects prefers-reduced-motion", () => {
    const mm = installMatchMedia(true);
    const scrollTo = vi.fn();
    const msg = (id: number, fromStaff: boolean): TicketMessage => ({
      id,
      body: `消息 ${id}`,
      fromStaff,
      createdAt: "2026-12-20T12:00:00Z",
      attachments: [],
    });

    try {
      const { rerender } = render(
        <TicketMessages messages={[msg(1, false)]} />,
      );
      const log = screen.getByRole("log");
      Object.defineProperty(log, "scrollHeight", {
        value: 500,
        configurable: true,
      });
      Object.defineProperty(log, "clientHeight", {
        value: 200,
        configurable: true,
      });
      Object.defineProperty(log, "scrollTop", {
        value: 0,
        writable: true,
        configurable: true,
      });
      log.scrollTo = scrollTo;

      // User scrolls up (not near bottom), then staff message arrives -> shows new-messages pill
      fireEvent.scroll(log);
      rerender(<TicketMessages messages={[msg(1, false), msg(2, true)]} />);

      const jumpBtn = screen.getByRole("button", { name: /有新消息/ });
      fireEvent.click(jumpBtn);
      expect(scrollTo).toHaveBeenLastCalledWith({
        top: 500,
        behavior: "auto",
      });

      // Repeat with reduced motion off -> smooth
      mm.setMatches(false);
      log.scrollTop = 0;
      fireEvent.scroll(log);
      rerender(
        <TicketMessages
          messages={[msg(1, false), msg(2, true), msg(3, true)]}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: /有新消息/ }));
      expect(scrollTo).toHaveBeenLastCalledWith({
        top: 500,
        behavior: "smooth",
      });
    } finally {
      mm.restore();
    }
  });

  it("B3-5: DrawResultDialog reacts live to prefers-reduced-motion changes via @/hooks/usePrefersReducedMotion", () => {
    const mm = installMatchMedia(false);
    try {
      const balancePrize = {
        id: 1,
        poolId: 1,
        kind: "balance" as const,
        name: "余额奖",
        stock: -1,
        enabled: true,
        available: true,
        sortOrder: 0,
        amount: 5,
        planId: 0,
        planName: "",
        validityDays: 0,
        probability: 1,
        weight: 1,
        text: null,
        poolName: "每日抽奖",
      };
      render(
        <DrawResultDialog
          draws={[
            {
              id: 1,
              poolId: 1,
              createdAt: "2026-12-20T12:00:00Z",
              prize: balancePrize,
            },
          ]}
          variant="fresh"
          prizes={[balancePrize]}
          onClose={vi.fn()}
        />,
      );
      // Initially motion enabled -> drawing reel visible with skip button
      expect(screen.getByRole("button", { name: /跳过/ })).toBeInTheDocument();

      // Live OS preference toggle to reduce motion -> immediately reveals result without remounting
      act(() => {
        mm.setMatches(true);
      });
      expect(screen.getByText("+$5.00")).toBeInTheDocument();
    } finally {
      mm.restore();
    }
  });
});
