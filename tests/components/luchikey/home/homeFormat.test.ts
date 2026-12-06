import { describe, expect, it } from "vitest";
import {
  formatRowCost,
  formatSpend,
  standardDiffers,
} from "@/components/luchikey/home/homeFormat";

describe("homeFormat", () => {
  it("formats spend with 4 decimals between 0 and 1, and 2 decimals otherwise", () => {
    expect(formatSpend(0, "en-US")).toBe("$0.00");
    expect(formatSpend(0.5, "en-US")).toBe("$0.5000");
    expect(formatSpend(0.0567, "en-US")).toBe("$0.0567");
    expect(formatSpend(1, "en-US")).toBe("$1.00");
    expect(formatSpend(12.3, "en-US")).toBe("$12.30");
    expect(formatSpend(-0.25, "en-US")).toBe("-$0.2500");
  });

  it("formats row cost with 4 decimals by default and 6 decimals for tiny values", () => {
    expect(formatRowCost(0.0123, "en-US")).toBe("$0.0123");
    expect(formatRowCost(0.0000123, "en-US")).toBe("$0.000012");
    expect(formatRowCost(0, "en-US")).toBe("$0.0000");
  });

  it("checks standard cost difference at the 0.00005 boundary", () => {
    expect(standardDiffers(1, undefined)).toBe(false);
    expect(standardDiffers(1, 0)).toBe(false);
    expect(standardDiffers(1, 1)).toBe(false);
    expect(standardDiffers(1, 1.00004)).toBe(false);
    expect(standardDiffers(1, 1.00006)).toBe(true);
    expect(standardDiffers(1.5, 1.2)).toBe(true);
  });
});
