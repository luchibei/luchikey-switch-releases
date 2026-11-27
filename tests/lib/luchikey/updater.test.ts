import { beforeEach, describe, expect, it, vi } from "vitest";

const check = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-updater", () => ({ check }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.0" }));

import { checkForUpdate } from "@/lib/updater";
import { EDITION } from "@/config/edition";

describe("in-app update check", () => {
  beforeEach(() => {
    check.mockReset();
  });

  it("checks the LuchiKey updater endpoint when self-update is enabled", async () => {
    expect(EDITION.selfUpdateEnabled).toBe(true);
    check.mockResolvedValue(null);

    await expect(checkForUpdate()).resolves.toEqual({ status: "up-to-date" });
    expect(check).toHaveBeenCalledWith({ timeout: 30000 });
  });

  it("returns available update metadata when the updater finds a newer release", async () => {
    check.mockResolvedValue({
      version: "1.0.1",
      notes: "Bug fixes",
      date: "2026-11-27T00:00:00Z",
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
    expect(check).toHaveBeenCalledWith({ timeout: 15000 });
  });
});
