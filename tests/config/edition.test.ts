import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse as parseToml } from "smol-toml";
import { setCodexBaseUrl } from "@/utils/codexConfigUtils";
import {
  EDITION,
  OFFICIAL_PROVIDER_IDS,
  RELAY_APPS,
  RELAY_DEFAULT_MODELS,
  RELAY_ORIGINS,
  RELAY_PROVIDER_IDS,
  RELAY_USAGE_SCRIPT,
  buildRelayCodexConfig,
  buildRelayProvider,
  buildRelaySettingsConfig,
  codexRelayBaseUrl,
  filterEditionPresetEntries,
  filterEditionUniversalPresets,
  isIconVisibleInEdition,
  isPresetVisibleInEdition,
  isRelayApp,
  isRelayPreset,
  mapEditionUrlForHost,
} from "@/config/edition";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { providerPresets } from "@/config/claudeProviderPresets";
import { codexProviderPresets } from "@/config/codexProviderPresets";
import { geminiProviderPresets } from "@/config/geminiProviderPresets";
import { universalProviderPresets } from "@/config/universalProviderPresets";
import { opencodeProviderPresets } from "@/config/opencodeProviderPresets";
import { openclawProviderPresets } from "@/config/openclawProviderPresets";
import { claudeDesktopProviderPresets } from "@/config/claudeDesktopProviderPresets";
import { grokBuildProviderPresets } from "@/config/grokBuildProviderPresets";
import { qoderProviderPresets } from "@/config/qoderProviderPresets";

const entriesOf = <T>(prefix: string, presets: T[]) =>
  presets.map((preset, index) => ({ id: `${prefix}-${index}`, preset }));

describe("edition constants", () => {
  it("serves the relay over HTTPS from one origin", () => {
    const origin = new URL(EDITION.relayBaseUrl).origin;
    expect(new URL(EDITION.relayBaseUrl).protocol).toBe("https:");
    expect(EDITION.relayCodexBaseUrl).toBe(`${origin}/v1`);
    for (const url of [
      EDITION.consoleUrl,
      EDITION.apiKeysUrl,
      EDITION.purchaseUrl,
      EDITION.docsUrl,
    ]) {
      expect(new URL(url).origin).toBe(origin);
    }
  });

  it("uses its own data directory and link scheme, not upstream's", () => {
    expect(EDITION.dataDir).toBe("~/.luchikey-switch");
    expect(EDITION.deepLinkScheme).toBe("luchikey");
    expect(EDITION.selfUpdateEnabled).toBe(true);
    expect(EDITION.downloadUrl).toBe(
      "https://static.luchikey.com/luchikey-switch/",
    );
  });

  it("knows the four relay tools and their fixed card ids", () => {
    expect([...RELAY_APPS]).toEqual([
      "claude-desktop",
      "claude",
      "codex",
      "gemini",
    ]);
    expect(isRelayApp("claude-desktop")).toBe(true);
    expect(isRelayApp("codex")).toBe(true);
    expect(isRelayApp("opencode")).toBe(false);
    for (const app of RELAY_APPS) {
      expect(RELAY_PROVIDER_IDS[app]).toBe(`luchikey-${app}`);
      expect(OFFICIAL_PROVIDER_IDS[app]).toBe(`${app}-official`);
    }
  });
});

describe("relay presets", () => {
  it.each([
    ["claude", providerPresets],
    ["codex", codexProviderPresets],
    ["gemini", geminiProviderPresets],
  ] as const)(
    "%s has exactly one relay preset, appended last so earlier preset ids keep their index",
    (_app, presets) => {
      const relayIndexes = presets
        .map((preset, index) => (isRelayPreset(preset) ? index : -1))
        .filter((index) => index >= 0);
      expect(relayIndexes).toEqual([presets.length - 1]);
      const preset = presets[presets.length - 1];
      expect(preset.name).toBe(EDITION.relayName);
      expect(preset.apiKeyUrl).toBe(EDITION.apiKeysUrl);
      expect(preset.icon).toBe("luchikey");
    },
  );

  it("points each tool at the relay with an empty key to fill in", () => {
    const claude = providerPresets[providerPresets.length - 1];
    expect(claude.settingsConfig).toEqual({
      env: {
        ANTHROPIC_BASE_URL: "https://luchikeyai.com",
        ANTHROPIC_AUTH_TOKEN: "",
      },
    });

    const codex = codexProviderPresets[codexProviderPresets.length - 1];
    expect(codex.auth).toEqual({ OPENAI_API_KEY: "" });
    expect(codex.config).toBe(buildRelayCodexConfig());

    const gemini = geminiProviderPresets[geminiProviderPresets.length - 1];
    expect(gemini.settingsConfig).toEqual({
      env: {
        GOOGLE_GEMINI_BASE_URL: "https://luchikeyai.com",
        GEMINI_MODEL: RELAY_DEFAULT_MODELS.gemini,
      },
    });

    expect(claude.endpointCandidates).toEqual([...RELAY_ORIGINS]);
    expect(codex.endpointCandidates).toEqual(
      RELAY_ORIGINS.map((origin) => `${origin}/v1`),
    );
    expect(gemini.endpointCandidates).toEqual([...RELAY_ORIGINS]);
  });
});

