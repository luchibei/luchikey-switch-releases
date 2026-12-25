import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { PricingGroup, PricingModel } from "@/lib/api/relayPricing";

const { mockInvoke, mockCopyText } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  mockCopyText: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@/lib/clipboard", () => ({ copyText: mockCopyText }));

import { AvailableChannelsView } from "@/components/luchikey/prices/AvailableChannelsView";
import { GroupPerformanceStrip } from "@/components/luchikey/prices/GroupPerformanceStrip";
import {
  isGroupImageModel,
  isImageModel,
  isVideoModel,
} from "@/components/luchikey/prices/priceSearch";
import { PriceModelRow } from "@/components/luchikey/prices/PriceModelRow";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  mockInvoke.mockReset();
  mockCopyText.mockClear();
});

const baseModel = (overrides: Partial<PricingModel> = {}): PricingModel => ({
  name: "claude-sonnet-4-6",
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
    perRequestPrice: null,
    imageMinimumCharge: null,
    maxReasoningEffortMultiplier: null,
    reasoningEffortMultipliers: {},
    intervals: [],
  },
  officialPricing: null,
  defaultPricing: {
    currency: "USD",
    billingMode: "token",
    inputPrice: 0.000003,
    outputPrice: 0.000015,
    cacheWritePrice: null,
    cacheWrite1hPrice: null,
    cacheWrite12hPrice: null,
    cacheReadPrice: null,
    intervals: [],
  },
  defaultLongContextBasis: "input_tokens",
  longContextBasis: null,
  timePricing: null,
  ...overrides,
});

const baseGroup = (overrides: Partial<PricingGroup> = {}): PricingGroup => ({
  id: 1,
  name: "Claude 标准",
  description: "",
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
  models: [],
  ...overrides,
});

