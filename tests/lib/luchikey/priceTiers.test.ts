import { describe, expect, it } from "vitest";
import {
  billingRateFor,
  billingSectionOf,
  formatTierLabel,
  formatTimeWindow,
  isInputOnlyModel,
  modelHasPrice,
  orderedEffortEntries,
  periodRate,
  resolveMediaTiers,
} from "@/lib/luchikey/priceTiers";
import type { PricingModel } from "@/lib/api/relayPricing";

const baseModel = (overrides: Partial<PricingModel> = {}): PricingModel => ({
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

describe("priceTiers", () => {
  it("formats tier labels with custom label, ≤max, >min, and M/K units", () => {
    expect(
      formatTierLabel({ tierLabel: "", minTokens: 0, maxTokens: 200_000 }),
    ).toBe("≤200K");
    expect(
      formatTierLabel({ tierLabel: "", minTokens: 200_000, maxTokens: null }),
    ).toBe(">200K");
    expect(
      formatTierLabel({ tierLabel: "", minTokens: 1_500_000, maxTokens: null }),
    ).toBe(">1.5M");
    expect(
      formatTierLabel({
        tierLabel: "1K",
        minTokens: 0,
        maxTokens: 200_000,
      }),
    ).toBe("1K");
  });

  it("resolves media tiers only for image/video/per_request and skips null prices", () => {
    const model = baseModel();
    expect(resolveMediaTiers(model.pricing, 0.5)).toEqual([]);

    const imgPricing = {
      ...model.pricing!,
      billingMode: "image" as const,
      intervals: [
        {
          minTokens: 0,
          maxTokens: null,
          tierLabel: "1K",
          inputPrice: null,
          outputPrice: null,
          cacheWritePrice: null,
          cacheWrite1hPrice: null,
          cacheWrite12hPrice: null,
          cacheReadPrice: null,
          inputMultiplier: null,
          outputMultiplier: null,
          cacheWriteMultiplier: null,
          cacheReadMultiplier: null,
          perRequestPrice: 0.134,
        },
        {
          minTokens: 0,
          maxTokens: null,
          tierLabel: "empty",
          inputPrice: null,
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
    };
    expect(resolveMediaTiers(imgPricing, 0.5)).toEqual([
      { label: "1K", price: 0.067 },
    ]);
  });

  it("picks billingRateFor by billing mode", () => {
    const rates = {
      standardRate: 1,
      imageRate: 0.5,
      videoRate: 2,
      periodActive: false,
      periodMultiplier: 1,
    };
    expect(billingRateFor(rates, "image")).toBe(0.5);
    expect(billingRateFor(rates, "video")).toBe(2);
    expect(billingRateFor(rates, "token")).toBe(1);
    expect(billingRateFor(rates, "per_request")).toBe(1);
  });

  it("identifies input-only models, modelHasPrice, billingSectionOf, periodRate, formatTimeWindow, orderedEffortEntries", () => {
    const embed = baseModel({
      name: "text-embedding-3-large",
      pricing: { ...baseModel().pricing!, outputPrice: null },
    });
    expect(isInputOnlyModel(embed)).toBe(true);
    expect(isInputOnlyModel(baseModel())).toBe(false);

    expect(modelHasPrice(baseModel())).toBe(true);
    expect(modelHasPrice(baseModel({ pricing: null }))).toBe(false);
    expect(billingSectionOf(baseModel({ pricing: null }))).toBe("token");

    expect(periodRate(0.8, 0.5)).toBe(0.4);
    expect(formatTimeWindow("00:30:00", "08:30:00")).toBe("00:30–08:30");
    expect(formatTimeWindow("09:00", "18:00")).toBe("09:00–18:00");
    expect(formatTimeWindow("09:30", "18:00")).toBe("09:30–18:00");

    expect(
      orderedEffortEntries({ high: 1.5, low: 0.8, max: 2, bad: 0, neg: -1 }),
    ).toEqual([
      ["low", 0.8],
      ["high", 1.5],
      ["max", 2],
    ]);
  });
});
