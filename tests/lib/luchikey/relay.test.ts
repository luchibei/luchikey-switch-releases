import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Provider } from "@/types";
import {
  EDITION,
  buildRelayCodexConfig,
  buildRelayProvider,
  RELAY_ORIGINS,
} from "@/config/edition";

const providersApi = vi.hoisted(() => ({
  getAll: vi.fn(),
  getCurrent: vi.fn(),
  add: vi.fn(),
  update: vi.fn(),
  switch: vi.fn(),
}));
const proxyApi = vi.hoisted(() => ({
  getAppMode: vi.fn(),
}));
const settingsApi = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  applyClaudeOnboardingSkip: vi.fn(),
  applyClaudePluginConfig: vi.fn(),
}));
const fetchModelsForConfig = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  providersApi,
  settingsApi,
}));
vi.mock("@/lib/api/proxy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/proxy")>()),
  proxyApi,
}));
vi.mock("@/lib/api/model-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/model-fetch")>()),
  fetchModelsForConfig,
}));

import {
  applyRelayKey,
  buildOfficialProvider,
  checkRelayKey,
  classifyRelayModels,
  currentRelayModel,
  defaultClaudeRelaySelection,
  findOfficialProvider,
  findRelayProvider,
  formatAppList,
  isCodexRelayImageEnabled,
  isRelayProvider,
  providerBaseUrl,
  relayModeOf,
  resetPreferredRelayOriginForTests,
  resolveEffectiveRelayBaseUrl,
  setCodexRelayImageEnabled,
  switchRelayMode,
  withCodexModel,
  withRelayKey,
} from "@/lib/luchikey/relay";

const official = (
  id: string,
  settingsConfig: Record<string, any>,
): Provider => ({
  id,
  name: "Official",
  category: "official",
  settingsConfig,
});

const claudeOfficial = official("claude-official", { env: {} });
const codexOfficial = official("codex-official", { auth: {}, config: "" });
const geminiOfficial = official("gemini-official", { env: {}, config: {} });

const otherRelay: Provider = {
  id: "other",
  name: "Other Relay",
  category: "third_party",
  settingsConfig: {
    env: {
      ANTHROPIC_BASE_URL: "https://relay.example.com",
      ANTHROPIC_AUTH_TOKEN: "sk-other",
    },
  },
};

beforeEach(() => {
  providersApi.getAll.mockReset();
  providersApi.getCurrent.mockReset();
  providersApi.add.mockReset().mockResolvedValue(true);
  providersApi.update.mockReset().mockResolvedValue(true);
  providersApi.switch.mockReset().mockResolvedValue({});
  proxyApi.getAppMode.mockReset().mockResolvedValue({
    mode: "direct",
    attached: false,
    routeProviderId: null,
    directProviderId: null,
  });
  settingsApi.get.mockReset().mockResolvedValue({ skipClaudeOnboarding: true });
  settingsApi.save.mockReset().mockResolvedValue(true);
  settingsApi.applyClaudeOnboardingSkip.mockReset().mockResolvedValue(true);
  settingsApi.applyClaudePluginConfig.mockReset().mockResolvedValue(true);
  fetchModelsForConfig.mockReset();
});

describe("classifyRelayModels", () => {
  it("maps a Claude group key to Claude Desktop and Claude Code", () => {
    expect(
      classifyRelayModels(["claude-sonnet-4-6", "claude-opus-4-6"]),
    ).toEqual({
      apps: ["claude-desktop", "claude"],
      models: {},
      catalog: {
        codex: [],
        gemini: [],
        claude: ["claude-sonnet-4-6", "claude-opus-4-6"],
      },
      chatModelCount: 2,
    });
  });

  it("maps a GPT group key to Codex and keeps the default model when listed", () => {
    expect(
      classifyRelayModels(["gpt-5.6-sol", "gpt-6.2-sol", "gpt-image-2"]),
    ).toEqual({
      apps: ["codex"],
      models: { codex: "gpt-6.2-sol" },
      catalog: { codex: ["gpt-5.6-sol", "gpt-6.2-sol"], gemini: [] },
      chatModelCount: 2,
    });
  });

  it("falls back to the newest usable model when the default is not offered", () => {
    expect(
      classifyRelayModels(["gpt-5", "gpt-6.2-astra", "gpt-6.10-sol"]).models,
    ).toEqual({ codex: "gpt-6.10-sol" });
    expect(classifyRelayModels(["gemini-4-argon"]).models).toEqual({
      gemini: "gemini-4-argon",
    });
  });

  it("never picks a Chat Completions alias for Codex", () => {
    const result = classifyRelayModels(["chatgpt-4o-latest", "gpt-5"]);
    expect(result.models).toEqual({ codex: "gpt-5" });
    expect(result.catalog.codex).toEqual(["gpt-5"]);
    expect(classifyRelayModels(["chatgpt-4o-latest"]).apps).toEqual([]);
  });

  it("recognises a composite group that serves all three tools", () => {
    const result = classifyRelayModels([
      " claude-sonnet-4-6 ",
      "gpt-6.2-sol",
      "gemini-3.8-flash",
      "grok-4.5",
    ]);
    expect(result.apps).toEqual([
      "claude-desktop",
      "claude",
      "codex",
      "gemini",
    ]);
    expect(result.models).toEqual({
      codex: "gpt-6.2-sol",
      gemini: "gemini-3.8-flash",
    });
    expect(result.catalog).toEqual({
      codex: ["gpt-6.2-sol"],
      gemini: ["gemini-3.8-flash"],
      claude: ["claude-sonnet-4-6", "grok-4.5"],
    });
  });

  it("ignores image, embedding and audio models", () => {
    expect(
      classifyRelayModels([
        "gpt-image-2",
        "gemini-3-pro-image",
        "text-embedding-3-large",
        "gpt-4o-mini-tts",
        "",
      ]),
    ).toEqual({
      apps: [],
      models: {},
      catalog: { codex: [], gemini: [] },
      chatModelCount: 0,
    });
  });

  it("recognizes DeepSeek, Kimi, MiniMax, GLM, Grok, Mistral, and Qwen as Claude-compatible models", () => {
    expect(
      classifyRelayModels([
        "deepseek-chat",
        "deepseek-reasoner",
        "kimi-k2.5",
        "MiniMax-M2.5",
        "glm-4.7",
        "grok-4.7",
        "mistral-large",
        "qwen-3.5-plus",
      ]),
    ).toEqual({
      apps: ["claude-desktop", "claude"],
      models: {},
      catalog: {
        codex: [],
        gemini: [],
        claude: [
          "deepseek-chat",
          "deepseek-reasoner",
          "kimi-k2.5",
          "MiniMax-M2.5",
          "glm-4.7",
          "grok-4.7",
          "mistral-large",
          "qwen-3.5-plus",
        ],
      },
      chatModelCount: 8,
    });
  });

  it("does not mistake unrelated models for a supported tool", () => {
    expect(classifyRelayModels(["llama-4-scout", "command-r-plus"])).toEqual({
      apps: [],
      models: {},
      catalog: { codex: [], gemini: [] },
      chatModelCount: 2,
    });
  });
});

