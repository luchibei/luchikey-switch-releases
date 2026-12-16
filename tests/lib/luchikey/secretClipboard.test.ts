import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
const platform = vi.hoisted(() => ({ linux: false }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/lib/platform", () => ({ isLinux: () => platform.linux }));

import { copySecret } from "@/lib/luchikey/secretClipboard";

const writeText = vi.fn();

beforeEach(() => {
  invoke.mockReset();
  writeText.mockReset().mockResolvedValue(undefined);
  platform.linux = false;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
});

describe("copySecret", () => {
  it("maps structured protected SecretClipboardCopyResult from native IPC", async () => {
    invoke.mockResolvedValueOnce({
      protection: "protected",
      protected: true,
      historyExcluded: true,
      cloudExcluded: true,
      monitoringExcluded: true,
      autoClearScheduled: true,
      clearAfterSecs: 45,
    });
    const result = await copySecret("ABCD-EFGH");
    expect(invoke).toHaveBeenCalledWith("copy_secret_to_clipboard", {
      text: "ABCD-EFGH",
      clearAfterSecs: 60,
    });
    expect(writeText).not.toHaveBeenCalled();
    expect(result).toEqual({
      protection: "protected",
      clearAfterSecs: 45,
      historyExcluded: true,
      cloudExcluded: true,
      monitoringExcluded: true,
      autoClearScheduled: true,
    });
  });

  it("preserves fallback protection when native IPC returns a fallback object", async () => {
    invoke.mockResolvedValueOnce({
      protection: "fallback",
      protected: false,
      historyExcluded: false,
      cloudExcluded: false,
      monitoringExcluded: false,
      autoClearScheduled: true,
      clearAfterSecs: 60,
    });
    const result = await copySecret("ABCD-EFGH");
    expect(writeText).not.toHaveBeenCalled();
    expect(result).toEqual({
      protection: "fallback",
      clearAfterSecs: 60,
      historyExcluded: false,
      cloudExcluded: false,
      monitoringExcluded: false,
      autoClearScheduled: true,
    });
  });

  it("downgrades to fallback with null clearAfterSecs when autoClearScheduled is false", async () => {
    invoke.mockResolvedValueOnce({
      protection: "protected",
      protected: true,
      historyExcluded: true,
      cloudExcluded: false,
      monitoringExcluded: false,
      autoClearScheduled: false,
      clearAfterSecs: 60,
    });
    const result = await copySecret("ABCD-EFGH");
    expect(result).toEqual({
      protection: "fallback",
      clearAfterSecs: null,
      historyExcluded: true,
      cloudExcluded: false,
      monitoringExcluded: false,
      autoClearScheduled: false,
    });
  });

  it("remains compatible with legacy boolean and void IPC responses", async () => {
    invoke.mockResolvedValueOnce(true);
    expect(await copySecret("ABCD-EFGH")).toEqual({
      protection: "protected",
      clearAfterSecs: 60,
    });

    invoke.mockResolvedValueOnce(undefined);
    expect(await copySecret("ABCD-EFGH")).toEqual({
      protection: "protected",
      clearAfterSecs: 60,
    });

    invoke.mockResolvedValueOnce(false);
    expect(await copySecret("ABCD-EFGH")).toEqual({
      protection: "fallback",
      clearAfterSecs: null,
    });
  });

  it("falls back to the web clipboard when the app cannot write it", async () => {
    invoke.mockRejectedValueOnce("clipboard busy");
    const result = await copySecret("ABCD-EFGH");
    expect(writeText).toHaveBeenCalledWith("ABCD-EFGH");
    expect(result).toEqual({ protection: "fallback", clearAfterSecs: null });
  });

  it("tries the native clipboard on Linux and falls back to the web clipboard when it refuses", async () => {
    platform.linux = true;
    invoke.mockRejectedValueOnce("wayland clipboard is unsupported");
    const result = await copySecret("ABCD-EFGH");
    expect(invoke).toHaveBeenCalledWith("copy_secret_to_clipboard", {
      text: "ABCD-EFGH",
      clearAfterSecs: 60,
    });
    expect(writeText).toHaveBeenCalledWith("ABCD-EFGH");
    expect(result).toEqual({ protection: "fallback", clearAfterSecs: null });
  });
});