describe("preset filter", () => {
  it("keeps official logins, the relay and custom templates", () => {
    expect(
      isPresetVisibleInEdition({
        name: "Claude Official",
        isOfficial: true,
        category: "official",
      }),
    ).toBe(true);
    expect(
      isPresetVisibleInEdition({ name: "Google", category: "official" }),
    ).toBe(true);
    expect(
      isPresetVisibleInEdition({
        name: "LuchiKey",
        websiteUrl: "https://luchikeyai.com",
        category: "third_party",
      }),
    ).toBe(true);
    expect(
      isPresetVisibleInEdition({ name: "Custom", isCustomTemplate: true }),
    ).toBe(true);
  });

  it("hides other third parties and managed-account presets", () => {
    expect(
      isPresetVisibleInEdition({
        name: "Some Relay",
        websiteUrl: "https://relay.example.com",
        category: "third_party",
      }),
    ).toBe(false);
    expect(
      isPresetVisibleInEdition({
        name: "Vendor",
        websiteUrl: "https://vendor.example.com",
        category: "cn_official",
      }),
    ).toBe(false);
    // 借别家账号登录（要本地路由）的预设归在第三方
    expect(
      isPresetVisibleInEdition({
        name: "Codex OAuth for Claude Code",
        category: "third_party",
        requiresOAuth: true,
        providerType: "codex_oauth",
      }),
    ).toBe(false);
    // 带 isOfficial 却是第三方服务
    expect(
      isPresetVisibleInEdition({
        name: "Azure OpenAI",
        category: "third_party",
        isOfficial: true,
      }),
    ).toBe(false);
    // 域名相似不等于同源
    expect(
      isPresetVisibleInEdition({
        name: "Lookalike",
        websiteUrl: "https://sub2api.luchikey.com.evil.example",
      }),
    ).toBe(false);
    expect(isPresetVisibleInEdition({ name: "No URL" })).toBe(false);
  });

  it.each([
    ["claude", providerPresets],
    ["codex", codexProviderPresets],
    ["gemini", geminiProviderPresets],
  ] as const)(
    "%s picker lists only official logins and the relay, with ids unchanged",
    (app, presets) => {
      const all = entriesOf(app, presets as unknown[]);
      const visible = filterEditionPresetEntries(all, true);

      expect(visible.length).toBeGreaterThanOrEqual(2);
      expect(visible.length).toBeLessThan(all.length);
      for (const entry of visible) {
        const preset = entry.preset as {
          name: string;
          category?: string;
          isOfficial?: boolean;
        };
        expect(
          isRelayPreset(preset) || preset.category === "official",
          `${preset.name} should not be listed`,
        ).toBe(true);
        // 过滤不重新编号：id 仍是原数组下标
        expect(all[Number(entry.id.split("-")[1])]).toBe(entry);
      }
      expect(
        visible.some((entry) => isRelayPreset(entry.preset as never)),
      ).toBe(true);
    },
  );

  it("lists Codex's own official login and hides Azure in the Codex picker", () => {
    const names = filterEditionPresetEntries(
      entriesOf("codex", codexProviderPresets as unknown[]),
      true,
    ).map((entry) => (entry.preset as { name: string }).name);
    expect(names).toContain("OpenAI Official");
    expect(names).toContain("LuchiKey");
    expect(names).not.toContain("Azure OpenAI");
  });

  it("hides presets that borrow another tool's login in the Claude Code picker", () => {
    const visible = filterEditionPresetEntries(
      entriesOf("claude", providerPresets as unknown[]),
      true,
    ).map((entry) => entry.preset as { name: string; providerType?: string });
    expect(visible.some((preset) => preset.providerType)).toBe(false);
    expect(visible.map((preset) => preset.name)).toContain("Claude Official");
  });

  it("can be switched off, which the upstream form tests rely on", () => {
    const all = entriesOf("claude", providerPresets as unknown[]);
    expect(filterEditionPresetEntries(all, false)).toBe(all);
    // vitest 下默认不过滤
    expect(filterEditionPresetEntries(all)).toBe(all);
  });

  it("keeps LuchiKey universal preset while hiding third-party universal presets and competitor relay icons", () => {
    const visibleUniversal = filterEditionUniversalPresets(
      universalProviderPresets,
      true,
    );
    expect(visibleUniversal.map((preset) => preset.name)).toEqual([
      EDITION.relayName,
    ]);
    expect(visibleUniversal[0]?.providerType).toBe("luchikey");
    expect(
      filterEditionUniversalPresets(universalProviderPresets, false).length,
    ).toBeGreaterThan(visibleUniversal.length);

    // Additional tools also expose LuchiKey official presets in LuchiKey edition
    for (const presets of [
      opencodeProviderPresets,
      openclawProviderPresets,
      claudeDesktopProviderPresets,
      grokBuildProviderPresets,
      qoderProviderPresets,
    ]) {
      const visible = filterEditionPresetEntries(
        entriesOf("tool", presets as unknown[]),
        true,
      );
      expect(
        visible.some((entry) => isRelayPreset(entry.preset as never)),
      ).toBe(true);
    }

    // Gemini LuchiKey preset provides agyModels for AGY effort variants
    const geminiRelay = geminiProviderPresets[geminiProviderPresets.length - 1];
    expect(geminiRelay.agyModels).toEqual([
      "gemini-4-hydrogen",
      "gemini-4-neon",
      "gemini-4-carbon",
    ]);

    for (const hidden of [
      "newapi",
      "packycode",
      "88api",
      "openrouter",
      "aihubmix",
      "sub2api",
      "fenno",
      "pateway",
      "sudocode-us",
      "alltokens-si",
      "a6api",
      "ikuncode",
      "cherryin",
      "therouter",
    ]) {
      expect(isIconVisibleInEdition(hidden, true)).toBe(false);
    }
    for (const allowed of [
      "luchikey",
      "openai",
      "anthropic",
      "claude",
      "gemini",
      "deepseek",
      "kimi",
      "minimax",
      "zhipu",
    ]) {
      expect(isIconVisibleInEdition(allowed, true)).toBe(true);
    }
  });
});

