import { beforeAll, describe, expect, it } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { PricingGroup, PricingModel } from "@/lib/api/relayPricing";
import {
  buildGroupOptions,
  buildRateOptions,
  buildSearchText,
  isImageModel,
} from "@/components/luchikey/prices/priceSearch";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const model = (overrides: Partial<PricingModel> = {}): PricingModel => ({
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

const group = (overrides: Partial<PricingGroup> = {}): PricingGroup => ({
  id: 1,
  name: "主力组",
  description: "高可用通道",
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
  models: [model()],
  ...overrides,
});

describe("priceSearch", () => {
  it("builds search text including group, description, platform, claude alias, and billing mode", () => {
    const t = i18n.getFixedT("zh");
    const text = buildSearchText(group(), model(), t);
    expect(text).toContain("主力组");
    expect(text).toContain("高可用通道");
    expect(text).toContain("claude");
    expect(text).toContain("按 token");
  });

  it("detects image models by billingMode, imageOutputPrice, or name", () => {
    expect(isImageModel(model())).toBe(false);
    expect(
      isImageModel(
        model({
          pricing: { ...model().pricing!, billingMode: "image" },
        }),
      ),
    ).toBe(true);
    expect(
      isImageModel(
        model({
          pricing: { ...model().pricing!, imageOutputPrice: 0.00004 },
        }),
      ),
    ).toBe(true);
    expect(isImageModel(model({ name: "flux-pro" }))).toBe(true);
  });

  it("sorts group options by zh-CN and marks rate mismatches disabled", () => {
    const t = i18n.getFixedT("zh");
    const g1 = group({ id: 1, name: "B组", rateMultiplier: 1 });
    const g2 = group({ id: 2, name: "A组", rateMultiplier: 0.5 });
    const opts = buildGroupOptions([g1, g2], "all", "0.5", undefined, t);
    expect(opts.map((o) => [o.label, o.disabled])).toEqual([
      ["A组", false],
      ["B组", true],
    ]);

    const rates = buildRateOptions([g1, g2], "all", 2, undefined);
    expect(rates).toEqual([
      { value: "0.5", label: "0.5×", disabled: false },
      { value: "1", label: "1×", disabled: true },
    ]);
  });
});
