import { describe, expect, it, vi } from "vitest";
import {
  requestPriceView,
  subscribePriceViewRequest,
  takePriceViewPayload,
} from "@/components/luchikey/prices/priceIntent";
import {
  GroupRatesSchema,
  ModelPricingSchema,
  type PricingGroup,
  type PricingModel,
} from "@/lib/api/relayPricing";
import {
  formatModelAmount,
  formatMultiplier,
  officialDiscountLabel,
  primaryComparisonCost,
  resolveBaseRate,
  resolveEffectiveRates,
  resolveIntervalPrices,
  resolvePeakMultiplier,
  resolveTimePricingMultiplier,
} from "@/lib/luchikey/modelPrice";

function makeGroup(overrides: Partial<PricingGroup> = {}): PricingGroup {
  return {
    id: 1,
    name: "Claude Standard",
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
    models: [],
    ...overrides,
  };
}

function makeModel(overrides: Partial<PricingModel> = {}): PricingModel {
  return {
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
      perRequestPrice: null,
      imageMinimumCharge: null,
      maxReasoningEffortMultiplier: null,
      reasoningEffortMultipliers: {},
      intervals: [],
    },
    officialPricing: {
      inputPrice: 0.000003,
      outputPrice: 0.000015,
      cacheWritePrice: null,
      cacheWrite1hPrice: null,
      cacheWrite12hPrice: null,
      cacheReadPrice: null,
      intervals: [],
    },
    longContextBasis: null,
    timePricing: null,
    ...overrides,
  };
}

