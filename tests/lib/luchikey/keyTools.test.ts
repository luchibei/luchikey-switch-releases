import { describe, expect, it } from "vitest";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { EDITION } from "@/config/edition";
import {
  allowedModelsPermitCodexImage,
  codexAllowsImageGeneration,
  codexImageGenerationInfo,
  codexImageGroupSelection,
  computeNextCodexImageGroupIds,
  groupAllowsImageGeneration,
  groupTools,
  isInactiveKeyStatus,
  isKnownKeyStatus,
  isModelAllowedByList,
  keyGroups,
  keyStatusTone,
  keyToolSupport,
  maskKey,
  normalizeKeyStatus,
  relayBaseUrlFor,
  relayProviderKey,
  supportedTools,
} from "@/lib/luchikey/keyTools";

const group = (overrides: Partial<RelayGroup>): RelayGroup => ({
  id: 1,
  name: "g",
  description: "",
  platform: "anthropic",
  rateMultiplier: 1,
  subscriptionType: "",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
  ...overrides,
});

const key = (overrides: Partial<RelayApiKey> = {}): RelayApiKey => ({
  id: 9,
  key: "sk-0123456789abcdef",
  name: "k",
  groupId: null,
  groupIds: null,
  status: "active",
  quota: 0,
  quotaUsed: 0,
  expiresAt: null,
  rateLimit5h: 0,
  usage5h: 0,
  reset5hAt: null,
  rateLimit1d: 0,
  usage1d: 0,
  rateLimit7d: 0,
  usage7d: 0,
  group: null,
  ...overrides,
});

describe("groupTools", () => {
  it("follows the console's use-key rules", () => {
    expect(groupTools(group({ platform: "anthropic" }))).toEqual([
      "claude-desktop",
      "claude",
    ]);
    expect(
      groupTools(group({ platform: "anthropic", claudeCodeOnly: true })),
    ).toEqual(["claude-desktop", "claude"]);
    expect(groupTools(group({ platform: "openai" }))).toEqual(["codex"]);
    expect(
      groupTools(group({ platform: "openai", allowMessagesDispatch: true })),
    ).toEqual(["claude-desktop", "claude", "codex"]);
    expect(groupTools(group({ platform: "gemini" }))).toEqual(["gemini"]);
    expect(groupTools(group({ platform: "antigravity" }))).toEqual([
      "claude-desktop",
      "claude",
      "gemini",
    ]);
    // composite 聚合平台原生支持全部四个中转工具 (含 Claude Desktop)
    expect(groupTools(group({ platform: "composite" }))).toEqual([
      "claude-desktop",
      "claude",
      "codex",
      "gemini",
    ]);
    // 其余平台：控制台给的是标准的 Claude 配置
    expect(groupTools(group({ platform: "deepseek" }))).toEqual([
      "claude-desktop",
      "claude",
    ]);
    expect(groupTools(group({ platform: "kimi" }))).toEqual([
      "claude-desktop",
      "claude",
    ]);
    expect(groupTools(group({ platform: "grok" }))).toEqual([]);
    expect(groupTools(group({ platform: "typesafe" }))).toEqual([]);
    expect(groupTools(group({ platform: "" }))).toEqual([]);
  });
});

