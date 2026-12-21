import { beforeEach, describe, expect, it, vi } from "vitest";
import { EDITION, RELAY_ORIGINS } from "@/config/edition";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { validateMcpResourceUrl } from "@/lib/api/relayMcp";
import {
  codexAllowsImageGeneration,
  codexImageGenerationInfo,
  codexImageGroupSelection,
  computeNextCodexImageGroupIds,
} from "@/lib/luchikey/keyTools";
import {
  applyRelayKey,
  checkRelayKey,
  classifyRelayModels,
  resetPreferredRelayOriginForTests,
  setCodexRelayImageEnabled,
  withRelayKey,
} from "@/lib/luchikey/relay";
import { providersQueryOptions } from "@/lib/query/queries";
import { loadTranscript } from "@/lib/query/sessions";
import { pickInitialKeyId } from "@/components/luchikey/home/HomeQuickSetupDialog";

const mockProvidersApi = vi.hoisted(() => ({
  getAll: vi.fn(),
  getCurrent: vi.fn(),
  update: vi.fn(),
  add: vi.fn(),
  switch: vi.fn(),
}));

const mockFetchModelsForConfig = vi.hoisted(() => vi.fn());
const mockStreamMessages = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api", () => ({
  providersApi: mockProvidersApi,
  settingsApi: {
    get: vi.fn().mockResolvedValue({}),
    save: vi.fn(),
    applyClaudeOnboardingSkip: vi.fn(),
    applyClaudePluginConfig: vi.fn(),
  },
}));

vi.mock("@/lib/api/providers", () => ({
  providersApi: mockProvidersApi,
}));

vi.mock("@/lib/api/model-fetch", () => ({
  fetchModelsForConfig: mockFetchModelsForConfig,
}));

vi.mock("@/lib/api/sessions", () => ({
  sessionsApi: {
    streamMessages: mockStreamMessages,
    getMessages: vi.fn(),
  },
}));

const makeGroup = (
  id: number,
  platform: string,
  allowImageGeneration?: boolean,
): RelayGroup => ({
  id,
  name: `g-${id}`,
  description: "",
  platform,
  rateMultiplier: 1,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
  allowImageGeneration,
});

