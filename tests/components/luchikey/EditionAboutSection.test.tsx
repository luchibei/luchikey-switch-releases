import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { EDITION } from "@/config/edition";

const settingsApi = vi.hoisted(() => ({
  openExternal: vi.fn(),
  installUpdateAndRestart: vi.fn(),
  openPortableUpdateDownload: vi.fn(),
  checkUpdates: vi.fn(),
}));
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
        routingInUse: boolean;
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
const publicSettingsState = vi.hoisted(() => ({
  docUrl: null as string | null,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  settingsApi,
  providersApi,
  relayConsoleApi,
}));
vi.mock("@/contexts/UpdateContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/contexts/UpdateContext")>()),
  useOptionalUpdate: () => updateState.value,
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.0" }));
vi.mock("@/components/luchikey/account/queries", () => ({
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
  updateState.value = undefined;
  settingsApi.openExternal.mockReset().mockResolvedValue(undefined);
  settingsApi.installUpdateAndRestart.mockReset().mockResolvedValue(true);
  settingsApi.openPortableUpdateDownload
    .mockReset()
    .mockResolvedValue(undefined);
  settingsApi.checkUpdates.mockReset().mockResolvedValue(undefined);
  providersApi.updateTrayMenu.mockReset().mockResolvedValue(undefined);
  relayConsoleApi.open.mockReset().mockResolvedValue(undefined);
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

  it.each([
    ["获取新版本", "https://static.luchikey.com/luchikey-switch/"],
    ["接口文档", "https://sub2api.luchikey.com/api-docs"],
  ])("opens %s at %s, never an upstream download", async (name, url) => {
    const user = userEvent.setup();
    render(<EditionAboutSection isPortable={false} />);

    await user.click(screen.getByRole("button", { name }));

    expect(settingsApi.openExternal).toHaveBeenCalledWith(url);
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
    expect(
      screen.getByText(
        (EDITION_MESSAGES.zh.settings as Record<string, string>)
          .portableUpdateHint,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "settings.updateTo" }));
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
        screen.getByRole("button", { name: "settings.updateTo" }),
      );
      expect(settingsApi.openPortableUpdateDownload).toHaveBeenCalledWith(
        "1.0.4",
      );
    } finally {
      spy.mockRestore();
    }
  });
});
