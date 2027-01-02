import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AutoUpdatePrompt } from "@/components/AutoUpdatePrompt";

const DISMISSED_KEY = "ccswitch:update:dismissedVersion";

const update = vi.hoisted(() => ({
  readyUpdate: null as { version: string } | null,
  updateInfo: null as { availableVersion: string } | null,
  autoUpdateSupported: true,
  autoUpdateDownloading: false,
  routingInUse: false,
  activeConnections: 0,
  pendingConfirmInstall: null as { activeConnections: number } | null,
  dismissConfirmInstall: vi.fn(() => {
    update.pendingConfirmInstall = null;
  }),
  isDismissed: false,
  isInstalling: false,
  downloadProgress: null as {
    downloaded: number;
    total?: number | null;
  } | null,
  drainProgress: null as {
    activeRequests: number;
    elapsedSecs: number;
    timeoutSecs: number;
  } | null,
  dismissUpdate: vi.fn(() => {
    update.isDismissed = true;
    if (update.readyUpdate?.version) {
      localStorage.setItem(DISMISSED_KEY, update.readyUpdate.version);
    }
  }),
  setIsInstalling: vi.fn((next: boolean) => {
    update.isInstalling = next;
  }),
  clearDownloadProgress: vi.fn(() => {
    update.downloadProgress = null;
  }),
  clearDrainProgress: vi.fn(() => {
    update.drainProgress = null;
  }),
  refreshAutoUpdate: vi.fn(async () => {}),
  resetDismiss: vi.fn(() => {
    update.isDismissed = false;
    localStorage.removeItem(DISMISSED_KEY);
  }),
  clearUpdate: vi.fn(),
}));

const api = vi.hoisted(() => ({
  installUpdateAndRestart: vi.fn(async () => true),
  restartAppToRecover: vi.fn(async () => undefined),
  openExternal: vi.fn(async () => {}),
  openPortableUpdateDownload: vi.fn(async (_version: string) => {}),
}));

const invokeMock = vi.hoisted(() => vi.fn(async (_command: string) => true));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

const toastMock = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (
      key: string,
      options?: {
        version?: string;
        count?: number;
        remaining?: number;
      },
    ) => {
      if (options?.version) return `${key}:${options.version}`;
      if (options?.count !== undefined && options?.remaining !== undefined) {
        return `${key}:${options.count}:${options.remaining}`;
      }
      if (options?.count !== undefined) return `${key}:${options.count}`;
      return key;
    },
  }),
}));

vi.mock("@/contexts/UpdateContext", () => ({
  useUpdate: () => update,
  useUpdateDownloadProgress: () => update.downloadProgress,
  useUpdateActiveConnections: () => update.activeConnections,
  useUpdateDrainProgress: () => update.drainProgress,
}));

vi.mock("@/lib/api", () => ({
  settingsApi: api,
}));

vi.mock("@/lib/toast", () => ({
  toast: toastMock,
}));

