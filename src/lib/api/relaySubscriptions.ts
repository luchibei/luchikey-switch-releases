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

const SubscriptionGroupSchema = z
  .object({
    id: num(),
    name: str(),
    platform: str(),
    description: optionalStr(),
    daily_limit_usd: optionalNum(),
    weekly_limit_usd: optionalNum(),
    monthly_limit_usd: optionalNum(),
    rate_multiplier: num(1),
    peak_rate_enabled: bool(),
    peak_start: optionalStr(),
    peak_end: optionalStr(),
    peak_rate_multiplier: optionalNum(),
  })
  .transform((g) => ({
    id: g.id,
    name: g.name,
    platform: g.platform,
    description: g.description,
    dailyLimitUsd: g.daily_limit_usd,
    weeklyLimitUsd: g.weekly_limit_usd,
    monthlyLimitUsd: g.monthly_limit_usd,
    rateMultiplier: g.rate_multiplier,
    peakRateEnabled: g.peak_rate_enabled,
    peakStart: g.peak_start,
    peakEnd: g.peak_end,
    peakRateMultiplier: g.peak_rate_multiplier,
  }));

export const SubscriptionItemSchema = z
  .object({
    id: num(),
    group_id: num(),
    group: SubscriptionGroupSchema.nullish().transform((v) => v ?? null),
    status: str("active"),
    expires_at: optionalStr(),
    starts_at: optionalStr(),
    daily_usage_usd: num(),
    weekly_usage_usd: num(),
    monthly_usage_usd: num(),
    daily_window_start: optionalStr(),
    weekly_window_start: optionalStr(),
    monthly_window_start: optionalStr(),
  })
  .transform((s) => ({
    id: s.id,
    groupId: s.group_id,
    group: s.group,
    status: s.status,
    expiresAt: s.expires_at,
    startsAt: s.starts_at,
    dailyUsageUsd: s.daily_usage_usd,
    weeklyUsageUsd: s.weekly_usage_usd,
    monthlyUsageUsd: s.monthly_usage_usd,
    dailyWindowStart: s.daily_window_start,
    weeklyWindowStart: s.weekly_window_start,
    monthlyWindowStart: s.monthly_window_start,
  }));

export const SubscriptionListSchema = list(SubscriptionItemSchema);

type ParsedSubscriptionGroup = z.output<typeof SubscriptionGroupSchema>;
export type RelaySubscriptionGroup = Omit<
  ParsedSubscriptionGroup,
  | "description"
  | "peakRateEnabled"
  | "peakStart"
  | "peakEnd"
  | "peakRateMultiplier"
> & {
  description?: string | null;
  peakRateEnabled?: boolean;
  peakStart?: string | null;
  peakEnd?: string | null;
  peakRateMultiplier?: number | null;
};

type ParsedSubscription = z.output<typeof SubscriptionItemSchema>;
export type RelaySubscription = Omit<ParsedSubscription, "group"> & {
  group: RelaySubscriptionGroup | null;
};

export const subscriptionsApi = {
  list: (): Promise<RelaySubscription[]> =>
    relayCall("subscriptions.list", SubscriptionListSchema),
};
