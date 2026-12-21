import { z } from "zod";
import {
  bool,
  list,
  num,
  optionalNum,
  optionalStr,
  relayCall,
  str,
} from "./relayGateway";

const IntervalSchema = z
  .object({
    min_tokens: num(),
    max_tokens: optionalNum(),
    tier_label: str(),
    input_price: optionalNum(),
    output_price: optionalNum(),
    cache_write_price: optionalNum(),
    cache_write_1h_price: optionalNum(),
    cache_write_12h_price: optionalNum(),
    cache_read_price: optionalNum(),
    input_multiplier: optionalNum(),
    output_multiplier: optionalNum(),
    cache_write_multiplier: optionalNum(),
    cache_read_multiplier: optionalNum(),
    per_request_price: optionalNum(),
  })
  .transform((i) => ({
    minTokens: i.min_tokens,
    maxTokens: i.max_tokens,
    tierLabel: i.tier_label,
    inputPrice: i.input_price,
    outputPrice: i.output_price,
    cacheWritePrice: i.cache_write_price,
    cacheWrite1hPrice: i.cache_write_1h_price,
    cacheWrite12hPrice: i.cache_write_12h_price,
    cacheReadPrice: i.cache_read_price,
    inputMultiplier: i.input_multiplier,
    outputMultiplier: i.output_multiplier,
    cacheWriteMultiplier: i.cache_write_multiplier,
    cacheReadMultiplier: i.cache_read_multiplier,
    perRequestPrice: i.per_request_price,
  }));

const BILLING_MODES = ["token", "per_request", "image", "video"] as const;
export type PricingBillingMode = (typeof BILLING_MODES)[number] | "other";

const PricingDetailsSchema = z
  .object({
    billing_mode: str("token").transform(
      (m): PricingBillingMode =>
        (BILLING_MODES as readonly string[]).includes(m)
          ? (m as (typeof BILLING_MODES)[number])
          : "other",
    ),
    input_price: optionalNum(),
    output_price: optionalNum(),
    cache_write_price: optionalNum(),
    cache_write_1h_price: optionalNum(),
    cache_write_12h_price: optionalNum(),
    cache_read_price: optionalNum(),
    image_input_price: optionalNum(),
    image_output_price: optionalNum(),
    per_request_price: optionalNum(),
    image_minimum_charge: optionalNum(),
    max_reasoning_effort_multiplier: optionalNum(),
    reasoning_effort_multipliers: z
      .record(z.string(), num())
      .nullish()
      .transform((v) => v ?? {}),
    intervals: list(IntervalSchema),
  })
  .transform((p) => ({
    billingMode: p.billing_mode,
    inputPrice: p.input_price,
    outputPrice: p.output_price,
    cacheWritePrice: p.cache_write_price,
    cacheWrite1hPrice: p.cache_write_1h_price,
    cacheWrite12hPrice: p.cache_write_12h_price,
    cacheReadPrice: p.cache_read_price,
    imageInputPrice: p.image_input_price,
    imageOutputPrice: p.image_output_price,
    perRequestPrice: p.per_request_price,
    imageMinimumCharge: p.image_minimum_charge,
    maxReasoningEffortMultiplier: p.max_reasoning_effort_multiplier,
    reasoningEffortMultipliers: p.reasoning_effort_multipliers,
    intervals: p.intervals,
  }))
  .nullish()
  .transform((v) => v ?? null);

export interface OfficialPricingDetails {
  inputPrice: number | null;
  outputPrice: number | null;
  cacheWritePrice: number | null;
  cacheWrite1hPrice: number | null;
  cacheWrite12hPrice: number | null;
  cacheReadPrice: number | null;
  intervals: PricingInterval[];
  /** 官方原价存储币种（`CNY` | `USD`，老网关缺省按 `USD`） */
  currency?: string | null;
  billingMode?: string | null;
  perRequestPrice?: number | null;
}

const OfficialPricingSchema = z
  .object({
    input_price: optionalNum(),
    output_price: optionalNum(),
    cache_write_price: optionalNum(),
    cache_write_1h_price: optionalNum(),
    cache_write_12h_price: optionalNum(),
    cache_read_price: optionalNum(),
    intervals: list(IntervalSchema),
    currency: optionalStr(),
    billing_mode: optionalStr(),
    per_request_price: optionalNum(),
  })
  .transform(
    (o): OfficialPricingDetails => ({
      inputPrice: o.input_price,
      outputPrice: o.output_price,
      cacheWritePrice: o.cache_write_price,
      cacheWrite1hPrice: o.cache_write_1h_price,
      cacheWrite12hPrice: o.cache_write_12h_price,
      cacheReadPrice: o.cache_read_price,
      intervals: o.intervals,
      currency: o.currency ? o.currency.trim().toUpperCase() : null,
      billingMode: o.billing_mode ? o.billing_mode.trim() : null,
      perRequestPrice: o.per_request_price,
    }),
  )
  .nullish()
  .transform((v) => v ?? null);