describe("relay Codex config", () => {
  it("is valid TOML routing through the shared custom table", () => {
    const config = parseToml(buildRelayCodexConfig()) as Record<string, any>;
    expect(config.model_provider).toBe("custom");
    expect(config.model).toBe(RELAY_DEFAULT_MODELS.codex);
    expect(RELAY_DEFAULT_MODELS.codex).toBe("gpt-6.2-sol");
    expect(config.model_reasoning_effort).toBe("high");
    expect(config.model_context_window).toBe(272000);
    expect(config.model_providers.custom).toEqual({
      name: "LuchiKey",
      base_url: "https://luchikeyai.com/v1",
      model_catalog_url: "https://luchikeyai.com/v1/models?format=codex",
      wire_api: "responses",
      supports_websockets: true,
      requires_openai_auth: true,
      http_headers: {
        "x-openai-actor-authorization": "local-image-extension",
      },
    });
  });

  it.each(RELAY_ORIGINS)("uses the Codex catalog for Astra on %s", (origin) => {
    const config = parseToml(
      buildRelayCodexConfig("gpt-6.3-astra", origin),
    ) as Record<string, any>;
    const provider = config.model_providers.custom;
    expect(provider.model_catalog_url).toBe(
      `${origin}/v1/models?format=codex&model=gpt-6.3-astra`,
    );
    expect(config.model_catalog_json).toBeUndefined();
    expect(config.model_reasoning_effort).toBe("high");
  });

  it("normalizes trailing slashes and /v1 and URL-encodes pinned model names in model_catalog_url", () => {
    const model = "vendor/gpt-6.3+astra&tier=pro#fast v2";
    const encoded = encodeURIComponent(model);
    for (const baseUrl of [
      "https://sub2api.luchi.cc",
      "https://sub2api.luchi.cc/",
      "https://sub2api.luchi.cc///",
      "https://sub2api.luchi.cc/v1",
      "https://sub2api.luchi.cc/v1/",
      "https://sub2api.luchi.cc/antigravity/",
    ]) {
      // Unpinned non-Astra models stay on bare ?format=codex so multi-group aggregation works
      const unpinned = parseToml(
        buildRelayCodexConfig(model, baseUrl),
      ) as Record<string, any>;
      expect(unpinned.model_providers.custom.model_catalog_url).toBe(
        "https://sub2api.luchi.cc/v1/models?format=codex",
      );

      // Explicitly pinned restricted models encode safely into &model=
      const config = parseToml(
        buildRelayCodexConfig(model, baseUrl, { pinCatalogModel: true }),
      ) as Record<string, any>;
      expect(config.model).toBe(model);
      expect(config.model_providers.custom.base_url).toBe(
        "https://sub2api.luchi.cc/v1",
      );
      expect(config.model_providers.custom.model_catalog_url).toBe(
        `https://sub2api.luchi.cc/v1/models?format=codex&model=${encoded}`,
      );
      const parsedUrl = new URL(
        config.model_providers.custom.model_catalog_url,
      );
      expect(parsedUrl.searchParams.get("format")).toBe("codex");
      expect(parsedUrl.searchParams.get("model")).toBe(model);
    }

    const emptyModel = parseToml(buildRelayCodexConfig("   ")) as Record<
      string,
      any
    >;
    expect(emptyModel.model_providers.custom.model_catalog_url).toBe(
      "https://luchikeyai.com/v1/models?format=codex",
    );
  });

  it("follows the active relay only and detaches its catalog on provider change", () => {
    const other =
      '\n[model_providers.other]\nmodel_catalog_url = "https://sub2api.luchi.cc/v1/models"';
    const original = buildRelayCodexConfig() + other;
    const expectedQuery = "?format=codex";
    for (const url of [
      "",
      "https://example.org/v1",
      ...RELAY_ORIGINS.map((origin) => `${origin}/v1`),
    ]) {
      const { model_providers } = parseToml(
        setCodexBaseUrl(original, url),
      ) as Record<string, any>;
      expect(model_providers.custom.model_catalog_url).toBe(
        url && !url.includes("example.org")
          ? `${url}/models${expectedQuery}`
          : undefined,
      );
      expect(model_providers.other.model_catalog_url).toBe(
        "https://sub2api.luchi.cc/v1/models",
      );
    }
    const manual = original.replace("/v1/models", "/v1/my-catalog");
    expect(setCodexBaseUrl(manual, "")).toContain("/v1/my-catalog");
    let typed = setCodexBaseUrl(original, "");
    const destination = `${RELAY_ORIGINS[1]}/v1`;
    for (let i = 1; i <= destination.length; i++) {
      typed = setCodexBaseUrl(typed, destination.slice(0, i));
    }
    expect(typed).toContain(
      `model_catalog_url = "${destination}/models${expectedQuery}"`,
    );
    expect(setCodexBaseUrl(manual, destination)).toContain("/v1/my-catalog");
    const quoted = setCodexBaseUrl(manual, "").replace(
      "model_catalog_url =",
      '"model_catalog_url" =',
    );
    const edited = parseToml(setCodexBaseUrl(quoted, destination)) as Record<
      string,
      any
    >;
    expect(edited.model_providers.custom.model_catalog_url).toContain(
      "/v1/my-catalog",
    );
  });

  it("never carries the key: the backend writes it into the table on switch", () => {
    const config = buildRelayCodexConfig();
    expect(config).not.toContain("experimental_bearer_token");
    expect(config).not.toContain("sk-");
  });

  it("only sets a context window for the model it is known for", () => {
    const config = parseToml(buildRelayCodexConfig("gpt-9-test")) as Record<
      string,
      unknown
    >;
    expect(config.model).toBe("gpt-9-test");
    expect(config.model_context_window).toBeUndefined();
  });

  it("escapes model names so they cannot break out of the TOML string", () => {
    const hostile = 'x"\nmodel_provider = "openai';
    const config = parseToml(
      buildRelayCodexConfig(hostile, undefined, { pinCatalogModel: true }),
    ) as Record<string, any>;
    expect(config.model).toBe(hostile);
    expect(config.model_provider).toBe("custom");
    const catalogUrl = new URL(config.model_providers.custom.model_catalog_url);
    expect(catalogUrl.searchParams.get("format")).toBe("codex");
    expect(catalogUrl.searchParams.get("model")).toBe(hostile);
  });

  it("omits the image-extension marker only when allowImageGeneration is explicitly false", () => {
    const offConfig = parseToml(
      buildRelayCodexConfig(undefined, undefined, {
        allowImageGeneration: false,
      }),
    ) as Record<string, any>;
    expect(offConfig.model_providers.custom.http_headers).toBeUndefined();
    expect(offConfig.model_providers.custom.model_catalog_url).toBe(
      "https://luchikeyai.com/v1/models?format=codex",
    );

    const offProvider = buildRelayProvider(
      "codex",
      "sk-text",
      {},
      1234,
      undefined,
      {
        codexAllowImageGeneration: false,
      },
    );
    const parsedProviderCfg = parseToml(
      (offProvider.settingsConfig as { config: string }).config,
    ) as Record<string, any>;
    expect(
      parsedProviderCfg.model_providers.custom.http_headers,
    ).toBeUndefined();

    const defaultConfig = parseToml(
      buildRelayCodexConfig(undefined, undefined, {}),
    ) as Record<string, any>;
    expect(defaultConfig.model_providers.custom.supports_websockets).toBe(true);
    expect(defaultConfig.model_providers.custom.http_headers).toEqual({
      "x-openai-actor-authorization": "local-image-extension",
    });
  });
});