const makeKey = (
  overrides: Partial<RelayApiKey> & { allowedModels?: string[] } = {},
): RelayApiKey & { allowedModels?: string[] } => ({
  id: 1,
  key: "sk-test-key-0001",
  name: "key-1",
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

describe("codex_image_fallback permission matrix", () => {
  const gTextOpenAi = makeGroup(1, "openai", false);
  const gImgOpenAi = makeGroup(2, "openai", true);
  const gTextAnthropic = makeGroup(3, "anthropic", false);
  const fallback = {
    enabled: true,
    groupName: "GPT原生生图",
    price: 0.1,
  };

  it("allows directly when bound group allows image generation", () => {
    expect(
      codexImageGenerationInfo(makeKey({ groupId: 2 }), [gImgOpenAi], fallback),
    ).toEqual({ allowed: true, viaFallback: false });
  });

  it("denies when direct is false and fallback is disabled", () => {
    expect(
      codexImageGenerationInfo(makeKey({ groupId: 1 }), [gTextOpenAi], {
        enabled: false,
        groupName: "GPT原生生图",
        price: 0.1,
      }),
    ).toEqual({ allowed: false, viaFallback: false });
  });

  it("allows via fallback for openai group when allowedModels is empty", () => {
    expect(
      codexImageGenerationInfo(
        makeKey({ groupId: 1 }),
        [gTextOpenAi],
        fallback,
      ),
    ).toEqual({
      allowed: true,
      viaFallback: true,
      fallbackGroupName: "GPT原生生图",
      fallbackPrice: 0.1,
    });
  });

  it("allows via fallback when allowedModels includes gpt-image*", () => {
    expect(
      codexAllowsImageGeneration(
        makeKey({ groupId: 1, allowedModels: ["gpt-5.4", "GPT-Image-1.5"] }),
        [gTextOpenAi],
        fallback,
      ),
    ).toBe(true);
  });

  it("denies fallback when allowedModels excludes gpt-image*", () => {
    expect(
      codexAllowsImageGeneration(
        makeKey({ groupId: 1, allowedModels: ["gpt-5.4"] }),
        [gTextOpenAi],
        fallback,
      ),
    ).toBe(false);
  });

  it("denies fallback for non-openai platforms", () => {
    expect(
      codexAllowsImageGeneration(
        makeKey({ groupId: 3 }),
        [gTextAnthropic],
        fallback,
      ),
    ).toBe(false);
  });
});

describe("withRelayKey & applyRelayKey .cn / /antigravity preservation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPreferredRelayOriginForTests();
  });

  it("preserves /antigravity path when relayOrigin switches to .cn without explicit baseUrl", () => {
    const updated = withRelayKey(
      "claude",
      {
        env: {
          ANTHROPIC_BASE_URL: "https://sub2api.luchikey.com/antigravity",
          ANTHROPIC_AUTH_TOKEN: "sk-old",
        },
      },
      "sk-new",
      { relayOrigin: "https://sub2api.luchikey.cn" },
    );
    expect(updated.env.ANTHROPIC_BASE_URL).toBe(
      "https://sub2api.luchikey.cn/antigravity",
    );
  });

  it("updates Codex model_catalog_url alongside base_url when switching to .cn", () => {
    const config = [
      'model_provider = "custom"',
      'model = "gpt-5.4"',
      "",
      "[model_providers.custom]",
      'base_url = "https://sub2api.luchikey.com/v1"',
      'model_catalog_url = "https://sub2api.luchikey.com/v1/models"',
    ].join("\n");
    const updated = withRelayKey("codex", { auth: {}, config }, "sk-new", {
      relayOrigin: "https://sub2api.luchikey.cn",
    });
    expect(updated.config).toContain(
      'base_url = "https://sub2api.luchikey.cn/v1"',
    );
    expect(updated.config).toContain(
      'model_catalog_url = "https://sub2api.luchikey.cn/v1/models?format=codex&model=gpt-5.4"',
    );

    const scopedConfig = [
      'model_provider = "custom"',
      'model = "gpt-6.3-astra"',
      "",
      "[model_providers.custom]",
      'base_url = "https://sub2api.luchikey.com/v1"',
      'model_catalog_url = "https://sub2api.luchikey.com/v1/models?format=codex&model=gpt-6.3-astra"',
      "supports_websockets = true",
      'http_headers = { "x-openai-actor-authorization" = "local-image-extension" }',
    ].join("\n");
    const updatedScoped = withRelayKey(
      "codex",
      { auth: {}, config: scopedConfig },
      "sk-new",
      { relayOrigin: "https://sub2api.luchikey.cn" },
    );
    expect(updatedScoped.config).toContain(
      'model_catalog_url = "https://sub2api.luchikey.cn/v1/models?format=codex&model=gpt-6.3-astra"',
    );
    expect(updatedScoped.config).toContain("supports_websockets = true");
    expect(updatedScoped.config).toContain("local-image-extension");
  });

  it("preserves existing .cn origin in applyRelayKey when relayOrigin is unverified", async () => {
    mockProvidersApi.getAll.mockResolvedValue({
      "luchikey-claude": {
        id: "luchikey-claude",
        name: "LuchiKey",
        settingsConfig: {
          env: {
            ANTHROPIC_BASE_URL: "https://sub2api.luchikey.cn/antigravity",
            ANTHROPIC_AUTH_TOKEN: "sk-old",
          },
        },
      },
    });
    mockProvidersApi.getCurrent.mockResolvedValue("luchikey-claude");
    mockProvidersApi.update.mockResolvedValue(undefined);

    await applyRelayKey({
      apiKey: "sk-new",
      apps: ["claude"],
      activate: true,
      baseUrl: `${EDITION.relayBaseUrl}/antigravity`,
      relayOrigin: undefined,
    });

    expect(mockProvidersApi.update).toHaveBeenCalledWith(
      expect.objectContaining({
        settingsConfig: expect.objectContaining({
          env: expect.objectContaining({
            ANTHROPIC_BASE_URL: "https://sub2api.luchikey.cn/antigravity",
          }),
        }),
      }),
      "claude",
    );
  });
});