describe("keyToolSupport", () => {
  const groups = [
    group({ id: 1, platform: "anthropic" }),
    group({ id: 2, platform: "openai" }),
    group({ id: 3, platform: "gemini" }),
  ];

  it("explains why a tool cannot use the key", () => {
    const support = keyToolSupport(key({ groupId: 2 }), groups);
    expect(support).toEqual([
      { app: "claude-desktop", supported: false, reason: "dispatchOff" },
      { app: "claude", supported: false, reason: "dispatchOff" },
      { app: "codex", supported: true },
      { app: "gemini", supported: false, reason: "platform" },
    ]);
    expect(
      keyToolSupport(key(), groups).every(
        (item) => !item.supported && item.reason === "noGroup",
      ),
    ).toBe(true);
  });

  it("joins the tools of every group of a multi-group key", () => {
    expect(supportedTools(key({ groupIds: [1, 3] }), groups)).toEqual([
      "claude-desktop",
      "claude",
      "gemini",
    ]);
  });

  it("falls back to the group embedded in the key", () => {
    const embedded = group({ id: 7, platform: "gemini" });
    expect(keyGroups(key({ groupId: 7, group: embedded }), groups)).toEqual([
      embedded,
    ]);
    expect(keyGroups(key({ groupId: 8 }), groups)).toEqual([]);
  });

  it("marks Claude Code only groups", () => {
    const only = [group({ id: 4, claudeCodeOnly: true })];
    expect(
      keyToolSupport(key({ groupId: 4 }), only).find(
        (item) => item.app === "codex",
      ),
    ).toEqual({
      app: "codex",
      supported: false,
      reason: "claudeOnly",
    });
  });

  it("reads ANTHROPIC_AUTH_TOKEN and ANTHROPIC_API_KEY for claude-desktop", () => {
    expect(
      relayProviderKey("claude-desktop", {
        env: { ANTHROPIC_AUTH_TOKEN: "sk-cd-token" },
      }),
    ).toBe("sk-cd-token");
    expect(
      relayProviderKey("claude-desktop", {
        env: { ANTHROPIC_API_KEY: "sk-cd-apikey" },
      }),
    ).toBe("sk-cd-apikey");
  });
});

describe("relayBaseUrlFor", () => {
  it("sends Antigravity keys to the antigravity path and others to the root", () => {
    const groups = [
      group({ id: 1, platform: "antigravity" }),
      group({ id: 2, platform: "anthropic" }),
    ];
    expect(relayBaseUrlFor(key({ groupId: 1 }), groups)).toBe(
      `${EDITION.relayBaseUrl}/antigravity`,
    );
    expect(relayBaseUrlFor(key({ groupId: 2 }), groups)).toBe(
      EDITION.relayBaseUrl,
    );
    expect(relayBaseUrlFor(key({ groupIds: [1, 2] }), groups)).toBe(
      EDITION.relayBaseUrl,
    );
    expect(
      relayBaseUrlFor(
        key({ groupId: 1 }),
        groups,
        "https://sub2api.luchikey.cn",
      ),
    ).toBe("https://sub2api.luchikey.cn/antigravity");
    expect(
      relayBaseUrlFor(
        key({ groupId: 2 }),
        groups,
        "https://sub2api.luchikey.com",
      ),
    ).toBe("https://sub2api.luchikey.com");
  });
});

