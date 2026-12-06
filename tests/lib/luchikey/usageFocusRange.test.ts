import { describe, expect, it } from "vitest";
import {
  DEFAULT_USAGE_FILTERS,
  focusRangeInUsage,
  readUsageFilters,
  saveUsageFilters,
} from "@/lib/luchikey/usageFilters";

describe("focusRangeInUsage", () => {
  it("resets other filters and sets the requested range", () => {
    localStorage.clear();
    saveUsageFilters({
      ...DEFAULT_USAGE_FILTERS,
      range: "lastMonth",
      apiKeyId: 5,
      model: "claude-sonnet-4-5",
    });
    focusRangeInUsage("7d");
    expect(readUsageFilters()).toEqual({
      ...DEFAULT_USAGE_FILTERS,
      range: "7d",
    });
  });
});
