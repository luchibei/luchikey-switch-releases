import { describe, expect, it } from "vitest";
import {
  cacheHitRate,
  formatCost,
  formatDuration,
  formatPercent,
  formatTokens,
  modelChain,
  netCost,
  pricePerMillion,
  refundBadge,
} from "@/lib/luchikey/usageFormat";

const cost = (patch: Partial<Parameters<typeof netCost>[0]>) => ({
  actualCost: 0.5,
  netActualCost: null,
  refundedAmount: null,
  refundStatus: null,
  ...patch,
});

describe("usage formatting", () => {
  it("writes tokens compactly", () => {
    expect(formatTokens(999, "en")).toBe("999");
    expect(formatTokens(1500, "en")).toBe("1.5K");
    expect(formatTokens(2_345_678, "en")).toBe("2.35M");
    expect(formatTokens(1_200_000_000, "en")).toBe("1.2B");
    expect(formatTokens(Number.NaN, "en")).toBe("0");
  });

  it("writes durations, costs and percentages", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(850.4, "en")).toBe("850 ms");
    expect(formatDuration(1234, "en")).toBe("1.23 s");
    expect(formatDuration(60_000, "en")).toBe("1m 0s");
    expect(formatDuration(125_000, "en")).toBe("2m 5s");
    expect(formatDuration(3_725_000, "en")).toBe("1h 2m");
    expect(pricePerMillion(0.0036, 1200)).toBeCloseTo(3);
    expect(pricePerMillion(0.0036, 0)).toBeNull();
    expect(formatCost(0.0012, 6, "en")).toBe("$0.001200");
    expect(formatPercent(0.4567, "en")).toBe("45.7%");
    expect(formatPercent(null)).toBe("—");
  });

  it("computes the net cost like the console", () => {
    expect(netCost(cost({}))).toBe(0.5);
    expect(netCost(cost({ refundStatus: "not_charged" }))).toBe(0);
    expect(netCost(cost({ netActualCost: 0.2 }))).toBe(0.2);
    expect(netCost(cost({ refundedAmount: 0.5 }))).toBe(0);
    expect(netCost(cost({ refundedAmount: 0.9 }))).toBe(0);
  });

  it("labels refunds", () => {
    expect(refundBadge(cost({}))).toBeNull();
    expect(
      refundBadge(cost({ refundStatus: "reconciled", netActualCost: 0 })),
    ).toBe("refunded");
    expect(
      refundBadge(
        cost({ refundStatus: "already_reconciled", refundedAmount: 0.1 }),
      ),
    ).toBe("partial");
    expect(refundBadge(cost({ refundStatus: "not_charged" }))).toBe(
      "notCharged",
    );
    expect(refundBadge(cost({ refundStatus: "pending" }))).toBe("pending");
  });

  it("computes the cache hit rate and splits model chains", () => {
    expect(
      cacheHitRate({
        inputTokens: 100,
        cacheCreationTokens: 100,
        cacheReadTokens: 200,
      }),
    ).toBe(0.5);
    expect(
      cacheHitRate({
        inputTokens: 0,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
      }),
    ).toBeNull();
    expect(modelChain("claude-opus → claude-sonnet")).toEqual([
      "claude-opus",
      "claude-sonnet",
    ]);
    expect(modelChain("")).toEqual([]);
  });
});