describe("checkRelayKey", () => {
  it("asks the relay for its model list with the key", async () => {
    fetchModelsForConfig.mockResolvedValue([
      { id: "gpt-6.2-sol", ownedBy: "openai" },
    ]);
    await expect(checkRelayKey("sk-good")).resolves.toEqual({
      status: "ok",
      apps: ["codex"],
      models: { codex: "gpt-6.2-sol" },
      catalog: { codex: ["gpt-6.2-sol"], gemini: [] },
      chatModelCount: 1,
    });
    expect(fetchModelsForConfig).toHaveBeenCalledWith(
      "https://luchikeyai.com",
      "sk-good",
    );
  });

  it("reports a rejected key as invalid", async () => {
    fetchModelsForConfig.mockRejectedValue(
      'HTTP 401 Unauthorized: {"code":"INVALID_API_KEY","message":"Invalid API key"}',
    );
    await expect(checkRelayKey("sk-bad")).resolves.toEqual({
      status: "invalid",
    });
  });

  it("reports other failures with their message so the user can go on manually", async () => {
    fetchModelsForConfig.mockRejectedValue(new Error("connection timed out"));
    await expect(checkRelayKey("sk-x")).resolves.toEqual({
      status: "error",
      message: "connection timed out",
    });
  });

  it("prioritizes preferredOrigin and reports fallback origin across all mirror domains", async () => {
    resetPreferredRelayOriginForTests();
    fetchModelsForConfig
      .mockRejectedValueOnce(new Error("cn timeout"))
      .mockResolvedValueOnce([{ id: "gpt-6.2-sol", ownedBy: "openai" }]);
    await expect(
      checkRelayKey("sk-pref", "https://sub2api.luchikey.cn"),
    ).resolves.toEqual({
      status: "ok",
      relayOrigin: "https://luchikeyai.com",
      apps: ["codex"],
      models: { codex: "gpt-6.2-sol" },
      catalog: { codex: ["gpt-6.2-sol"], gemini: [] },
      chatModelCount: 1,
    });
    expect(fetchModelsForConfig).toHaveBeenNthCalledWith(
      1,
      "https://sub2api.luchikey.cn",
      "sk-pref",
    );
    expect(fetchModelsForConfig).toHaveBeenNthCalledWith(
      2,
      "https://luchikeyai.com",
      "sk-pref",
    );

    fetchModelsForConfig.mockReset();
    resetPreferredRelayOriginForTests();
    for (const origin of RELAY_ORIGINS.slice(0, -1)) {
      fetchModelsForConfig.mockRejectedValueOnce(new Error(`${origin} failed`));
    }
    fetchModelsForConfig.mockResolvedValueOnce([
      { id: "claude-sonnet-4-6", ownedBy: "anthropic" },
    ]);
    await expect(checkRelayKey("sk-com")).resolves.toEqual({
      status: "ok",
      relayOrigin: RELAY_ORIGINS.at(-1),
      apps: ["claude-desktop", "claude"],
      models: {},
      catalog: { codex: [], gemini: [], claude: ["claude-sonnet-4-6"] },
      chatModelCount: 1,
    });
    expect(fetchModelsForConfig.mock.calls).toEqual(
      RELAY_ORIGINS.map((origin) => [origin, "sk-com"]),
    );
  });
});

describe("withRelayKey", () => {
  it("replaces the Claude key and keeps everything else on the card", () => {
    const before = {
      env: {
        ANTHROPIC_BASE_URL: "https://sub2api.luchikey.com/antigravity",
        ANTHROPIC_AUTH_TOKEN: "sk-old",
        ANTHROPIC_MODEL: "claude-opus-4-6",
      },
      permissions: { allow: ["Bash"] },
    };
    const after = withRelayKey("claude", before, "sk-new");
    expect(after).toEqual({
      env: {
        ANTHROPIC_BASE_URL: "https://sub2api.luchikey.com/antigravity",
        ANTHROPIC_AUTH_TOKEN: "sk-new",
        ANTHROPIC_MODEL: "claude-opus-4-6",
      },
      permissions: { allow: ["Bash"] },
    });
    // 不改传进来的对象
    expect(before.env.ANTHROPIC_AUTH_TOKEN).toBe("sk-old");
  });

  it("keeps using ANTHROPIC_API_KEY when that is what the card stores", () => {
    expect(
      withRelayKey("claude", { env: { ANTHROPIC_API_KEY: "sk-old" } }, "sk-new")
        .env,
    ).toEqual({
      ANTHROPIC_BASE_URL: "https://luchikeyai.com",
      ANTHROPIC_API_KEY: "sk-new",
    });
  });

  it("replaces the Codex key in auth and leaves a keyless config alone", () => {
    const config = buildRelayCodexConfig("gpt-7-custom");
    expect(
      withRelayKey(
        "codex",
        { auth: { OPENAI_API_KEY: "sk-old" }, config },
        "sk-new",
      ),
    ).toEqual({ auth: { OPENAI_API_KEY: "sk-new" }, config });
  });

  it("also replaces a key that an imported Codex card keeps in its config", () => {
    const config = `${buildRelayCodexConfig()}\nexperimental_bearer_token = "sk-old"`;
    const after = withRelayKey(
      "codex",
      { auth: { OPENAI_API_KEY: "sk-old" }, config },
      "sk-new",
    );
    expect(after.config).toContain('experimental_bearer_token = "sk-new"');
    expect(after.config).not.toContain("sk-old");
    expect(after.auth).toEqual({ OPENAI_API_KEY: "sk-new" });
  });

  it("replaces the Gemini key and keeps the chosen model", () => {
    expect(
      withRelayKey(
        "gemini",
        {
          env: {
            GOOGLE_GEMINI_BASE_URL: "https://sub2api.luchikey.com",
            GEMINI_API_KEY: "sk-old",
            GEMINI_MODEL: "gemini-4-argon",
          },
        },
        "sk-new",
      ).env,
    ).toEqual({
      GOOGLE_GEMINI_BASE_URL: "https://sub2api.luchikey.com",
      GEMINI_API_KEY: "sk-new",
      GEMINI_MODEL: "gemini-4-argon",
    });
  });
});