describe("AutoUpdatePrompt", () => {
  beforeEach(() => {
    localStorage.clear();
    update.readyUpdate = null;
    update.updateInfo = null;
    update.autoUpdateSupported = true;
    update.autoUpdateDownloading = false;
    update.routingInUse = false;
    update.activeConnections = 0;
    update.pendingConfirmInstall = null;
    update.dismissConfirmInstall.mockClear();
    update.isDismissed = false;
    update.isInstalling = false;
    update.downloadProgress = null;
    update.drainProgress = null;
    update.clearDrainProgress.mockClear();
    update.clearUpdate.mockClear();
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(true);
    api.installUpdateAndRestart.mockReset();
    api.installUpdateAndRestart.mockResolvedValue(true);
    api.restartAppToRecover.mockReset();
    api.restartAppToRecover.mockResolvedValue(undefined);
    toastMock.error.mockReset();
    update.dismissUpdate.mockClear();
    update.setIsInstalling.mockClear();
    update.clearDownloadProgress.mockClear();
    update.refreshAutoUpdate.mockClear();
    update.resetDismiss.mockClear();
    update.clearUpdate.mockClear();
  });

  it("renders nothing while there is no update", () => {
    const { container } = render(<AutoUpdatePrompt />);
    expect(container).toBeEmptyDOMElement();
  });

  describe("when a version is available but not downloaded (the default)", () => {
    beforeEach(() => {
      update.updateInfo = { availableVersion: "4.1.0" };
      api.openPortableUpdateDownload.mockReset();
      api.openPortableUpdateDownload.mockResolvedValue(undefined);
      api.openExternal.mockClear();
    });

    it("offers it, downloads nothing by itself, and updates on click", async () => {
      render(<AutoUpdatePrompt />);
      expect(
        screen.getByText("luchikey.updatePrompt.title:4.1.0"),
      ).toBeInTheDocument();
      expect(
        screen.getByText("luchikey.updatePrompt.body"),
      ).toBeInTheDocument();
      expect(api.installUpdateAndRestart).not.toHaveBeenCalled();

      await userEvent.click(
        screen.getByText("luchikey.updatePrompt.updateNow"),
      );
      expect(api.installUpdateAndRestart).toHaveBeenCalledTimes(1);
    });

    it("warns when local routing is in use", () => {
      update.routingInUse = true;
      render(<AutoUpdatePrompt />);
      expect(
        screen.getByText("luchikey.updatePrompt.bodyRouting"),
      ).toBeInTheDocument();
    });

    it("waits for a background download, but stays and shows progress for the user's own update", () => {
      update.autoUpdateDownloading = true;
      const { container, rerender } = render(<AutoUpdatePrompt />);
      expect(container).toBeEmptyDOMElement();

      // the backend reports the download started by the click the same way
      update.isInstalling = true;
      update.downloadProgress = { downloaded: 42, total: 100 };
      rerender(<AutoUpdatePrompt />);
      expect(screen.getByText("42%")).toBeInTheDocument();
      expect(screen.getByText("settings.updating")).toBeInTheDocument();
    });

    it("sends portable and package installs to the download page", async () => {
      update.autoUpdateSupported = false;
      const { container, rerender } = render(<AutoUpdatePrompt />);
      expect(
        screen.getByText("luchikey.updatePrompt.manualBody"),
      ).toBeInTheDocument();

      api.openPortableUpdateDownload.mockRejectedValueOnce(new Error("x"));
      await userEvent.click(
        screen.getByText("luchikey.updatePrompt.openDownload"),
      );
      expect(api.installUpdateAndRestart).not.toHaveBeenCalled();
      expect(api.openPortableUpdateDownload).toHaveBeenCalledWith("4.1.0");
      await waitFor(() =>
        expect(api.openExternal).toHaveBeenCalledWith(
          expect.stringMatching(/^https:\/\//),
        ),
      );
      rerender(<AutoUpdatePrompt />);
      expect(container).toBeEmptyDOMElement();
    });

    it("stays away once dismissed", async () => {
      const { container, rerender } = render(<AutoUpdatePrompt />);
      await userEvent.click(screen.getByText("autoUpdate.later"));
      rerender(<AutoUpdatePrompt />);
      expect(container).toBeEmptyDOMElement();
    });
  });

  it("asks before installing and warns when routing is in use", () => {
    update.readyUpdate = { version: "4.1.0" };
    update.routingInUse = true;
    render(<AutoUpdatePrompt />);

    expect(screen.getByText("autoUpdate.readyTitle:4.1.0")).toBeInTheDocument();
    expect(screen.getByText("autoUpdate.readyBodyRouting")).toBeInTheDocument();
    expect(api.installUpdateAndRestart).not.toHaveBeenCalled();
  });

  it("installs only when the user confirms", async () => {
    update.readyUpdate = { version: "4.1.0" };
    render(<AutoUpdatePrompt />);

    await userEvent.click(screen.getByText("autoUpdate.installNow"));
    expect(api.installUpdateAndRestart).toHaveBeenCalledTimes(1);
  });

  it("'Later' hides the prompt for that version via unified UpdateContext", async () => {
    update.readyUpdate = { version: "4.1.0" };
    const { container, rerender } = render(<AutoUpdatePrompt />);

    await userEvent.click(screen.getByText("autoUpdate.later"));
    rerender(<AutoUpdatePrompt />);
    expect(container).toBeEmptyDOMElement();
    expect(update.dismissUpdate).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(DISMISSED_KEY)).toBe("4.1.0");

    // 之后下好了更新的版本，照样再问
    update.readyUpdate = { version: "4.1.1" };
    update.isDismissed = false;
    rerender(<AutoUpdatePrompt />);
    await waitFor(() =>
      expect(
        screen.getByText("autoUpdate.readyTitle:4.1.1"),
      ).toBeInTheDocument(),
    );
  });

  it("shows download percentage while installing and clears progress when install fails or update disappears", async () => {
    update.readyUpdate = { version: "4.1.0" };
    update.downloadProgress = { downloaded: 42, total: 100 };
    let resolveInstall: (v: boolean) => void = () => {};
    api.installUpdateAndRestart.mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveInstall = resolve;
      }),
    );

    const { rerender } = render(<AutoUpdatePrompt />);
    await userEvent.click(screen.getByText("autoUpdate.installNow"));
    rerender(<AutoUpdatePrompt />);
    expect(screen.getByText("settings.updating")).toBeInTheDocument();
    expect(screen.getByText("42%")).toBeInTheDocument();

    resolveInstall(false);
    await waitFor(() => {
      expect(update.clearUpdate).toHaveBeenCalledTimes(1);
      expect(update.clearDownloadProgress).toHaveBeenCalledTimes(1);
    });

    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      update.downloadProgress = { downloaded: 70, total: 100 };
      api.installUpdateAndRestart.mockRejectedValueOnce("network down");
      rerender(<AutoUpdatePrompt />);
      await userEvent.click(screen.getByText("autoUpdate.installNow"));
      await waitFor(() => {
        expect(toastMock.error).toHaveBeenCalledWith(
          "autoUpdate.installFailed",
          expect.objectContaining({ description: "network down" }),
        );
        expect(update.clearDownloadProgress).toHaveBeenCalledTimes(2);
        expect(update.refreshAutoUpdate).toHaveBeenCalled();
        expect(update.isInstalling).toBe(false);
      });

      // 失败提示里能直接打开下载页；后端打不开时退回用浏览器打开固定地址
      const { action } = toastMock.error.mock.calls.at(-1)![1];
      expect(action.label).toBe("luchikey.about.getNewVersion");
      action.onClick();
      expect(invokeMock).toHaveBeenCalledWith("check_for_updates");
      expect(api.openExternal).not.toHaveBeenCalled();
      invokeMock.mockRejectedValueOnce(new Error("no browser"));
      action.onClick();
      await waitFor(() =>
        expect(api.openExternal).toHaveBeenCalledWith(
          expect.stringMatching(/^https:\/\//),
        ),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("stays hidden on the about section and dismisses on Escape when idle", async () => {
    update.readyUpdate = { version: "4.1.0" };
    const { container, rerender } = render(<AutoUpdatePrompt hidden />);
    expect(container).toBeEmptyDOMElement();

    rerender(<AutoUpdatePrompt hidden={false} />);
    expect(screen.getByText("autoUpdate.installNow")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(update.dismissUpdate).toHaveBeenCalledTimes(1);
  });

  it("ignores Escape while body scroll is locked or focus is inside a text input", async () => {
    update.readyUpdate = { version: "4.1.0" };
    render(
      <div>
        <input aria-label="search" />
        <AutoUpdatePrompt />
      </div>,
    );

    const input = screen.getByRole("textbox", { name: "search" });
    await userEvent.click(input);
    await userEvent.keyboard("{Escape}");
    expect(update.dismissUpdate).not.toHaveBeenCalled();

    input.blur();
    document.body.style.overflow = "hidden";
    try {
      await userEvent.keyboard("{Escape}");
      expect(update.dismissUpdate).not.toHaveBeenCalled();
    } finally {
      document.body.style.overflow = "";
    }

    await userEvent.keyboard("{Escape}");
    expect(update.dismissUpdate).toHaveBeenCalledTimes(1);
  });

  it("hides while a modal dialog or alertdialog is open and requires secondary confirmation when activeConnections > 0", async () => {
    update.readyUpdate = { version: "4.1.0" };
    update.activeConnections = 2;

    const modal = document.createElement("div");
    modal.setAttribute("role", "alertdialog");
    modal.setAttribute("data-state", "open");
    document.body.appendChild(modal);

    try {
      render(<AutoUpdatePrompt />);
      expect(screen.queryByText("autoUpdate.installNow")).toBeNull();

      modal.remove();
      await waitFor(() =>
        expect(screen.getByText("autoUpdate.installNow")).toBeInTheDocument(),
      );

      await userEvent.click(screen.getByText("autoUpdate.installNow"));
      expect(api.installUpdateAndRestart).not.toHaveBeenCalled();
      expect(
        await screen.findByTestId("update-install-confirm-dialog"),
      ).toBeInTheDocument();

      await userEvent.click(
        screen.getByTestId("update-confirm-wait-and-restart"),
      );
      expect(api.installUpdateAndRestart).toHaveBeenCalledWith({
        waitForActive: true,
      });
    } finally {
      modal.remove();
    }
  });

  it("gates document.body MutationObserver strictly to wantsPrompt and disconnects when hidden or dismissed (A-4)", async () => {
    const observeSpy = vi.spyOn(MutationObserver.prototype, "observe");
    const disconnectSpy = vi.spyOn(MutationObserver.prototype, "disconnect");
    try {
      // 无更新时不得注册 MutationObserver
      const { rerender, unmount } = render(<AutoUpdatePrompt />);
      expect(observeSpy).not.toHaveBeenCalled();

      // 隐藏态 / 后台下载中 / 已收起时均不得注册
      update.updateInfo = { availableVersion: "4.1.0" };
      rerender(<AutoUpdatePrompt hidden />);
      expect(observeSpy).not.toHaveBeenCalled();

      update.autoUpdateDownloading = true;
      rerender(<AutoUpdatePrompt />);
      expect(observeSpy).not.toHaveBeenCalled();

      update.autoUpdateDownloading = false;
      update.isDismissed = true;
      rerender(<AutoUpdatePrompt />);
      expect(observeSpy).not.toHaveBeenCalled();

      // 仅当 wantsPrompt=true 时挂载至 document.body
      update.isDismissed = false;
      rerender(<AutoUpdatePrompt />);
      expect(observeSpy).toHaveBeenCalledTimes(1);
      expect(observeSpy).toHaveBeenCalledWith(
        document.body,
        expect.objectContaining({
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["role", "data-state"],
        }),
      );

      // 再次隐藏时应立即断开监听并重置 modalOpen 状态
      const disconnectsBefore = disconnectSpy.mock.calls.length;
      rerender(<AutoUpdatePrompt hidden />);
      expect(disconnectSpy.mock.calls.length).toBeGreaterThan(
        disconnectsBefore,
      );
      unmount();
    } finally {
      observeSpy.mockRestore();
      disconnectSpy.mockRestore();
    }
  });

  it("distinguishes Windows UAC_CANCELLED install failures and offers one-click restart recovery", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    update.readyUpdate = { version: "4.1.0" };
    api.installUpdateAndRestart.mockRejectedValueOnce(
      "UAC_CANCELLED: 用户取消了管理员授权",
    );

    try {
      render(<AutoUpdatePrompt />);
      await userEvent.click(screen.getByText("autoUpdate.installNow"));
      await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
      const [title, opts] = toastMock.error.mock.calls.at(-1)!;
      expect(title).toBe("luchikey.errors.updateUacCancelledTitle");
      expect(opts.description).toBe("用户取消了管理员授权");
      expect(opts.action.label).toBe("luchikey.errors.updateRestartToRecover");
      opts.action.onClick();
      expect(api.restartAppToRecover).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("shows live drain progress/countdown in confirm dialog and invokes control_update_drain cancel/force (C-03)", async () => {
    let resolveInstall!: (installed: boolean) => void;
    api.installUpdateAndRestart.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveInstall = resolve;
        }),
    );
    update.readyUpdate = { version: "4.1.0" };
    update.activeConnections = 2;

    const { rerender } = render(<AutoUpdatePrompt />);
    await userEvent.click(screen.getByText("autoUpdate.installNow"));
    expect(
      await screen.findByTestId("update-install-confirm-dialog"),
    ).toBeInTheDocument();

    await userEvent.click(
      screen.getByTestId("update-confirm-wait-and-restart"),
    );
    expect(api.installUpdateAndRestart).toHaveBeenCalledWith({
      waitForActive: true,
    });

    // Simulate backend update-drain-progress tick (1 active request, 12s elapsed of 180s timeout => 168s remaining)
    update.drainProgress = {
      activeRequests: 1,
      elapsedSecs: 12,
      timeoutSecs: 180,
    };
    rerender(<AutoUpdatePrompt />);

    expect(screen.getByTestId("update-drain-status")).toHaveTextContent(
      "luchikey.errors.updateDrainProgress:1:168",
    );

    // Click "立即安装" (force) -> invoke("control_update_drain", { action: "force" })
    await userEvent.click(screen.getByTestId("update-drain-force"));
    expect(invokeMock).toHaveBeenCalledWith("control_update_drain", {
      action: "force",
    });

    // Click "取消等待" (cancel) -> invoke("control_update_drain", { action: "cancel" })
    // and when backend restores PENDING and returns Ok(false), clearUpdate MUST NOT wipe the ready update!
    await userEvent.click(screen.getByTestId("update-drain-cancel"));
    expect(invokeMock).toHaveBeenCalledWith("control_update_drain", {
      action: "cancel",
    });

    resolveInstall(false);
    await waitFor(() => {
      expect(update.setIsInstalling).toHaveBeenCalledWith(false);
      expect(update.refreshAutoUpdate).toHaveBeenCalled();
    });
    expect(update.clearUpdate).not.toHaveBeenCalled();
  });

  it("renders inline drain countdown and cancel/force actions in floating card when drainProgress is active", async () => {
    update.readyUpdate = { version: "4.1.0" };
    update.drainProgress = {
      activeRequests: 3,
      elapsedSecs: 30,
      timeoutSecs: 180,
    };

    render(<AutoUpdatePrompt />);
    expect(screen.getByTestId("update-prompt-drain-status")).toHaveTextContent(
      "luchikey.errors.updateDrainProgress:3:150",
    );

    await userEvent.click(screen.getByTestId("update-prompt-drain-force"));
    expect(invokeMock).toHaveBeenCalledWith("control_update_drain", {
      action: "force",
    });

    await userEvent.click(screen.getByTestId("update-prompt-drain-cancel"));
    expect(invokeMock).toHaveBeenCalledWith("control_update_drain", {
      action: "cancel",
    });
  });
});
