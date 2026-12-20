import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  AvailableChannelsSchema,
  type AvailableChannel,
  type PricingGroup,
  type PricingModel,
  type RelayModelPricing,
} from "@/lib/api/relayPricing";
import { HUB_FEATURES } from "@/components/luchikey/hub/hubFeatures";
import { PricesPage } from "@/components/luchikey/prices/PricesPage";
import { PriceGroupCard } from "@/components/luchikey/prices/PriceGroupCard";
import { ByModelList } from "@/components/luchikey/prices/ByModelList";
import {
  clearPriceViewIntent,
  requestPriceView,
} from "@/components/luchikey/prices/priceIntent";
import { PRICE_PREFS_STORAGE_KEY } from "@/components/luchikey/prices/pricePrefs";
import { AvailableChannelsView } from "@/components/luchikey/prices/AvailableChannelsView";

const mockPricingApi = vi.hoisted(() => ({
  list: vi.fn(),
  plaza: vi.fn(),
  groupRates: vi.fn(),
  availableChannels: vi.fn(),
}));

const mockFetchGroupPerformance = vi.hoisted(() => vi.fn());

const mockRelayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  groups: vi.fn(),
}));

const mockUsageApi = vi.hoisted(() => ({
  publicSettings: vi.fn(),
}));

const mockAccountState = vi.hoisted(() => ({
  loading: false,
  signedIn: true,
  status: {
    signedIn: true,
    user: { id: 101, email: "u1@example.com", username: "u1" },
  },
  openLogin: vi.fn(),
}));

vi.mock("@/lib/api/relayPricing", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/relayPricing")>();
  return {
    ...actual,
    pricingApi: mockPricingApi,
    fetchGroupPerformance: mockFetchGroupPerformance,
  };
});

vi.mock("@/lib/api/relayAccount", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/relayAccount")>();
  return {
    ...actual,
    relayAccountApi: {
      ...actual.relayAccountApi,
      status: mockRelayAccountApi.status,
      groups: mockRelayAccountApi.groups,
    },
  };
});

vi.mock("@/lib/api/relayUsage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/relayUsage")>();
  return {
    ...actual,
    usageApi: {
      ...actual.usageApi,
      publicSettings: mockUsageApi.publicSettings,
    },
  };
});

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => mockAccountState,
}));

vi.mock("@/components/luchikey/support/contact/ContactCenter", () => ({
  useContactSupport: () => ({ open: vi.fn() }),
}));

vi.mock("@/components/luchikey/support/contact/ContactSupportLink", () => ({
  ContactSupportLink: () => null,
}));

vi.mock("@/components/luchikey/wallet/payment/useTopUpState", () => ({
  useTopUpState: () => "ready",
}));

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const makeModel = (overrides: Partial<PricingModel> = {}): PricingModel => ({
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
  ...overrides,
});

const makeGroup = (overrides: Partial<PricingGroup> = {}): PricingGroup => ({
  id: 1,
  name: "Anthropic 0.5x",
  description: "极速线路 -- 高稳定 -- 低延迟",
  platform: "anthropic",
  subscriptionType: "standard",
  rateMultiplier: 0.5,
  userRateMultiplier: null,
  peakRateEnabled: false,
  peakStart: "",
  peakEnd: "",
  peakRateMultiplier: 1,
  isExclusive: false,
  imageRateIndependent: false,
  imageRateMultiplier: 1,
  videoRateIndependent: false,
  videoRateMultiplier: 1,
  longContextPricingEnabled: true,
  allowImageGeneration: false,
  models: [makeModel()],
  ...overrides,
});

const makePricingResponse = (
  overrides: Partial<RelayModelPricing> = {},
): RelayModelPricing => ({
  description: "",
  mode: "v2",
  performanceEnabled: true,
  usdToCnyRate: 7.2,
  usdToCnyRateDefaulted: false,
  currency: {
    walletCurrency: "CNY",
    walletUnitValue: 1,
    customerCurrency: "CNY",
    officialCurrency: "USD",
    officialPlatformCurrencies: {},
    officialModelCurrencies: {},
  },
  groups: [
    makeGroup({
      id: 1,
      name: "Anthropic 0.5x",
      platform: "anthropic",
      rateMultiplier: 0.5,
      models: [makeModel({ name: "claude-sonnet-4", platform: "anthropic" })],
    }),
    makeGroup({
      id: 2,
      name: "OpenAI 1x",
      platform: "openai",
      rateMultiplier: 1,
      models: [
        makeModel({
          name: "gpt-5",
          platform: "openai",
          pricing: {
            ...makeModel().pricing!,
            inputPrice: 0.0000072,
            outputPrice: 0.0000144,
          },
        }),
      ],
    }),
  ],
  ...overrides,
});

function createClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
}

