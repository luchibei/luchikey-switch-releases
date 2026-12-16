import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cherryImportInput,
  cherryProviderType,
  openCherryStudioImport,
} from "./cherryImport";
import { isRelayError } from "./relayAccount";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const ROOT = "https://sub2api.luchikey.com";
const API_KEY = "sk-cherry-0123456789abcdef";

describe("cherryImportInput", () => {
  it("picks the provider type and base URL by platform like the web console", () => {
    const cases = [
      ["openai", "openai", `${ROOT}/v1`],
      ["anthropic", "anthropic", ROOT],
      ["gemini", "gemini", ROOT],
      ["antigravity", "openai", `${ROOT}/antigravity/v1`],
      ["grok", "openai", `${ROOT}/v1`],
      ["deepseek", "openai", `${ROOT}/v1`],
    ] as const;
    for (const [platform, type, baseUrl] of cases) {
      expect(
        cherryImportInput({ platform, baseRoot: ROOT, apiKey: API_KEY }),
      ).toEqual({
        id: `luchikey-${platform}`,
        name: "LuchiKey",
        type,
        baseUrl,
        apiKey: API_KEY,
      });
    }
  });

  it("normalizes the root, the platform and the site name", () => {
    expect(
      cherryImportInput({
        platform: " Gemini ",
        baseRoot: `${ROOT}/v1/`,
        apiKey: ` ${API_KEY} `,
        siteName: " 鹿池 ",
        multiPlatform: true,
      }),
    ).toEqual({
      id: "luchikey-gemini",
      name: "鹿池 (gemini)",
      type: "gemini",
      baseUrl: ROOT,
      apiKey: API_KEY,
    });
    expect(
      cherryImportInput({
        platform: "openai",
        baseRoot: `${ROOT}//`,
        apiKey: API_KEY,
        siteName: "  ",
      }),
    ).toMatchObject({ name: "LuchiKey", baseUrl: `${ROOT}/v1` });
  });

  it("gives nothing without a platform or a key", () => {
    for (const platform of [null, undefined, "", "  "]) {
      expect(
        cherryImportInput({ platform, baseRoot: ROOT, apiKey: API_KEY }),
      ).toBeNull();
    }
    expect(
      cherryImportInput({ platform: "openai", baseRoot: ROOT, apiKey: " " }),
    ).toBeNull();
  });

  it("treats every other platform as OpenAI compatible", () => {
    expect(cherryProviderType("ANTHROPIC")).toBe("anthropic");
    expect(cherryProviderType("zhipu")).toBe("openai");
    expect(cherryProviderType("")).toBe("openai");
  });
});

describe("openCherryStudioImport", () => {
  beforeEach(() => invoke.mockReset());

  it("invokes the dedicated command with the fields only", async () => {
    invoke.mockResolvedValue(true);
    const input = cherryImportInput({
      platform: "openai",
      baseRoot: ROOT,
      apiKey: API_KEY,
    });
    expect(input).not.toBeNull();
    if (!input) return;
    await expect(openCherryStudioImport(input)).resolves.toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenLastCalledWith("open_cherry_studio_import", {
      input: {
        id: "luchikey-openai",
        name: "LuchiKey",
        type: "openai",
        baseUrl: `${ROOT}/v1`,
        apiKey: API_KEY,
      },
    });
  });

  it("passes the backend's reason-coded refusal through and rejects odd replies", async () => {
    const input = {
      id: "luchikey-openai",
      name: "LuchiKey",
      type: "openai",
      baseUrl: "http://insecure.example/v1",
      apiKey: API_KEY,
    } as const;
    for (const refusal of [
      {
        kind: "invalidRequest",
        reason: "CHERRY_IMPORT_INVALID",
        message: "invalid cherry studio import: base url (https only)",
      },
      {
        kind: "local",
        reason: "CHERRY_IMPORT_OPEN_FAILED",
        message: "failed to open the cherry studio import link: [REDACTED]",
      },
    ]) {
      invoke.mockRejectedValueOnce(refusal);
      const error: unknown = await openCherryStudioImport(input).catch(
        (rejected: unknown) => rejected,
      );
      // 界面照 RelayError 处理：relayErrorMessage 按原因码给界面语言的提示
      expect(isRelayError(error)).toBe(true);
      expect(error).toEqual(refusal);
    }
    invoke.mockResolvedValueOnce("opened");
    await expect(openCherryStudioImport(input)).rejects.toThrow();
  });
});
