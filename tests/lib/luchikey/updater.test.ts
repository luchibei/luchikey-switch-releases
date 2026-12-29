import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import i18n from "i18next";

const checkAppUpdateDetails = vi.hoisted(() => vi.fn());
const installUpdateAndRestartMock = vi.hoisted(() => vi.fn());
const restartAppToRecoverMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/settings", () => ({
  settingsApi: {
    checkAppUpdateDetails,
    installUpdateAndRestart: installUpdateAndRestartMock,
    restartAppToRecover: restartAppToRecoverMock,
  },
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.0" }));

import {
  DEFAULT_CHECK_TIMEOUT_MS,
  UpdateCheckTimeoutError,
  checkForUpdate,
  formatDownloadProgress,
  installUpdateAndRestart,
  isUacCancelledError,
  needsAppRestartRecovery,
  restartAppToRecover,
  stripUacCancelledPrefix,
} from "@/lib/updater";
import { EDITION } from "@/config/edition";
import { EDITION_MESSAGES } from "@/i18n/brand";

describe("in-app update check", () => {
  beforeAll(() => {
    i18n.addResourceBundle(
      "zh",
      "translation",
      EDITION_MESSAGES.zh,
      true,
      true,
    );
    i18n.addResourceBundle(
      "en",
      "translation",
      EDITION_MESSAGES.en,
      true,
      true,
    );
  });

  beforeEach(async () => {
    checkAppUpdateDetails.mockReset();
    if (i18n.isInitialized) {
      await i18n.changeLanguage("zh");
    }
  });

  it("checks the LuchiKey updater endpoint via backend IPC when self-update is enabled", async () => {
    expect(EDITION.selfUpdateEnabled).toBe(true);
    expect(DEFAULT_CHECK_TIMEOUT_MS).toBeGreaterThanOrEqual(160_000);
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

  it("does not truncate Rust 82s 3-domain + proxy fallback check at 30s", async () => {
    vi.useFakeTimers();
    let resolveBackend!: (val: { version: string } | null) => void;
    checkAppUpdateDetails.mockReturnValue(
      new Promise((resolve) => {
        resolveBackend = resolve;
      }),
    );

    const pending = checkForUpdate();
    await vi.advanceTimersByTimeAsync(82_000);
    resolveBackend({ version: "1.0.29" });
    await expect(pending).resolves.toEqual({
      status: "available",
      info: {
        currentVersion: "1.0.0",
        availableVersion: "1.0.29",
        notes: undefined,
        pubDate: undefined,
      },
    });
  });

  it("rejects with localized zh/en timeout copy when update checking hangs", async () => {
    vi.useFakeTimers();
    checkAppUpdateDetails.mockReturnValue(new Promise(() => {}));

    const pendingZh = checkForUpdate({ timeout: 5000 });
    const caughtZh = pendingZh.catch((err) => err);
    await vi.advanceTimersByTimeAsync(5000);
    const errZh = await caughtZh;
    expect(errZh).toBeInstanceOf(UpdateCheckTimeoutError);
    expect(errZh.message).toContain("检查更新超时");
    expect(errZh.message).toContain("5 秒");
    expect(errZh.message).not.toContain("30000ms");

    if (i18n.isInitialized) {
      await i18n.changeLanguage("en");
      const pendingEn = checkForUpdate({ timeout: 5000 });
      const caughtEn = pendingEn.catch((err) => err);
      await vi.advanceTimersByTimeAsync(5000);
      const errEn = await caughtEn;
      expect(errEn).toBeInstanceOf(UpdateCheckTimeoutError);
      expect(errEn.message).toContain("Update check timed out after 5s");
      expect(errEn.message).toContain("download page");
    }
  });

  it("formats mirror-switch and direct-fallback download stages and forwards install/recover wrappers", async () => {
    expect(
      formatDownloadProgress({
        downloaded: 0,
        total: null,
        mirror: "static.luchi.cc",
        stage: "switching_mirror",
      }),
    ).toBe("正在切换备用镜像…");
    expect(
      formatDownloadProgress({
        downloaded: 45,
        total: 100,
        mirror: "static.luchi.cc",
        stage: "switching_mirror",
      }),
    ).toBe("正在切换备用镜像 · 45%");
    expect(
      formatDownloadProgress({
        downloaded: 0,
        total: null,
        stage: "direct_fallback",
      }),
    ).toBe("正在直连重试…");

    if (i18n.isInitialized) {
      await i18n.changeLanguage("en");
      expect(
        formatDownloadProgress({ downloaded: 0, stage: "direct_fallback" }),
      ).toBe("Retrying direct connection…");
    }

    expect(isUacCancelledError("UAC_CANCELLED: user canceled")).toBe(true);
    expect(stripUacCancelledPrefix("UAC_CANCELLED: user canceled")).toBe(
      "user canceled",
    );
    expect(needsAppRestartRecovery("UAC_CANCELLED: 1223")).toBe(true);
    expect(
      needsAppRestartRecovery(
        "Windows 更新安装失败: err。安装前已执行退出清理，请重启应用后再试。",
      ),
    ).toBe(true);
    expect(needsAppRestartRecovery("network down")).toBe(false);

    installUpdateAndRestartMock.mockResolvedValueOnce(true);
    restartAppToRecoverMock.mockResolvedValueOnce(undefined);
    await expect(
      installUpdateAndRestart({ waitForActive: true }),
    ).resolves.toBe(true);
    expect(installUpdateAndRestartMock).toHaveBeenCalledWith({
      waitForActive: true,
    });
    await restartAppToRecover();
    expect(restartAppToRecoverMock).toHaveBeenCalledTimes(1);
  });
});
