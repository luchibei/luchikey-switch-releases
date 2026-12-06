import { describe, expect, it } from "vitest";
import { EDITION } from "@/config/edition";
import type { RelayGroup } from "@/lib/api/relayAccount";
import {
  defaultShell,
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

describe("defaultShell", () => {
  it("picks PowerShell on Windows", () => {
    expect(defaultShell("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(
      "powershell",
    );
    expect(defaultShell("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)")).toBe(
      "bash",
    );
  });
});
