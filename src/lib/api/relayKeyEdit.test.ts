import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_ALLOWED_MODELS,
  MAX_ALLOWED_MODEL_BYTES,
  globStarMatches,
  isAllowedModelCompatibleWithGroup,
  isModelAllowedByList,
  keyEditApi,
  keyUpdateBody,
  normalizeAllowedModels,
  resolveAllowedModelFallback,
  utf8ByteLength,
  validateAllowedModels,
} from "./relayKeyEdit";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

describe("keyUpdateBody", () => {
  it("renames the fields for the gateway and leaves out what was not given", () => {
    expect(keyUpdateBody({})).toEqual({});
    expect(
      keyUpdateBody({
        name: "Codex",
        groupId: 3,
        groupIds: [3, 7],
        status: "inactive",
        quota: 0,
        resetQuota: true,
        expiresAt: null,
        ipWhitelist: [],
        ipBlacklist: ["198.51.100.0/24"],
        concurrencyLimit: 2,
        rateLimit5h: 1,
        rateLimit1d: 0,
        rateLimit7d: 5,
        resetRateLimitUsage: true,
      }),
    ).toEqual({
      name: "Codex",
      group_id: 3,
      group_ids: [3, 7],
      status: "inactive",
      quota: 0,
      reset_quota: true,
      // 网关：空字符串表示永不过期
      expires_at: "",
      ip_whitelist: [],
      ip_blacklist: ["198.51.100.0/24"],
      concurrency_limit: 2,
      rate_limit_5h: 1,
      rate_limit_1d: 0,
      rate_limit_7d: 5,
      reset_rate_limit_usage: true,
    });
    expect(keyUpdateBody({ expiresAt: "2026-12-31T15:59:59Z" })).toEqual({
      expires_at: "2026-12-31T15:59:59Z",
    });
  });

  it("no longer sends the retired per-key OpenAI tier", () => {
    // 旧调用方还带着这两项：网关已退役，不发
    const legacy = {
      name: "Codex",
      openaiDefaultServiceTier: "priority",
      openaiDefaultFastMode: true,
    };
    expect(keyUpdateBody(legacy)).toEqual({ name: "Codex" });
  });
});

describe("keyEditApi", () => {
  beforeEach(() => invoke.mockReset());

  it("reads the edit-only fields of one key", async () => {
    invoke.mockResolvedValue({
      id: 5,
      ip_whitelist: ["203.0.113.8"],
      ip_blacklist: null,
      concurrency_limit: 3,
      group_id: 3,
      group_ids: [3, 7],
      openai_default_service_tier: "priority",
      openai_default_fast_mode: true,
    });
    await expect(keyEditApi.detail(5)).resolves.toEqual({
      ipWhitelist: ["203.0.113.8"],
      ipBlacklist: [],
      concurrencyLimit: 3,
      groupId: 3,
      groupIds: [3, 7],
      openaiDefaultServiceTier: "priority",
      openaiDefaultFastMode: true,
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "keys.get",
      args: { path: { id: "5" } },
    });
  });

  it("keeps reading a key whose retired tier values are unknown", async () => {
    const cases = [
      ["turbo", null],
      [3, null],
      [null, null],
      ["default", "default"],
    ] as const;
    for (const [raw, tier] of cases) {
      invoke.mockResolvedValueOnce({
        openai_default_service_tier: raw,
        openai_default_fast_mode: "yes",
      });
      const detail = await keyEditApi.detail(5);
      expect(detail.openaiDefaultServiceTier).toBe(tier);
      expect(detail).not.toHaveProperty("openaiDefaultFastMode");
    }
    // 不给这两项（新网关以后可能去掉）：结果里也没有
    invoke.mockResolvedValueOnce({});
    await expect(keyEditApi.detail(5)).resolves.toEqual({
      ipWhitelist: [],
      ipBlacklist: [],
      concurrencyLimit: 0,
    });
  });

  it("sends only the changed fields", async () => {
    invoke.mockResolvedValue({ id: 5 });
    await keyEditApi.update(5, {
      concurrencyLimit: 0,
      ipWhitelist: ["10.0.0.0/24"],
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "keys.update",
      args: {
        path: { id: "5" },
        body: { concurrency_limit: 0, ip_whitelist: ["10.0.0.0/24"] },
      },
    });
  });
});

describe("allowed_models validation and wildcard matching (P0-1)", () => {
  it("aligns backend limits (100 items / 200 UTF-8 bytes) and case-insensitive dedupe", () => {
    expect(MAX_ALLOWED_MODELS).toBe(100);
    expect(MAX_ALLOWED_MODEL_BYTES).toBe(200);
    expect(
      normalizeAllowedModels([
        "  Claude-Sonnet-*  ",
        "claude-sonnet-*",
        "gpt-5.2",
        "",
      ]),
    ).toEqual(["Claude-Sonnet-*", "gpt-5.2"]);

    const hundred = Array.from({ length: 100 }, (_, i) => `model-${i}`);
    expect(validateAllowedModels(hundred)).toBeNull();
    expect(validateAllowedModels([...hundred, "model-100"])).toEqual({
      kind: "tooMany",
    });

    // 67 CJK chars = 201 UTF-8 bytes (> 200 bytes)
    const tooLongUtf8 = "测".repeat(67);
    expect(utf8ByteLength(tooLongUtf8)).toBe(201);
    expect(validateAllowedModels([tooLongUtf8])).toEqual({
      kind: "tooLong",
      model: tooLongUtf8,
    });
    expect(validateAllowedModels(["a".repeat(200)])).toBeNull();
  });

  it("matches * wildcards without blocking group save and resolves fallback model", () => {
    expect(globStarMatches("claude-sonnet-*", "claude-sonnet-4-6")).toBe(true);
    expect(globStarMatches("claude-*-4-6", "claude-opus-4-6")).toBe(true);
    expect(globStarMatches("claude-sonnet-*", "gpt-5.2")).toBe(false);

    // Wildcards must NEVER be flagged incompatible with group models
    expect(
      isAllowedModelCompatibleWithGroup("claude-sonnet-*", ["gpt-5.2"]),
    ).toBe(true);
    expect(
      isAllowedModelCompatibleWithGroup("gpt-5.2", ["gpt-5.2", "gpt-5.4"]),
    ).toBe(true);
    expect(
      isAllowedModelCompatibleWithGroup("unknown-model", ["gpt-5.2"]),
    ).toBe(false);

    expect(isModelAllowedByList("claude-sonnet-4-6", ["claude-sonnet-*"])).toBe(
      true,
    );
    expect(isModelAllowedByList("gpt-5.2", ["claude-sonnet-*"])).toBe(false);
    expect(
      resolveAllowedModelFallback(
        "claude-opus-4-6",
        ["claude-sonnet-4-6", "claude-haiku-4-5"],
        ["claude-sonnet-*"],
      ),
    ).toBe("claude-sonnet-4-6");
  });
});