describe("display helpers", () => {
  it("masks keys", () => {
    expect(maskKey("sk-0123456789abcdef")).toBe("sk-012…cdef");
    expect(maskKey("short")).toBe("sho…");
  });

  it("reads the relay key from each tool's settings", () => {
    expect(
      relayProviderKey("claude", { env: { ANTHROPIC_AUTH_TOKEN: " sk-a " } }),
    ).toBe("sk-a");
    expect(
      relayProviderKey("claude", { env: { ANTHROPIC_API_KEY: "sk-b" } }),
    ).toBe("sk-b");
    expect(
      relayProviderKey("codex", { auth: { OPENAI_API_KEY: "sk-c" } }),
    ).toBe("sk-c");
    expect(relayProviderKey("gemini", { env: { GEMINI_API_KEY: "" } })).toBe(
      undefined,
    );
    expect(relayProviderKey("gemini", undefined)).toBe(undefined);
  });

  it("resolves Codex image generation capability from bound groups", () => {
    const gImg = group({
      id: 10,
      platform: "openai",
      allowImageGeneration: true,
    });
    const gText = group({
      id: 11,
      platform: "openai",
      allowImageGeneration: false,
    });
    const gClaudeImg = group({
      id: 12,
      platform: "anthropic",
      allowImageGeneration: true,
    });
    const gUnknown = group({ id: 13, platform: "openai" });

    expect(groupAllowsImageGeneration(gImg)).toBe(true);
    expect(groupAllowsImageGeneration(gText)).toBe(false);
    expect(groupAllowsImageGeneration(gUnknown)).toBeUndefined();

    expect(codexAllowsImageGeneration(key(), [gImg])).toBeUndefined();
    expect(codexAllowsImageGeneration(key({ groupId: 10 }), [gImg])).toBe(true);
    expect(codexAllowsImageGeneration(key({ groupId: 11 }), [gText])).toBe(
      false,
    );
    // 多分组取并集，且优先过滤 openai 分组
    expect(
      codexAllowsImageGeneration(key({ groupIds: [11, 10] }), [gText, gImg]),
    ).toBe(true);
    expect(
      codexAllowsImageGeneration(key({ groupIds: [11, 12] }), [
        gText,
        gClaudeImg,
      ]),
    ).toBe(false);
    // 混合未知与禁用时保留兼容 undefined，混合允许与未知时确定 true
    expect(
      codexAllowsImageGeneration(key({ groupIds: [11, 13] }), [
        gText,
        gUnknown,
      ]),
    ).toBeUndefined();
    expect(
      codexAllowsImageGeneration(key({ groupIds: [10, 13] }), [gImg, gUnknown]),
    ).toBe(true);
  });

  it("never strips the sole OpenAI group on [Anthropic + OpenAI(image)] keys and deduplicates fallback options (M1-04)", () => {
    const anthropic = group({
      id: 1,
      name: "Claude-Pro",
      platform: "anthropic",
      allowImageGeneration: false,
    });
    const openaiText = group({
      id: 2,
      name: "OpenAI-Codex",
      platform: "openai",
      allowImageGeneration: false,
    });
    const openaiImgA = group({
      id: 3,
      name: "OpenAI-Image-A",
      platform: "openai",
      allowImageGeneration: true,
      imagePrice1k: 0.05,
    });
    const openaiImgB = group({
      id: 4,
      name: "OpenAI-Image-B",
      platform: "openai",
      allowImageGeneration: true,
      imagePrice1k: 0.08,
    });
    const allGroups = [anthropic, openaiText, openaiImgA, openaiImgB];
    const fallback = {
      enabled: true,
      groupName: "OpenAI-Image-A",
      price: 0.05,
    };

    // [Anthropic + OpenAI(image)]: stripping the image group would leave NO OpenAI group!
    const crossPlatformKey = key({ groupId: 1, groupIds: [1, 3] });
    const crossSelection = codexImageGroupSelection(
      crossPlatformKey,
      allGroups,
      fallback,
    );
    expect(crossSelection?.canSwitch).toBe(false);
    expect(
      computeNextCodexImageGroupIds(crossPlatformKey, allGroups, "default"),
    ).toBeNull();
    expect(
      computeNextCodexImageGroupIds(crossPlatformKey, allGroups, 4),
    ).toBeNull();

    // Only 1 real image group matching fallback -> deduplicated to 1 option, canSwitch=false
    const singleImgGroups = [openaiText, openaiImgA];
    const singleSelection = codexImageGroupSelection(
      key({ groupId: 2, groupIds: [2] }),
      singleImgGroups,
      fallback,
    );
    expect(singleSelection?.options).toHaveLength(1);
    expect(singleSelection?.options[0]?.id).toBe("default");
    expect(singleSelection?.canSwitch).toBe(false);

    // 2 distinct image groups -> fallback merged with OpenAI-Image-A (no duplicates!), canSwitch=true
    const multiKey = key({ groupId: 1, groupIds: [1, 2, 3] });
    const multiSelection = codexImageGroupSelection(
      multiKey,
      allGroups,
      fallback,
    );
    expect(multiSelection?.canSwitch).toBe(true);
    expect(multiSelection?.options.map((o) => o.name)).toEqual([
      "OpenAI-Image-A",
      "OpenAI-Image-B",
    ]);
    expect(multiSelection?.currentId).toBe("default");
    expect(
      computeNextCodexImageGroupIds(multiKey, allGroups, "default"),
    ).toEqual({ groupId: 1, groupIds: [1, 2] });
    expect(computeNextCodexImageGroupIds(multiKey, allGroups, 4)).toEqual({
      groupId: 1,
      groupIds: [1, 2, 4],
    });
  });

  it("enforces allowedModels wildcards uniformly on both direct and fallback Codex image generation (M1-04)", () => {
    const openaiImg = group({
      id: 10,
      platform: "openai",
      allowImageGeneration: true,
    });
    const openaiText = group({
      id: 11,
      platform: "openai",
      allowImageGeneration: false,
    });
    const fallback = { enabled: true, groupName: "OpenAI-Image", price: 0.05 };

    expect(isModelAllowedByList("gpt-image-1", ["gpt-*"])).toBe(true);
    expect(isModelAllowedByList("gpt-image-1.5", ["*image*"])).toBe(true);
    expect(isModelAllowedByList("gpt-image-2", ["*"])).toBe(true);
    expect(isModelAllowedByList("gpt-image-1", ["gpt-6.2-sol"])).toBe(false);

    // Direct image group with text-only allowlist MUST be disallowed
    expect(
      codexImageGenerationInfo(
        { ...key({ groupId: 10 }), allowedModels: ["gpt-6.2-sol"] },
        [openaiImg],
      ).allowed,
    ).toBe(false);
    // Direct image group with wildcard allowlist MUST be allowed
    expect(
      codexImageGenerationInfo(
        { ...key({ groupId: 10 }), allowedModels: ["gpt-*"] },
        [openaiImg],
      ).allowed,
    ).toBe(true);
    // Fallback branch with wildcard allowlists (`gpt-*`, `*image*`, `*`) MUST be allowed
    for (const patterns of [["gpt-*"], ["*image*"], ["*"]]) {
      expect(
        codexImageGenerationInfo(
          { ...key({ groupId: 11 }), allowedModels: patterns },
          [openaiText],
          fallback,
        ),
      ).toMatchObject({ allowed: true, viaFallback: true });
    }
    // Fallback branch with text-only allowlist MUST be disallowed
    expect(
      codexImageGenerationInfo(
        { ...key({ groupId: 11 }), allowedModels: ["gpt-6.3-astra"] },
        [openaiText],
        fallback,
      ).allowed,
    ).toBe(false);

    // Exported allowedModelsPermitCodexImage includes flare probes and rejects Gemini/Grok cross-talk
    expect(allowedModelsPermitCodexImage([])).toBe(true);
    expect(allowedModelsPermitCodexImage(null)).toBe(true);
    expect(allowedModelsPermitCodexImage(["gpt-image-2"])).toBe(true);
    expect(allowedModelsPermitCodexImage(["gpt-image-2.5-flare"])).toBe(true);
    expect(allowedModelsPermitCodexImage(["gpt-image-2.6-flare"])).toBe(true);
    expect(allowedModelsPermitCodexImage(["*flare*"])).toBe(true);
    expect(
      allowedModelsPermitCodexImage(["gpt-6.2-sol", "gemini-3.1-flash-image"]),
    ).toBe(false);
    expect(
      allowedModelsPermitCodexImage(["gpt-6.2-sol", "grok-imagine-image-2.0"]),
    ).toBe(false);
  });

  it("treats 'disabled' as an inactive alias for status display and tone", () => {
    expect(normalizeKeyStatus("disabled")).toBe("inactive");
    expect(normalizeKeyStatus("active")).toBe("active");
    expect(normalizeKeyStatus("expired")).toBe("expired");
    expect(isInactiveKeyStatus("disabled")).toBe(true);
    expect(isInactiveKeyStatus("inactive")).toBe(true);
    expect(isInactiveKeyStatus("active")).toBe(false);
    expect(isKnownKeyStatus("disabled")).toBe(true);
    expect(isKnownKeyStatus("something_new")).toBe(false);
    expect(keyStatusTone("disabled")).toBe("off");
    expect(keyStatusTone("inactive")).toBe("off");
    expect(keyStatusTone("active")).toBe("ok");
    expect(keyStatusTone("expired")).toBe("warn");
  });
});
