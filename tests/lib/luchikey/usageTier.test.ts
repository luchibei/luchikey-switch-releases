import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import {
  billedServiceTier,
  formatReasoningEffort,
  normalizeServiceTier,
  requestedTierIfChanged,
  tierLabel,
} from "@/lib/luchikey/usageTier";

const fakeT = ((key: string) => {
  switch (key) {
    case "luchikey.usageDetail.tier.priority":
      return "Fast";
    case "luchikey.usageDetail.tier.ultrafast":
      return "Ultrafast";
    case "luchikey.usageDetail.tier.flex":
      return "Flex";
    case "luchikey.usageDetail.tier.standard":
      return "Standard";
    default:
      return key;
  }
}) as unknown as TFunction;

describe("usageTier", () => {
  it("normalizes service tiers", () => {
    expect(normalizeServiceTier("fast")).toBe("priority");
    expect(normalizeServiceTier("default")).toBe("standard");
    expect(normalizeServiceTier("STANDARD")).toBe("standard");
    expect(normalizeServiceTier("  ")).toBeNull();
  });

  it("computes billedServiceTier and requestedTierIfChanged", () => {
    expect(
      billedServiceTier({ serviceTier: "priority", billingTier: "default" }),
    ).toBe("standard");
    expect(
      requestedTierIfChanged({
        serviceTier: "priority",
        billingTier: "default",
      }),
    ).toBe("priority");
    expect(
      requestedTierIfChanged({
        serviceTier: "fast",
        billingTier: "priority",
      }),
    ).toBeNull();
    expect(tierLabel(fakeT, "priority")).toBe("Fast");
    expect(tierLabel(fakeT, null)).toBe("Standard");
  });

  it("formats reasoning effort", () => {
    expect(formatReasoningEffort("low")).toBe("Low");
    expect(formatReasoningEffort("x-high")).toBe("XHigh");
    expect(formatReasoningEffort("extra_high")).toBe("XHigh");
    expect(formatReasoningEffort("max")).toBe("Max");
    expect(formatReasoningEffort("none")).toBeNull();
    expect(formatReasoningEffort("minimal")).toBeNull();
    expect(formatReasoningEffort("custom")).toBe("Custom");
  });
});