describe("relay provider cards", () => {
  it("builds each tool's settings in the shape upstream's importer writes", () => {
    expect(buildRelaySettingsConfig("claude", "sk-a")).toEqual({
      env: {
        ANTHROPIC_BASE_URL: "https://luchikeyai.com",
        ANTHROPIC_AUTH_TOKEN: "sk-a",
      },
    });
    expect(buildRelaySettingsConfig("codex", "sk-b")).toEqual({
      auth: { OPENAI_API_KEY: "sk-b" },
      config: buildRelayCodexConfig(),
    });
    expect(
      buildRelaySettingsConfig("gemini", "sk-c", { gemini: "gemini-4-argon" }),
    ).toEqual({
      env: {
        GOOGLE_GEMINI_BASE_URL: "https://luchikeyai.com",
        GEMINI_API_KEY: "sk-c",
        GEMINI_MODEL: "gemini-4-argon",
      },
    });
  });

  it("uses the fixed id, sorts first and shows the balance", () => {
    const provider = buildRelayProvider("codex", "sk-b", {}, 1234);
    expect(provider).toMatchObject({
      id: "luchikey-codex",
      name: "LuchiKey",
      websiteUrl: "https://luchikeyai.com",
      category: "third_party",
      createdAt: 1234,
      sortIndex: 0,
      icon: "luchikey",
    });
    expect(provider.meta?.usage_script).toMatchObject({
      enabled: true,
      language: "javascript",
      code: RELAY_USAGE_SCRIPT,
    });
  });
});

