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
import { isGoneGroupError } from "@/components/luchikey/status/useClearGoneGroups";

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

  it("prunes stale platforms and cascades to groups and models (P1-38)", () => {
    const next = pruneFilters(
      {
        platforms: ["gemini", "anthropic"],
        groupIds: [3, 5],
        models: ["claude-sonnet-4-5", "gpt-5.2-codex"],
      },
      DIMS,
    );
    expect(next).toEqual({
      platforms: ["anthropic"],
      groupIds: [3],
      models: ["claude-sonnet-4-5"],
    });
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

describe("isGoneGroupError (P1-42)", () => {
  it("ignores unrelated 400 invalidRequest errors such as range, model, or group_by", () => {
    const unrelated = [
      { kind: "invalidRequest", status: 400, message: "invalid range" },
      { kind: "invalidRequest", status: 400, message: "invalid group_by" },
      {
        kind: "invalidRequest",
        status: 400,
        reason: "INVALID_GROUP_BY",
        message: "bad groupBy param",
      },
      { kind: "invalidRequest", status: 400, message: "model filter too long" },
    ];
    for (const err of unrelated) {
      expect(isGoneGroupError(err, [3], [3, 5])).toBe(false);
      expect(isGoneGroupError(err, [3])).toBe(false);
    }
  });

  it("detects explicit group_id errors or groups missing from the available catalog", () => {
    expect(
      isGoneGroupError(
        { kind: "invalidRequest", status: 400, message: "invalid group_id" },
        [3],
        [3, 5],
      ),
    ).toBe(true);
    expect(
      isGoneGroupError(
        {
          kind: "invalidRequest",
          status: 400,
          reason: "GROUP_NOT_FOUND",
          message: "not found",
        },
        [3],
      ),
    ).toBe(true);
    expect(
      isGoneGroupError(
        { kind: "invalidRequest", status: 400, message: "bad request" },
        [99],
        [3, 5],
      ),
    ).toBe(true);
    expect(
      isGoneGroupError(
        { kind: "invalidRequest", status: 400, message: "invalid group_id" },
        [],
      ),
    ).toBe(false);
  });
});