describe("setCodexRelayImageEnabled no-op & format guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPreferredRelayOriginForTests();
  });

  it("returns unsupported_config_format when TOML has mixed http_headers and no-ops", async () => {
    const mixedConfig = [
      'model_provider = "custom"',
      "",
      "[model_providers.custom]",
      'base_url = "https://sub2api.luchikey.com/v1"',
      'http_headers = { "x-a" = "1" }',
      "",
      "[model_providers.custom.http_headers]",
      '"x-b" = "2"',
    ].join("\n");
    mockProvidersApi.getAll.mockResolvedValue({
      "luchikey-codex": {
        id: "luchikey-codex",
        name: "Codex",
        settingsConfig: { config: mixedConfig },
      },
    });
    mockProvidersApi.getCurrent.mockResolvedValue("luchikey-codex");

    const res = await setCodexRelayImageEnabled(true);
    expect(res.ok).toBe(false);
    expect(res.error).toBe("unsupported_config_format");
    expect(mockProvidersApi.update).not.toHaveBeenCalled();
  });

  it("refuses to overwrite non-empty config missing base_url", async () => {
    mockProvidersApi.getAll.mockResolvedValue({
      "luchikey-codex": {
        id: "luchikey-codex",
        name: "Codex",
        settingsConfig: { config: '# user custom comment\nmodel = "gpt-5.4"' },
      },
    });
    mockProvidersApi.getCurrent.mockResolvedValue("luchikey-codex");

    const res = await setCodexRelayImageEnabled(true);
    expect(res.ok).toBe(false);
    expect(res.error).toBe("unsupported_config_format");
    expect(mockProvidersApi.update).not.toHaveBeenCalled();
  });
});

describe("checkRelayKey sticky origin & Claude chatModelCount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPreferredRelayOriginForTests();
  });

  it("remembers .cn origin for subsequent checkRelayKey calls", async () => {
    if (RELAY_ORIGINS.length < 2) return;
    mockFetchModelsForConfig
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce([
        { id: "claude-sonnet-4-6" },
        { id: "claude-opus-4-6" },
      ])
      .mockResolvedValueOnce([{ id: "claude-sonnet-4-6" }]);

    const first = await checkRelayKey("sk-test");
    expect(first.status).toBe("ok");
    if (first.status === "ok") {
      expect(first.relayOrigin).toBe(RELAY_ORIGINS[1]);
      expect(first.chatModelCount).toBe(2);
    }

    const second = await checkRelayKey("sk-test");
    expect(second.status).toBe("ok");
    expect(mockFetchModelsForConfig).toHaveBeenNthCalledWith(
      3,
      RELAY_ORIGINS[1],
      "sk-test",
    );
  });

  it("counts Claude models in chatModelCount", () => {
    const caps = classifyRelayModels([
      "claude-sonnet-4-6",
      "claude-opus-4-6",
      "gpt-image-1",
    ]);
    expect(caps.apps).toEqual(["claude"]);
    expect(caps.chatModelCount).toBe(2);
  });
});

