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
  it("copies through the app so Windows keeps it out of history, cleared after 60 s", async () => {
    invoke.mockResolvedValueOnce(true);
    await copySecret("ABCD-EFGH");
    expect(invoke).toHaveBeenCalledWith("copy_secret_to_clipboard", {
      text: "ABCD-EFGH",
      clearAfterSecs: 60,
    });
    expect(writeText).not.toHaveBeenCalled();
  });

  it("falls back to the web clipboard when the app cannot write it", async () => {
    invoke.mockRejectedValueOnce("clipboard busy");
    await copySecret("ABCD-EFGH");
    expect(writeText).toHaveBeenCalledWith("ABCD-EFGH");
  });

  it("tries the native clipboard on Linux and falls back to the web clipboard when it refuses", async () => {
    platform.linux = true;
    invoke.mockRejectedValueOnce("wayland clipboard is unsupported");
    await copySecret("ABCD-EFGH");
    expect(invoke).toHaveBeenCalledWith("copy_secret_to_clipboard", {
      text: "ABCD-EFGH",
      clearAfterSecs: 60,
    });
    expect(writeText).toHaveBeenCalledWith("ABCD-EFGH");
  });
});
