import { describe, expect, it } from "vitest";
import type { PlatformQuota } from "@/lib/api/relayPlatformQuotas";
import { hasConfiguredQuota, quotaWindows } from "@/lib/luchikey/platformQuota";

function makeQuota(partial: Partial<PlatformQuota> = {}): PlatformQuota {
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

describe("platformQuota", () => {
  it("skips null limits and marks 0 as disabled", () => {
    const q = makeQuota({
      dailyLimitUsd: 0,
      dailyUsageUsd: 2,
      weeklyLimitUsd: 10,
      weeklyUsageUsd: 8,
    });
    const windows = quotaWindows(q, Date.parse("2026-12-05T12:00:00Z"));
    expect(windows).toHaveLength(2);
    expect(windows[0]).toMatchObject({
      window: "daily",
      state: "disabled",
      percent: 100,
      tone: "exhausted",
      used: 0,
    });
    expect(windows[1]).toMatchObject({
      window: "weekly",
      state: "active",
      percent: 80,
      tone: "warn",
    });
  });

  it("marks 100% as exhausted and resets expired windows", () => {
    const q = makeQuota({
      dailyLimitUsd: 10,
      dailyUsageUsd: 10,
      dailyWindowResetsAt: "2026-12-05T10:00:00Z",
      weeklyLimitUsd: 10,
      weeklyUsageUsd: 10,
    });
    const windows = quotaWindows(q, Date.parse("2026-12-05T12:00:00Z"));
    expect(windows[0]).toMatchObject({
      window: "daily",
      used: 0,
      percent: 0,
      resetInMs: null,
    });
    expect(windows[1]).toMatchObject({
      window: "weekly",
      tone: "exhausted",
      percent: 100,
    });
  });

  it("checks hasConfiguredQuota", () => {
    expect(hasConfiguredQuota(makeQuota())).toBe(false);
    expect(hasConfiguredQuota(makeQuota({ monthlyLimitUsd: 0 }))).toBe(true);
  });
});
