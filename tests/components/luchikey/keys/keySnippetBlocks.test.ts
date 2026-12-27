import { describe, expect, it } from "vitest";
import type { RelayGroup } from "@/lib/api/relayAccount";
import {
  buildClientBlocks,
  buildCodexQuickSetupScript,
} from "@/components/luchikey/keys/keySnippetBlocks";
import { clientTabsForGroup } from "@/components/luchikey/keys/keySnippetClients";

const BASE = "https://api.example.test";
const ENDPOINTS = {
  anthropic: BASE,
  openai: `${BASE}/v1`,
  gemini: `${BASE}/v1beta`,
};
const KEY = "sk-test-0001";

function group(overrides: Partial<RelayGroup>): RelayGroup {
  return {
    id: 1,
    name: "Group",
    description: "",
    platform: "openai",
    rateMultiplier: 1,
    subscriptionType: "standard",
    claudeCodeOnly: false,
    allowMessagesDispatch: false,
    ...overrides,
  };
}

describe("keySnippetClients and keySnippetBlocks", () => {
  it("lists the client tabs per platform, Claude Code only for claudeCodeOnly groups and dispatch-enabled OpenAI groups", () => {
    expect(
      clientTabsForGroup(
        group({ platform: "openai", allowMessagesDispatch: false }),
      ),
    ).not.toContain("claudeCode");
    expect(
      clientTabsForGroup(
        group({ platform: "openai", allowMessagesDispatch: true }),
      ),
    ).toContain("claudeCode");
    expect(
      clientTabsForGroup(
        group({ platform: "anthropic", claudeCodeOnly: true }),
      ),
    ).toEqual(["claudeCode"]);
  });

  it("writes Claude Code env and settings.json for all three shells", () => {
    for (const shell of ["powershell", "cmd", "bash"] as const) {
      const blocks = buildClientBlocks(
        "claudeCode",
        "anthropic",
        ENDPOINTS,
        KEY,
        KEY,
        shell,
      );
      expect(blocks).toHaveLength(2);
      expect(blocks[0].code).toContain("ANTHROPIC_BASE_URL");
      expect(blocks[1].code).toContain("settings.json");
    }
  });

  it("writes Codex config.toml with bearer auth, model catalog, and conditional image extension", () => {
    const blocks = buildClientBlocks(
      "codex",
      "openai",
      ENDPOINTS,
      KEY,
      KEY,
      "bash",
    );
    expect(blocks[0].code).toContain(`base_url = "${BASE}/v1"`);
    expect(blocks[0].code).toContain(
      `model_catalog_url = "${BASE}/v1/models?format=codex"`,
    );
    expect(blocks[0].code).toContain("requires_openai_auth = false");
    expect(blocks[0].code).toContain(`experimental_bearer_token = "${KEY}"`);
    expect(blocks[0].code).toContain("local-image-extension");
    expect(blocks[0].code).toContain("image_generation = true");
    expect(blocks[1].code).toContain(`"OPENAI_API_KEY": "${KEY}"`);

    const textOnly = buildClientBlocks(
      "codex",
      "openai",
      ENDPOINTS,
      "sk-mas…0001",
      KEY,
      "bash",
      { allowImageGeneration: false },
    );
    expect(textOnly[0].code).toContain(
      'experimental_bearer_token = "sk-mas…0001"',
    );
    expect(textOnly[0].copyCode).toContain(
      `experimental_bearer_token = "${KEY}"`,
    );
    expect(textOnly[0].code).not.toContain("local-image-extension");
    expect(textOnly[0].code).not.toContain("image_generation = true");
    expect(textOnly[0].code).toContain("api_key_model_discovery = true");
  });

  it("emits single-line UTF-8 Base64 CMD quick-setup without BOM or newline breakout", () => {
    const sampleToml = [
      'model_provider = "OpenAI"',
      'name = "闪匙中转"',
      `base_url = "${BASE}/v1"`,
      'experimental_bearer_token = "sk-mas…0001"',
    ].join("\n");
    const script = buildCodexQuickSetupScript("cmd", sampleToml);
    const lines = script.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('mkdir "%USERPROFILE%\\.codex" 2>nul');
    expect(lines[1]).toContain("[System.IO.File]::WriteAllText");
    expect(lines[1]).toContain("[System.Text.UTF8Encoding]::new($false)");
    expect(lines[1]).not.toContain('model_provider = "OpenAI"');

    const match = lines[1].match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/);
    expect(match).not.toBeNull();
    const decoded = new TextDecoder().decode(
      Uint8Array.from(atob(match![1]), (c) => c.charCodeAt(0)),
    );
    expect(decoded).toBe(sampleToml);

    const blocks = buildClientBlocks(
      "codex",
      "openai",
      ENDPOINTS,
      "sk-mas…0001",
      KEY,
      "cmd",
    );
    const quickSetup = blocks.find((b) => b.id === "codex-quick-setup");
    expect(quickSetup).toBeDefined();
    expect(quickSetup!.code.split("\n")).toHaveLength(2);
    expect(quickSetup!.copyCode.split("\n")).toHaveLength(2);
    const copyB64 = quickSetup!.copyCode.match(
      /FromBase64String\('([A-Za-z0-9+/=]+)'\)/,
    );
    const copyDecoded = new TextDecoder().decode(
      Uint8Array.from(atob(copyB64![1]), (c) => c.charCodeAt(0)),
    );
    expect(copyDecoded).toContain(`experimental_bearer_token = "${KEY}"`);
  });

  it("uses allowedModelsPermitCodexImage for Codex image generation without Gemini/Grok cross-talk", () => {
    for (const allowedModels of [
      ["gpt-6.2-sol", "gpt-image-2"],
      ["gpt-6.2-sol", "gpt-image-2.5-flare"],
      ["gpt-6.2-sol", "gpt-image-2.6-flare"],
      ["gpt-6.2-sol", "gpt-image-1.5"],
    ]) {
      const blocks = buildClientBlocks(
        "codex",
        "openai",
        ENDPOINTS,
        KEY,
        KEY,
        "bash",
        { allowedModels },
      );
      expect(blocks[0].code).toContain("image_generation = true");
      expect(blocks[0].code).toContain("local-image-extension");
    }

    for (const allowedModels of [
      ["gpt-6.2-sol", "gemini-3.1-flash-image"],
      ["gpt-6.2-sol", "grok-imagine-image-2.0"],
    ]) {
      const blocks = buildClientBlocks(
        "codex",
        "openai",
        ENDPOINTS,
        KEY,
        KEY,
        "bash",
        { allowedModels },
      );
      expect(blocks[0].code).not.toContain("image_generation = true");
      expect(blocks[0].code).not.toContain("local-image-extension");
    }
  });

  it("writes Cursor/Cline/Cherry fields with the platform's recommended models", () => {
    const cursor = buildClientBlocks(
      "cursor",
      "anthropic",
      ENDPOINTS,
      KEY,
      KEY,
      "bash",
    );
    expect(cursor[0].code).toContain("claude-sonnet-5-5");
    const clineAnthropic = buildClientBlocks(
      "cline",
      "anthropic",
      ENDPOINTS,
      KEY,
      KEY,
      "bash",
    );
    expect(clineAnthropic[0].code).toContain("Model ID: claude-sonnet-5-5");
    const cline = buildClientBlocks(
      "cline",
      "gemini",
      ENDPOINTS,
      KEY,
      KEY,
      "bash",
    );
    expect(cline[0].title).toBe("Google Gemini");
    const cherry = buildClientBlocks(
      "cherryStudio",
      "gemini",
      ENDPOINTS,
      KEY,
      KEY,
      "bash",
    );
    expect(cherry[0].code).toContain("Provider Type: gemini");
  });

  it("writes a minimal opencode.json per platform", () => {
    const oai = buildClientBlocks(
      "openCode",
      "openai",
      ENDPOINTS,
      KEY,
      KEY,
      "bash",
    );
    expect(oai[0].code).toContain('"store": false');
    const ant = buildClientBlocks(
      "openCode",
      "anthropic",
      ENDPOINTS,
      KEY,
      KEY,
      "bash",
    );
    expect(ant[0].code).toContain('"@ai-sdk/anthropic"');
  });

  it("writes curl chat for PowerShell (curl.exe), CMD (^) and bash", () => {
    const ps = buildClientBlocks(
      "code",
      "openai",
      ENDPOINTS,
      KEY,
      KEY,
      "powershell",
    );
    expect(ps[1].code).toMatch(/^curl\.exe /);
    const cmd = buildClientBlocks("code", "openai", ENDPOINTS, KEY, KEY, "cmd");
    expect(cmd[1].code).toContain(" ^\n");
    const bash = buildClientBlocks(
      "code",
      "openai",
      ENDPOINTS,
      KEY,
      KEY,
      "bash",
    );
    expect(bash[1].code).toContain(" \\\n");
  });

  it("keeps quotes, $ and CMD metacharacters out of values", () => {
    const blocks = buildClientBlocks(
      "claudeCode",
      "anthropic",
      ENDPOINTS,
      'a"$`&|<>^%b',
      'a"$`&|<>^%b',
      "cmd",
    );
    expect(blocks[0].code).toContain("set ANTHROPIC_AUTH_TOKEN=ab");
  });

  it("uses localized block titles and comments when labels are provided", () => {
    const labels = {
      envVars: "Environment variables",
      codexAuthLegacy: "auth.json (legacy)",
      tempUseOnly: "Temporary session",
      geminiModelComment: "Switch to another Gemini model",
      curlListModels: "curl test (list models)",
      curlChat: "curl chat",
      pythonSdk: "Python (openai SDK)",
      nodeSdk: "Node.js (openai SDK)",
    };
    const claude = buildClientBlocks(
      "claudeCode",
      "anthropic",
      ENDPOINTS,
      KEY,
      KEY,
      "bash",
      { labels },
    );
    expect(claude[0].title).toBe("Environment variables");

    const codex = buildClientBlocks(
      "codex",
      "openai",
      ENDPOINTS,
      KEY,
      KEY,
      "bash",
      { labels },
    );
    expect(codex[1].title).toBe("auth.json (legacy)");
    expect(codex[2].title).toBe("Temporary session");

    const gemini = buildClientBlocks(
      "geminiCli",
      "gemini",
      ENDPOINTS,
      KEY,
      KEY,
      "bash",
      { labels },
    );
    expect(gemini[0].title).toBe("Environment variables");
    expect(gemini[0].code).toContain("# Switch to another Gemini model");

    const code = buildClientBlocks(
      "code",
      "openai",
      ENDPOINTS,
      KEY,
      KEY,
      "bash",
      { labels },
    );
    expect(code.map((b) => b.title)).toEqual([
      "curl test (list models)",
      "curl chat",
      "Python (openai SDK)",
      "Node.js (openai SDK)",
    ]);
  });
});