describe("relay balance script", () => {
  // 后端把 {{baseUrl}}、{{apiKey}} 换成卡片的值再执行；这里照样替换后求值
  const evaluate = (baseUrl: string, apiKey: string) => {
    const source = RELAY_USAGE_SCRIPT.split("{{baseUrl}}")
      .join(baseUrl)
      .split("{{apiKey}}")
      .join(apiKey);
    return new Function(`return ${source};`)() as {
      request: { url: string; method: string; headers: Record<string, string> };
      extractor: (response: unknown) => {
        isValid: boolean;
        remaining: unknown;
        unit: string;
      };
    };
  };

  it.each([
    "https://sub2api.luchi.cc",
    "https://sub2api.luchi.cc/",
    "https://sub2api.luchi.cc/v1",
    "https://sub2api.luchi.cc/v1/",
  ])("queries /v1/usage?balance_only=1 once for base URL %s", (baseUrl) => {
    const script = evaluate(baseUrl, "sk-test");
    expect(script.request).toEqual({
      url: "https://sub2api.luchi.cc/v1/usage?balance_only=1",
      method: "GET",
      headers: { Authorization: "Bearer sk-test" },
    });
  });

  it("reads the wallet balance the relay returns", () => {
    const { extractor } = evaluate("https://sub2api.luchi.cc", "sk-test");
    expect(
      extractor({ isValid: true, remaining: 12.5, unit: "USD", balance: 12.5 }),
    ).toEqual({ isValid: true, remaining: 12.5, unit: "USD" });
    expect(extractor({ balance: 3 })).toEqual({
      isValid: true,
      remaining: 3,
      unit: "USD",
    });
    expect(extractor({ is_active: false, quota: { remaining: 0 } })).toEqual({
      isValid: false,
      remaining: 0,
      unit: "USD",
    });
  });
});

