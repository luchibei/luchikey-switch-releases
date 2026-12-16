import { describe, expect, it, vi } from "vitest";
import { relayConsoleApi } from "./relayConsole";

const invoke = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

describe("relayConsoleApi", () => {
  it("opens a console page in the app window", async () => {
    await relayConsoleApi.open("/keys", "LuchiKey 控制台");
    expect(invoke).toHaveBeenLastCalledWith("open_relay_console", {
      path: "/keys",
      title: "LuchiKey 控制台",
    });
  });

  it("sends null for a missing page or title", async () => {
    await relayConsoleApi.open();
    expect(invoke).toHaveBeenLastCalledWith("open_relay_console", {
      path: null,
      title: null,
    });
  });

  it("clears the console's login data", async () => {
    await relayConsoleApi.clearData("LuchiKey 控制台");
    expect(invoke).toHaveBeenLastCalledWith("clear_relay_console_data", {
      title: "LuchiKey 控制台",
    });
  });
});
