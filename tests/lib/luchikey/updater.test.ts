import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const checkAppUpdateDetails = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/settings", () => ({
  settingsApi: { checkAppUpdateDetails },
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.0" }));

import { checkForUpdate } from "@/lib/updater";
import { EDITION } from "@/config/edition";

describe("in-app update check", () => {
  beforeEach(() => {
    checkAppUpdateDetails.mockReset();
  });

  it("checks the LuchiKey updater endpoint via backend IPC when self-update is enabled", async () => {
    expect(EDITION.selfUpdateEnabled).toBe(true);
    checkAppUpdateDetails.mockResolvedValue(null);

    await expect(checkForUpdate()).resolves.toEqual({ status: "up-to-date" });
    expect(checkAppUpdateDetails).toHaveBeenCalledTimes(1);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns available update metadata when the updater finds a newer release", async () => {
    checkAppUpdateDetails.mockResolvedValue({
      version: "1.0.1",
      notes: "Bug fixes",
      pubDate: "2026-11-27T00:00:00Z",
    });

    await expect(checkForUpdate({ timeout: 15000 })).resolves.toEqual({
      status: "available",
      info: {
        currentVersion: "1.0.0",
        availableVersion: "1.0.1",
        notes: "Bug fixes",
        pubDate: "2026-11-27T00:00:00Z",
      },
    });
    expect(checkAppUpdateDetails).toHaveBeenCalledTimes(1);
  });

  it("rejects with a timeout error when update checking hangs", async () => {
    vi.useFakeTimers();
    checkAppUpdateDetails.mockReturnValue(new Promise(() => {}));

    const pending = checkForUpdate({ timeout: 5000 });
    const caught = expect(pending).rejects.toThrow("Update check timed out");
    await vi.advanceTimersByTimeAsync(5000);
    await caught;
  });
});
