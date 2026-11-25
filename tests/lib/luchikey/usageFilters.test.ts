import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_USAGE_FILTERS,
  activeFilterCount,
  focusKeyInUsage,
  normalizeFilters,
  readUsageFilters,
  saveUsageFilters,
  usageQueryFor,
} from "@/lib/luchikey/usageFilters";

const NOW = new Date(2026, 10, 24, 15, 30);

afterEach(() => localStorage.clear());

describe("usage filters", () => {
  it("falls back to defaults for anything it does not recognise", () => {
    expect(normalizeFilters(null)).toEqual(DEFAULT_USAGE_FILTERS);
    expect(
      normalizeFilters({
        range: "forever",
        apiKeyId: -3,
        groupId: 1.5,
        model: "   ",
        requestType: "carrier-pigeon",
        billingMode: "token",
        nativeCompaction: "yes",
      }),
    ).toEqual({ ...DEFAULT_USAGE_FILTERS, billingMode: "token" });
    // 自定义但没有日期：回到默认范围
    expect(normalizeFilters({ range: "custom" }).range).toBe(
      DEFAULT_USAGE_FILTERS.range,
    );
    expect(normalizeFilters({ model: "x".repeat(201) }).model).toBeNull();
    expect(normalizeFilters({ model: " claude-sonnet " }).model).toBe(
      "claude-sonnet",
    );
  });

  it("remembers filters and survives broken storage", () => {
    saveUsageFilters({ ...DEFAULT_USAGE_FILTERS, range: "30d", apiKeyId: 5 });
    expect(readUsageFilters()).toMatchObject({ range: "30d", apiKeyId: 5 });
    localStorage.setItem("luchikey-usage-filters", "{not json");
    expect(readUsageFilters()).toEqual(DEFAULT_USAGE_FILTERS);
  });

  it("focuses one key but keeps the period", () => {
    saveUsageFilters({
      ...DEFAULT_USAGE_FILTERS,
      range: "14d",
      model: "gpt-5",
      groupId: 3,
    });
    focusKeyInUsage(9);
    expect(readUsageFilters()).toEqual({
      ...DEFAULT_USAGE_FILTERS,
      range: "14d",
      apiKeyId: 9,
    });
  });

  it("counts the active filters and builds the gateway query", () => {
    const filters = {
      ...DEFAULT_USAGE_FILTERS,
      apiKeyId: 5,
      model: "gpt-5",
      nativeCompaction: true,
    };
    expect(activeFilterCount(filters)).toBe(3);
    expect(usageQueryFor(filters, NOW, "Asia/Shanghai")).toEqual({
      startDate: "2026-11-18",
      endDate: "2026-11-24",
      timezone: "Asia/Shanghai",
      apiKeyId: 5,
      groupId: null,
      model: "gpt-5",
      requestType: null,
      billingMode: null,
      nativeCompaction: true,
    });
    // 自定义日期不对：不发请求
    expect(
      usageQueryFor(
        {
          ...DEFAULT_USAGE_FILTERS,
          range: "custom",
          custom: { startDate: "2026-11-24", endDate: "2026-11-01" },
        },
        NOW,
        "UTC",
      ),
    ).toBeNull();
  });
});
