import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { EDITION } from "@/config/edition";

const settingsApi = vi.hoisted(() => ({
  openExternal: vi.fn(),
  installUpdateAndRestart: vi.fn(),
  restartAppToRecover: vi.fn(),
  openPortableUpdateDownload: vi.fn(),
  checkUpdates: vi.fn(),
}));
const tauriInvoke = vi.hoisted(() => vi.fn());
const providersApi = vi.hoisted(() => ({
  updateTrayMenu: vi.fn(),
}));
const updateState = vi.hoisted(() => ({
  value: undefined as
    | {
        hasUpdate: boolean;
        updateInfo: {
          currentVersion: string;
          availableVersion: string;
          notes?: string;
        } | null;
        isChecking: boolean;
        error: string | null;
        isDismissed: boolean;
        dismissUpdate: () => void;
        checkUpdate: () => Promise<boolean>;
        resetDismiss: () => void;
        clearUpdate: () => void;
        readyUpdate: { version: string; notes?: string | null } | null;
        autoUpdateSupported: boolean;
        selfInstallBlockReason?: string | null;
        routingInUse: boolean;
        activeConnections?: number;
        autoUpdateDownloading: boolean;
        downloadProgress: { downloaded: number; total?: number | null } | null;
        refreshAutoUpdate: () => Promise<void>;
        startAutoDownload: () => Promise<void>;
      }
    | undefined,
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
const relayConsoleApi = vi.hoisted(() => ({
  open: vi.fn(),
  clearData: vi.fn(),
}));
const guideOpener = vi.hoisted(() => ({
  openDesktopGuide: vi.fn(),
}));
const publicSettingsState = vi.hoisted(() => ({
  docUrl: null as string | null,
}));
const relayAccountState = vi.hoisted(() => ({
  value: { signedIn: false } as { signedIn: boolean } | null,
}));
const versionState = vi.hoisted(() => ({
  value: "1.0.0" as string,
}));
const downloadProgressOverride = vi.hoisted(() => ({
  value: undefined as
    | { downloaded: number; total?: number | null }
    | null
    | undefined,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  settingsApi,
  providersApi,
  relayConsoleApi,
}));
vi.mock("@/lib/backgroundTaskNotice", () => ({
  notifyBackgroundTaskFailed: vi.fn(),
}));
vi.mock("@/contexts/UpdateContext", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/contexts/UpdateContext")>();
  return {
    ...actual,
    useOptionalUpdate: () => updateState.value,
    useUpdateDownloadProgress: () => {
      const liveProgress = actual.useUpdateDownloadProgress();
      return downloadProgressOverride.value !== undefined
        ? downloadProgressOverride.value
        : liveProgress;
    },
    useUpdateActiveConnections: () =>
      updateState.value?.activeConnections ??
      actual.useUpdateActiveConnections(),
  };
});
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/components/luchikey/guide", () => ({
  openDesktopGuide: guideOpener.openDesktopGuide,
}));
vi.mock("@tauri-apps/api/app", () => ({
  getVersion: async () => versionState.value,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: tauriInvoke,
}));
vi.mock(
  "@/components/luchikey/account/RelayAccountProvider",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/luchikey/account/RelayAccountProvider")
    >()),
    useOptionalRelayAccount: () => relayAccountState.value as any,
  }),
);
vi.mock("@/components/luchikey/account/queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/luchikey/account/queries")
  >()),
  useGatewaySettings: () => ({
    data: publicSettingsState.docUrl
      ? { docUrl: publicSettingsState.docUrl }
      : undefined,
  }),
  usePublicSettings: () => ({
    data: publicSettingsState.docUrl
      ? { docUrl: publicSettingsState.docUrl }
      : undefined,
  }),
  useLoginAgreement: () => ({
    data: {
      enabled: true,
      mode: "checkbox",
      revision: "v1",
      updatedAt: "2026-03-31",
      documents: [{ id: "terms", title: "服务条款", contentMd: "## 条款" }],
    },
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

import {
  EditionAboutSection,
  safeDocUrl,
} from "@/components/luchikey/EditionAboutSection";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  publicSettingsState.docUrl = null;
  relayAccountState.value = { signedIn: false };
  versionState.value = "1.0.0";
  updateState.value = undefined;
  tauriInvoke.mockReset().mockResolvedValue(true);
  settingsApi.openExternal.mockReset().mockResolvedValue(undefined);
  settingsApi.installUpdateAndRestart.mockReset().mockResolvedValue(true);
  settingsApi.restartAppToRecover.mockReset().mockResolvedValue(undefined);
  settingsApi.openPortableUpdateDownload
    .mockReset()
    .mockResolvedValue(undefined);
  settingsApi.checkUpdates.mockReset().mockResolvedValue(undefined);
  providersApi.updateTrayMenu.mockReset().mockResolvedValue(undefined);
  relayConsoleApi.open.mockReset().mockResolvedValue(undefined);
  guideOpener.openDesktopGuide.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("EditionAboutSection", () => {
  it("shows this edition's name and version", async () => {
    render(<EditionAboutSection isPortable={false} />);

    expect(screen.getByText("LuchiKey")).toBeInTheDocument();
    expect(await screen.findByText(/v1\.0\.0/)).toBeInTheDocument();
    expect(
      screen.queryByText("本版本不自动更新，新版本请从官网获取。"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("settings.portableMode")).not.toBeInTheDocument();
  });

  it("marks the portable build", () => {
    render(<EditionAboutSection isPortable />);

    expect(screen.getByText("settings.portableMode")).toBeInTheDocument();
  });

  it("credits the open-source project it is built on", async () => {
    const user = userEvent.setup();
    render(<EditionAboutSection isPortable={false} />);

    // 上游的名字从常量取：这行不写字面量，品牌改写脚本就不会动它
    expect(
      screen.getByText(
        `基于开源项目 ${EDITION.upstreamName}（MIT License，© Jason Young）构建，感谢原作者与社区。`,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "查看开源项目" }));

    expect(settingsApi.openExternal).toHaveBeenCalledWith(
      "https://github.com/farion1231/cc-switch",
    );
  });

  it("opens 接口文档 at https://luchikeyai.com/api-docs", async () => {
    const user = userEvent.setup();
    render(<EditionAboutSection isPortable={false} />);

    await user.click(screen.getByRole("button", { name: "接口文档" }));

    expect(settingsApi.openExternal).toHaveBeenCalledWith(
      "https://luchikeyai.com/api-docs",
    );
  });

  it("invokes check_for_updates for 获取新版本 and falls back to openExternal on failure", async () => {
    const user = userEvent.setup();
    render(<EditionAboutSection isPortable={false} />);

    await user.click(screen.getByRole("button", { name: "获取新版本" }));
    expect(tauriInvoke).toHaveBeenCalledWith("check_for_updates");
    expect(settingsApi.openExternal).not.toHaveBeenCalled();

    tauriInvoke.mockRejectedValueOnce(new Error("unavailable"));
    await user.click(screen.getByRole("button", { name: "获取新版本" }));
    await waitFor(() =>
      expect(settingsApi.openExternal).toHaveBeenCalledWith(
        "https://static.luchikey.com/luchikey-switch/",
      ),
    );
  });

  it.each([
    ["控制台", "/dashboard"],
    ["去控制台获取 Key", "/keys"],
    ["使用教程", "/tutorial"],
  ])("opens %s in the app's console window at %s", async (name, path) => {
    const user = userEvent.setup();
    render(<EditionAboutSection isPortable={false} />);

    await user.click(screen.getByRole("button", { name }));

    expect(relayConsoleApi.open).toHaveBeenCalledWith(path, "LuchiKey 控制台");
    expect(settingsApi.openExternal).not.toHaveBeenCalled();
  });

  it("opens the in-app desktop guide from 桌面端使用教程 button", async () => {
    const user = userEvent.setup();
    render(<EditionAboutSection isPortable={false} />);

    await user.click(screen.getByRole("button", { name: "桌面端使用教程" }));

    expect(guideOpener.openDesktopGuide).toHaveBeenCalledTimes(1);
    expect(relayConsoleApi.open).not.toHaveBeenCalled();
    expect(settingsApi.openExternal).not.toHaveBeenCalled();
  });

  it("uses publicSettings.docUrl when valid https and falls back otherwise", async () => {
    expect(safeDocUrl("https://docs.luchikey.com/guide")).toBe(
      "https://docs.luchikey.com/guide",
    );
    expect(safeDocUrl("http://evil.example/guide")).toBe(EDITION.docsUrl);
    expect(safeDocUrl("javascript:alert(1)")).toBe(EDITION.docsUrl);
    expect(safeDocUrl("not a url")).toBe(EDITION.docsUrl);

    publicSettingsState.docUrl = "https://docs.luchikey.com/guide";
    const user = userEvent.setup();
    render(<EditionAboutSection isPortable={false} />);

    await user.click(screen.getByRole("button", { name: "接口文档" }));
    expect(settingsApi.openExternal).toHaveBeenCalledWith(
      "https://docs.luchikey.com/guide",
    );
  });

  it("shows an error toast instead of leaking rejection when external launch fails", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    settingsApi.openExternal.mockRejectedValue(new Error("no browser found"));
    const user = userEvent.setup();
    try {
      render(<EditionAboutSection isPortable={false} />);
      await user.click(screen.getByRole("button", { name: "接口文档" }));
      expect(toast.error).toHaveBeenCalledWith("no browser found");
    } finally {
      spy.mockRestore();
    }
  });

  it("checks for updates and notifies when already up to date", async () => {
    const checkUpdate = vi.fn().mockResolvedValue(false);
    updateState.value = {
      hasUpdate: false,
      updateInfo: null,
      isChecking: false,
      error: null,
      isDismissed: false,
      dismissUpdate: vi.fn(),
      checkUpdate,
      resetDismiss: vi.fn(),
      clearUpdate: vi.fn(),
      readyUpdate: null,
      autoUpdateSupported: true,
      routingInUse: false,
      autoUpdateDownloading: false,
      downloadProgress: null,
      refreshAutoUpdate: vi.fn().mockResolvedValue(undefined),
      startAutoDownload: vi.fn().mockResolvedValue(undefined),
    };
    const user = userEvent.setup();
    render(<EditionAboutSection isPortable={false} />);

    await user.click(
      screen.getByRole("button", { name: "settings.checkForUpdates" }),
    );
    expect(checkUpdate).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith("settings.upToDate", {
      closeButton: true,
    });
  });

  it("installs update in place or opens portable download when an update exists", async () => {
    const resetDismiss = vi.fn();
    updateState.value = {
      hasUpdate: true,
      updateInfo: {
        currentVersion: "1.0.0",
        availableVersion: "1.0.1",
        notes: "Release 1.0.1",
      },
      isChecking: false,
      error: null,
      isDismissed: false,
      dismissUpdate: vi.fn(),
      checkUpdate: vi.fn().mockResolvedValue(true),
      resetDismiss,
      clearUpdate: vi.fn(),
      readyUpdate: { version: "1.0.1" },
      autoUpdateSupported: true,
      routingInUse: false,
      autoUpdateDownloading: false,
      downloadProgress: null,
      refreshAutoUpdate: vi.fn().mockResolvedValue(undefined),
      startAutoDownload: vi.fn().mockResolvedValue(undefined),
    };
    const user = userEvent.setup();
    const { rerender } = render(
      <EditionAboutSection isPortable={false} autoUpdateEnabled />,
    );

    expect(screen.getByText("Release 1.0.1")).toBeInTheDocument();
    expect(screen.getByText("autoUpdate.downloadedInline")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "settings.updateTo" }));
    expect(resetDismiss).toHaveBeenCalledTimes(1);
    expect(settingsApi.installUpdateAndRestart).toHaveBeenCalledTimes(1);

    rerender(<EditionAboutSection isPortable />);
    const isLinuxEnv =
      typeof navigator !== "undefined" &&
      /linux/i.test(navigator.userAgent || navigator.platform || "");
    const expectedPortableHint = isLinuxEnv
      ? (EDITION_MESSAGES.zh.settings as Record<string, string>)
          .portableUpdateHintLinux
      : (EDITION_MESSAGES.zh.settings as Record<string, string>)
          .portableUpdateHint;
    expect(screen.getByText(expectedPortableHint)).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", {
        name: /前往下载 v1\.0\.1|settings\.goToDownloadVersion/,
      }),
    );
    expect(settingsApi.openPortableUpdateDownload).toHaveBeenCalledWith(
      "1.0.1",
    );
  });

  it("saves autoUpdateEnabled toggle and triggers background download", async () => {
    const refreshAutoUpdate = vi.fn().mockResolvedValue(undefined);
    const startAutoDownload = vi.fn().mockResolvedValue(undefined);
    const onAutoSave = vi.fn().mockResolvedValue(true);
    updateState.value = {
      hasUpdate: false,
      updateInfo: null,
      isChecking: false,
      error: null,
      isDismissed: false,
      dismissUpdate: vi.fn(),
      checkUpdate: vi.fn().mockResolvedValue(false),
      resetDismiss: vi.fn(),
      clearUpdate: vi.fn(),
      readyUpdate: null,
      autoUpdateSupported: true,
      routingInUse: false,
      autoUpdateDownloading: false,
      downloadProgress: null,
      refreshAutoUpdate,
      startAutoDownload,
    };
    const user = userEvent.setup();
    render(
      <EditionAboutSection
        isPortable={false}
        autoUpdateEnabled={false}
        onAutoSave={onAutoSave}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "autoUpdate.toggle" }));
    expect(onAutoSave).toHaveBeenCalledWith({ autoUpdateEnabled: true });
    expect(refreshAutoUpdate).toHaveBeenCalledTimes(1);
    expect(providersApi.updateTrayMenu).toHaveBeenCalledTimes(1);
    expect(startAutoDownload).toHaveBeenCalledTimes(1);
  });

  it("shows installFailed toast without auto-opening browser on error, handles !autoUpdateSupported, clears withdrawn updates, and supports recheck", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const clearUpdate = vi.fn();
    const checkUpdate = vi.fn().mockResolvedValue(false);
    settingsApi.installUpdateAndRestart.mockRejectedValueOnce(
      new Error("sig mismatch"),
    );
    updateState.value = {
      hasUpdate: true,
      updateInfo: {
        currentVersion: "1.0.0",
        availableVersion: "1.0.4",
      },
      isChecking: false,
      error: null,
      isDismissed: false,
      dismissUpdate: vi.fn(),
      checkUpdate,
      resetDismiss: vi.fn(),
      clearUpdate,
      readyUpdate: { version: "1.0.4" },
      autoUpdateSupported: true,
      routingInUse: false,
      autoUpdateDownloading: false,
      downloadProgress: { downloaded: 50, total: 100 },
      refreshAutoUpdate: vi.fn().mockResolvedValue(undefined),
      startAutoDownload: vi.fn().mockResolvedValue(undefined),
    };
    const user = userEvent.setup();
    try {
      const { rerender } = render(<EditionAboutSection isPortable={false} />);

      await user.click(
        screen.getByRole("button", { name: "settings.updateTo" }),
      );
      expect(toast.error).toHaveBeenCalledWith("autoUpdate.installFailed", {
        description: "sig mismatch",
        closeButton: true,
      });
      expect(settingsApi.checkUpdates).not.toHaveBeenCalled();
      expect(settingsApi.openExternal).not.toHaveBeenCalled();

      settingsApi.installUpdateAndRestart.mockResolvedValueOnce(false);
      await user.click(
        screen.getByRole("button", { name: "settings.updateTo" }),
      );
      expect(clearUpdate).toHaveBeenCalledTimes(1);

      await user.click(
        screen.getByRole("button", { name: "settings.checkForUpdates" }),
      );
      expect(checkUpdate).toHaveBeenCalledTimes(1);
      expect(clearUpdate).toHaveBeenCalledTimes(2);

      updateState.value = {
        ...updateState.value,
        autoUpdateSupported: false,
      };
      rerender(<EditionAboutSection isPortable={false} />);
      await user.click(
        screen.getByRole("button", {
          name: /前往下载 v1\.0\.4|settings\.goToDownloadVersion/,
        }),
      );
      expect(settingsApi.openPortableUpdateDownload).toHaveBeenCalledWith(
        "1.0.4",
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("hides console sign-out button when unauthenticated and prevents concurrent clicks when signed in", async () => {
    relayAccountState.value = { signedIn: false };
    const { rerender } = render(<EditionAboutSection isPortable={false} />);
    expect(
      screen.queryByRole("button", { name: "退出控制台登录" }),
    ).not.toBeInTheDocument();

    let resolveClear!: () => void;
    relayConsoleApi.clearData.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveClear = resolve;
        }),
    );
    relayAccountState.value = { signedIn: true };
    rerender(<EditionAboutSection isPortable={false} />);

    const signOutBtn = screen.getByRole("button", {
      name: "退出控制台登录",
    });
    const user = userEvent.setup();
    await user.click(signOutBtn);
    await waitFor(() => {
      expect(signOutBtn).toBeDisabled();
      expect(relayConsoleApi.clearData).toHaveBeenCalledTimes(1);
    });
    await user.click(signOutBtn);
    expect(relayConsoleApi.clearData).toHaveBeenCalledTimes(1);

    resolveClear();
    await waitFor(() => expect(signOutBtn).not.toBeDisabled());
  });

  it("renders multiline release notes with whitespace-pre-line, expands/collapses, disables while background downloading, shows updateError retry, and avoids v-prefix on unknown version", async () => {
    const checkUpdate = vi.fn().mockResolvedValue(false);
    updateState.value = {
      hasUpdate: true,
      updateInfo: {
        currentVersion: "1.0.5",
        availableVersion: "1.0.6",
        notes: "Line 1\nLine 2\nLine 3\nLine 4",
      },
      isChecking: false,
      error: null,
      isDismissed: false,
      dismissUpdate: vi.fn(),
      checkUpdate,
      resetDismiss: vi.fn(),
      clearUpdate: vi.fn(),
      readyUpdate: null,
      autoUpdateSupported: true,
      routingInUse: false,
      autoUpdateDownloading: true,
      downloadProgress: null,
      refreshAutoUpdate: vi.fn().mockResolvedValue(undefined),
      startAutoDownload: vi.fn().mockResolvedValue(undefined),
    };
    const user = userEvent.setup();
    const { rerender } = render(
      <EditionAboutSection isPortable={false} autoUpdateEnabled />,
    );

    const notesEl = screen.getByText(/Line 1/);
    expect(notesEl).toHaveClass("whitespace-pre-line");
    expect(notesEl).toHaveClass("line-clamp-3");
    await user.click(screen.getByRole("button", { name: "展开" }));
    expect(notesEl).not.toHaveClass("line-clamp-3");
    await user.click(screen.getByRole("button", { name: "common.collapse" }));
    expect(notesEl).toHaveClass("line-clamp-3");

    expect(
      screen.getByRole("button", { name: "settings.updating" }),
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "settings.checkForUpdates" }),
    ).not.toBeInTheDocument();

    downloadProgressOverride.value = { downloaded: 50, total: 100 };
    try {
      rerender(<EditionAboutSection isPortable={false} autoUpdateEnabled />);
      expect(
        screen.getByRole("button", { name: /settings\.updating.*50%/ }),
      ).toBeInTheDocument();
    } finally {
      downloadProgressOverride.value = undefined;
    }

    updateState.value = {
      ...updateState.value,
      hasUpdate: false,
      updateInfo: null,
      autoUpdateDownloading: false,
      error: "offline timeout",
    };
    rerender(<EditionAboutSection isPortable={false} />);
    expect(
      screen.getByText("settings.checkUpdateFailed: offline timeout"),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", {
        name: /前往下载页|settings\.openDownloadPage/,
      }),
    );
    expect(settingsApi.openExternal).toHaveBeenCalledWith(
      "https://static.luchikey.com/luchikey-switch/",
    );
    await user.click(screen.getByRole("button", { name: "common.retry" }));
    expect(checkUpdate).toHaveBeenCalledTimes(1);

    vi.resetModules();
    versionState.value = "";
    const freshMod = await import("@/components/luchikey/EditionAboutSection");
    render(<freshMod.EditionAboutSection isPortable={false} />);
    expect(await screen.findByText(/common\.unknown/)).toBeInTheDocument();
    expect(screen.queryByText(/vcommon\.unknown/)).not.toBeInTheDocument();
  });

  it("shows exact actionable guidance when macOS selfInstallBlockReason is provided", () => {
    const base = updateState.value!;
    updateState.value = {
      ...base,
      hasUpdate: true,
      autoUpdateSupported: false,
      selfInstallBlockReason: "mounted_dmg_volume",
      updateInfo: {
        currentVersion: "1.0.38",
        availableVersion: "1.0.39",
        notes: "Fixes",
      },
    };
    const { rerender } = render(<EditionAboutSection isPortable={false} />);
    expect(
      screen.getByText(/luchikey\.relayFlows\.manualUpdateHintMacDmg|只读 DMG/),
    ).toBeInTheDocument();

    updateState.value = {
      ...updateState.value,
      selfInstallBlockReason: "app_translocation",
    };
    rerender(<EditionAboutSection isPortable={false} />);
    expect(
      screen.getByText(
        /luchikey\.relayFlows\.manualUpdateHintMacTranslocation|App Translocation/,
      ),
    ).toBeInTheDocument();

    updateState.value = {
      ...updateState.value,
      selfInstallBlockReason: "bundle_parent_not_writable",
    };
    rerender(<EditionAboutSection isPortable={false} />);
    expect(
      screen.getByText(
        /luchikey\.relayFlows\.manualUpdateHintMacReadonly|无写入权限/,
      ),
    ).toBeInTheDocument();
  });

  it("clears stale installError on recheck and labels/retries recheck errors as check errors rather than install errors", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const checkUpdate = vi.fn().mockResolvedValue(true);
    settingsApi.installUpdateAndRestart.mockRejectedValueOnce(
      new Error("install broken"),
    );
    updateState.value = {
      hasUpdate: true,
      updateInfo: {
        currentVersion: "1.0.0",
        availableVersion: "1.0.2",
      },
      isChecking: false,
      error: null,
      isDismissed: false,
      dismissUpdate: vi.fn(),
      checkUpdate,
      resetDismiss: vi.fn(),
      clearUpdate: vi.fn(),
      readyUpdate: { version: "1.0.2" },
      autoUpdateSupported: true,
      routingInUse: false,
      autoUpdateDownloading: false,
      downloadProgress: null,
      refreshAutoUpdate: vi.fn().mockResolvedValue(undefined),
      startAutoDownload: vi.fn().mockResolvedValue(undefined),
    };
    const user = userEvent.setup();
    try {
      const { rerender } = render(<EditionAboutSection isPortable={false} />);

      await user.click(
        screen.getByRole("button", { name: "settings.updateTo" }),
      );
      const alertEl = screen.getByTestId("about-update-error");
      expect(alertEl).toHaveAttribute("role", "alert");
      expect(alertEl.className).toContain("bg-danger-soft");
      expect(alertEl.querySelector("svg")).not.toBeNull();
      expect(
        screen.getByText("autoUpdate.installFailed: install broken"),
      ).toBeInTheDocument();

      // 重新检查更新应先清掉旧 installError，且当 checkUpdate 报错时按检查失败展示并重试检查而非重试安装
      await user.click(
        screen.getByRole("button", { name: "settings.checkForUpdates" }),
      );
      expect(
        screen.queryByText("autoUpdate.installFailed: install broken"),
      ).toBeNull();

      updateState.value = {
        ...updateState.value,
        error: "manifest fetch failed",
      };
      rerender(<EditionAboutSection isPortable={false} />);
      expect(
        screen.getByText("settings.checkUpdateFailed: manifest fetch failed"),
      ).toBeInTheDocument();

      settingsApi.installUpdateAndRestart.mockClear();
      checkUpdate.mockClear();
      await user.click(screen.getByRole("button", { name: "common.retry" }));
      expect(checkUpdate).toHaveBeenCalledTimes(1);
      expect(settingsApi.installUpdateAndRestart).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("prompts for confirmation when activeConnections > 0 and offers restart recovery on UAC_CANCELLED failure", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    updateState.value = {
      hasUpdate: true,
      updateInfo: {
        currentVersion: "1.0.75",
        availableVersion: "1.0.76",
      },
      isChecking: false,
      error: null,
      isDismissed: false,
      dismissUpdate: vi.fn(),
      checkUpdate: vi.fn().mockResolvedValue(true),
      resetDismiss: vi.fn(),
      clearUpdate: vi.fn(),
      readyUpdate: { version: "1.0.76" },
      autoUpdateSupported: true,
      routingInUse: true,
      activeConnections: 2,
      autoUpdateDownloading: false,
      downloadProgress: null,
      refreshAutoUpdate: vi.fn().mockResolvedValue(undefined),
      startAutoDownload: vi.fn().mockResolvedValue(undefined),
    };
    settingsApi.installUpdateAndRestart.mockRejectedValueOnce(
      new Error("UAC_CANCELLED: canceled by user"),
    );
    const user = userEvent.setup();
    try {
      render(<EditionAboutSection isPortable={false} />);
      expect(
        screen.getByTestId("about-update-routing-hint"),
      ).toBeInTheDocument();

      const topUpdateBtn = screen.getByRole("button", {
        name: "settings.updateTo",
      });
      // 正常态顶部更新按钮为实心主 CTA
      expect(topUpdateBtn.className).toContain("bg-action");

      await user.click(topUpdateBtn);
      expect(settingsApi.installUpdateAndRestart).not.toHaveBeenCalled();
      const confirmDialog = await screen.findByTestId(
        "update-install-confirm-dialog",
      );
      expect(confirmDialog).toBeInTheDocument();
      // A-6: 弹窗宽度 max-w-[500px]，v7 按钮层级：取消 quiet / 立即重启 neutral+warning / 等待 solid
      expect(confirmDialog.className).toContain("max-w-[500px]");
      const cancelBtn = screen.getByRole("button", {
        name: /^(?:取消|common\.cancel)$/,
      });
      const restartNowBtn = screen.getByTestId("update-confirm-restart-now");
      const waitAndRestartBtn = screen.getByTestId(
        "update-confirm-wait-and-restart",
      );
      expect(cancelBtn.className).toContain("border-transparent");
      expect(cancelBtn.className).not.toContain("border-border-strong");
      expect(restartNowBtn.className).toContain("text-warning-text");
      expect(waitAndRestartBtn.className).toContain("bg-action");

      await user.click(waitAndRestartBtn);
      await waitFor(() =>
        expect(settingsApi.installUpdateAndRestart).toHaveBeenCalledWith({
          waitForActive: true,
        }),
      );
      expect(toast.error).toHaveBeenCalledWith(
        "已取消管理员授权，更新未安装",
        expect.objectContaining({
          action: expect.objectContaining({ label: "重启应用恢复" }),
        }),
      );
      const recoverBtn = await screen.findByTestId("about-restart-to-recover");
      // A-6: installNeedsRecovery=true 时顶部更新按钮降级为 neutral，仅保留底部「重启应用恢复」为唯一主 CTA
      expect(topUpdateBtn.className).toContain("bg-surface");
      expect(topUpdateBtn.className).not.toContain("bg-action");
      expect(recoverBtn.className).toContain("bg-action");

      // A-6: 错误条带 role="alert"、AlertTriangle 图标与语义底色，且 UAC 取消不强拼 autoUpdate.installFailed 前缀
      const alertEl = screen.getByTestId("about-update-error");
      expect(alertEl).toHaveAttribute("role", "alert");
      expect(alertEl.className).toContain("bg-warning-soft");
      expect(alertEl.querySelector("svg")).not.toBeNull();
      expect(alertEl).toHaveTextContent("已取消管理员授权，更新未安装");
      expect(alertEl).toHaveTextContent("canceled by user");
      expect(alertEl).not.toHaveTextContent("autoUpdate.installFailed");

      await user.click(recoverBtn);
      expect(settingsApi.restartAppToRecover).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});