describe("modelPrice schemas and calculations", () => {
  it("parses GroupRatesSchema and handles null / invalid keys gracefully", () => {
    expect(GroupRatesSchema.parse(null)).toEqual({});
    expect(
      GroupRatesSchema.parse({ "5": 0.8, "6": 0, bad: 1, "0": 1, "-1": 1 }),
    ).toEqual({
      5: 0.8,
      6: 0,
    });
  });

  it("parses ModelPricingSchema with missing currency and zero rate", () => {
    const parsed = ModelPricingSchema.parse({
      description: "",
      usd_to_cny_rate: 0,
      usd_to_cny_rate_defaulted: false,
      currency: null,
      groups: [
        {
          id: 3,
          name: "Sub",
          platform: "anthropic",
          subscription_type: "subscription",
          rate_multiplier: 1,
          user_rate_multiplier: 0,
          models: [
            { name: "free-model", platform: "anthropic", pricing: null },
          ],
        },
      ],
    });
    expect(parsed.usdToCnyRate).toBe(0);
    expect(resolveBaseRate(parsed.groups[0])).toBe(0);
    expect(parsed.groups[0].models[0].pricing).toBeNull();
  });

  it("applies peak multiplier only to subscription groups inside [start, end)", () => {
    const sub = makeGroup({
      subscriptionType: "subscription",
      peakRateEnabled: true,
      peakStart: "14:00",
      peakEnd: "18:00",
      peakRateMultiplier: 2,
    });
    const inside = new Date("2026-11-26T07:00:00Z"); // 15:00 Asia/Shanghai
    const atEnd = new Date("2026-11-26T10:00:00Z"); // 18:00 Asia/Shanghai
    expect(
      resolvePeakMultiplier(sub, "Asia/Shanghai", "+08:00", inside).active,
    ).toBe(true);
    expect(
      resolvePeakMultiplier(sub, "Asia/Shanghai", "+08:00", inside).multiplier,
    ).toBe(2);
    expect(
      resolvePeakMultiplier(sub, "Asia/Shanghai", "+08:00", atEnd).active,
    ).toBe(false);

    // 非订阅组即使有字段也不启用高峰
    const standard = makeGroup({
      peakRateEnabled: true,
      peakStart: "14:00",
      peakEnd: "18:00",
      peakRateMultiplier: 2,
    });
    expect(
      resolvePeakMultiplier(standard, "Asia/Shanghai", "+08:00", inside).active,
    ).toBe(false);

    // start >= end 视作无高峰
    const inverted = makeGroup({
      subscriptionType: "subscription",
      peakRateEnabled: true,
      peakStart: "18:00",
      peakEnd: "14:00",
      peakRateMultiplier: 2,
    });
    expect(
      resolvePeakMultiplier(inverted, "Asia/Shanghai", "+08:00", inside).active,
    ).toBe(false);
  });

  it("evaluates time_pricing with weekdays_only and independent image/video rates", () => {
    const model = makeModel({
      timePricing: {
        timezone: "Asia/Shanghai",
        weekdaysOnly: true,
        periods: [{ startTime: "09:00", endTime: "00:00", multiplier: 0.75 }],
      },
    });
    // 2026-11-26 是周四 10:00 Asia/Shanghai (02:00 UTC)
    const thu = new Date("2026-11-26T02:00:00Z");
    // 2026-11-28 是周六
    const sat = new Date("2026-11-28T02:00:00Z");
    expect(resolveTimePricingMultiplier(model.timePricing, thu)).toEqual({
      active: true,
      multiplier: 0.75,
    });
    expect(resolveTimePricingMultiplier(model.timePricing, sat)).toEqual({
      active: false,
      multiplier: 1,
    });

    const group = makeGroup({
      rateMultiplier: 1,
      imageRateIndependent: true,
      imageRateMultiplier: 0.5,
      videoRateIndependent: true,
      videoRateMultiplier: 0.6,
    });
    const rates = resolveEffectiveRates(group, model, {
      groupRates: { 1: 0.8 },
      now: thu,
    });
    expect(rates.baseRate).toBe(0.8);
    expect(rates.imageRate).toBe(0.5);
    expect(rates.videoRate).toBe(0.6);
    expect(rates.liveTokenRate).toBeCloseTo(0.6);
  });

  it("resolves intervals, currency conversion, discount, and comparison cost", () => {
    const model = makeModel();
    const resolved = resolveIntervalPrices(
      model.pricing!,
      {
        minTokens: 200000,
        maxTokens: null,
        tierLabel: ">200K",
        inputPrice: null,
        outputPrice: 0.000022,
        cacheWritePrice: null,
        cacheWrite1hPrice: null,
        cacheWrite12hPrice: null,
        cacheReadPrice: null,
        inputMultiplier: 2,
        outputMultiplier: null,
        cacheWriteMultiplier: null,
        cacheReadMultiplier: null,
        perRequestPrice: null,
      },
      0.8,
    );
    expect(resolved.inputPerMillion).toBeCloseTo(4.8);
    expect(resolved.outputPerMillion).toBeCloseTo(17.6);
    expect(formatModelAmount(0.00012, "USD", 7.2)).toBe("$0.00012");
    expect(formatModelAmount(1.5, "CNY", 7.2)).toBe("¥10.80");
    expect(formatModelAmount(1e-8, "USD")).toBe("<$0.000001");
    expect(formatMultiplier(0.85)).toBe("0.85");
    expect(
      officialDiscountLabel(
        2.4,
        0.000003,
        {
          walletCurrency: "USD",
          walletUnitValue: 1,
          customerCurrency: "CNY",
          officialCurrency: "USD",
          officialPlatformCurrencies: {},
          officialModelCurrencies: {},
        },
        7.2,
      ),
    ).toBe(8);
    expect(primaryComparisonCost(makeGroup(), model, { 1: 0.5 })).toBeCloseTo(
      1.5,
    );
  });

  it("delivers one-shot price view intent payloads and notifies listeners", () => {
    const listener = vi.fn();
    const unsub = subscribePriceViewRequest(listener);
    requestPriceView({ groupIds: [3], keyName: "My Key", search: "claude" });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(takePriceViewPayload()).toEqual({
      groupIds: [3],
      keyName: "My Key",
      search: "claude",
    });
    expect(takePriceViewPayload()).toBeNull();
    unsub();
  });
});