describe("edition branding and surface guards", () => {
  it("hides upstream notices and does not wire AboutSection into SettingsPage", () => {
    expect(EDITION.showUpstreamNotices).toBe(false);
    const repoRoot = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
    );
    const settingsPage = readFileSync(
      resolve(repoRoot, "src/components/settings/SettingsPage.tsx"),
      "utf8",
    );
    expect(settingsPage).toContain(
      'import("@/components/luchikey/EditionAboutSection")',
    );
    expect(settingsPage).toContain("<LazyEditionAboutSection");
    expect(settingsPage).not.toContain("components/settings/AboutSection");
    expect(settingsPage).not.toContain("<AboutSection");
  });

  it("pins modelsDevSyncDisabled navigation hint to LuchiKey location", () => {
    expect(
      (EDITION_MESSAGES.zh.backgroundTask as { modelsDevSyncDisabled: string })
        .modelsDevSyncDisabled,
    ).toContain("用量 → 本机统计");
  });

  it("supports .cn fallback baseUrl in codexRelayBaseUrl, buildRelayCodexConfig, and isRelayPreset", () => {
    expect(codexRelayBaseUrl()).toBe("https://luchikeyai.com/v1");
    expect(codexRelayBaseUrl("https://sub2api.luchikey.cn/antigravity")).toBe(
      "https://sub2api.luchikey.cn/v1",
    );
    const toml = buildRelayCodexConfig(
      "gpt-6.1-sol",
      "https://sub2api.luchikey.cn/antigravity",
    );
    const parsed = parseToml(toml) as {
      model_providers: { custom: { base_url: string } };
    };
    expect(parsed.model_providers.custom.base_url).toBe(
      "https://sub2api.luchikey.cn/v1",
    );
    expect(isRelayPreset({ websiteUrl: "https://sub2api.luchikey.cn" })).toBe(
      true,
    );
    expect(
      isRelayPreset({ websiteUrl: "https://sub2api.luchikey.cn.evil.test" }),
    ).toBe(false);
  });

  it("upgrades http pay.* and maps across luchi.cc, .cn and .com mirrors", () => {
    expect(
      mapEditionUrlForHost(
        "http://pay.luchikey.com/pay/checkout-counter/123?x=1",
        "https://sub2api.luchikey.cn",
      ),
    ).toBe("https://pay.luchikey.cn/pay/checkout-counter/123?x=1");
    expect(
      mapEditionUrlForHost(
        "http://pay.luchi.cc/pay/checkout-counter/123?x=1",
        "https://sub2api.luchikey.cn",
      ),
    ).toBe("https://pay.luchikey.cn/pay/checkout-counter/123?x=1");
    expect(
      mapEditionUrlForHost(
        "http://pay.luchikey.com/pay/checkout-counter/123",
        "https://sub2api.luchi.cc",
      ),
    ).toBe("https://pay.luchi.cc/pay/checkout-counter/123");
    expect(
      mapEditionUrlForHost("http://pay.luchi.cc/pay/checkout-counter/123"),
    ).toBe("https://pay.luchi.cc/pay/checkout-counter/123");
    expect(
      mapEditionUrlForHost("http://pay.luchikey.com/pay/checkout-counter/123"),
    ).toBe("https://pay.luchikey.com/pay/checkout-counter/123");
    expect(
      mapEditionUrlForHost(
        "https://pay.luchikey.cn/pay/checkout-counter/123",
        "https://sub2api.luchi.cc",
      ),
    ).toBe("https://pay.luchi.cc/pay/checkout-counter/123");
    expect(
      mapEditionUrlForHost(
        "https://pay.luchikey.cn/pay/checkout-counter/123",
        "https://sub2api.luchikey.com",
      ),
    ).toBe("https://pay.luchikey.com/pay/checkout-counter/123");
    expect(
      mapEditionUrlForHost(
        "http://pay.luchikey.com./pay/1?a=1",
        "https://sub2api.luchikey.cn",
      ),
    ).toBe("https://pay.luchikey.cn/pay/1?a=1");
    expect(
      mapEditionUrlForHost(
        "https://pay.luchikey.cn./pay/1",
        "https://sub2api.luchikey.cn",
      ),
    ).toBe("https://pay.luchikey.cn/pay/1");
    expect(
      buildRelayProvider(
        "codex",
        "sk-test",
        {},
        1,
        "https://sub2api.luchikey.cn",
      ).websiteUrl,
    ).toBe("https://sub2api.luchikey.cn");
  });
});
