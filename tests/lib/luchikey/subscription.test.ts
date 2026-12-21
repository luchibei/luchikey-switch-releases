import { beforeAll, describe, expect, it } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { SubscriptionListSchema } from "@/lib/api/relaySubscriptions";
import {
  canRenewSubscription,
  daysUntilExpiry,
  effectiveSubscriptionStatus,
  formatResetCountdown,
  isOneTimeDailyQuota,
  primarySubscriptionMeter,
  subscriptionWindowProgress,
} from "@/lib/luchikey/subscription";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle("en", "translation", EDITION_MESSAGES.en, true, true);
});

describe("subscription helpers and schema", () => {
  it("parses subscriptions and computes windows, expiry, and renewal rules", () => {
    const now = Date.parse("2026-11-26T12:00:00Z");
    const parsed = SubscriptionListSchema.parse([
      {
        id: 1,
        group_id: 5,
        status: "active",
        expires_at: "2026-11-30T12:00:00Z",
        daily_usage_usd: 8,
        weekly_usage_usd: 20,
        monthly_usage_usd: 40,
        daily_window_start: "2026-11-26T00:00:00Z",
        group: {
          id: 5,
          name: "Claude 订阅",
          platform: "anthropic",
          daily_limit_usd: 10,
          weekly_limit_usd: 50,
          monthly_limit_usd: 0,
          rate_multiplier: 1,
        },
      },
      {
        id: 2,
        group_id: 6,
        status: "suspended",
        expires_at: "2026-11-28T12:00:00Z",
        group: { id: 6, name: "Paused", platform: "openai" },
      },
    ]);

    expect(parsed).toHaveLength(2);
    expect(canRenewSubscription(parsed[0])).toBe(true);
    expect(canRenewSubscription(parsed[1])).toBe(false);
    expect(daysUntilExpiry(parsed[0].expiresAt, now)).toBe(4);

    const windows = subscriptionWindowProgress(parsed[0], now);
    expect(windows[0].kind).toBe("daily");
    expect(windows[0].percent).toBeCloseTo(80);
    expect(windows[0].remainingMs).toBe(12 * 60 * 60 * 1000);

    const meter = primarySubscriptionMeter(parsed, now);
    expect(meter).toEqual({
      groupName: "Claude 订阅",
      usedPercent: 80,
      remainingPercent: 20,
    });
  });

  it("treats passed reset window as zero effective usage and resolves validity days", () => {
    const now = Date.parse("2026-11-27T01:00:00Z");
    const [sub] = SubscriptionListSchema.parse([
      {
        id: 10,
        group_id: 2,
        status: "active",
        daily_usage_usd: 9,
        daily_window_start: "2026-11-25T23:00:00Z",
        group: { id: 2, name: "Plan", platform: "openai", daily_limit_usd: 10 },
      },
    ]);
    const windows = subscriptionWindowProgress(sub, now);
    expect(windows[0].usedUsd).toBe(0);
  });

  it("distinguishes expired from <24h and formats localized reset countdowns", () => {
    const base = Date.parse("2026-11-26T12:00:00Z");
    expect(daysUntilExpiry("2026-11-26T11:59:59Z", base)).toBe(-1);
    expect(daysUntilExpiry("2026-11-26T12:00:00Z", base)).toBe(-1);
    expect(daysUntilExpiry("2026-11-26T18:00:00Z", base)).toBe(0);

    const tZh = i18n.getFixedT("zh");
    const tEn = i18n.getFixedT("en");
    expect(formatResetCountdown(3 * 3600_000, tZh)).toBe("3 小时");
    expect(formatResetCountdown(3 * 3600_000, tEn)).toBe("3h");
    expect(formatResetCountdown((2 * 60 + 15) * 60_000, tZh)).toBe(
      "2 小时 15 分",
    );
    expect(formatResetCountdown(48 * 3600_000, tZh)).toBe("2 天");
    expect(formatResetCountdown(25 * 3600_000, tEn)).toBe("1d 1h");
    expect(formatResetCountdown(Number.NaN, tEn)).toBe("1m");
    expect(formatResetCountdown(-5000, tZh)).toBe("1 分钟");
  });

  it("never resets 1-day one-time daily quota cards at midnight (P0-1)", () => {
    const [oneDayCard] = SubscriptionListSchema.parse([
      {
        id: 501,
        group_id: 9,
        status: "active",
        starts_at: "2026-12-20T18:00:00Z",
        expires_at: "2026-12-21T18:00:00Z",
        daily_usage_usd: 10,
        daily_window_start: "2026-12-20T18:00:00Z",
        group: {
          id: 9,
          name: "1日体验卡",
          platform: "anthropic",
          description: "24小时一次性额度",
          daily_limit_usd: 10,
          rate_multiplier: 1,
          peak_rate_enabled: true,
          peak_start: "19:00",
          peak_end: "23:00",
          peak_rate_multiplier: 1.5,
        },
      },
    ]);
    expect(isOneTimeDailyQuota(oneDayCard)).toBe(true);
    expect(oneDayCard.group?.description).toBe("24小时一次性额度");
    expect(oneDayCard.group?.peakRateEnabled).toBe(true);
    expect(oneDayCard.group?.peakRateMultiplier).toBe(1.5);

    // 跨自然日 0 点后（仍在 24 小时有效期内）：已用额度保持 $10（100%），绝不清零，也没有 resetsAtMs
    const afterMidnight = Date.parse("2026-12-21T02:00:00Z");
    const windows = subscriptionWindowProgress(oneDayCard, afterMidnight);
    expect(windows).toHaveLength(1);
    expect(windows[0]).toMatchObject({
      kind: "daily",
      usedUsd: 10,
      limitUsd: 10,
      percent: 100,
      resetsAtMs: null,
      remainingMs: null,
      isOneTime: true,
      oneTimeEndsAtMs: Date.parse("2026-12-21T18:00:00Z"),
    });

    // 超过 expiresAt 后实时推导有效状态为 expired，且 revoked 也允许重购 (P1-9)
    const afterExpiry = Date.parse("2026-12-21T19:00:00Z");
    expect(effectiveSubscriptionStatus(oneDayCard, afterMidnight)).toBe(
      "active",
    );
    expect(effectiveSubscriptionStatus(oneDayCard, afterExpiry)).toBe(
      "expired",
    );
    expect(canRenewSubscription({ ...oneDayCard, status: "revoked" })).toBe(
      true,
    );
  });
});
