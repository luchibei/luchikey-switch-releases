import { beforeEach, describe, expect, it, vi } from "vitest";

const relayConsoleApi = vi.hoisted(() => ({
  open: vi.fn(),
  clearData: vi.fn(),
}));
const settingsApi = vi.hoisted(() => ({ openExternal: vi.fn() }));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  relayConsoleApi,
  settingsApi,
}));

import { RELAY_CONSOLE_PAGES } from "@/config/edition";
import {
  clearRelayConsoleLogin,
  openRelayConsole,
  openRelayConsolePath,
  relayConsoleUrl,
} from "@/lib/luchikey/console";

beforeEach(() => {
  relayConsoleApi.open.mockResolvedValue(undefined);
  relayConsoleApi.clearData.mockResolvedValue(undefined);
  settingsApi.openExternal.mockResolvedValue(undefined);
});

describe("RELAY_CONSOLE_PAGES", () => {
  it("lists site paths of the relay console", () => {
    for (const path of Object.values(RELAY_CONSOLE_PAGES)) {
      expect(path).toMatch(/^\/[a-z-]+(?:\/[a-z-]+)*$/);
    }
    expect(RELAY_CONSOLE_PAGES.keys).toBe("/keys");
    expect(RELAY_CONSOLE_PAGES.purchase).toBe("/purchase");
    expect(RELAY_CONSOLE_PAGES.mcpSettings).toBe("/settings/mcp");
    expect(RELAY_CONSOLE_PAGES.channelStatus).toBe("/monitor");
  });
});

describe("relayConsoleUrl", () => {
  it("builds the full address of a console page", () => {
    expect(relayConsoleUrl("keys")).toBe("https://sub2api.luchikey.com/keys");
    expect(relayConsoleUrl()).toBe("https://sub2api.luchikey.com/");
  });
});

describe("openRelayConsole", () => {
  it("opens the page in the app's console window", async () => {
    await expect(openRelayConsole("keys", "LuchiKey 控制台")).resolves.toBe(
      "app",
    );
    expect(relayConsoleApi.open).toHaveBeenCalledWith(
      "/keys",
      "LuchiKey 控制台",
    );
    expect(settingsApi.openExternal).not.toHaveBeenCalled();
  });

  it("opens the console home page when no page is given", async () => {
    await openRelayConsole(undefined, "LuchiKey");
    expect(relayConsoleApi.open).toHaveBeenCalledWith(undefined, "LuchiKey");
  });

  it("falls back to the system browser when the window cannot open", async () => {
    relayConsoleApi.open.mockRejectedValue(new Error("webview failed"));
    await expect(openRelayConsole("purchase", "x")).resolves.toBe("browser");
    expect(settingsApi.openExternal).toHaveBeenCalledWith(
      "https://sub2api.luchikey.com/purchase",
    );
  });

  it("reports a failure when the browser cannot open either", async () => {
    relayConsoleApi.open.mockRejectedValue(new Error("webview failed"));
    settingsApi.openExternal.mockRejectedValue(new Error("no browser"));
    await expect(openRelayConsole("keys", "x")).resolves.toBe("failed");
  });

  it("refuses unsafe external or protocol-relative paths in openRelayConsolePath", async () => {
    await expect(
      openRelayConsolePath("https://evil.example/steal", "x"),
    ).resolves.toBe("failed");
    await expect(
      openRelayConsolePath("//evil.example/steal", "x"),
    ).resolves.toBe("failed");
    expect(relayConsoleApi.open).not.toHaveBeenCalled();
    expect(settingsApi.openExternal).not.toHaveBeenCalled();

    await expect(openRelayConsolePath("/usage", "x")).resolves.toBe("app");
    expect(relayConsoleApi.open).toHaveBeenCalledWith("/usage", "x");

    await expect(
      openRelayConsolePath("/keys?tab=active", "LuchiKey 控制台"),
    ).resolves.toBe("app");
    expect(relayConsoleApi.open).toHaveBeenCalledWith(
      "/keys?tab=active",
      "LuchiKey 控制台",
    );
  });
});

describe("clearRelayConsoleLogin", () => {
  it("clears the console window's login data", async () => {
    await clearRelayConsoleLogin("LuchiKey 控制台");
    expect(relayConsoleApi.clearData).toHaveBeenCalledWith("LuchiKey 控制台");
  });

  it("passes the error on to the caller", async () => {
    relayConsoleApi.clearData.mockRejectedValue(new Error("busy"));
    await expect(clearRelayConsoleLogin("x")).rejects.toThrow("busy");
  });
});