describe("PricesPage & subcomponents regression tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    clearPriceViewIntent();
    mockAccountState.loading = false;
    mockAccountState.signedIn = true;
    mockAccountState.status = {
      signedIn: true,
      user: { id: 101, email: "u1@example.com", username: "u1" },
    };
    mockRelayAccountApi.status.mockResolvedValue(mockAccountState.status);
    mockRelayAccountApi.groups.mockResolvedValue([
      { id: 1, name: "Anthropic 0.5x" },
      { id: 2, name: "OpenAI 1x" },
    ]);
    mockUsageApi.publicSettings.mockResolvedValue({
      availableChannelsEnabled: true,
      modelPlazaEnabled: true,
      modelPlazaRequireAuth: false,
      subscriptionEnabled: true,
    });
    mockPricingApi.list.mockResolvedValue(makePricingResponse());
    mockPricingApi.plaza.mockResolvedValue(makePricingResponse());
    mockPricingApi.groupRates.mockResolvedValue({});
    mockPricingApi.availableChannels.mockResolvedValue([
      {
        id: 10,
        name: "Channel A",
        platform: "anthropic",
        status: "active",
        description: "",
        groupIds: [1],
        rateMultiplier: 1,
        priority: null,
        groupNames: ["G1", "G1"],
        models: ["claude-sonnet-4", "claude-sonnet-4"],
      },
    ] satisfies AvailableChannel[]);
    mockFetchGroupPerformance.mockResolvedValue({
      start: "2026-12-20T00:00:00Z",
      bucketSeconds: 3600,
      summary: {
        successRate: 99.5,
        avgTtftMs: 420,
        avgLatencyMs: 1200,
      },
      buckets: [],
    });
  });

  it("P0-22 & M-P2-1: gates Create key CTA strictly on bindable and normalizes -- in description", () => {
    const onCreate = vi.fn();
    const { rerender } = render(
      <PriceGroupCard
        group={makeGroup({
          id: 5,
          subscriptionType: "standard",
          isExclusive: true,
          description: "标准线路 -- 稳定 --   高并发",
        })}
        models={[makeModel()]}
        usdToCnyRate={7.2}
        currencyMeta={null}
        bindableGroupIds={new Set([99])}
        copiedModel={null}
        onCopyModel={vi.fn()}
        onCreateKeyForGroup={onCreate}
      />,
    );

    expect(screen.getByText("标准线路 · 稳定 · 高并发")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /以此分组新建 Key/ }),
    ).toBeNull();

    rerender(
      <PriceGroupCard
        group={makeGroup({
          id: 5,
          subscriptionType: "standard",
          isExclusive: true,
        })}
        models={[makeModel()]}
        usdToCnyRate={7.2}
        currencyMeta={null}
        bindableGroupIds={new Set([5])}
        copiedModel={null}
        onCopyModel={vi.fn()}
        onCreateKeyForGroup={onCreate}
      />,
    );
    expect(
      screen.getByRole("button", { name: /以此分组新建 Key/ }),
    ).toBeInTheDocument();
  });

  it("P2: re-expands PriceGroupCard on new search even after user collapsed during previous search", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <PriceGroupCard
        group={makeGroup({ id: 1 })}
        models={[makeModel({ name: "claude-sonnet-4" })]}
        usdToCnyRate={7.2}
        currencyMeta={null}
        forceExpanded
        forceExpandKey="claude|||0"
        copiedModel={null}
        onCopyModel={vi.fn()}
      />,
    );

    expect(screen.getByText("claude-sonnet-4")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Anthropic 0\.5x/ }));
    expect(screen.queryByText("claude-sonnet-4")).toBeNull();

    rerender(
      <PriceGroupCard
        group={makeGroup({ id: 1 })}
        models={[makeModel({ name: "claude-opus-4" })]}
        usdToCnyRate={7.2}
        currencyMeta={null}
        forceExpanded
        forceExpandKey="opus|||0"
        copiedModel={null}
        onCopyModel={vi.fn()}
      />,
    );
    expect(screen.getByText("claude-opus-4")).toBeInTheDocument();
  });

  it("P2: ByModelList renders Create key CTA for bindable groups when expanded", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();
    render(
      <ByModelList
        groups={[
          makeGroup({ id: 1, name: "Bindable Group" }),
          makeGroup({ id: 2, name: "Unbindable Group" }),
        ]}
        filterFn={() => true}
        usdToCnyRate={7.2}
        currencyMeta={null}
        bindableGroupIds={new Set([1])}
        copiedModel={null}
        onCopyModel={vi.fn()}
        onCreateKeyForGroup={onCreate}
      />,
    );

    await user.click(screen.getByRole("button", { name: /其余 1 个可选分组/ }));
    const buttons = screen.getAllByRole("button", {
      name: /以此分组新建 Key/,
    });
    expect(buttons).toHaveLength(1);
    await user.click(buttons[0]);
    expect(onCreate).toHaveBeenCalledWith(1);
  });

  it("P0-20: Refresh invalidates available-channels on channels tab and pricing+performance on pricing tab", async () => {
    const user = userEvent.setup();
    const qc = createClient();
    render(
      <QueryClientProvider client={qc}>
        <PricesPage onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("claude-sonnet-4")).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(mockFetchGroupPerformance).toHaveBeenCalled();
    });

    const perfCallsBefore = mockFetchGroupPerformance.mock.calls.length;
    const pricingCallsBefore = mockPricingApi.list.mock.calls.length;

    await user.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => {
      expect(mockPricingApi.list.mock.calls.length).toBeGreaterThan(
        pricingCallsBefore,
      );
      expect(mockFetchGroupPerformance.mock.calls.length).toBeGreaterThan(
        perfCallsBefore,
      );
    });

    await user.click(screen.getByRole("button", { name: "可用渠道" }));
    await waitFor(() => {
      expect(screen.getByText("Channel A")).toBeInTheDocument();
    });
    const channelCallsBefore =
      mockPricingApi.availableChannels.mock.calls.length;
    const pricingCallsOnChannels = mockPricingApi.list.mock.calls.length;

    await user.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => {
      expect(
        mockPricingApi.availableChannels.mock.calls.length,
      ).toBeGreaterThan(channelCallsBefore);
    });
    expect(mockPricingApi.list.mock.calls.length).toBe(pricingCallsOnChannels);
  });

  it("P0-21: does not disable all groups when switching platform after selecting an incompatible rate", async () => {
    window.localStorage.setItem(
      PRICE_PREFS_STORAGE_KEY,
      JSON.stringify({
        mode: "byGroup",
        platform: "openai",
        groupId: "all",
        rate: "0.5",
        imageOnly: false,
      }),
    );

    const qc = createClient();
    render(
      <QueryClientProvider client={qc}>
        <PricesPage onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("gpt-5")).toBeInTheDocument();
    });

    // OpenAI group must remain visible and selectable (not all disabled by stale 0.5 rate)
    expect(screen.getByTestId("lk-price-group-2")).toBeInTheDocument();
  });

  it("P1-20 & M-P2-1: toggles USD/CNY display prices and applies Keys->Prices and Hub->Channels intents", async () => {
    const user = userEvent.setup();
    const qc = createClient();
    render(
      <QueryClientProvider client={qc}>
        <PricesPage onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("输入 ¥7.20 / 1M")).toBeInTheDocument();
    });

    const toggle = screen.getByTestId("lk-pricing-currency-toggle");
    await user.click(within(toggle).getByRole("button", { name: "$ USD" }));
    expect(screen.getByText("输入 $1.00 / 1M")).toBeInTheDocument();

    // Switch to channels via intent
    act(() => {
      requestPriceView({ section: "channels" });
    });
    await waitFor(() => {
      expect(screen.getByText("Channel A")).toBeInTheDocument();
    });

    // Keys -> Prices intent must switch back to pricing and scope to group 2
    act(() => {
      requestPriceView({ groupIds: [2], keyName: "OpenAI Key" });
    });
    await waitFor(() => {
      expect(screen.getByTestId("lk-price-group-2")).toBeInTheDocument();
      expect(screen.queryByTestId("lk-price-group-1")).toBeNull();
    });
  });

  it("P1-19: resets imageOnly and section on account switch", async () => {
    const user = userEvent.setup();
    const qc = createClient();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <PricesPage onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("claude-sonnet-4")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "可用渠道" }));
    await waitFor(() => {
      expect(screen.getByText("Channel A")).toBeInTheDocument();
    });

    mockAccountState.status = {
      signedIn: true,
      user: { id: 202, email: "u2@example.com", username: "u2" },
    };
    rerender(
      <QueryClientProvider client={qc}>
        <PricesPage onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("lk-price-group-1")).toBeInTheDocument();
    });
  });

  it("P1-29 & P2: AvailableChannelsView shows stale-error banner on refetch failure and dedupes duplicate labels", async () => {
    const qc = createClient();
    mockPricingApi.availableChannels
      .mockResolvedValueOnce([
        {
          id: 10,
          name: "Channel A",
          platform: "anthropic",
          status: "active",
          description: "",
          rateMultiplier: 1,
          groupNames: ["DupGroup", "DupGroup"],
          models: ["dup-model", "dup-model"],
        },
      ])
      .mockRejectedValue({ kind: "server", message: "offline", status: 503 });

    render(
      <QueryClientProvider client={qc}>
        <AvailableChannelsView signedIn />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Channel A")).toBeInTheDocument();
    });
    expect(screen.getAllByText("DupGroup")).toHaveLength(1);
    expect(screen.getAllByText("dup-model")).toHaveLength(1);

    await qc.invalidateQueries({
      queryKey: ["luchikey-relay", "available-channels"],
    });

    await waitFor(
      () => {
        expect(
          screen.getByTestId("lk-available-channels-stale-error"),
        ).toBeInTheDocument();
      },
      { timeout: 4000 },
    );
    expect(screen.getByText("Channel A")).toBeInTheDocument();
    // Initial fetch + refetch + 1 transient retry = 3 calls
    expect(mockPricingApi.availableChannels.mock.calls.length).toBe(3);
  });

  it("P0-2: parses live nested platforms[] from /channels/available and renders unique cards without duplicate React keys", async () => {
    const user = userEvent.setup();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const parsed = AvailableChannelsSchema.parse([
        {
          name: "Composite Alpha",
          description: "Multi-platform premium channel",
          platforms: [
            {
              platform: "anthropic",
              groups: [
                {
                  id: 11,
                  name: "Claude Ultra",
                  platform: "anthropic",
                  subscription_type: "standard",
                  rate_multiplier: 0.8,
                },
              ],
              supported_models: [
                { name: "claude-opus-4-6", platform: "anthropic" },
                { name: "claude-sonnet-4-6", platform: "anthropic" },
              ],
            },
            {
              platform: "openai",
              groups: [
                {
                  id: 12,
                  name: "OpenAI Direct",
                  platform: "openai",
                  subscription_type: "standard",
                  rate_multiplier: 1,
                },
              ],
              supported_models: [{ name: "gpt-5.2", platform: "openai" }],
            },
          ],
        },
        {
          name: "Gemini Fast",
          description: "Low latency Gemini route",
          platforms: [
            {
              platform: "gemini",
              groups: [
                {
                  id: 13,
                  name: "Gemini Pro",
                  platform: "gemini",
                  subscription_type: "standard",
                  rate_multiplier: 0.5,
                },
              ],
              supported_models: [
                { name: "gemini-2.5-pro", platform: "gemini" },
              ],
            },
          ],
        },
      ]);

      expect(parsed).toHaveLength(2);
      expect(parsed[0].id).toBe(0);
      expect(parsed[1].id).toBe(0);
      expect(parsed[0].groupNames).toEqual(["Claude Ultra", "OpenAI Direct"]);
      expect(parsed[0].models).toEqual([
        "claude-opus-4-6",
        "claude-sonnet-4-6",
        "gpt-5.2",
      ]);

      mockPricingApi.availableChannels.mockResolvedValueOnce(parsed);
      const qc = createClient();
      render(
        <QueryClientProvider client={qc}>
          <AvailableChannelsView signedIn />
        </QueryClientProvider>,
      );

      await waitFor(() => {
        expect(screen.getByText("Composite Alpha")).toBeInTheDocument();
        expect(screen.getByText("Gemini Fast")).toBeInTheDocument();
      });
      expect(screen.getByText("Claude Ultra")).toBeInTheDocument();
      expect(screen.getByText("claude-opus-4-6")).toBeInTheDocument();
      expect(screen.getByText("gpt-5.2")).toBeInTheDocument();
      expect(screen.getByText("gemini-2.5-pro")).toBeInTheDocument();

      // Zero React duplicate-key warnings even though both live channels have id=0
      const dupKeyWarnings = errorSpy.mock.calls.filter((args) =>
        args.some(
          (arg) => typeof arg === "string" && arg.includes("same key"),
        ),
      );
      expect(dupKeyWarnings).toHaveLength(0);

      // Search filters cleanly by nested model name
      await user.type(screen.getByRole("textbox"), "gemini-2.5-pro");
      expect(screen.getByText("Gemini Fast")).toBeInTheDocument();
      expect(screen.queryByText("Composite Alpha")).toBeNull();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("P1-4: gates availableChannels behind auth in hubFeatures and keeps signed-out Refresh refreshing plazaQuery", async () => {
    const channelsSpec = HUB_FEATURES.find((f) => f.id === "availableChannels");
    expect(channelsSpec?.access).toBe("account");

    const user = userEvent.setup();
    mockAccountState.signedIn = false;
    mockAccountState.status = { signedIn: false, user: null } as never;
    mockRelayAccountApi.status.mockResolvedValue({ signedIn: false, user: null });

    requestPriceView({ section: "channels" });
    const qc = createClient();
    render(
      <QueryClientProvider client={qc}>
        <PricesPage onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("claude-sonnet-4")).toBeInTheDocument();
    });
    const plazaCallsBefore = mockPricingApi.plaza.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => {
      expect(mockPricingApi.plaza.mock.calls.length).toBeGreaterThan(
        plazaCallsBefore,
      );
    });
    expect(mockPricingApi.availableChannels).not.toHaveBeenCalled();
  });
});
