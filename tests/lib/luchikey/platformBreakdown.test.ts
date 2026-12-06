import { describe, expect, it } from "vitest";
import type { RelayDashboardStats } from "@/lib/api/relayAccount";
import type { PlatformQuota } from "@/lib/api/relayPlatformQuotas";
import {
  buildPlatformCards,
  platformCount,
  shouldShowBreakdown,
} from "@/lib/luchikey/platformBreakdown";

function stats(
  partial: Partial<RelayDashboardStats> = {},
): RelayDashboardStats {
  return {
    balance: 100,
    availableBalance: 100,
    activeTemporaryBalance: 0,
    temporaryBalanceExpiresAt: null,
    totalApiKeys: 1,
    activeApiKeys: 1,
    todayRequests: 10,
    todayActualCost: 1,
    totalActualCost: 10,
    ...partial,
  };
}

function quota(partial: Partial<PlatformQuota> = {}): PlatformQuota {
  return {
    platform: "anthropic",
    dailyUsageUsd: 0,
    dailyLimitUsd: null,
    dailyWindowResetsAt: null,
    weeklyUsageUsd: 0,
    weeklyLimitUsd: null,
    weeklyWindowResetsAt: null,
    monthlyUsageUsd: 0,
    monthlyLimitUsd: null,
    monthlyWindowResetsAt: null,
    ...partial,
  };
}

describe("platformBreakdown", () => {
  it("sorts known platforms before unknown ones alphabetically", () => {
    const cards = buildPlatformCards(
      stats({
        totalActualCost: 10,
        todayActualCost: 2,
        byPlatform: [
          {
            platform: "zhipu",
            totalRequests: 1,
            totalTokens: 10,
            totalActualCost: 2,
            todayRequests: 1,
            todayTokens: 10,
            todayActualCost: 0.5,
          },
          {
            platform: "gemini",
            totalRequests: 2,
            totalTokens: 20,
            totalActualCost: 3,
            todayRequests: 1,
            todayTokens: 10,
            todayActualCost: 0.5,
          },
          {
            platform: "anthropic",
            totalRequests: 3,
            totalTokens: 30,
            totalActualCost: 3,
            todayRequests: 1,
            todayTokens: 10,
            todayActualCost: 0.5,
          },
          {
            platform: "openai",
            totalRequests: 4,
            totalTokens: 40,
            totalActualCost: 2,
            todayRequests: 1,
            todayTokens: 10,
            todayActualCost: 0.5,
          },
        ],
      }),
    );
    expect(cards.map((c) => c.platform)).toEqual([
      "anthropic",
      "openai",
      "gemini",
      "zhipu",
    ]);
  });

  it("includes platforms that only have configured quotas and skips all-null quotas", () => {
    const cards = buildPlatformCards(
      stats({ totalActualCost: 0, todayActualCost: 0 }),
      [
        quota({ platform: "openai", dailyLimitUsd: 0 }),
        quota({ platform: "gemini" }),
      ],
    );
    expect(cards.map((c) => c.platform)).toEqual(["openai"]);
  });

  it("adds Other card when difference > 0.0001 and excludes it from platformCount", () => {
    const withOther = buildPlatformCards(
      stats({
        totalActualCost: 10.5,
        todayActualCost: 1,
        byPlatform: [
          {
            platform: "anthropic",
            totalRequests: 5,
            totalTokens: 100,
            totalActualCost: 10,
            todayRequests: 1,
            todayTokens: 10,
            todayActualCost: 1,
          },
        ],
      }),
    );
    expect(withOther.map((c) => c.platform)).toEqual(["anthropic", "other"]);
    expect(platformCount(withOther)).toBe(1);

    const tinyDiff = buildPlatformCards(
      stats({
        totalActualCost: 10.00005,
        todayActualCost: 1,
        byPlatform: [
          {
            platform: "anthropic",
            totalRequests: 5,
            totalTokens: 100,
            totalActualCost: 10,
            todayRequests: 1,
            todayTokens: 10,
            todayActualCost: 1,
          },
        ],
      }),
    );
    expect(tinyDiff.map((c) => c.platform)).toEqual(["anthropic"]);
    expect(shouldShowBreakdown(tinyDiff)).toBe(false);

    expect(
      buildPlatformCards(stats({ totalActualCost: 5, byPlatform: [] })),
    ).toEqual([]);
  });
});