describe("recognising cards", () => {
  const relay = buildRelayProvider("claude", "sk-a");
  const providers = {
    [claudeOfficial.id]: claudeOfficial,
    [otherRelay.id]: otherRelay,
    [relay.id]: relay,
  };

  it("reads the endpoint from each tool's own place", () => {
    expect(providerBaseUrl("claude", relay)).toBe("https://luchikeyai.com");
    expect(providerBaseUrl("codex", buildRelayProvider("codex", "k"))).toBe(
      "https://luchikeyai.com/v1",
    );
    expect(providerBaseUrl("gemini", buildRelayProvider("gemini", "k"))).toBe(
      "https://luchikeyai.com",
    );
    expect(providerBaseUrl("codex", codexOfficial)).toBeUndefined();
  });

  it("treats a card as the relay by fixed id or by endpoint origin", () => {
    expect(isRelayProvider("claude", relay)).toBe(true);
    // 控制台链接导入的、手动加的：id 不固定，地址是中转站的
    expect(
      isRelayProvider("claude", {
        id: "luchikey-1790000000000",
        settingsConfig: {
          env: {
            ANTHROPIC_BASE_URL: "https://sub2api.luchikey.com/antigravity",
          },
        },
      }),
    ).toBe(true);
    expect(isRelayProvider("claude", otherRelay)).toBe(false);
    expect(isRelayProvider("claude", claudeOfficial)).toBe(false);
    expect(
      isRelayProvider("claude", {
        id: "lookalike",
        settingsConfig: {
          env: {
            ANTHROPIC_BASE_URL: "https://sub2api.luchikey.com.evil.example",
          },
        },
      }),
    ).toBe(false);
  });

  it("tells which side a tool is on", () => {
    expect(relayModeOf("claude", providers, relay.id)).toBe("relay");
    expect(relayModeOf("claude", providers, claudeOfficial.id)).toBe(
      "official",
    );
    expect(relayModeOf("claude", providers, otherRelay.id)).toBe("other");
    expect(relayModeOf("claude", providers, "")).toBe("none");
    expect(relayModeOf("claude", providers, "deleted-card")).toBe("none");
  });

  it("prefers the one-click card, then any card pointing at the relay", () => {
    expect(findRelayProvider("claude", providers)).toBe(relay);
    const imported: Provider = {
      ...relay,
      id: "luchikey-1790000000000",
    };
    expect(
      findRelayProvider("claude", {
        [otherRelay.id]: otherRelay,
        [imported.id]: imported,
      }),
    ).toBe(imported);
    expect(
      findRelayProvider("claude", { [otherRelay.id]: otherRelay }),
    ).toBeUndefined();
  });

  it("finds the official card, or reports that there is none", () => {
    expect(findOfficialProvider("claude", providers)).toBe(claudeOfficial);
    expect(
      findOfficialProvider("codex", { [codexOfficial.id]: codexOfficial }),
    ).toBe(codexOfficial);
    expect(
      findOfficialProvider("claude", { [otherRelay.id]: otherRelay }),
    ).toBeUndefined();
  });

  it("can rebuild a deleted official card with the seeded shape", () => {
    expect(buildOfficialProvider("claude", 1)).toMatchObject({
      id: "claude-official",
      category: "official",
      settingsConfig: { env: {} },
    });
    expect(buildOfficialProvider("codex", 1)).toMatchObject({
      id: "codex-official",
      category: "official",
      settingsConfig: { auth: {}, config: "" },
    });
    expect(buildOfficialProvider("gemini", 1)).toMatchObject({
      id: "gemini-official",
      category: "official",
      settingsConfig: { env: {}, config: {} },
    });
  });
});

