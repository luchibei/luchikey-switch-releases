import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { PricingGroup, PricingModel } from "@/lib/api/relayPricing";
import { PriceGroupCard } from "@/components/luchikey/prices/PriceGroupCard";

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
  name: "混合分组",
  description: "",
  platform: "anthropic",
  subscriptionType: "standard",
  rateMultiplier: 1,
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

describe("PriceGroupCard", () => {
  it("groups models into billing sections when 2+ sections exist and puts priced models first", () => {
    const unpricedToken = makeModel({
      name: "token-unpriced",
      pricing: {
        ...makeModel().pricing!,
        inputPrice: null,
        outputPrice: null,
      },
    });
    const pricedToken = makeModel({ name: "token-priced" });
    const imgModel = makeModel({
      name: "img-1",
      pricing: {
        ...makeModel().pricing!,
        billingMode: "image",
        inputPrice: null,
        outputPrice: null,
        perRequestPrice: 0.1,
      },
    });
    const models = [unpricedToken, imgModel, pricedToken];
    render(
      <PriceGroupCard
        group={makeGroup({ models })}
        models={models}
        usdToCnyRate={7.2}
        currencyMeta={null}
        copiedModel={null}
        onCopyModel={vi.fn()}
      />,
    );

    expect(screen.getByText("按 Token（2）")).toBeInTheDocument();
    expect(screen.getByText("按图片（1）")).toBeInTheDocument();
    const names = screen
      .getAllByText(/token-priced|token-unpriced|img-1/)
      .map((el) => el.textContent);
    expect(names.indexOf("token-priced")).toBeLessThan(
      names.indexOf("token-unpriced"),
    );
  });

  it("hides section titles when all models share one billing mode and shows longContextDisabledNote only when official tiers > 1", () => {
    const m1 = makeModel({ name: "m1" });
    const m2 = makeModel({ name: "m2" });
    const { rerender } = render(
      <PriceGroupCard
        group={makeGroup({ longContextPricingEnabled: false })}
        models={[m1, m2]}
        usdToCnyRate={7.2}
        currencyMeta={null}
        copiedModel={null}
        onCopyModel={vi.fn()}
      />,
    );
    expect(screen.queryByText(/按 Token（/)).toBeNull();
    expect(screen.queryByText(/该分组未启用长上下文阶梯计费/)).toBeNull();

    const mWithOfficial = makeModel({
      name: "m-tiers",
      officialPricing: {
        inputPrice: 0.000003,
        outputPrice: 0.000015,
        cacheWritePrice: null,
        cacheWrite1hPrice: null,
        cacheWrite12hPrice: null,
        cacheReadPrice: null,
        intervals: [
          {
            minTokens: 0,
            maxTokens: 200_000,
            tierLabel: "",
            inputPrice: 0.000003,
            outputPrice: null,
            cacheWritePrice: null,
            cacheWrite1hPrice: null,
            cacheWrite12hPrice: null,
            cacheReadPrice: null,
            inputMultiplier: null,
            outputMultiplier: null,
            cacheWriteMultiplier: null,
            cacheReadMultiplier: null,
            perRequestPrice: null,
          },
          {
            minTokens: 200_000,
            maxTokens: null,
            tierLabel: "",
            inputPrice: 0.000006,
            outputPrice: null,
            cacheWritePrice: null,
            cacheWrite1hPrice: null,
            cacheWrite12hPrice: null,
            cacheReadPrice: null,
            inputMultiplier: null,
            outputMultiplier: null,
            cacheWriteMultiplier: null,
            cacheReadMultiplier: null,
            perRequestPrice: null,
          },
        ],
      },
    });
    rerender(
      <PriceGroupCard
        group={makeGroup({ longContextPricingEnabled: false })}
        models={[mWithOfficial]}
        usdToCnyRate={7.2}
        currencyMeta={null}
        copiedModel={null}
        onCopyModel={vi.fn()}
      />,
    );
    expect(
      screen.getByText(/该分组未启用长上下文阶梯计费/),
    ).toBeInTheDocument();
  });
});
