import { describe, expect, it, vi } from "vitest";
import {
  requestPriceView,
  subscribePriceViewRequest,
  takePriceViewPayload,
} from "@/components/luchikey/prices/priceIntent";
import {
  GroupRatesSchema,
  ModelPricingSchema,
  PlazaPerformanceSchema,
  type PricingGroup,
  type PricingModel,
} from "@/lib/api/relayPricing";
import {
  convertModelAmount,
  formatModelAmount,
  formatMultiplier,
  formatSiteAmount,
  formatSiteCnyAmount,
  isValidPeakWindow,
  officialDiscountLabel,
  primaryComparisonCost,
  resolveBaseRate,
  resolveEffectiveRates,
  resolveIntervalPrices,
  resolveOfficialDisplayCurrency,
  resolveOfficialSourceCurrency,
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
    allowImageGeneration: false,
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
    expect(formatSiteCnyAmount(1.5)).toBe("¥1.50");
    expect(formatSiteCnyAmount(0.00012)).toBe("¥0.00012");
    expect(formatSiteCnyAmount(0)).toBe("¥0.00");
    expect(formatSiteCnyAmount(-3)).toBe("-¥3.00");
    expect(formatSiteCnyAmount(1e-8)).toBe("<¥0.000001");
    expect(formatSiteCnyAmount(Number.NaN)).toBe("—");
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

  it("computes official discount with CNY wallet credits and enforces 0.1 floor", () => {
    const usdCurrency = {
      walletCurrency: "USD",
      walletUnitValue: 1,
      customerCurrency: "CNY",
      officialCurrency: "CNY",
      officialPlatformCurrencies: {},
      officialModelCurrencies: {},
    };
    expect(officialDiscountLabel(1.5, 0.000003, usdCurrency, 7.2)).toBe(5);

    const cnyCurrency = { ...usdCurrency, walletCurrency: "CNY" };
    expect(officialDiscountLabel(10.8, 0.000003, cnyCurrency, 7.2)).toBe(5);
    expect(officialDiscountLabel(0.01, 0.000003, usdCurrency, 7.2)).toBeNull();
  });

  it("handles midnight-crossing HH:mm:ss peak windows and server timezone fallback", () => {
    expect(isValidPeakWindow("22:00:00", "02:30:00")).toBe(true);
    expect(isValidPeakWindow("25:00", "02:00")).toBe(false);

    // UTC 17:00 = +08:00 次日 01:00，落在 22:00:00–02:30:00 跨午夜峰谷内
    const utc17 = new Date("2026-11-26T17:00:00Z");
    expect(
      resolvePeakMultiplier(
        makeGroup({
          subscriptionType: "subscription",
          peakRateEnabled: true,
          peakStart: "22:00:00",
          peakEnd: "02:30:00",
          peakRateMultiplier: 1.5,
        }),
        "Asia/Shanghai",
        "+08:00",
        utc17,
      ),
    ).toEqual({ active: true, multiplier: 1.5, known: true });

    expect(
      resolveTimePricingMultiplier(
        {
          timezone: "",
          weekdaysOnly: false,
          periods: [
            { startTime: "22:00:00", endTime: "02:00", multiplier: 0.7 },
          ],
        },
        utc17,
        "Asia/Shanghai",
        "+08:00",
      ),
    ).toEqual({ active: true, multiplier: 0.7 });
  });

  it("formats negative model amounts with leading minus and compares video output per million", () => {
    expect(formatModelAmount(-3, "USD", 7.2)).toBe("-$3.00");
    expect(formatModelAmount(-3, "CNY", 7.2)).toBe("-¥21.60");

    const videoModel = makeModel({
      name: "video-gen",
      pricing: {
        ...makeModel().pricing!,
        billingMode: "video",
        inputPrice: null,
        outputPrice: 0.000002,
        perRequestPrice: null,
      },
    });
    expect(primaryComparisonCost(makeGroup(), videoModel, { 1: 0.5 })).toBe(1);
  });

  it("includes 1h and 12h cache write prices in resolveIntervalPrices", () => {
    const pricing = {
      ...makeModel().pricing!,
      cacheWrite1hPrice: 0.000004,
      cacheWrite12hPrice: 0.000006,
    };
    const resolved = resolveIntervalPrices(
      pricing,
      {
        minTokens: 200_000,
        maxTokens: null,
        tierLabel: "200k+",
        inputPrice: 0.000005,
        outputPrice: 0.00002,
        cacheWritePrice: null,
        cacheWrite1hPrice: 0.000008,
        cacheWrite12hPrice: null,
        cacheReadPrice: null,
        inputMultiplier: null,
        outputMultiplier: null,
        cacheWriteMultiplier: 1.5,
        cacheReadMultiplier: null,
        perRequestPrice: null,
      },
      1,
    );
    expect(resolved.cacheWrite1hPerMillion).toBeCloseTo(8);
    expect(resolved.cacheWrite12hPerMillion).toBeCloseTo(9);
  });

  it("falls back 1h cache write to interval cacheWritePrice and supports OfficialPricing", () => {
    const resolved = resolveIntervalPrices(
      {
        inputPrice: 0.000003,
        outputPrice: 0.000015,
        cacheWritePrice: 0.00000375,
        cacheWrite1hPrice: 0.000006,
        cacheWrite12hPrice: null,
        cacheReadPrice: 0.0000003,
      },
      {
        minTokens: 0,
        maxTokens: 200_000,
        tierLabel: "",
        inputPrice: 0.000003,
        outputPrice: 0.000015,
        cacheWritePrice: 0.000004,
        cacheWrite1hPrice: null,
        cacheWrite12hPrice: null,
        cacheReadPrice: null,
        inputMultiplier: null,
        outputMultiplier: null,
        cacheWriteMultiplier: null,
        cacheReadMultiplier: null,
        perRequestPrice: null,
      },
      1,
    );
    expect(resolved.cacheWrite1hPerMillion).toBeCloseTo(4);
    expect(resolved.cacheWrite12hPerMillion).toBeNull();

    const no1h = resolveIntervalPrices(
      {
        inputPrice: 0.000003,
        outputPrice: 0.000015,
        cacheWritePrice: 0.00000375,
        cacheWrite1hPrice: null,
        cacheWrite12hPrice: null,
        cacheReadPrice: 0.0000003,
      },
      {
        minTokens: 0,
        maxTokens: 200_000,
        tierLabel: "",
        inputPrice: 0.000003,
        outputPrice: 0.000015,
        cacheWritePrice: 0.000004,
        cacheWrite1hPrice: null,
        cacheWrite12hPrice: null,
        cacheReadPrice: null,
        inputMultiplier: null,
        outputMultiplier: null,
        cacheWriteMultiplier: null,
        cacheReadMultiplier: null,
        perRequestPrice: null,
      },
      1,
    );
    expect(no1h.cacheWrite1hPerMillion).toBeNull();
  });

  it("computes primaryComparisonCost for image models from tiers then imageOutputPrice", () => {
    const tiered = makeModel({
      name: "img-tiered",
      pricing: {
        ...makeModel().pricing!,
        billingMode: "image",
        inputPrice: null,
        outputPrice: null,
        perRequestPrice: 0.5,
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
            perRequestPrice: 0.2,
          },
          {
            minTokens: 0,
            maxTokens: null,
            tierLabel: "2K",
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
            perRequestPrice: 0.4,
          },
        ],
      },
    });
    const group = makeGroup({
      imageRateIndependent: true,
      imageRateMultiplier: 0.5,
    });
    expect(primaryComparisonCost(group, tiered)).toBeCloseTo(0.1);

    const tokenImg = makeModel({
      name: "img-token",
      pricing: {
        ...makeModel().pricing!,
        billingMode: "image",
        inputPrice: null,
        outputPrice: null,
        imageOutputPrice: 0.00004,
        perRequestPrice: null,
      },
    });
    expect(primaryComparisonCost(group, tokenImg)).toBeCloseTo(20);
  });

  it("includes active timePricing and peak multipliers in primaryComparisonCost", () => {
    const cheapBaseButPeakGroup = makeGroup({
      id: 1,
      rateMultiplier: 0.8,
    });
    const timePricedModel = makeModel({
      timePricing: {
        timezone: "Asia/Shanghai",
        weekdaysOnly: false,
        periods: [{ startTime: "18:00", endTime: "22:00", multiplier: 2 }],
      },
    });
    const steadyGroup = makeGroup({
      id: 2,
      rateMultiplier: 1,
    });
    const steadyModel = makeModel();
    const eveningUtc = new Date("2026-12-03T12:00:00Z"); // 20:00 Asia/Shanghai

    // 0.8 * 2 = 1.6 > 1.0, so steadyGroup is actually cheaper at 20:00
    const peakCost = primaryComparisonCost(
      cheapBaseButPeakGroup,
      timePricedModel,
      {
        serverTimezone: "Asia/Shanghai",
        now: eveningUtc,
      },
    );
    const steadyCost = primaryComparisonCost(steadyGroup, steadyModel, {
      serverTimezone: "Asia/Shanghai",
      now: eveningUtc,
    });
    expect(peakCost).toBeCloseTo(4.8); // 3 * 0.8 * 2
    expect(steadyCost).toBeCloseTo(3.0); // 3 * 1.0
    expect(peakCost).toBeGreaterThan(steadyCost);
  });

  it("avoids double-converting domestic CNY official pricing and computes accurate discount", () => {
    const parsed = ModelPricingSchema.parse({
      description: "",
      mode: "v2",
      performance_enabled: true,
      usd_to_cny_rate: 7.2,
      usd_to_cny_rate_defaulted: false,
      currency: {
        wallet_currency: "CNY",
        wallet_unit_value: 1,
        customer_currency: "CNY",
        official_currency: "USD",
      },
      groups: [
        {
          id: 9,
          name: "DeepSeek 专线",
          platform: "deepseek",
          rate_multiplier: 0.5,
          models: [
            {
              name: "deepseek-chat",
              platform: "deepseek",
              pricing: {
                billing_mode: "token",
                input_price: 0.000002,
                output_price: 0.000008,
              },
              official_pricing: {
                currency: "CNY",
                billing_mode: "token",
                input_price: 0.000002,
                output_price: 0.000008,
                per_request_price: null,
              },
            },
          ],
        },
      ],
    });

    expect(parsed.mode).toBe("v2");
    expect(parsed.performanceEnabled).toBe(true);
    const official = parsed.groups[0].models[0].officialPricing;
    expect(official?.currency).toBe("CNY");
    expect(official?.billingMode).toBe("token");

    // Source is CNY, display is CNY: must NOT multiply by 7.2 again
    const source = resolveOfficialSourceCurrency(official);
    const display = resolveOfficialDisplayCurrency(
      official,
      "deepseek-chat",
      "deepseek",
      parsed.currency,
      7.2,
    );
    expect(source).toBe("CNY");
    expect(display).toBe("CNY");
    expect(formatModelAmount(2, display, 7.2, source)).toBe("¥2.00");

    // Converting CNY -> USD divides by rate; USD -> CNY multiplies by rate
    expect(convertModelAmount(7.2, "CNY", "USD", 7.2)).toEqual({
      amount: 1,
      currency: "USD",
    });
    expect(formatModelAmount(7.2, "USD", 7.2, "CNY")).toBe("$1.00");
    expect(formatModelAmount(3, "CNY", 7.2, "USD")).toBe("¥21.60");

    // Discount badge with CNY official price:
    // Case A: CNY wallet (¥1/M vs ¥2/M official) => 5折
    expect(
      officialDiscountLabel(1.0, 0.000002, parsed.currency, 7.2, "CNY"),
    ).toBe(5);
    // Works even when usdToCnyRate is 0 because both are CNY
    expect(
      officialDiscountLabel(1.0, 0.000002, parsed.currency, 0, "CNY"),
    ).toBe(5);
    // Case B: USD wallet ($0.138889/M vs ¥2/M = $0.277778/M official) => 5折
    expect(
      officialDiscountLabel(
        1 / 7.2,
        0.000002,
        { ...parsed.currency!, walletCurrency: "USD" },
        7.2,
        "CNY",
      ),
    ).toBe(5);

    const perf = PlazaPerformanceSchema.parse({
      start: "2026-12-20T00:00:00Z",
      bucket_seconds: 3600,
      summary: {
        success_rate: 0.994,
        avg_ttft_ms: 412,
        avg_latency_ms: 1850,
      },
      buckets: [{ success_rate: 1, avg_ttft_ms: 390, avg_latency_ms: 1600 }],
    });
    expect(perf.summary?.successRate).toBeCloseTo(0.994);
    expect(perf.summary?.avgTtftMs).toBe(412);
    expect(perf.buckets).toHaveLength(1);
  });

  it("P2-1: formatSiteAmount honors walletCurrency and walletUnitValue instead of dividing USD gateways by 7", () => {
    const usdWallet = {
      walletCurrency: "USD",
      walletUnitValue: 1,
      customerCurrency: "USD",
      officialCurrency: "USD",
      officialPlatformCurrencies: {},
      officialModelCurrencies: {},
    };
    // USD gateway displaying USD must NOT divide by 7
    expect(formatSiteAmount(3, "USD", 7, usdWallet)).toBe("$3.00");
    // USD gateway displaying CNY multiplies by usdToCnyRate
    expect(formatSiteAmount(3, "CNY", 7, usdWallet)).toBe("¥21.00");
    // Custom walletUnitValue scales before currency conversion
    expect(
      formatSiteAmount(3, "CNY", 7.2, {
        ...usdWallet,
        walletCurrency: "CNY",
        walletUnitValue: 2,
      }),
    ).toBe("¥6.00");
    // Default (null currencyMeta) aligns with live plazaCurrency.ts USD default (P1-3)
    expect(formatSiteAmount(7.2, "USD", 7.2, null)).toBe("$7.20");
    expect(formatSiteAmount(1, "CNY", 7.2, null)).toBe("¥7.20");
    expect(
      formatSiteAmount(7.2, "USD", 7.2, {
        ...usdWallet,
        walletCurrency: "CNY",
      }),
    ).toBe("$1.00");
  });

  it("P0-2: parses V2 default_pricing and default_long_context_basis for comparison pricing", () => {
    const parsed = ModelPricingSchema.parse({
      description: "",
      mode: "v2",
      performance_enabled: true,
      usd_to_cny_rate: 7.2,
      usd_to_cny_rate_defaulted: false,
      currency: {
        wallet_currency: "USD",
        wallet_unit_value: 1,
        customer_currency: "USD",
        official_currency: "USD",
      },
      groups: [
        {
          id: 1,
          name: "Claude 标准",
          platform: "anthropic",
          rate_multiplier: 0.5,
          models: [
            {
              name: "claude-sonnet-4-6",
              platform: "anthropic",
              pricing: {
                billing_mode: "token",
                input_price: 0.000003,
                output_price: 0.000015,
              },
              official_pricing: null,
              default_pricing: {
                currency: "USD",
                billing_mode: "token",
                input_price: 0.000003,
                output_price: 0.000015,
              },
              default_long_context_basis: "input_tokens",
            },
          ],
        },
      ],
    });
    const row = parsed.groups[0].models[0];
    expect(row.officialPricing).toBeNull();
    expect(row.defaultPricing?.inputPrice).toBe(0.000003);
    expect(row.defaultLongContextBasis).toBe("input_tokens");
    // 0.5x of $3/M vs default_pricing $3/M => 5折
    expect(
      officialDiscountLabel(
        1.5,
        row.defaultPricing!.inputPrice!,
        parsed.currency,
        7.2,
        "USD",
      ),
    ).toBe(5);
  });
});