describe("Model Plaza V2 & Available Channels parity (P0-2, P1-4, P1-5, P1-7, P1-8, UX-13)", () => {
  it("P1-5: excludes video models like grok-imagine-video / sora / veo from imageOnly and honors allowImageGeneration", () => {
    const video1 = baseModel({ name: "grok-imagine-video" });
    const video2 = baseModel({ name: "sora-2" });
    const video3 = baseModel({ name: "veo-3-fast" });
    const imgModel = baseModel({
      name: "gpt-image-1.5",
      pricing: {
        ...baseModel().pricing!,
        billingMode: "image",
        perRequestPrice: 0.04,
      },
    });

    expect(isVideoModel(video1)).toBe(true);
    expect(isVideoModel(video2)).toBe(true);
    expect(isVideoModel(video3)).toBe(true);
    expect(isImageModel(video1)).toBe(false);
    expect(isImageModel(video2)).toBe(false);
    expect(isImageModel(video3)).toBe(false);
    expect(isImageModel(imgModel)).toBe(true);

    expect(isGroupImageModel({ allowImageGeneration: true }, imgModel)).toBe(
      true,
    );
    expect(isGroupImageModel({ allowImageGeneration: false }, imgModel)).toBe(
      false,
    );
    expect(isGroupImageModel({ allowImageGeneration: true }, video1)).toBe(
      false,
    );
  });

  it("P0-2 & P1-4: restores discount tag from V2 defaultPricing and applies active timePricing to PriceModelRow", () => {
    const group = baseGroup({ rateMultiplier: 0.5 });
    const model = baseModel({
      timePricing: {
        timezone: "UTC",
        weekdaysOnly: false,
        periods: [{ startTime: "00:00", endTime: "00:00", multiplier: 0.5 }],
      },
    });
    render(
      <PriceModelRow
        group={group}
        model={model}
        displayCurrency="USD"
        usdToCnyRate={7.2}
        currencyMeta={{
          walletCurrency: "USD",
          walletUnitValue: 1,
          customerCurrency: "USD",
          officialCurrency: "USD",
          officialPlatformCurrencies: {},
          officialModelCurrencies: {},
        }}
        copiedModel={null}
        onCopyModel={vi.fn()}
        now={new Date("2026-12-20T12:00:00Z")}
      />,
    );
    // 0.5 (group) * 0.5 (time_pricing) = 0.25 of $3/M = $0.75/M
    expect(screen.getAllByText(/\$0\.75/).length).toBeGreaterThanOrEqual(1);
    // Discount badge restored from default_pricing (official_pricing is null!)
    expect(screen.getByText(/2\.5 折/)).toBeInTheDocument();
  });

  it("P1-7: GroupPerformanceStrip renders 24h hourly buckets even when signed out (anonymous V2)", async () => {
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_call" && args?.endpoint === "pricing.performance") {
          return {
            start: "2026-12-20T00:00:00Z",
            bucket_seconds: 3600,
            summary: {
              success_rate: 99.6,
              avg_ttft_ms: 480,
              avg_latency_ms: 1900,
              requests: 240,
            },
            buckets: [
              {
                start: "2026-12-20T00:00:00Z",
                success_rate: 100,
                avg_ttft_ms: 450,
                avg_latency_ms: 1800,
                requests: 120,
              },
              {
                start: "2026-12-20T01:00:00Z",
                success_rate: 99.2,
                avg_ttft_ms: 510,
                avg_latency_ms: 2000,
                requests: 120,
              },
            ],
          };
        }
        return null;
      },
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <GroupPerformanceStrip groupId={7} platform="anthropic" enabled />
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId("lk-group-perf-7")).toBeInTheDocument();
    expect(screen.getByText(/99\.6%/)).toBeInTheDocument();
    expect(screen.getByTestId("lk-group-perf-buckets-7")).toBeInTheDocument();
  });

  it("P1-8 & UX-13: AvailableChannelsView shows personal multiplier, exclusive/peak badges, click-to-copy model ID, and quick-create Key", async () => {
    const user = userEvent.setup();
    const onCreateKey = vi.fn();
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_account_status") {
          return {
            signedIn: true,
            remembered: true,
            twoFactorPending: false,
            host: "sub2api.luchikey.com",
            user: { id: 1, email: "u@e.com", username: "" },
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "groups.rates") {
          return { "42": 0.65 };
        }
        if (cmd === "relay_call" && args?.endpoint === "channels.available") {
          return [
            {
              id: 1,
              name: "Premium Relay",
              description: "Direct official pool",
              status: "active",
              platforms: [
                {
                  platform: "anthropic",
                  groups: [
                    {
                      id: 42,
                      name: "Claude 专属",
                      rate_multiplier: 1,
                      is_exclusive: true,
                      subscription_type: "subscription",
                      peak_rate_enabled: true,
                      peak_start: "18:00",
                      peak_end: "23:00",
                      peak_rate_multiplier: 1.5,
                    },
                  ],
                  supported_models: [
                    {
                      name: "claude-sonnet-4-6",
                      pricing: {
                        billing_mode: "token",
                        input_price: 0.000003,
                        output_price: 0.000015,
                      },
                    },
                  ],
                },
              ],
            },
          ];
        }
        return null;
      },
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <AvailableChannelsView signedIn onCreateKeyForGroup={onCreateKey} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Premium Relay")).toBeInTheDocument();
    // Personal multiplier override 0.65× rendered
    await waitFor(() => expect(screen.getByText(/0\.65/)).toBeInTheDocument());
    // Exclusive & peak window badges rendered
    expect(screen.getAllByText(/专属/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/18:00–23:00/)).toBeInTheDocument();

    // UX-13: click-to-copy model ID chip
    const modelBtn = screen.getByRole("button", {
      name: /claude-sonnet-4-6/,
    });
    await user.click(modelBtn);
    await waitFor(() =>
      expect(mockCopyText).toHaveBeenCalledWith("claude-sonnet-4-6"),
    );

    // Quick-create Key for group 42
    const createBtn = screen.getByRole("button", { name: /建 Key|创建/ });
    await user.click(createBtn);
    expect(onCreateKey).toHaveBeenCalledWith(42);
  });

  it("GroupPerformanceStrip keeps native button role inside listitem wrappers and moves DOM focus on ArrowLeft/ArrowRight", async () => {
    const user = userEvent.setup();
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_call" && args?.endpoint === "pricing.performance") {
          return {
            start: "2026-12-20T00:00:00Z",
            bucket_seconds: 3600,
            summary: {
              success_rate: 99.6,
              avg_ttft_ms: 480,
              avg_latency_ms: 1900,
              requests: 240,
            },
            buckets: [
              {
                start: "2026-12-20T00:00:00Z",
                success_rate: 100,
                avg_ttft_ms: 450,
                avg_latency_ms: 1800,
                requests: 120,
              },
              {
                start: "2026-12-20T01:00:00Z",
                success_rate: 99.2,
                avg_ttft_ms: 510,
                avg_latency_ms: 2000,
                requests: 120,
              },
              {
                start: "2026-12-20T02:00:00Z",
                success_rate: 98.5,
                avg_ttft_ms: 540,
                avg_latency_ms: 2100,
                requests: 120,
              },
            ],
          };
        }
        return null;
      },
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <GroupPerformanceStrip groupId={9} platform="anthropic" enabled />
      </QueryClientProvider>,
    );

    const list = await screen.findByRole("list");
    const items = list.querySelectorAll('[role="listitem"]');
    expect(items).toHaveLength(3);
    const btn0 = items[0]!.querySelector("button")!;
    const btn1 = items[1]!.querySelector("button")!;
    const btn2 = items[2]!.querySelector("button")!;
    expect(btn0).not.toHaveAttribute("role");
    expect(btn1).not.toHaveAttribute("role");
    expect(btn2).not.toHaveAttribute("role");

    // Initial roving tabIndex pins default-selected last bucket to 0
    expect(btn0).toHaveAttribute("tabindex", "-1");
    expect(btn1).toHaveAttribute("tabindex", "-1");
    expect(btn2).toHaveAttribute("tabindex", "0");

    act(() => {
      btn0.focus();
    });
    expect(document.activeElement).toBe(btn0);
    expect(btn0).toHaveAttribute("tabindex", "0");
    expect(btn2).toHaveAttribute("tabindex", "-1");
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(btn1);
    expect(btn1).toHaveAttribute("tabindex", "0");
    expect(btn0).toHaveAttribute("tabindex", "-1");
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(btn2);
    expect(btn2).toHaveAttribute("tabindex", "0");
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(btn0);
    expect(btn0).toHaveAttribute("tabindex", "0");
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(btn1);
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(btn0);
  });

  it("AvailableChannelsView respects displayCurrency/usdToCnyRate/currencyMeta in model chip hover tooltip", async () => {
    const user = userEvent.setup();
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_call" && args?.endpoint === "groups.rates") {
          return {};
        }
        if (cmd === "relay_call" && args?.endpoint === "channels.available") {
          return [
            {
              id: 2,
              name: "CNY Relay",
              status: "active",
              platforms: [
                {
                  platform: "openai",
                  groups: [{ id: 10, name: "Standard", rate_multiplier: 1 }],
                  supported_models: [
                    {
                      name: "gpt-test",
                      pricing: {
                        billing_mode: "token",
                        input_price: 0.000001,
                        output_price: 0.000002,
                      },
                    },
                  ],
                },
              ],
            },
          ];
        }
        return null;
      },
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <AvailableChannelsView
          signedIn
          displayCurrency="CNY"
          usdToCnyRate={7.2}
          currencyMeta={{
            walletCurrency: "USD",
            walletUnitValue: 1,
            customerCurrency: "CNY",
            officialCurrency: "USD",
            officialPlatformCurrencies: {},
            officialModelCurrencies: {},
          }}
        />
      </QueryClientProvider>,
    );

    const chip = await screen.findByRole("button", { name: /gpt-test/ });
    await user.hover(chip);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("¥7.20");
  });
});