describe("validateMcpResourceUrl, providersQueryOptions, pickInitialKeyId, loadTranscript", () => {
  it("accepts both .com and .cn MCP resource URLs", () => {
    for (const origin of RELAY_ORIGINS) {
      expect(validateMcpResourceUrl(`${origin}/api/v1/mcp`)).toBe(
        `${origin}/api/v1/mcp`,
      );
    }
  });

  it("propagates providersApi.getCurrent errors in providersQueryOptions", async () => {
    mockProvidersApi.getAll.mockResolvedValue({});
    mockProvidersApi.getCurrent.mockRejectedValue(new Error("db locked"));
    const opts = providersQueryOptions("claude");
    await expect(opts.queryFn()).rejects.toThrow("db locked");
  });

  it("pickInitialKeyId prefers image-capable key over current text-only key", () => {
    const groups = [
      makeGroup(1, "openai", false),
      makeGroup(2, "openai", true),
    ];
    const textKey = makeKey({ id: 10, key: "sk-text", groupId: 1 });
    const imgKey = makeKey({ id: 20, key: "sk-img", groupId: 2 });
    expect(
      pickInitialKeyId([textKey, imgKey], groups, "codex", true, "sk-text"),
    ).toBe(20);
  });

  it("loadTranscript accumulates chunks without quadratic slicing", async () => {
    mockStreamMessages.mockImplementation(
      async (
        _pid: string,
        _path: string,
        onChunk: (chunk: unknown) => void,
      ) => {
        onChunk({ type: "header", total: 3, cached: true, parseMs: 1 });
        onChunk({
          type: "messages",
          start: 0,
          messages: [{ id: "1" }, { id: "2" }],
        });
        onChunk({ type: "messages", start: 2, messages: [{ id: "3" }] });
        onChunk({ type: "done", payloadBytes: 128 });
      },
    );
    const state = await loadTranscript("claude", "/tmp/s.jsonl");
    expect(state.done).toBe(true);
    expect(state.messages).toHaveLength(3);
    expect(state.payloadBytes).toBe(128);
  });
});

describe("codexImageGroupSelection and computeNextCodexImageGroupIds", () => {
  it("builds sorted image options with site default and replaces bound image group without duplicating chat group", () => {
    const groups: RelayGroup[] = [
      { ...makeGroup(47, "openai", false), name: "GPT-特惠不降智" },
      {
        ...makeGroup(6, "openai", true),
        name: "GPT原生生图",
        imagePrice1k: 0.15,
      },
      {
        ...makeGroup(59, "openai", true),
        name: "GPT生图-特惠渠道-5分每张",
        imagePrice1k: 0.05,
      },
      {
        ...makeGroup(13, "openai", true),
        name: "GPT-Pro不降智",
        imagePrice1k: 0.1,
      },
    ];
    const fallback = {
      enabled: true,
      groupName: "GPT生图-特惠渠道-5分每张",
      price: 0.05,
    };

    const keyOnDefault = makeKey({ groupId: 47, groupIds: [47] });
    const selDefault = codexImageGroupSelection(keyOnDefault, groups, fallback);
    expect(selDefault?.canSwitch).toBe(true);
    expect(selDefault?.currentId).toBe("default");
    expect(selDefault?.options.map((o) => o.id)).toEqual([
      "default",
      59,
      13,
      6,
    ]);

    // Switching from default -> group 6 keeps chat group 47 first and appends 6
    expect(computeNextCodexImageGroupIds(keyOnDefault, groups, 6)).toEqual({
      groupId: 47,
      groupIds: [47, 6],
    });

    // Switching from group 6 -> group 13 replaces 6 with 13
    const keyOn6 = makeKey({ groupId: 47, groupIds: [47, 6] });
    expect(computeNextCodexImageGroupIds(keyOn6, groups, 13)).toEqual({
      groupId: 47,
      groupIds: [47, 13],
    });

    // Resetting back to default removes bound image groups and leaves only [47]
    expect(computeNextCodexImageGroupIds(keyOn6, groups, "default")).toEqual({
      groupId: 47,
      groupIds: [47],
    });

    // Single-group image-only key cannot switch away its primary group
    const imageOnlyKey = makeKey({ groupId: 59, groupIds: [59] });
    const selImgOnly = codexImageGroupSelection(imageOnlyKey, groups, fallback);
    expect(selImgOnly?.canSwitch).toBe(false);
    expect(
      computeNextCodexImageGroupIds(imageOnlyKey, groups, "default"),
    ).toBeNull();
  });
});
