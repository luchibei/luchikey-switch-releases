import { describe, expect, it, vi } from "vitest";

const check = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-updater", () => ({ check }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.0" }));

import { checkForUpdate } from "@/lib/updater";
import { EDITION } from "@/config/edition";

describe("in-app update check", () => {
  // 上游的更新地址发的是 CC Switch 的安装包：本版本不能去问它，更不能装它
  it("never asks the updater while self-update is off", async () => {
    expect(EDITION.selfUpdateEnabled).toBe(false);
    check.mockResolvedValue({ version: "9.9.9" });

    await expect(checkForUpdate()).resolves.toEqual({ status: "up-to-date" });
    expect(check).not.toHaveBeenCalled();
  });
});
