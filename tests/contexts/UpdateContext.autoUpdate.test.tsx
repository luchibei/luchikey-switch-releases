import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listen } from "@tauri-apps/api/event";
import { settingsApi } from "@/lib/api/settings";
import {
  DISMISS_FOR_MS,
  RECHECK_AFTER_MS,
  RECHECK_TICK_MS,
  UPDATE_DRAIN_PROGRESS_EVENT,
  UpdateProvider,
  useUpdate,
  useUpdateActiveConnections,
  useUpdateDownloadProgress,
  useUpdateDrainProgress,
} from "@/contexts/UpdateContext";

const mocks = vi.hoisted(() => ({
  status: {
    supported: true,
    enabled: false,
    downloading: false,
    ready: null as { version: string } | null,
    routingInUse: false,
    activeConnections: 0,
  },
  checkForUpdate: vi.fn(),
  downloadAppUpdate: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    error: mocks.toastError,
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("@/lib/api/settings", () => ({
  settingsApi: {
    // 每次返回新对象，和真实 IPC 一样
    getAutoUpdateStatus: vi.fn(async () => ({
      ...mocks.status,
      ready: mocks.status.ready ? { ...mocks.status.ready } : null,
    })),
    downloadAppUpdate: mocks.downloadAppUpdate,
  },
}));

vi.mock("@/lib/updater", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/updater")>()),
  checkForUpdate: mocks.checkForUpdate,
}));

let ctx: ReturnType<typeof useUpdate>;
let latestProgress: ReturnType<typeof useUpdateDownloadProgress>;
let latestActiveConnections: ReturnType<typeof useUpdateActiveConnections>;
let latestDrainProgress: ReturnType<typeof useUpdateDrainProgress>;
function Probe() {
  ctx = useUpdate();
  latestProgress = useUpdateDownloadProgress();
  latestActiveConnections = useUpdateActiveConnections();
  latestDrainProgress = useUpdateDrainProgress();
  return (
    <div data-testid="probe">
      {String(ctx.hasUpdate)}:{ctx.updateInfo?.availableVersion ?? "-"}
    </div>
  );
}

describe("UpdateProvider auto update", () => {
  beforeEach(() => {
    vi.useRealTimers();
    mocks.status.ready = null;
    mocks.status.enabled = false;
    mocks.status.downloading = false;
    mocks.status.activeConnections = 0;
    mocks.checkForUpdate.mockReset();
    mocks.downloadAppUpdate.mockReset();
    mocks.downloadAppUpdate.mockResolvedValue(null);
    mocks.toastError.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const available = (version: string) => ({
    status: "available",
    info: { currentVersion: "4.0.0", availableVersion: version },
  });

  it("starts the background download as soon as the startup check finds a new version", async () => {
    // 开发构建不主动下载，这里按正式构建测
    vi.stubEnv("DEV", false);
    mocks.status.enabled = true;
    mocks.checkForUpdate.mockResolvedValue(available("4.1.0"));

    render(
      <UpdateProvider enabled>
        <Probe />
      </UpdateProvider>,
    );

    // 启动检查在挂载 1 秒后才跑
    await waitFor(
      () => expect(mocks.downloadAppUpdate).toHaveBeenCalledTimes(1),
      { timeout: 3000 },
    );
    // 再查一次同一版本不会重复触发下载
    await act(async () => {
      await ctx.checkUpdate();
      await ctx.refreshAutoUpdate();
    });
    expect(mocks.downloadAppUpdate).toHaveBeenCalledTimes(1);
  });

  it("does not download when the toggle is off", async () => {
    mocks.checkForUpdate.mockResolvedValue(available("4.1.0"));

    render(
      <UpdateProvider enabled>
        <Probe />
      </UpdateProvider>,
    );

    await waitFor(
      () => expect(screen.getByTestId("probe")).toHaveTextContent("true:4.1.0"),
      { timeout: 3000 },
    );
    expect(mocks.downloadAppUpdate).not.toHaveBeenCalled();
  });

  it("treats a downloaded package as an available update even when the online check fails", async () => {
    mocks.status.ready = { version: "4.1.0" };
    mocks.checkForUpdate.mockRejectedValue(new Error("offline"));

    render(
      <UpdateProvider enabled>
        <Probe />
      </UpdateProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("probe")).toHaveTextContent("true:4.1.0"),
    );
  });

  it("rechecks online at most once per downloaded version while the prompt polls", async () => {
    mocks.status.ready = { version: "4.1.0" };
    mocks.checkForUpdate.mockRejectedValue(new Error("offline"));

    render(
      <UpdateProvider enabled>
        <Probe />
      </UpdateProvider>,
    );
    await waitFor(() => expect(ctx.readyUpdate?.version).toBe("4.1.0"));
    // 启动检查（1 秒后）之外，补查只该发生一次
    await waitFor(() => expect(mocks.checkForUpdate).toHaveBeenCalled());
    const callsAfterFirstRecheck = mocks.checkForUpdate.mock.calls.length;

    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        await ctx.refreshAutoUpdate();
      });
    }
    expect(mocks.checkForUpdate.mock.calls.length).toBe(callsAfterFirstRecheck);
  });

  describe("while the app stays open", () => {
    const DISMISSED = "ccswitch:update:dismissedVersion";
    const DISMISSED_AT = "ccswitch:update:dismissedAt";
    const pass = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    const mount = async () => {
      vi.useFakeTimers({ now: new Date("2026-12-17T08:00:00Z") });
      render(
        <UpdateProvider enabled>
          <Probe />
        </UpdateProvider>,
      );
      await pass(1500);
      expect(mocks.checkForUpdate).toHaveBeenCalledTimes(1);
    };
    const setHidden = (hidden: boolean) =>
      vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);

    beforeEach(() => window.localStorage.clear());
    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    it("finds a version released after the app was started", async () => {
      mocks.checkForUpdate.mockResolvedValue({ status: "up-to-date" });
      await mount();
      mocks.checkForUpdate.mockResolvedValue(available("4.1.0"));

      await pass(RECHECK_AFTER_MS - RECHECK_TICK_MS);
      expect(mocks.checkForUpdate).toHaveBeenCalledTimes(1);
      await pass(2 * RECHECK_TICK_MS);
      expect(mocks.checkForUpdate).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId("probe")).toHaveTextContent("true:4.1.0");
      expect(ctx.isDismissed).toBe(false);
    });

    it("looks again at once when the window comes back after hours, but not after minutes", async () => {
      mocks.checkForUpdate.mockResolvedValue({ status: "up-to-date" });
      await mount();
      const hidden = setHidden(true);
      await pass(60_000);
      hidden.mockReturnValue(false);
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
      await pass(0);
      expect(mocks.checkForUpdate).toHaveBeenCalledTimes(1);

      hidden.mockReturnValue(true);
      await pass(RECHECK_AFTER_MS * 2);
      expect(mocks.checkForUpdate).toHaveBeenCalledTimes(1);
      hidden.mockReturnValue(false);
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
      await pass(0);
      expect(mocks.checkForUpdate).toHaveBeenCalledTimes(2);
    });

    it("keeps trying quietly while offline and keeps what it already knows", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      mocks.checkForUpdate.mockResolvedValue(available("4.1.0"));
      await mount();
      mocks.checkForUpdate.mockRejectedValue(new Error("offline"));

      await pass(RECHECK_AFTER_MS + 4 * RECHECK_TICK_MS);
      const tries = mocks.checkForUpdate.mock.calls.length - 1;
      expect(tries).toBeGreaterThanOrEqual(3);
      expect(tries).toBeLessThanOrEqual(5);
      expect(ctx.error).toBeNull();
      expect(ctx.isChecking).toBe(false);
      expect(screen.getByTestId("probe")).toHaveTextContent("true:4.1.0");
    });

    it("does not check in the middle of an installation", async () => {
      mocks.checkForUpdate.mockResolvedValue(available("4.1.0"));
      await mount();
      act(() => ctx.setIsInstalling(true));
      await pass(RECHECK_AFTER_MS * 2);
      expect(mocks.checkForUpdate).toHaveBeenCalledTimes(1);
    });

    it("'Later' is quiet for a day, then asks again for the same version", async () => {
      mocks.checkForUpdate.mockResolvedValue(available("4.1.0"));
      await mount();
      act(() => ctx.dismissUpdate());
      await pass(DISMISS_FOR_MS - RECHECK_TICK_MS);
      expect(ctx.isDismissed).toBe(true);
      await pass(2 * RECHECK_TICK_MS);
      expect(ctx.isDismissed).toBe(false);
    });

    it("a dismissal saved by an older version, which stored no time, also ends after a day", async () => {
      window.localStorage.setItem(DISMISSED, "4.1.0");
      mocks.checkForUpdate.mockResolvedValue(available("4.1.0"));
      await mount();
      expect(ctx.isDismissed).toBe(true);
      expect(Number(window.localStorage.getItem(DISMISSED_AT))).toBeGreaterThan(
        0,
      );
      await pass(DISMISS_FOR_MS + RECHECK_TICK_MS);
      expect(ctx.isDismissed).toBe(false);
    });

    it("keeps the prompt away for this session when nothing can be stored", async () => {
      mocks.checkForUpdate.mockResolvedValue(available("4.1.0"));
      await mount();
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("denied");
      });
      act(() => ctx.dismissUpdate());
      await pass(3 * RECHECK_TICK_MS);
      expect(ctx.isDismissed).toBe(true);
    });
  });

  it("stays idle without IPC or polling when enabled is false", async () => {
    vi.useFakeTimers();
    const listenMock = vi.mocked(listen);
    const getStatusMock = vi.mocked(settingsApi.getAutoUpdateStatus);
    listenMock.mockClear();
    getStatusMock.mockClear();

    render(
      <UpdateProvider enabled={false}>
        <Probe />
      </UpdateProvider>,
    );

    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });

    expect(getStatusMock).not.toHaveBeenCalled();
    expect(listenMock).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECHECK_AFTER_MS * 2);
    });
    expect(mocks.checkForUpdate).not.toHaveBeenCalled();
    expect(await ctx.checkUpdate()).toBe(false);
    expect(screen.getByTestId("probe")).toHaveTextContent("false:-");
  });

  it("enables startup update check by default when EDITION enables selfUpdateEnabled", async () => {
    mocks.checkForUpdate.mockResolvedValue({ status: "up-to-date" });

    render(
      <UpdateProvider>
        <Probe />
      </UpdateProvider>,
    );

    await waitFor(() => expect(mocks.checkForUpdate).toHaveBeenCalledTimes(1), {
      timeout: 3000,
    });
    // Must not truncate Rust's 41s/82s 3-domain check with a hardcoded 30s timeout
    expect(mocks.checkForUpdate).toHaveBeenCalledWith();
  });

  it("tracks download progress events, clears state on withdrawn ready(null), and supports clearUpdate", async () => {
    const handlers = new Map<string, (event: { payload: unknown }) => void>();
    const listenMock = vi.mocked(listen);
    listenMock.mockImplementation(async (eventName, cb) => {
      handlers.set(eventName, cb as (event: { payload: unknown }) => void);
      return () => {};
    });
    mocks.checkForUpdate.mockResolvedValue(available("4.2.0"));

    render(
      <UpdateProvider enabled>
        <Probe />
      </UpdateProvider>,
    );

    await waitFor(
      () => {
        expect(screen.getByTestId("probe")).toHaveTextContent("true:4.2.0");
        expect(handlers.has("update-download-progress")).toBe(true);
        expect(handlers.has("app-update-ready")).toBe(true);
      },
      { timeout: 3000 },
    );

    act(() => {
      handlers.get("update-download-progress")?.({
        payload: { downloaded: 50, total: 100 },
      });
    });
    expect(latestProgress).toEqual({ downloaded: 50, total: 100 });

    act(() => {
      handlers.get("app-update-ready")?.({ payload: null });
    });
    expect(ctx.hasUpdate).toBe(false);
    expect(ctx.updateInfo).toBeNull();
    expect(ctx.readyUpdate).toBeNull();
    expect(ctx.downloadProgress).toBeNull();

    await act(async () => {
      await ctx.checkUpdate();
    });
    expect(ctx.hasUpdate).toBe(true);
    act(() => {
      ctx.clearUpdate();
    });
    expect(ctx.hasUpdate).toBe(false);
    expect(ctx.updateInfo).toBeNull();
  });

  it("sets autoUpdateDownloading on progress events, migrates legacy dismiss key, and preserves updateInfo on check failure", async () => {
    window.localStorage.setItem(
      "ccswitch:autoUpdate:promptDismissedVersion",
      "4.2.0",
    );
    window.localStorage.removeItem("ccswitch:update:dismissedVersion");

    const handlers = new Map<string, (event: { payload: unknown }) => void>();
    const listenMock = vi.mocked(listen);
    listenMock.mockImplementation(async (eventName, cb) => {
      handlers.set(eventName, cb as (event: { payload: unknown }) => void);
      return () => {};
    });
    mocks.checkForUpdate
      .mockResolvedValueOnce(available("4.2.0"))
      .mockRejectedValueOnce(new Error("network offline"));

    render(
      <UpdateProvider enabled>
        <Probe />
      </UpdateProvider>,
    );

    await waitFor(
      () => {
        expect(screen.getByTestId("probe")).toHaveTextContent("true:4.2.0");
      },
      { timeout: 3000 },
    );

    // 迁移后旧 key 应被清除且新 key 标记为已忽略当前版本
    expect(
      window.localStorage.getItem("ccswitch:autoUpdate:promptDismissedVersion"),
    ).toBeNull();
    expect(
      window.localStorage.getItem("ccswitch:update:dismissedVersion"),
    ).toBe("4.2.0");
    expect(ctx.isDismissed).toBe(true);

    act(() => {
      handlers.get("update-download-progress")?.({
        payload: { downloaded: 10, total: 100 },
      });
    });
    expect(ctx.autoUpdateDownloading).toBe(true);

    // 检查失败时保留此前已发现的更新与版本信息，并写入 error
    await act(async () => {
      await expect(ctx.checkUpdate()).rejects.toThrow("network offline");
    });
    expect(ctx.hasUpdate).toBe(true);
    expect(ctx.updateInfo?.availableVersion).toBe("4.2.0");
    expect(ctx.error).toBe("network offline");
  });

  it("preserves manual download progress across refreshAutoUpdate polls while isInstalling is true (M4-10)", async () => {
    const handlers = new Map<string, (event: { payload: unknown }) => void>();
    const listenMock = vi.mocked(listen);
    listenMock.mockImplementation(async (eventName, cb) => {
      handlers.set(eventName, cb as (event: { payload: unknown }) => void);
      return () => {};
    });

    render(
      <UpdateProvider enabled>
        <Probe />
      </UpdateProvider>,
    );

    await waitFor(() =>
      expect(handlers.has("update-download-progress")).toBe(true),
    );

    // Manual install flow sets isInstalling=true and receives download progress
    act(() => {
      ctx.setIsInstalling(true);
      handlers.get("update-download-progress")?.({
        payload: { downloaded: 45, total: 100 },
      });
    });
    expect(latestProgress).toEqual({ downloaded: 45, total: 100 });

    // Even if a poll returns downloading=false during transition, progress MUST NOT reset to null
    mocks.status.downloading = false;
    await act(async () => {
      await ctx.refreshAutoUpdate();
    });
    expect(latestProgress).toEqual({ downloaded: 45, total: 100 });

    // Once install ends, subsequent idle refresh clears progress normally
    act(() => {
      ctx.setIsInstalling(false);
    });
    await act(async () => {
      await ctx.refreshAutoUpdate();
    });
    expect(latestProgress).toBeNull();
  });

  it("keeps silent auto-download failures quiet by default, exposes activeConnections, and listens for app-update-confirm-install", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const handlers = new Map<string, (event: { payload: unknown }) => void>();
    vi.mocked(listen).mockImplementation(async (eventName, cb) => {
      handlers.set(eventName, cb as (event: { payload: unknown }) => void);
      return () => {};
    });
    mocks.status.activeConnections = 3;
    mocks.downloadAppUpdate.mockRejectedValue(new Error("mirror timeout"));

    try {
      render(
        <UpdateProvider enabled>
          <Probe />
        </UpdateProvider>,
      );

      await waitFor(() => {
        expect(latestActiveConnections).toBe(3);
        expect(handlers.has("app-update-confirm-install")).toBe(true);
      });

      // Default silent=true: records error without popping red toast.error
      await act(async () => {
        await ctx.startAutoDownload();
      });
      expect(ctx.error).toBe("mirror timeout");
      expect(mocks.toastError).not.toHaveBeenCalled();

      // Explicit silent=false: pops toast.error
      await act(async () => {
        await ctx.startAutoDownload({ silent: false });
      });
      expect(mocks.toastError).toHaveBeenCalledTimes(1);

      // Native tray active-connection confirmation event
      act(() => {
        handlers.get("app-update-confirm-install")?.({
          payload: { activeConnections: 2 },
        });
      });
      expect(latestActiveConnections).toBe(2);
      expect(ctx.pendingConfirmInstall).toEqual({ activeConnections: 2 });
      act(() => {
        ctx.dismissConfirmInstall();
      });
      expect(ctx.pendingConfirmInstall).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("streams update-drain-progress via isolated store without re-rendering UpdateContext consumers (C-03)", async () => {
    const handlers = new Map<string, (event: { payload: unknown }) => void>();
    vi.mocked(listen).mockImplementation(async (eventName, cb) => {
      handlers.set(eventName, cb as (event: { payload: unknown }) => void);
      return () => {};
    });

    let rootRenders = 0;
    function RootConsumer() {
      rootRenders += 1;
      useUpdate();
      return null;
    }

    render(
      <UpdateProvider enabled>
        <RootConsumer />
        <Probe />
      </UpdateProvider>,
    );

    await waitFor(() => {
      expect(handlers.has(UPDATE_DRAIN_PROGRESS_EVENT)).toBe(true);
    });
    const rendersBeforeDrain = rootRenders;

    act(() => {
      handlers.get(UPDATE_DRAIN_PROGRESS_EVENT)?.({
        payload: { activeRequests: 2, elapsedSecs: 5, timeoutSecs: 180 },
      });
    });

    expect(latestDrainProgress).toEqual({
      activeRequests: 2,
      elapsedSecs: 5,
      timeoutSecs: 180,
    });
    expect(latestActiveConnections).toBe(2);
    // 1s drain ticks must NOT re-render RootConsumer (UpdateContext value stays referentially stable)
    expect(rootRenders).toBe(rendersBeforeDrain);

    // Clearing install state clears drainProgress automatically
    act(() => {
      ctx.setIsInstalling(false);
    });
    expect(latestDrainProgress).toBeNull();
  });
});
