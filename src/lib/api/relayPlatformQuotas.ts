import { z } from "zod";
import {
  list,
  num,
  optionalNum,
  optionalStr,
  relayCall,
  str,
} from "./relayGateway";

const PlatformQuotaItemSchema = z
  .object({
    platform: str(),
    daily_usage_usd: num(),
    daily_limit_usd: optionalNum(),
    daily_window_resets_at: optionalStr(),
    weekly_usage_usd: num(),
    weekly_limit_usd: optionalNum(),
    weekly_window_resets_at: optionalStr(),
    monthly_usage_usd: num(),
    monthly_limit_usd: optionalNum(),
    monthly_window_resets_at: optionalStr(),
  })
  .transform((q) => ({
    platform: q.platform,
    dailyUsageUsd: q.daily_usage_usd,
    dailyLimitUsd: q.daily_limit_usd,
    dailyWindowResetsAt: q.daily_window_resets_at,
    weeklyUsageUsd: q.weekly_usage_usd,
    weeklyLimitUsd: q.weekly_limit_usd,
    weeklyWindowResetsAt: q.weekly_window_resets_at,
    monthlyUsageUsd: q.monthly_usage_usd,
    monthlyLimitUsd: q.monthly_limit_usd,
    monthlyWindowResetsAt: q.monthly_window_resets_at,
  }));

const PlatformQuotasResponseSchema = z
  .object({
    platform_quotas: list(PlatformQuotaItemSchema),
  })
  .transform((d) => d.platform_quotas);

export type PlatformQuota = z.output<typeof PlatformQuotaItemSchema>;

export const platformQuotasApi = {
  list: (): Promise<PlatformQuota[]> =>
    relayCall("user.platformQuotas", PlatformQuotasResponseSchema),
};