const TimePricingPeriodSchema = z
  .object({
    start_time: str(),
    end_time: str(),
    multiplier: num(1),
  })
  .transform((p) => ({
    startTime: p.start_time,
    endTime: p.end_time,
    multiplier: p.multiplier,
  }));

const TimePricingSchema = z
  .object({
    timezone: str(),
    weekdays_only: bool(),
    periods: list(TimePricingPeriodSchema),
  })
  .transform((tp) => ({
    timezone: tp.timezone,
    weekdaysOnly: tp.weekdays_only,
    periods: tp.periods,
  }))
  .nullish()
  .transform((v) => v ?? null);

const ModelPricingRowSchema = z
  .object({
    name: z.string().min(1),
    platform: str(),
    pricing: PricingDetailsSchema,
    official_pricing: OfficialPricingSchema,
    default_pricing: OfficialPricingSchema,
    long_context_basis: optionalStr(),
    default_long_context_basis: optionalStr(),
    time_pricing: TimePricingSchema,
  })
  .transform((m) => ({
    name: m.name,
    platform: m.platform,
    pricing: m.pricing,
    officialPricing: m.official_pricing,
    defaultPricing: m.default_pricing,
    longContextBasis: m.long_context_basis,
    defaultLongContextBasis: m.default_long_context_basis,
    timePricing: m.time_pricing,
  }));

const GroupPricingSchema = z
  .object({
    id: z.number().int().positive(),
    name: str(),
    description: str(),
    platform: str(),
    subscription_type: str("standard"),
    rate_multiplier: num(1),
    user_rate_multiplier: optionalNum(),
    peak_rate_enabled: bool(),
    peak_start: str(),
    peak_end: str(),
    peak_rate_multiplier: num(1),
    is_exclusive: bool(),
    image_rate_independent: bool(),
    image_rate_multiplier: num(1),
    video_rate_independent: bool(),
    video_rate_multiplier: num(1),
    long_context_pricing_enabled: bool(true),
    allow_image_generation: bool(),
    models: list(ModelPricingRowSchema),
  })
  .transform((g) => ({
    id: g.id,
    name: g.name,
    description: g.description,
    platform: g.platform,
    subscriptionType: g.subscription_type,
    rateMultiplier: g.rate_multiplier,
    userRateMultiplier: g.user_rate_multiplier,
    peakRateEnabled: g.peak_rate_enabled,
    peakStart: g.peak_start,
    peakEnd: g.peak_end,
    peakRateMultiplier: g.peak_rate_multiplier,
    isExclusive: g.is_exclusive,
    imageRateIndependent: g.image_rate_independent,
    imageRateMultiplier: g.image_rate_multiplier,
    videoRateIndependent: g.video_rate_independent,
    videoRateMultiplier: g.video_rate_multiplier,
    longContextPricingEnabled: g.long_context_pricing_enabled,
    allowImageGeneration: g.allow_image_generation,
    models: g.models,
  }));

const CurrencySchema = z
  .object({
    wallet_currency: str(),
    wallet_unit_value: num(0),
    customer_currency: str(),
    official_currency: str(),
    official_platform_currencies: z
      .record(z.string(), z.string())
      .nullish()
      .transform((v) => v ?? {}),
    official_model_currencies: z
      .record(z.string(), z.string())
      .nullish()
      .transform((v) => v ?? {}),
  })
  .transform((c) => ({
    walletCurrency: c.wallet_currency,
    walletUnitValue: c.wallet_unit_value,
    customerCurrency: c.customer_currency,
    officialCurrency: c.official_currency,
    officialPlatformCurrencies: c.official_platform_currencies,
    officialModelCurrencies: c.official_model_currencies,
  }))
  .nullish()
  .transform((v) => v ?? null);

export const ModelPricingSchema = z
  .object({
    description: str(),
    mode: str("v1"),
    performance_enabled: bool(),
    usd_to_cny_rate: num(0),
    usd_to_cny_rate_defaulted: bool(),
    currency: CurrencySchema,
    groups: list(GroupPricingSchema),
  })
  .transform((d) => ({
    description: d.description,
    mode: d.mode,
    performanceEnabled: d.performance_enabled,
    usdToCnyRate: d.usd_to_cny_rate,
    usdToCnyRateDefaulted: d.usd_to_cny_rate_defaulted,
    currency: d.currency,
    groups: d.groups,
  }));