describe("applyRelayKey", () => {
  it("adds the relay card and switches to it", async () => {
    providersApi.getAll.mockResolvedValue({
      [codexOfficial.id]: codexOfficial,
    });
    providersApi.getCurrent.mockResolvedValue(codexOfficial.id);

    const results = await applyRelayKey({
      apiKey: "  sk-new  ",
      apps: ["codex"],
      activate: true,
      models: { codex: "gpt-7-test" },
    });

    expect(results).toEqual([
      { appId: "codex", ok: true, providerId: "luchikey-codex" },
    ]);
    expect(providersApi.add).toHaveBeenCalledTimes(1);
    const [added, appId] = providersApi.add.mock.calls[0];
    expect(appId).toBe("codex");
    expect(added).toMatchObject({
      id: "luchikey-codex",
      name: "LuchiKey",
      settingsConfig: {
        // Key 去掉了首尾空白
        auth: { OPENAI_API_KEY: "sk-new" },
        config: buildRelayCodexConfig("gpt-7-test"),
      },
    });
    expect(providersApi.update).not.toHaveBeenCalled();
    expect(providersApi.switch).toHaveBeenCalledWith("luchikey-codex", "codex");
  });

  it("updates the existing card instead of adding a second one", async () => {
    const existing: Provider = {
      ...buildRelayProvider("gemini", "sk-old", { gemini: "gemini-4-argon" }),
      notes: "my note",
    };
    providersApi.getAll.mockResolvedValue({
      [geminiOfficial.id]: geminiOfficial,
      [existing.id]: existing,
    });
    providersApi.getCurrent.mockResolvedValue(geminiOfficial.id);

    await applyRelayKey({
      apiKey: "sk-new",
      apps: ["gemini"],
      activate: false,
    });

    expect(providersApi.add).not.toHaveBeenCalled();
    const [updated, appId] = providersApi.update.mock.calls[0];
    expect(appId).toBe("gemini");
    expect(updated).toMatchObject({
      id: "luchikey-gemini",
      notes: "my note",
      settingsConfig: {
        env: {
          GEMINI_API_KEY: "sk-new",
          GEMINI_MODEL: "gemini-4-argon",
        },
      },
    });
    // 没让切就不切
    expect(providersApi.switch).not.toHaveBeenCalled();
  });

  it("does not switch again when the relay card is already in use", async () => {
    const existing = buildRelayProvider("codex", "sk-old");
    providersApi.getAll.mockResolvedValue({ [existing.id]: existing });
    providersApi.getCurrent.mockResolvedValue(existing.id);

    await applyRelayKey({ apiKey: "sk-new", apps: ["codex"], activate: true });

    // 更新当前卡片时后端已经把新 Key 写进配置文件
    expect(providersApi.update).toHaveBeenCalledTimes(1);
    expect(providersApi.switch).not.toHaveBeenCalled();
  });

  it("skips the Claude Code login walkthrough for relay-only users", async () => {
    providersApi.getAll.mockResolvedValue({});
    providersApi.getCurrent.mockResolvedValue("");
    settingsApi.get.mockResolvedValue({
      skipClaudeOnboarding: false,
      language: "zh",
      webdavSync: { password: "" },
    });

    await applyRelayKey({ apiKey: "sk-new", apps: ["claude"], activate: true });

    expect(settingsApi.applyClaudeOnboardingSkip).toHaveBeenCalledTimes(1);
    // 设置里的开关同步打开；同步密码那块不随保存带回去
    expect(settingsApi.save).toHaveBeenCalledWith({
      skipClaudeOnboarding: true,
      language: "zh",
    });
  });

  it("leaves the onboarding flag alone when it is already skipped", async () => {
    providersApi.getAll.mockResolvedValue({});
    providersApi.getCurrent.mockResolvedValue("");

    await applyRelayKey({
      apiKey: "sk-new",
      apps: ["claude"],
      activate: false,
    });

    expect(settingsApi.applyClaudeOnboardingSkip).not.toHaveBeenCalled();
    expect(settingsApi.save).not.toHaveBeenCalled();
  });

  it("still configures Claude Code when skipping the walkthrough fails", async () => {
    providersApi.getAll.mockResolvedValue({});
    providersApi.getCurrent.mockResolvedValue("");
    settingsApi.get.mockRejectedValue(new Error("settings unavailable"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const results = await applyRelayKey({
      apiKey: "sk-new",
      apps: ["claude"],
      activate: true,
    });

    expect(results).toEqual([
      { appId: "claude", ok: true, providerId: "luchikey-claude" },
    ]);
    expect(providersApi.switch).toHaveBeenCalledWith(
      "luchikey-claude",
      "claude",
    );
    warn.mockRestore();
  });

  it("reports a failed tool and carries on with the others", async () => {
    providersApi.getAll.mockResolvedValue({});
    providersApi.getCurrent.mockResolvedValue("");
    providersApi.add.mockImplementation(async (_provider, appId: string) => {
      if (appId === "codex") throw new Error("config.toml is locked");
      return true;
    });

    const results = await applyRelayKey({
      apiKey: "sk-new",
      apps: ["codex", "gemini"],
      activate: true,
    });

    expect(results).toEqual([
      { appId: "codex", ok: false, error: "config.toml is locked" },
      { appId: "gemini", ok: true, providerId: "luchikey-gemini" },
    ]);
    expect(providersApi.switch).toHaveBeenCalledTimes(1);
    expect(providersApi.switch).toHaveBeenCalledWith(
      "luchikey-gemini",
      "gemini",
    );
  });
});

describe("switchRelayMode", () => {
  it("switches to the relay card", async () => {
    const relay = buildRelayProvider("claude", "sk-a");
    providersApi.getAll.mockResolvedValue({
      [claudeOfficial.id]: claudeOfficial,
      [relay.id]: relay,
    });
    providersApi.getCurrent.mockResolvedValue(claudeOfficial.id);

    await expect(switchRelayMode("claude", "relay")).resolves.toEqual({
      appId: "claude",
      ok: true,
    });
    expect(providersApi.switch).toHaveBeenCalledWith(relay.id, "claude");
  });

  it("switches back to the official card", async () => {
    const relay = buildRelayProvider("codex", "sk-a");
    providersApi.getAll.mockResolvedValue({
      [codexOfficial.id]: codexOfficial,
      [relay.id]: relay,
    });
    providersApi.getCurrent.mockResolvedValue(relay.id);

    await expect(switchRelayMode("codex", "official")).resolves.toEqual({
      appId: "codex",
      ok: true,
    });
    expect(providersApi.switch).toHaveBeenCalledWith(codexOfficial.id, "codex");
    expect(providersApi.add).not.toHaveBeenCalled();
  });

  it("does nothing when the tool is already on the requested side", async () => {
    providersApi.getAll.mockResolvedValue({
      [claudeOfficial.id]: claudeOfficial,
    });
    providersApi.getCurrent.mockResolvedValue(claudeOfficial.id);

    await expect(switchRelayMode("claude", "official")).resolves.toEqual({
      appId: "claude",
      ok: true,
      unchanged: true,
    });
    expect(providersApi.switch).not.toHaveBeenCalled();
  });

  it("says so when the relay has not been set up for this tool", async () => {
    providersApi.getAll.mockResolvedValue({
      [claudeOfficial.id]: claudeOfficial,
    });
    providersApi.getCurrent.mockResolvedValue(claudeOfficial.id);

    await expect(switchRelayMode("claude", "relay")).resolves.toEqual({
      appId: "claude",
      ok: false,
      error: "relay_not_configured",
    });
    expect(providersApi.switch).not.toHaveBeenCalled();
  });

  it("re-creates a deleted official card before switching to it", async () => {
    const relay = buildRelayProvider("gemini", "sk-a");
    providersApi.getAll.mockResolvedValue({ [relay.id]: relay });
    providersApi.getCurrent.mockResolvedValue(relay.id);

    await expect(switchRelayMode("gemini", "official")).resolves.toEqual({
      appId: "gemini",
      ok: true,
    });
    expect(providersApi.add.mock.calls[0][0]).toMatchObject({
      id: "gemini-official",
      category: "official",
    });
    expect(providersApi.switch).toHaveBeenCalledWith(
      "gemini-official",
      "gemini",
    );
  });

  it("returns the backend's reason when the switch is refused", async () => {
    const relay = buildRelayProvider("codex", "sk-a");
    providersApi.getAll.mockResolvedValue({
      [codexOfficial.id]: codexOfficial,
      [relay.id]: relay,
    });
    providersApi.getCurrent.mockResolvedValue(codexOfficial.id);
    providersApi.switch.mockRejectedValue(new Error("profile overrides route"));

    await expect(switchRelayMode("codex", "relay")).resolves.toEqual({
      appId: "codex",
      ok: false,
      error: "profile overrides route",
    });
  });
});

describe("review fixes", () => {
  it("joins tool names the way each language expects", () => {
    expect(formatAppList(["Claude Code", "Codex"], "zh")).toBe(
      "Claude Code、Codex",
    );
    expect(formatAppList(["Claude Code", "Codex"], "zh-TW")).toBe(
      "Claude Code、Codex",
    );
    expect(formatAppList(["Claude Code", "Codex"], "en")).toBe(
      "Claude Code, Codex",
    );
    expect(formatAppList(["Codex"], undefined)).toBe("Codex");
  });

  it("does not treat a one-click card the user re-pointed elsewhere as the relay", () => {
    const repointed: Provider = {
      ...buildRelayProvider("claude", "sk-a"),
      settingsConfig: {
        env: {
          ANTHROPIC_BASE_URL: "https://other.example.com",
          ANTHROPIC_AUTH_TOKEN: "sk-other",
        },
      },
    };
    expect(isRelayProvider("claude", repointed)).toBe(false);
    expect(findRelayProvider("claude", { [repointed.id]: repointed })).toBe(
      undefined,
    );
    // 一键配置的卡还没写地址：仍然算
    expect(
      isRelayProvider("claude", {
        id: "luchikey-claude",
        settingsConfig: { env: {} },
      }),
    ).toBe(true);
  });

  it("points a re-keyed card back at the relay so the key never goes elsewhere", () => {
    const claude = withRelayKey(
      "claude",
      { env: { ANTHROPIC_BASE_URL: "https://other.example.com" } },
      "sk-new",
    );
    expect(claude.env.ANTHROPIC_BASE_URL).toBe("https://luchikeyai.com");

    const codex = withRelayKey(
      "codex",
      {
        auth: { OPENAI_API_KEY: "sk-old" },
        config:
          'model_provider = "custom"\nmodel = "gpt-7"\n\n[model_providers.custom]\nname = "x"\nbase_url = "https://other.example.com/v1"\nwire_api = "responses"\n',
      },
      "sk-new",
    );
    expect(providerBaseUrl("codex", { settingsConfig: codex })).toBe(
      "https://luchikeyai.com/v1",
    );
    expect(currentRelayModel("codex", codex)).toBe("gpt-7");

    const gemini = withRelayKey(
      "gemini",
      { env: { GOOGLE_GEMINI_BASE_URL: "https://other.example.com" } },
      "sk-new",
    );
    expect(gemini.env.GOOGLE_GEMINI_BASE_URL).toBe("https://luchikeyai.com");
  });

  it("switches a re-keyed card to a model the new key can use", async () => {
    const codex = buildRelayProvider("codex", "sk-old"); // gpt-6.2-sol
    const gemini = buildRelayProvider("gemini", "sk-old"); // gemini-3.8-flash
    providersApi.getAll.mockImplementation(async (app: string) =>
      app === "codex" ? { [codex.id]: codex } : { [gemini.id]: gemini },
    );
    providersApi.getCurrent.mockResolvedValue("");

    await applyRelayKey({
      apiKey: "sk-new",
      apps: ["codex", "gemini"],
      activate: false,
      models: { codex: "gpt-6.2-astra", gemini: "gemini-4-argon" },
      catalog: { codex: ["gpt-6.2-astra"], gemini: ["gemini-4-argon"] },
    });

    const updatedCodex = providersApi.update.mock.calls[0][0] as Provider;
    expect(currentRelayModel("codex", updatedCodex.settingsConfig)).toBe(
      "gpt-6.2-astra",
    );
    // gpt-6.2-sol 专属的上下文窗口跟着去掉
    expect(updatedCodex.settingsConfig.config).not.toContain(
      "model_context_window",
    );
    const updatedGemini = providersApi.update.mock.calls[1][0] as Provider;
    expect(updatedGemini.settingsConfig.env.GEMINI_MODEL).toBe(
      "gemini-4-argon",
    );
  });

  it("keeps the card's model when the new key still offers it, or nothing was detected", async () => {
    const codex = buildRelayProvider("codex", "sk-old"); // gpt-6.2-sol
    providersApi.getAll.mockResolvedValue({ [codex.id]: codex });
    providersApi.getCurrent.mockResolvedValue("");

    await applyRelayKey({
      apiKey: "sk-new",
      apps: ["codex"],
      activate: false,
      models: { codex: "gpt-6.2-astra" },
      catalog: { codex: ["gpt-6.2-sol", "gpt-6.2-astra"], gemini: [] },
    });
    await applyRelayKey({ apiKey: "sk-new", apps: ["codex"], activate: false });

    for (const call of providersApi.update.mock.calls) {
      const updated = call[0] as Provider;
      expect(currentRelayModel("codex", updated.settingsConfig)).toBe(
        "gpt-6.2-sol",
      );
      expect(updated.settingsConfig.config).toContain(
        "model_context_window = 272000",
      );
    }
  });

  it("leaves a tool alone when it is already on another relay card", async () => {
    const relay = buildRelayProvider("claude", "sk-old");
    const mine: Provider = {
      ...buildRelayProvider("claude", "sk-mine"),
      id: "my-own-relay-card",
    };
    providersApi.getAll.mockResolvedValue({
      [claudeOfficial.id]: claudeOfficial,
      [relay.id]: relay,
      [mine.id]: mine,
    });
    providersApi.getCurrent.mockResolvedValue(mine.id);

    await expect(switchRelayMode("claude", "relay")).resolves.toEqual({
      appId: "claude",
      ok: true,
      unchanged: true,
    });
    expect(providersApi.switch).not.toHaveBeenCalled();
  });

  it("leaves a tool alone when it is already on another official account", async () => {
    const secondAccount: Provider = {
      id: "codex-work-account",
      name: "Work",
      category: "official",
      settingsConfig: { auth: {}, config: "" },
    };
    providersApi.getAll.mockResolvedValue({
      [codexOfficial.id]: codexOfficial,
      [secondAccount.id]: secondAccount,
    });
    providersApi.getCurrent.mockResolvedValue(secondAccount.id);

    await expect(switchRelayMode("codex", "official")).resolves.toEqual({
      appId: "codex",
      ok: true,
      unchanged: true,
    });
    expect(providersApi.switch).not.toHaveBeenCalled();
  });

  it("syncs the Claude plugin after switching when the integration is on", async () => {
    const relay = buildRelayProvider("claude", "sk-a");
    providersApi.getAll.mockResolvedValue({
      [claudeOfficial.id]: claudeOfficial,
      [relay.id]: relay,
    });
    providersApi.getCurrent.mockResolvedValue(relay.id);
    settingsApi.get.mockResolvedValue({ enableClaudePluginIntegration: true });

    await switchRelayMode("claude", "official");

    expect(settingsApi.applyClaudePluginConfig).toHaveBeenCalledWith({
      official: true,
    });
  });

  it("does not touch the Claude plugin when the integration is off", async () => {
    const relay = buildRelayProvider("claude", "sk-a");
    providersApi.getAll.mockResolvedValue({
      [claudeOfficial.id]: claudeOfficial,
      [relay.id]: relay,
    });
    providersApi.getCurrent.mockResolvedValue(claudeOfficial.id);
    settingsApi.get.mockResolvedValue({ enableClaudePluginIntegration: false });

    await switchRelayMode("claude", "relay");

    expect(providersApi.switch).toHaveBeenCalledWith(relay.id, "claude");
    expect(settingsApi.applyClaudePluginConfig).not.toHaveBeenCalled();
  });

  it("does not count a one-click card pointed at an unreadable address as the relay", () => {
    const broken: Provider = {
      ...buildRelayProvider("claude", "sk-a"),
      settingsConfig: { env: { ANTHROPIC_BASE_URL: "api.example.com" } },
    };
    expect(isRelayProvider("claude", broken)).toBe(false);
    expect(findRelayProvider("claude", { [broken.id]: broken })).toBe(
      undefined,
    );
    // 只有空白：等于没写地址
    expect(
      isRelayProvider("claude", {
        id: "luchikey-claude",
        settingsConfig: { env: { ANTHROPIC_BASE_URL: "  " } },
      }),
    ).toBe(true);
  });
});

describe("relay base URL for Antigravity keys", () => {
  const antigravity = `${EDITION.relayBaseUrl}/antigravity`;

  it("sets the given base URL for Claude Code and Gemini CLI", () => {
    const claude = withRelayKey(
      "claude",
      { env: { ANTHROPIC_BASE_URL: EDITION.relayBaseUrl } },
      "sk-new",
      { baseUrl: antigravity },
    );
    expect(claude.env.ANTHROPIC_BASE_URL).toBe(antigravity);

    const back = withRelayKey(
      "gemini",
      { env: { GOOGLE_GEMINI_BASE_URL: antigravity } },
      "sk-x",
      {
        baseUrl: EDITION.relayBaseUrl,
      },
    );
    expect(back.env.GOOGLE_GEMINI_BASE_URL).toBe(EDITION.relayBaseUrl);
  });

  it("keeps the card's own relay URL when no base URL is given", () => {
    const kept = withRelayKey(
      "claude",
      { env: { ANTHROPIC_BASE_URL: antigravity } },
      "sk-new",
    );
    expect(kept.env.ANTHROPIC_BASE_URL).toBe(antigravity);
  });

  it("builds new cards with the base URL", () => {
    const provider = buildRelayProvider("gemini", "sk-g", {}, 0, antigravity);
    expect(provider.settingsConfig.env.GOOGLE_GEMINI_BASE_URL).toBe(
      antigravity,
    );
  });
});

describe("applyRelayKey and switchRelayMode fixed-ID collision & live sync", () => {
  it("allocates a non-colliding ID when luchikey-claude is occupied by another provider", async () => {
    const occupied: Provider = {
      id: "luchikey-claude",
      name: "Other Provider",
      settingsConfig: {
        env: { ANTHROPIC_BASE_URL: "https://other.example.com" },
      },
    };
    providersApi.getAll.mockResolvedValue({ [occupied.id]: occupied });
    providersApi.getCurrent.mockResolvedValue(occupied.id);

    const results = await applyRelayKey({
      apiKey: "sk-new-relay",
      apps: ["claude"],
      activate: false,
    });

    expect(results).toMatchObject([{ appId: "claude", ok: true }]);
    expect(providersApi.add).toHaveBeenCalledTimes(1);
    const created = providersApi.add.mock.calls[0][0] as Provider;
    expect(results[0].providerId).toBe(created.id);
    expect(created.name).toBe("LuchiKey");
    expect(created.id).not.toBe("luchikey-claude");
    expect(created.id.startsWith("luchikey-claude-")).toBe(true);
    expect(providersApi.update).not.toHaveBeenCalled();
  });

  it("allocates a non-colliding ID for switchRelayMode official when codex-official ID is taken by a non-official card", async () => {
    const hijack: Provider = {
      id: "codex-official",
      name: "Custom Codex",
      category: "third_party",
      settingsConfig: {
        auth: { OPENAI_API_KEY: "sk-other" },
        config: 'model_provider = "other"',
      },
    };
    providersApi.getAll.mockResolvedValue({ [hijack.id]: hijack });
    providersApi.getCurrent.mockResolvedValue(hijack.id);

    const result = await switchRelayMode("codex", "official");
    expect(result.ok).toBe(true);
    expect(providersApi.add).toHaveBeenCalledTimes(1);
    const created = providersApi.add.mock.calls[0][0] as Provider;
    expect(created.id).not.toBe("codex-official");
    expect(created.id.startsWith("codex-official-")).toBe(true);
    expect(providersApi.switch).toHaveBeenCalledWith(created.id, "codex");
  });

  it("updates an active relay card in place via providersApi.update without redundant switch", async () => {
    const existing = buildRelayProvider("claude", "sk-old");
    providersApi.getAll.mockResolvedValue({ [existing.id]: existing });
    providersApi.getCurrent.mockResolvedValue(existing.id);

    const results = await applyRelayKey({
      apiKey: "sk-rotated",
      apps: ["claude"],
      activate: true,
    });

    expect(results[0]?.ok).toBe(true);
    expect(providersApi.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: existing.id,
        settingsConfig: expect.objectContaining({
          env: expect.objectContaining({ ANTHROPIC_AUTH_TOKEN: "sk-rotated" }),
        }),
      }),
      "claude",
    );
    expect(providersApi.switch).not.toHaveBeenCalled();
  });

  it("toggles Codex image-extension marker on key switch and direct toggle", async () => {
    const imgCard = buildRelayProvider("codex", "sk-img");
    expect(isCodexRelayImageEnabled(imgCard)).toBe(true);

    // 换到纯文本分组 Key 时移除标记
    const downgraded = withRelayKey(
      "codex",
      imgCard.settingsConfig,
      "sk-text",
      {
        codexAllowImageGeneration: false,
      },
    );
    expect(downgraded.config).not.toContain("x-openai-actor-authorization");

    // 换回生图分组 Key 时恢复标记，undefined 保留原状态
    const keptText = withRelayKey("codex", downgraded, "sk-text2", {});
    expect(keptText.config).not.toContain("x-openai-actor-authorization");
    const upgraded = withRelayKey("codex", downgraded, "sk-img2", {
      codexAllowImageGeneration: true,
    });
    expect(upgraded.config).toContain("x-openai-actor-authorization");

    // setCodexRelayImageEnabled: 未配置
    providersApi.getAll.mockResolvedValue({});
    providersApi.getCurrent.mockResolvedValue("");
    expect(await setCodexRelayImageEnabled(true)).toEqual({
      appId: "codex",
      ok: false,
      error: "relay_not_configured",
    });

    // 已在用中转站卡：关闭 -> unchanged -> 开启
    providersApi.getAll.mockResolvedValue({ [imgCard.id]: imgCard });
    providersApi.getCurrent.mockResolvedValue(imgCard.id);
    const unchanged = await setCodexRelayImageEnabled(true);
    expect(unchanged).toMatchObject({
      appId: "codex",
      ok: true,
      unchanged: true,
    });

    const disabled = await setCodexRelayImageEnabled(false);
    expect(disabled).toMatchObject({ appId: "codex", ok: true });
    expect(disabled.unchanged).toBeUndefined();
    const updatedCfg = (providersApi.update.mock.calls[0]?.[0] as Provider)
      .settingsConfig?.config as string;
    expect(updatedCfg).not.toContain("local-image-extension");
  });

  it("resolveEffectiveRelayBaseUrl maps .com paths to fallback .cn origin and handles missing baseUrl", () => {
    expect(resolveEffectiveRelayBaseUrl(undefined, undefined)).toBeUndefined();
    expect(
      resolveEffectiveRelayBaseUrl(
        "https://sub2api.luchikey.com/antigravity",
        undefined,
      ),
    ).toBe("https://sub2api.luchikey.com/antigravity");
    expect(
      resolveEffectiveRelayBaseUrl(undefined, "https://sub2api.luchikey.cn"),
    ).toBe("https://sub2api.luchikey.cn");
    expect(
      resolveEffectiveRelayBaseUrl(
        "https://sub2api.luchikey.com/antigravity",
        "https://sub2api.luchikey.cn",
      ),
    ).toBe("https://sub2api.luchikey.cn/antigravity");
  });

  it("writes .cn baseUrl for claude, codex, and gemini when fallback origin is provided and preserves .cn on later updates", async () => {
    providersApi.getAll.mockResolvedValue({});
    providersApi.getCurrent.mockResolvedValue("");

    await applyRelayKey({
      apiKey: "sk-cn-1",
      apps: ["claude", "codex", "gemini"],
      activate: false,
      baseUrl: "https://sub2api.luchikey.cn/antigravity",
    });

    const addedByApp = Object.fromEntries(
      providersApi.add.mock.calls.map(([provider, appId]) => [
        appId,
        provider as Provider,
      ]),
    );
    expect(addedByApp.claude.settingsConfig.env.ANTHROPIC_BASE_URL).toBe(
      "https://sub2api.luchikey.cn/antigravity",
    );
    expect(addedByApp.gemini.settingsConfig.env.GOOGLE_GEMINI_BASE_URL).toBe(
      "https://sub2api.luchikey.cn/antigravity",
    );
    // Codex 永远用 origin + /v1，不带 /antigravity
    expect(addedByApp.codex.settingsConfig.config).toContain(
      'base_url = "https://sub2api.luchikey.cn/v1"',
    );
    expect(isRelayProvider("claude", addedByApp.claude)).toBe(true);
    expect(isRelayProvider("codex", addedByApp.codex)).toBe(true);
    expect(isRelayProvider("gemini", addedByApp.gemini)).toBe(true);
    expect(
      relayModeOf(
        "codex",
        { [addedByApp.codex.id]: addedByApp.codex },
        addedByApp.codex.id,
      ),
    ).toBe("relay");

    // 后续不传 baseUrl 轮换 Key 时，保留已有 .cn 地址
    const updatedCodex = withRelayKey(
      "codex",
      addedByApp.codex.settingsConfig,
      "sk-cn-2",
    );
    expect(updatedCodex.config).toContain(
      'base_url = "https://sub2api.luchikey.cn/v1"',
    );

    // 显式传入 .cn 时也能把旧 .com Codex 卡切到 .cn
    const existingComCodex = buildRelayProvider("codex", "sk-com-1");
    const migratedCodex = withRelayKey(
      "codex",
      existingComCodex.settingsConfig,
      "sk-cn-3",
      {
        baseUrl: "https://sub2api.luchikey.cn",
      },
    );
    expect(migratedCodex.config).toContain(
      'base_url = "https://sub2api.luchikey.cn/v1"',
    );
  });

  it("clears stale review_model and ?model= query on model switch and restricted key swap (M1-03)", () => {
    const legacyToml = [
      'model_provider = "custom"',
      'model = "gpt-6.2-sol"',
      'review_model = "gpt-6.2-sol"',
      "model_context_window = 272000",
      "",
      "[model_providers.custom]",
      'name = "LuchiKey"',
      'base_url = "https://sub2api.luchi.cc/v1"',
      'model_catalog_url = "https://sub2api.luchi.cc/v1/models?format=codex&model=gpt-6.2-sol"',
      'wire_api = "responses"',
    ].join("\n");

    const toAstra = withCodexModel(legacyToml, "gpt-6.3-astra");
    expect(toAstra).toContain('model = "gpt-6.3-astra"');
    expect(toAstra).toContain('review_model = "gpt-6.3-astra"');
    expect(toAstra).not.toContain("model_context_window");
    expect(toAstra).toContain(
      'model_catalog_url = "https://sub2api.luchi.cc/v1/models?format=codex&model=gpt-6.3-astra"',
    );

    const backToSol = withCodexModel(toAstra, "gpt-6.2-sol");
    expect(backToSol).toContain('model = "gpt-6.2-sol"');
    expect(backToSol).toContain('review_model = "gpt-6.2-sol"');
    expect(backToSol).toContain("model_context_window = 272000");
    expect(backToSol).toContain(
      'model_catalog_url = "https://sub2api.luchi.cc/v1/models?format=codex"',
    );
    expect(backToSol).not.toContain("&model=");

    // Swapping to a restricted key whose catalog excludes custom review_model updates it safely
    const customReviewToml = legacyToml.replace(
      'review_model = "gpt-6.2-sol"',
      'review_model = "gpt-5.6-sol"',
    );
    const swapped = withRelayKey(
      "codex",
      { auth: { OPENAI_API_KEY: "sk-old" }, config: customReviewToml },
      "sk-new",
      {
        model: "gpt-6.3-astra",
        allowedCodexModels: ["gpt-6.3-astra"],
      },
    );
    expect(swapped.config).toContain('review_model = "gpt-6.3-astra"');
    expect(swapped.config).toContain(
      'model_catalog_url = "https://sub2api.luchi.cc/v1/models?format=codex&model=gpt-6.3-astra"',
    );
  });

  it("returns rejected httpStatus 402 immediately without rotating across all 5 mirrors (M1-07)", async () => {
    resetPreferredRelayOriginForTests();
    fetchModelsForConfig.mockRejectedValue(
      new Error("HTTP 402 Payment Required: insufficient_balance"),
    );

    const result = await checkRelayKey("sk-zero-balance-12345");
    expect(result).toEqual({
      status: "rejected",
      httpStatus: 402,
      message: "HTTP 402 Payment Required: insufficient_balance",
    });
    expect(fetchModelsForConfig).toHaveBeenCalledTimes(1);
  });
});

