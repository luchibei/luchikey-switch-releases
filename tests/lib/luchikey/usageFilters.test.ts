import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_USAGE_FILTERS,
  activeFilterCount,
  focusKeyInUsage,
  modelScope,
  nextModelChoices,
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
    saveUsageFilters({ ...DEFAULT_USAGE_FILTERS, range: "24h" });
    expect(readUsageFilters().range).toBe("24h");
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
      billingType: null,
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

  it("keeps the full model list while one model is picked", () => {
    const base = usageQueryFor(DEFAULT_USAGE_FILTERS, NOW, "Asia/Shanghai");
    if (!base) throw new Error("no query");
    const picked = { ...base, model: "gpt-5" };
    const scope = modelScope(base);
    // 选模型只改模型：同一组筛选
    expect(modelScope(picked)).toBe(scope);
    expect(modelScope({ ...base, apiKeyId: 3 })).not.toBe(scope);

    const all = nextModelChoices(null, scope, false, ["claude", "gpt-5"]);
    expect(all.names).toEqual(["claude", "gpt-5"]);
    // 按 gpt-5 筛：网关只回 gpt-5，候选照旧
    expect(nextModelChoices(all, scope, true, ["gpt-5"]).names).toEqual([
      "claude",
      "gpt-5",
    ]);
    // 换了别的筛选又按模型筛：没有记着的完整列表，就用这次的
    expect(nextModelChoices(all, "other", true, ["gpt-5"]).names).toEqual([
      "gpt-5",
    ]);
    // 回到全部模型：以网关这次给的为准（下架的模型不再列出）
    expect(nextModelChoices(all, scope, false, ["claude"]).names).toEqual([
      "claude",
    ]);
  });
});
