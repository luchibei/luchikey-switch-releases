import { describe, expect, it } from "vitest";
import { EDITION } from "@/config/edition";
import type { RelayGroup } from "@/lib/api/relayAccount";
import {
  buildSnippet,
  defaultShell,
  defaultSnippet,
  keyEndpoints,
  relayApiBase,
} from "@/components/luchikey/keys/keySnippets";

const group = (id: number, platform: string): RelayGroup => ({
  id,
  name: `g${id}`,
  description: "",
  platform,
  rateMultiplier: 1,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
});
const GROUPS = [
  group(1, "anthropic"),
  group(2, "openai"),
  group(3, "antigravity"),
  group(4, "gemini"),
];
const keyIn = (...ids: number[]) => ({
  groupId: ids[0] ?? null,
  groupIds: ids.length > 1 ? ids : null,
  group: null,
});
const BASE = "https://api.example.test";
const ENDPOINTS = {
  anthropic: BASE,
  openai: `${BASE}/v1`,
  gemini: `${BASE}/v1beta`,
};
const KEY = "sk-test-not-a-real-key-0001";

describe("relayApiBase", () => {
  it("uses the gateway's https address and falls back otherwise", () => {
    expect(relayApiBase("https://api.example.test/")).toBe(BASE);
    expect(relayApiBase(" https://api.example.test/relay/?x=1#a ")).toBe(
      `${BASE}/relay`,
    );
    expect(relayApiBase("http://api.example.test")).toBe(EDITION.relayBaseUrl);
    expect(relayApiBase("https://user:pw@api.example.test")).toBe(
      EDITION.relayBaseUrl,
    );
    expect(relayApiBase("not a url")).toBe(EDITION.relayBaseUrl);
    expect(relayApiBase("")).toBe(EDITION.relayBaseUrl);
    expect(relayApiBase(undefined)).toBe(EDITION.relayBaseUrl);
  });
});

describe("keyEndpoints", () => {
  it("gives Anthropic tools the bare base and OpenAI tools /v1", () => {
    expect(keyEndpoints(BASE, keyIn(1), GROUPS)).toEqual(ENDPOINTS);
  });

  it("routes keys whose groups are all Antigravity under /antigravity", () => {
    expect(keyEndpoints(BASE, keyIn(3), GROUPS)).toEqual({
      anthropic: `${BASE}/antigravity`,
      openai: `${BASE}/antigravity/v1`,
      gemini: `${BASE}/antigravity/v1beta`,
    });
    expect(keyEndpoints(BASE, keyIn(3, 1), GROUPS)).toEqual(ENDPOINTS);
  });

  it("gives gemini/antigravity keys a /v1beta address", () => {
    expect(keyEndpoints(BASE, keyIn(4), GROUPS).gemini).toBe(`${BASE}/v1beta`);
    expect(keyEndpoints(BASE, keyIn(3), GROUPS).gemini).toBe(
      `${BASE}/antigravity/v1beta`,
    );
  });
});

describe("defaultSnippet / defaultShell", () => {
  it("picks the snippet by the key's main group platform", () => {
    expect(defaultSnippet(keyIn(1), GROUPS)).toBe("claudeCode");
    expect(defaultSnippet(keyIn(3), GROUPS)).toBe("claudeCode");
    expect(defaultSnippet(keyIn(2, 1), GROUPS)).toBe("codex");
    expect(defaultSnippet(keyIn(4), GROUPS)).toBe("curl");
    expect(defaultSnippet(keyIn(), GROUPS)).toBe("curl");
  });

  it("picks PowerShell on Windows", () => {
    expect(defaultShell("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(
      "powershell",
    );
    expect(defaultShell("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)")).toBe(
      "bash",
    );
  });
});

describe("buildSnippet", () => {
  it("writes Claude Code variables for both shells", () => {
    expect(buildSnippet("claudeCode", ENDPOINTS, KEY, "bash")).toBe(
      `export ANTHROPIC_BASE_URL="${BASE}"\nexport ANTHROPIC_AUTH_TOKEN="${KEY}"`,
    );
    expect(buildSnippet("claudeCode", ENDPOINTS, KEY, "powershell")).toBe(
      `$env:ANTHROPIC_BASE_URL = "${BASE}"\n$env:ANTHROPIC_AUTH_TOKEN = "${KEY}"`,
    );
  });

  it("writes OpenAI variables with /v1 and set NAME=value for CMD", () => {
    expect(buildSnippet("codex", ENDPOINTS, KEY, "bash")).toBe(
      `export OPENAI_BASE_URL="${BASE}/v1"\nexport OPENAI_API_KEY="${KEY}"`,
    );
    expect(buildSnippet("codex", ENDPOINTS, KEY, "cmd")).toBe(
      `set OPENAI_BASE_URL=${BASE}/v1\nset OPENAI_API_KEY=${KEY}`,
    );
  });

  it("tests /v1/models with curl, using curl.exe in PowerShell", () => {
    expect(buildSnippet("curl", ENDPOINTS, KEY, "bash")).toBe(
      `curl "${BASE}/v1/models" -H "Authorization: Bearer ${KEY}"`,
    );
    expect(buildSnippet("curl", ENDPOINTS, KEY, "powershell")).toMatch(
      /^curl\.exe /,
    );
  });

  it("lists models with the Python openai SDK", () => {
    const code = buildSnippet("python", ENDPOINTS, KEY, "bash");
    expect(code).toContain("from openai import OpenAI");
    expect(code).toContain(`base_url="${BASE}/v1"`);
    expect(code).toContain(`api_key="${KEY}"`);
    expect(code).toContain("client.models.list()");
  });

  it("keeps quotes and $ out of the quoted values", () => {
    expect(buildSnippet("codex", ENDPOINTS, 'k"$`x', "bash")).toContain(
      'OPENAI_API_KEY="kx"',
    );
  });
});