describe("claude-desktop relay support", () => {
  it("builds a direct Claude Desktop relay provider with canonical id and ANTHROPIC_AUTH_TOKEN", () => {
    const provider = buildRelayProvider("claude-desktop", "sk-cd");
    expect(provider.id).toBe("luchikey-claude-desktop");
    expect(provider.settingsConfig).toEqual({
      env: {
        ANTHROPIC_BASE_URL: EDITION.relayBaseUrl,
        ANTHROPIC_AUTH_TOKEN: "sk-cd",
      },
    });
    expect(provider.meta?.claudeDesktopMode).toBe("direct");
    expect(provider.meta?.apiFormat).toBe("anthropic");
    expect(providerBaseUrl("claude-desktop", provider)).toBe(
      EDITION.relayBaseUrl,
    );
  });

  it("forces ANTHROPIC_AUTH_TOKEN and removes stale ANTHROPIC_API_KEY in withRelayKey", () => {
    const updated = withRelayKey(
      "claude-desktop",
      {
        env: {
          ANTHROPIC_API_KEY: "sk-old",
          ANTHROPIC_BASE_URL: "https://luchikeyai.com",
        },
      },
      "sk-new",
    );
    expect(updated.env).toEqual({
      ANTHROPIC_BASE_URL: "https://luchikeyai.com",
      ANTHROPIC_AUTH_TOKEN: "sk-new",
    });
    expect(updated.env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("builds the official Claude Desktop card with its seeded id", () => {
    const card = buildOfficialProvider("claude-desktop");
    expect(card.id).toBe("claude-desktop-official");
    expect(card.name).toBe("Claude Desktop Official");
    expect(card.category).toBe("official");
  });

  it("defaults auto-selection to claude-desktop unless claude is explicitly preferred", () => {
    expect(
      defaultClaudeRelaySelection(["claude-desktop", "claude", "codex"]),
    ).toEqual(["claude-desktop", "codex"]);
    expect(
      defaultClaudeRelaySelection(["claude-desktop", "claude"], "claude"),
    ).toEqual(["claude"]);
    expect(defaultClaudeRelaySelection(["claude", "codex"])).toEqual([
      "claude",
      "codex",
    ]);
  });

  it("resets claude-desktop proxy meta to direct in Direct mode when routes are empty or Claude-safe", async () => {
    const baseCard: Provider = {
      ...buildRelayProvider("claude-desktop", "sk-old"),
      meta: {
        claudeDesktopMode: "proxy",
        apiFormat: "anthropic",
        claudeDesktopModelRoutes: {
          "claude-sonnet-4-6": { model: "claude-sonnet-4-6" },
        },
      },
    };
    providersApi.getAll.mockResolvedValue({ [baseCard.id]: baseCard });
    providersApi.getCurrent.mockResolvedValue(baseCard.id);
    proxyApi.getAppMode.mockResolvedValue({
      mode: "direct",
      attached: false,
      routeProviderId: null,
      directProviderId: baseCard.id,
    });

    const results = await applyRelayKey({
      apiKey: "sk-new",
      apps: ["claude-desktop"],
      activate: true,
    });
    expect(results).toEqual([
      { appId: "claude-desktop", ok: true, providerId: baseCard.id },
    ]);
    const updated = providersApi.update.mock.calls[0][0] as Provider;
    expect(updated.meta?.claudeDesktopMode).toBe("direct");
    expect(updated.meta?.claudeDesktopModelRoutes).toBeUndefined();
  });

  it("returns structured needsRouting error instead of failing raw when non-Claude proxy routes exist in Direct mode", async () => {
    const proxyCard: Provider = {
      ...buildRelayProvider("claude-desktop", "sk-old"),
      meta: {
        claudeDesktopMode: "proxy",
        apiFormat: "anthropic",
        claudeDesktopModelRoutes: {
          "claude-sonnet-4-6": { model: "deepseek-chat" },
        },
      },
    };
    providersApi.getAll.mockResolvedValue({ [proxyCard.id]: proxyCard });
    providersApi.getCurrent.mockResolvedValue(proxyCard.id);
    proxyApi.getAppMode.mockResolvedValue({
      mode: "direct",
      attached: false,
      routeProviderId: null,
      directProviderId: proxyCard.id,
    });

    const results = await applyRelayKey({
      apiKey: "sk-new",
      apps: ["claude-desktop"],
      activate: true,
    });
    expect(results).toEqual([
      {
        appId: "claude-desktop",
        ok: false,
        needsRouting: true,
        error: "switch.desktop_needs_routing",
      },
    ]);
    expect(providersApi.update).not.toHaveBeenCalled();
    expect(providersApi.switch).not.toHaveBeenCalled();
  });

  it("preserves claude-desktop proxy meta when Claude Desktop is already in route mode", async () => {
    const proxyCard: Provider = {
      ...buildRelayProvider("claude-desktop", "sk-old"),
      meta: {
        claudeDesktopMode: "proxy",
        apiFormat: "anthropic",
        claudeDesktopModelRoutes: {
          "claude-sonnet-4-6": { model: "deepseek-chat" },
        },
      },
    };
    providersApi.getAll.mockResolvedValue({ [proxyCard.id]: proxyCard });
    providersApi.getCurrent.mockResolvedValue(proxyCard.id);
    proxyApi.getAppMode.mockResolvedValue({
      mode: "route",
      attached: true,
      routeProviderId: proxyCard.id,
      directProviderId: null,
    });

    const results = await applyRelayKey({
      apiKey: "sk-new",
      apps: ["claude-desktop"],
      activate: true,
    });
    expect(results).toEqual([
      { appId: "claude-desktop", ok: true, providerId: proxyCard.id },
    ]);
    const updated = providersApi.update.mock.calls[0][0] as Provider;
    expect(updated.meta?.claudeDesktopMode).toBe("proxy");
    expect(updated.meta?.claudeDesktopModelRoutes).toEqual({
      "claude-sonnet-4-6": { model: "deepseek-chat" },
    });
  });

  it("seeds meta.stackModels on applyRelayKey for claude without polluting env vars or overwriting user list", async () => {
    // New card
    providersApi.getAll.mockResolvedValue({});
    providersApi.getCurrent.mockResolvedValue("");
    await applyRelayKey({
      apiKey: "sk-claude",
      apps: ["claude"],
      activate: false,
      catalog: {
        codex: [],
        gemini: [],
        claude: [
          "claude-sonnet-4-6",
          "claude-opus-4-6[1M]",
          "claude-sonnet-4-6",
        ],
      },
    });
    const added = providersApi.add.mock.calls[0][0] as Provider;
    expect(added.meta?.stackModels).toEqual([
      { model: "claude-sonnet-4-6" },
      { model: "claude-opus-4-6", oneM: true },
    ]);
    expect(added.settingsConfig.env.ANTHROPIC_MODEL).toBeUndefined();
    expect(
      added.settingsConfig.env.ANTHROPIC_DEFAULT_SONNET_MODEL,
    ).toBeUndefined();

    // Existing card with custom stackModels is preserved
    providersApi.update.mockClear();
    const customCard: Provider = {
      ...buildRelayProvider("claude", "sk-old"),
      meta: { stackModels: [{ model: "claude-haiku-4-5" }] },
    };
    providersApi.getAll.mockResolvedValue({ [customCard.id]: customCard });
    providersApi.getCurrent.mockResolvedValue(customCard.id);
    await applyRelayKey({
      apiKey: "sk-new",
      apps: ["claude"],
      activate: false,
      catalog: { codex: [], gemini: [], claude: ["claude-sonnet-4-6"] },
    });
    const updated = providersApi.update.mock.calls[0][0] as Provider;
    expect(updated.meta?.stackModels).toEqual([{ model: "claude-haiku-4-5" }]);
  });
});
