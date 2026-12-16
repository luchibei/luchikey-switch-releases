import { z } from "zod";
import {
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
    daily_limit_usd: optionalNum(),
    weekly_limit_usd: optionalNum(),
    monthly_limit_usd: optionalNum(),
    rate_multiplier: num(1),
  })
  .transform((g) => ({
    id: g.id,
    name: g.name,
    platform: g.platform,
    dailyLimitUsd: g.daily_limit_usd,
    weeklyLimitUsd: g.weekly_limit_usd,
    monthlyLimitUsd: g.monthly_limit_usd,
    rateMultiplier: g.rate_multiplier,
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

export type RelaySubscription = z.output<typeof SubscriptionItemSchema>;

export const subscriptionsApi = {
  list: (): Promise<RelaySubscription[]> =>
    relayCall("subscriptions.list", SubscriptionListSchema),
};