const PlazaPerformanceMetricsSchema = z
  .object({
    success_rate: optionalNum(),
    avg_ttft_ms: optionalNum(),
    avg_latency_ms: optionalNum(),
    total_requests: optionalNum(),
    requests: optionalNum(),
    has_samples: bool(),
  })
  .transform((m) => ({
    successRate: m.success_rate,
    avgTtftMs: m.avg_ttft_ms,
    avgLatencyMs: m.avg_latency_ms,
    requests: m.total_requests ?? m.requests ?? null,
    hasSamples: m.has_samples,
  }));

export const PlazaPerformanceSchema = z
  .object({
    start: str(),
    bucket_seconds: num(),
    summary: PlazaPerformanceMetricsSchema.nullish().transform(
      (v) => v ?? null,
    ),
    buckets: list(PlazaPerformanceMetricsSchema),
  })
  .transform((d) => ({
    start: d.start,
    bucketSeconds: d.bucket_seconds,
    summary: d.summary,
    buckets: d.buckets,
  }));

export type PlazaPerformance = z.output<typeof PlazaPerformanceSchema>;

export const GroupRatesSchema = z
  .record(z.string(), num())
  .nullish()
  .transform(
    (rates) =>
      Object.fromEntries(
        Object.entries(rates ?? {})
          .filter(([id, r]) => /^[1-9]\d*$/.test(id) && r >= 0)
          .map(([id, r]) => [Number(id), r]),
      ) as Record<number, number>,
  );

export type PricingInterval = z.output<typeof IntervalSchema>;
export type ModelPricingDetails = NonNullable<
  z.output<typeof PricingDetailsSchema>
>;
export type ModelTimePricing = NonNullable<z.output<typeof TimePricingSchema>>;
type ParsedPricingModel = z.output<typeof ModelPricingRowSchema>;
export type PricingModel = Omit<
  ParsedPricingModel,
  "defaultPricing" | "defaultLongContextBasis"
> & {
  defaultPricing?: OfficialPricingDetails | null;
  defaultLongContextBasis?: string | null;
};
export type PricingGroup = Omit<
  z.output<typeof GroupPricingSchema>,
  "models"
> & {
  models: PricingModel[];
};
export type PricingCurrency = NonNullable<z.output<typeof CurrencySchema>>;
export type RelayModelPricing = Omit<
  z.output<typeof ModelPricingSchema>,
  "groups"
> & {
  groups: PricingGroup[];
};
export type RelayGroupRates = z.output<typeof GroupRatesSchema>;

const AvailableChannelGroupSchema = z
  .object({
    id: num(),
    name: str(),
    platform: str(),
    subscription_type: str("standard"),
    rate_multiplier: optionalNum(),
    peak_rate_enabled: bool(),
    peak_start: str(),
    peak_end: str(),
    peak_rate_multiplier: optionalNum(),
    is_exclusive: bool(),
  })
  .transform((g) => ({
    id: g.id,
    name: g.name,
    platform: g.platform,
    subscriptionType: g.subscription_type,
    rateMultiplier: g.rate_multiplier ?? null,
    peakRateEnabled: g.peak_rate_enabled,
    peakStart: g.peak_start,
    peakEnd: g.peak_end,
    peakRateMultiplier: g.peak_rate_multiplier ?? null,
    isExclusive: g.is_exclusive,
  }));

export interface AvailableChannelSupportedModel {
  name: string;
  platform: string;
  pricing: ModelPricingDetails | null;
}

const AvailableChannelSupportedModelSchema = z.union([
  z.string().transform(
    (name): AvailableChannelSupportedModel => ({
      name: name.trim(),
      platform: "",
      pricing: null,
    }),
  ),
  z
    .object({
      name: str(),
      platform: str(),
      pricing: PricingDetailsSchema,
    })
    .transform(
      (m): AvailableChannelSupportedModel => ({
        name: m.name.trim(),
        platform: m.platform.trim(),
        pricing: m.pricing,
      }),
    ),
]);

const AvailableChannelPlatformSectionSchema = z
  .object({
    platform: str(),
    groups: list(AvailableChannelGroupSchema),
    supported_models: list(AvailableChannelSupportedModelSchema),
    models: list(AvailableChannelSupportedModelSchema),
  })
  .transform((section) => {
    const rawModels =
      section.supported_models.length > 0
        ? section.supported_models
        : section.models;
    const modelNames: string[] = [];
    const supportedModels: AvailableChannelSupportedModel[] = [];
    const seenModels = new Set<string>();
    for (const m of rawModels) {
      if (!m.name || seenModels.has(m.name)) continue;
      seenModels.add(m.name);
      modelNames.push(m.name);
      supportedModels.push(m);
    }
    return {
      platform: section.platform.trim(),
      groups: section.groups,
      models: modelNames,
      supportedModels,
    };
  });

