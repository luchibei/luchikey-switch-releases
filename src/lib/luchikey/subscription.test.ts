import { describe, expect, it } from "vitest";
import type { RelaySubscription } from "@/lib/api/relaySubscriptions";
import {
  computeWindowResetMs,
  subscriptionWindowProgress,
} from "./subscription";

function makeSub(
  overrides: Partial<RelaySubscription> = {},
): RelaySubscription {
  return {
    id: 1,
    groupId: 10,
    group: {
      id: 10,
      name: "Pro",
      platform: "claude",
      dailyLimitUsd: 10,
      weeklyLimitUsd: 50,
      monthlyLimitUsd: 150,
      rateMultiplier: 1,
    },
    status: "active",
    expiresAt: "2026-12-31T00:00:00+08:00",
    startsAt: "2026-12-01T00:00:00+08:00",
    dailyUsageUsd: 4,
    weeklyUsageUsd: 12,
    monthlyUsageUsd: 20,
    dailyWindowStart: "2026-12-06T14:23:10+08:00",
    weeklyWindowStart: "2026-12-01T00:00:00+08:00",
    monthlyWindowStart: "2026-12-01T00:00:00+08:00",
    ...overrides,
  };
}

describe("subscription daily midnight reset", () => {
  it("aligns daily reset to next calendar midnight in the timestamp timezone", () => {
    // 14:23:10 +08:00 -> next midnight is 2026-12-07T00:00:00+08:00
    const resetMs = computeWindowResetMs("2026-12-06T14:23:10+08:00", "daily");
    expect(resetMs).toBe(Date.parse("2026-12-07T00:00:00+08:00"));

    // 23:50:00 +08:00 -> 10 minutes later, not 24 hours later
    const lateResetMs = computeWindowResetMs(
      "2026-12-06T23:50:00+08:00",
      "daily",
    );
    expect(lateResetMs).toBe(Date.parse("2026-12-07T00:00:00+08:00"));

    // UTC Z timestamp -> next UTC midnight
    const utcResetMs = computeWindowResetMs("2026-12-06T18:00:00Z", "daily");
    expect(utcResetMs).toBe(Date.parse("2026-12-07T00:00:00Z"));

    // Weekly and monthly remain +7d / +30d from window start
    expect(computeWindowResetMs("2026-12-06T14:23:10+08:00", "weekly")).toBe(
      Date.parse("2026-12-06T14:23:10+08:00") + 7 * 24 * 60 * 60 * 1000,
    );
    expect(computeWindowResetMs("2026-12-06T14:23:10+08:00", "monthly")).toBe(
      Date.parse("2026-12-06T14:23:10+08:00") + 30 * 24 * 60 * 60 * 1000,
    );
  });

  it("resets daily usedUsd to 0 and clears remainingMs once midnight passes", () => {
    const sub = makeSub();
    const beforeMidnight = Date.parse("2026-12-06T23:59:00+08:00");
    const afterMidnight = Date.parse("2026-12-07T00:00:01+08:00");

    const beforeRows = subscriptionWindowProgress(sub, beforeMidnight);
    const dailyBefore = beforeRows.find((r) => r.kind === "daily");
    expect(dailyBefore?.usedUsd).toBe(4);
    expect(dailyBefore?.remainingMs).toBe(60_000);

    const afterRows = subscriptionWindowProgress(sub, afterMidnight);
    const dailyAfter = afterRows.find((r) => r.kind === "daily");
    expect(dailyAfter?.usedUsd).toBe(0);
    expect(dailyAfter?.remainingMs).toBeNull();
  });
});
