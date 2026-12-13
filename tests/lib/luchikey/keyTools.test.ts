import { describe, expect, it } from "vitest";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { EDITION } from "@/config/edition";
import {
  codexAllowsImageGeneration,
  groupAllowsImageGeneration,
  groupTools,
  keyGroups,
  keyToolSupport,
  maskKey,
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
    expect(groupTools(group({ platform: "anthropic" }))).toEqual(["claude"]);
    expect(
      groupTools(group({ platform: "anthropic", claudeCodeOnly: true })),
    ).toEqual(["claude"]);
    expect(groupTools(group({ platform: "openai" }))).toEqual(["codex"]);
    expect(
      groupTools(group({ platform: "openai", allowMessagesDispatch: true })),
    ).toEqual(["claude", "codex"]);
    expect(groupTools(group({ platform: "gemini" }))).toEqual(["gemini"]);
    expect(groupTools(group({ platform: "antigravity" }))).toEqual([
      "claude",
      "gemini",
    ]);
    // 其余平台：控制台给的是标准的 Claude Code 配置
    expect(groupTools(group({ platform: "deepseek" }))).toEqual(["claude"]);
    expect(groupTools(group({ platform: "kimi" }))).toEqual(["claude"]);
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
    expect(keyToolSupport(key({ groupId: 4 }), only)[1]).toEqual({
      app: "codex",
      supported: false,
      reason: "claudeOnly",
    });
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
});