export type AvailableChannelPlatformSection = Omit<
  z.output<typeof AvailableChannelPlatformSectionSchema>,
  "supportedModels"
> & {
  supportedModels?: AvailableChannelSupportedModel[];
};

export const AvailableChannelSchema = z
  .object({
    id: num(),
    name: str(),
    platform: str(),
    status: str("active"),
    description: str(),
    group_ids: list(num()),
    group_names: list(str()),
    models: list(str()),
    rate_multiplier: optionalNum(),
    priority: optionalNum(),
    platforms: list(AvailableChannelPlatformSectionSchema),
  })
  .transform((ch) => {
    const sections = ch.platforms;
    const hasNested = sections.length > 0;

    const groupIds: number[] = [];
    const seenGroupIds = new Set<number>();
    const groupNames: string[] = [];
    const seenGroupNames = new Set<string>();
    const models: string[] = [];
    const seenModels = new Set<string>();
    const rateValues = new Set<number>();

    const addGroupId = (id: number) => {
      if (id > 0 && !seenGroupIds.has(id)) {
        seenGroupIds.add(id);
        groupIds.push(id);
      }
    };
    const addGroupName = (name: string) => {
      const trimmed = name.trim();
      if (trimmed && !seenGroupNames.has(trimmed)) {
        seenGroupNames.add(trimmed);
        groupNames.push(trimmed);
      }
    };
    const addModel = (name: string) => {
      const trimmed = name.trim();
      if (trimmed && !seenModels.has(trimmed)) {
        seenModels.add(trimmed);
        models.push(trimmed);
      }
    };

    if (hasNested) {
      for (const section of sections) {
        for (const group of section.groups) {
          addGroupId(group.id);
          addGroupName(group.name);
          if (group.rateMultiplier !== null && group.rateMultiplier > 0) {
            rateValues.add(group.rateMultiplier);
          }
        }
        for (const model of section.models) {
          addModel(model);
        }
      }
    }
    for (const id of ch.group_ids) addGroupId(id);
    for (const name of ch.group_names) addGroupName(name);
    for (const model of ch.models) addModel(model);

    const primaryPlatform =
      ch.platform.trim() || sections.find((s) => s.platform)?.platform || "";
    const derivedRate =
      ch.rate_multiplier ??
      (rateValues.size === 1 ? Array.from(rateValues)[0] : null);

    return {
      id: ch.id,
      name: ch.name,
      platform: primaryPlatform,
      status: ch.status,
      description: ch.description,
      groupIds,
      groupNames,
      models,
      rateMultiplier: derivedRate,
      priority: ch.priority ?? null,
      platforms: sections,
    };
  });

type ParsedAvailableChannel = z.output<typeof AvailableChannelSchema>;
export type AvailableChannel = Omit<ParsedAvailableChannel, "platforms"> & {
  platforms?: AvailableChannelPlatformSection[];
};

export const AvailableChannelsSchema = z
  .union([
    z.array(AvailableChannelSchema),
    z
      .object({
        items: list(AvailableChannelSchema),
        channels: list(AvailableChannelSchema),
      })
      .transform((obj) => (obj.channels.length > 0 ? obj.channels : obj.items)),
  ])
  .transform((items) => items);

export function fetchGroupPerformance(
  groupId: number,
  platform?: string,
  model?: string,
): Promise<PlazaPerformance> {
  const query: Record<string, string> = { group_id: String(groupId) };
  const trimmedPlatform = platform?.trim();
  const trimmedModel = model?.trim();
  if (trimmedPlatform && trimmedModel) {
    query.platform = trimmedPlatform;
    query.model = trimmedModel;
  }
  return relayCall("pricing.performance", PlazaPerformanceSchema, {
    query,
  });
}

export const pricingApi = {
  list: (): Promise<RelayModelPricing> =>
    relayCall("pricing.list", ModelPricingSchema),
  plaza: (): Promise<RelayModelPricing> =>
    relayCall("pricing.plaza", ModelPricingSchema),
  performance: fetchGroupPerformance,
  groupRates: (): Promise<RelayGroupRates> =>
    relayCall("groups.rates", GroupRatesSchema),
  availableChannels: (): Promise<AvailableChannel[]> =>
    relayCall("channels.available", AvailableChannelsSchema),
};
