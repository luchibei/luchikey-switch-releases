import { describe, expect, it } from "vitest";
import {
  EMPTY_V2_FILTERS,
  MAX_FILTER_CHARS,
  exceedsFilterLimit,
  groupOptions,
  hasV2Filters,
  modelOptions,
  pruneFilters,
  v2FilterQuery,
  withDimension,
} from "@/components/luchikey/status/v2Filters";

/** 只回键名（加上参数），够看出用了哪条文案 */
const t = (key: string, options?: Record<string, unknown>) =>
  key === "luchikey.status.models.other"
    ? "其他模型"
    : options
      ? `${key}:${JSON.stringify(options)}`
      : key;

const DIMS = {
  platforms: [
    { value: "anthropic", label: "Anthropic" },
    { value: "openai", label: "OpenAI" },
  ],
  groups: [
    { id: 3, name: "Claude 默认", platform: "anthropic" },
    { id: 5, name: "GPT 默认", platform: "openai" },
    { id: 9, name: "", platform: null },
  ],
  models: [
    { value: "gpt-5.2-codex", label: "gpt-5.2-codex", platform: "openai" },
    {
      value: "claude-sonnet-4-5",
      label: "claude-sonnet-4-5",
      platform: "anthropic",
    },
    { value: "a,b", label: "a,b", platform: "openai" },
    { value: "__other__", label: "Other models", platform: "openai" },
  ],
};

describe("v2FilterQuery", () => {
  it("omits empty dimensions so the plain range query stays unchanged", () => {
    expect(v2FilterQuery("30d", EMPTY_V2_FILTERS)).toEqual({ range: "30d" });
    expect(hasV2Filters(EMPTY_V2_FILTERS)).toBe(false);
  });

  it("de-duplicates and sorts each dimension (group ids numerically)", () => {
    expect(
      v2FilterQuery("24h", {
        platforms: ["openai", "anthropic", "openai"],
        groupIds: [10, 3, 10],
        models: ["b", "a"],
      }),
    ).toEqual({
      range: "24h",
      platform: "anthropic,openai",
      group_id: "3,10",
      model: "a,b",
    });
  });
});

describe("filter limits and options", () => {
  it("flags a value that would push the joined dimension over 1024 chars", () => {
    const long = "m".repeat(MAX_FILTER_CHARS - 2);
    expect(exceedsFilterLimit([long], "x")).toBe(false);
    expect(exceedsFilterLimit([long], "xy")).toBe(true);
  });

  it("disables model names containing a comma and names __other__ in Chinese", () => {
    const options = modelOptions(t, DIMS, []);
    expect(options.find((o) => o.value === "a,b")?.disabledReason).toBe(
      "comma",
    );
    expect(
      options.find((o) => o.value === "gpt-5.2-codex")?.disabledReason,
    ).toBeUndefined();
    const other = options.find((o) => o.value === "__other__");
    expect(other?.label).toContain("其他模型");
    expect(other?.label).not.toContain("Other models");
  });

  it("only lists groups and models of the chosen platforms (and unlabelled ones)", () => {
    expect(groupOptions(t, DIMS, ["anthropic"]).map((o) => o.value)).toEqual([
      "3",
      "9",
    ]);
    expect(modelOptions(t, DIMS, ["anthropic"]).map((o) => o.value)).toEqual([
      "claude-sonnet-4-5",
    ]);
    expect(groupOptions(t, DIMS, [])[2].label).toBe("#9");
  });
});

describe("pruneFilters", () => {
  it("drops selected groups and models outside the chosen platforms", () => {
    const next = pruneFilters(
      { platforms: ["anthropic"], groupIds: [5, 3], models: ["gpt-5.2-codex"] },
      DIMS,
    );
    expect(next).toEqual({
      platforms: ["anthropic"],
      groupIds: [3],
      models: [],
    });
  });

  it("does not prune while the catalog is missing or empty", () => {
    const filters = { platforms: ["anthropic"], groupIds: [5], models: ["x"] };
    expect(pruneFilters(filters, undefined)).toBe(filters);
    expect(
      pruneFilters(filters, { platforms: [], groups: [], models: [] }),
    ).toBe(filters);
  });

  it("writes string option values back as positive group ids without mutating", () => {
    const base = { platforms: [], groupIds: [], models: [] };
    expect(withDimension(base, "groupIds", ["3", "x", "-1"])).toEqual({
      platforms: [],
      groupIds: [3],
      models: [],
    });
    expect(base.groupIds).toEqual([]);
  });
});
