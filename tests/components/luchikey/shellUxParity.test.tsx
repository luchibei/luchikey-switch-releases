import { StrictMode } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import crypto from "node:crypto";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../utils/testQueryClient";

const { settingsApiMock, trayPanelApiMock, updateMock } = vi.hoisted(() => ({
  settingsApiMock: {
    get: vi.fn(),
    save: vi.fn(),
    completeInitialSetup: vi.fn().mockResolvedValue(false),
    openExternal: vi.fn().mockResolvedValue(undefined),
    openPortableUpdateDownload: vi.fn().mockResolvedValue(undefined),
  },
  trayPanelApiMock: {
    state: vi.fn(),
    placement: vi.fn(),
    layout: vi.fn().mockResolvedValue(undefined),
    hide: vi.fn().mockResolvedValue(undefined),
    action: vi.fn().mockResolvedValue(undefined),
  },
  updateMock: {
    hasUpdate: true,
    updateInfo: { availableVersion: "1.0.16", notes: "Fix notes" },
    isChecking: false,
    error: null as string | null,
    isDismissed: false,
    autoUpdateSupported: false,
    autoUpdateDownloading: false,
    isInstalling: false,
    setIsInstalling: vi.fn(),
    readyUpdate: null,
    downloadProgress: null,
    checkUpdate: vi.fn().mockResolvedValue(true),
    resetDismiss: vi.fn(),
    clearUpdate: vi.fn(),
    clearDownloadProgress: vi.fn(),
    refreshAutoUpdate: vi.fn().mockResolvedValue(undefined),
    startAutoDownload: vi.fn().mockResolvedValue(undefined),
    dismissUpdate: vi.fn(),
    routingInUse: false,
  },
}));

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn().mockResolvedValue("1.0.15"),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("@/lib/api/settings", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/api/settings")>(
      "@/lib/api/settings",
    );
  return {
    ...actual,
    settingsApi: {
      ...actual.settingsApi,
      ...settingsApiMock,
    },
  };
});

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    settingsApi: {
      ...actual.settingsApi,
      ...settingsApiMock,
    },
  };
});

vi.mock("@/contexts/UpdateContext", () => ({
  useUpdate: () => updateMock,
  useOptionalUpdate: () => updateMock,
  useUpdateDownloadProgress: () => null,
  useUpdateActiveConnections: () => 0,
}));

vi.mock("@/components/luchikey/account/queries", () => ({
  useGatewaySettings: () => ({ data: undefined }),
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useOptionalRelayAccount: () => null,
}));

vi.mock("@/tray-panel/api", async () => {
  const actual =
    await vi.importActual<typeof import("@/tray-panel/api")>(
      "@/tray-panel/api",
    );
  return {
    ...actual,
    trayPanelApi: trayPanelApiMock,
  };
});

vi.mock("@/tray-panel/usePanelTheme", () => ({
  usePanelTheme: () => ({ dark: false, explicit: false }),
}));

import { APP_IDS } from "@/config/appSpecs";
import { useMountedRef } from "@/hooks/useMountedRef";
import { FirstRunNoticeDialog } from "@/components/FirstRunNoticeDialog";
import { EditionAboutSection } from "@/components/luchikey/EditionAboutSection";
import { TrayPanel } from "@/tray-panel/TrayPanel";

function renderWithQuery(ui: React.ReactNode) {
  const client = createTestQueryClient();
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle("en", "translation", EDITION_MESSAGES.en, true, true);
});

beforeEach(() => {
  vi.clearAllMocks();
  updateMock.hasUpdate = true;
  updateMock.autoUpdateSupported = false;
  trayPanelApiMock.placement.mockResolvedValue({
    seq: 1,
    platform: "windows",
    scaleFactor: 1,
    side: "right",
    edge: "top",
    boundsTop: 0,
    boundsBottom: 800,
    mainWidth: 320,
    subWidth: 280,
    gap: 8,
    radius: 12,
    layout: "floating",
    glass: "frosted",
    texts: {
      switchProvider: "切换供应商",
      searchPlaceholder: "搜索",
      inUse: "当前使用",
      noMatch: "无匹配",
      openMain: "打开主窗口",
      quit: "退出",
      settings: "设置",
      lightweightMode: "轻量模式",
      openPanel: "打开面板",
      configTab: "配置",
      usageTab: "用量",
      resetsIn: "{when}",
      durationDays: "{n}天",
      durationHours: "{n}小时",
      durationMinutes: "{n}分钟",
      durationSep: "",
      resetCredits: "{count}",
    },
  });
});

describe("shellUxParity", () => {
  it("keeps HTML inline FOUC script SHA-256 aligned with tauri.conf.json CSP", () => {
    const tauriConf = JSON.parse(
      readFileSync(resolve(process.cwd(), "src-tauri/tauri.conf.json"), "utf8"),
    );
    const csp: string = tauriConf.app.security.csp;
    const expectedMatch = csp.match(/'sha256-([^']+)'/);
    expect(expectedMatch).not.toBeNull();
    const expectedHash = expectedMatch![1];

    for (const file of ["src/index.html", "src/tray-panel.html"]) {
      const html = readFileSync(resolve(process.cwd(), file), "utf8");
      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      expect(scriptMatch).not.toBeNull();
      const actualHash = crypto
        .createHash("sha256")
        .update(scriptMatch![1], "utf8")
        .digest("base64");
      expect(actualHash).toBe(expectedHash);
    }
  });

  it("useMountedRef stays true under React StrictMode double-invocation", () => {
    const holder: { ref: { current: boolean } | null } = { ref: null };
    function Probe() {
      holder.ref = useMountedRef();
      return null;
    }
    const { unmount } = render(
      <StrictMode>
        <Probe />
      </StrictMode>,
    );
    expect(holder.ref?.current).toBe(true);
    unmount();
    expect(holder.ref?.current).toBe(false);
  });

  it("EditionAboutSection shows download-page label and Linux manual hint when !autoUpdateSupported", async () => {
    const uaSpy = vi
      .spyOn(window.navigator, "userAgent", "get")
      .mockReturnValue("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36");
    try {
      renderWithQuery(<EditionAboutSection isPortable={false} />);
      expect(
        await screen.findByRole("button", { name: /前往下载 v1\.0\.16/ }),
      ).toBeInTheDocument();
      expect(screen.getByText(/\.deb|\.tar\.gz/)).toBeInTheDocument();
    } finally {
      uaSpy.mockRestore();
    }
  });

  it("FirstRunNoticeDialog dismisses immediately even when settings save fails", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const user = userEvent.setup();
    localStorage.setItem(
      "cc-switch-cache:installed-apps",
      JSON.stringify(Object.fromEntries(APP_IDS.map((id) => [id, false]))),
    );
    settingsApiMock.get.mockResolvedValue({
      firstRunNoticeConfirmed: false,
      onboardingTourSeen: undefined,
    });
    settingsApiMock.save.mockRejectedValueOnce(new Error("EACCES: read-only"));

    try {
      renderWithQuery(<FirstRunNoticeDialog />);

      const skipBtn = await screen.findByRole("button", {
        name: /跳过|Skip|tutorial\.skip/i,
      });
      await user.click(skipBtn);

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(settingsApiMock.save).toHaveBeenCalledTimes(1);
      });
    } finally {
      localStorage.removeItem("cc-switch-cache:installed-apps");
      consoleError.mockRestore();
    }
  });

  it("TrayPanel shows retry button instead of infinite spinner on cold load failure without raw i18n keys", async () => {
    trayPanelApiMock.state.mockRejectedValueOnce(new Error("DB busy"));

    renderWithQuery(<TrayPanel />);

    const alert = await screen.findByTestId("tray-panel-error");
    expect(alert).toHaveTextContent("DB busy");
    expect(
      screen.getByRole("button", { name: /^(重试|重試|Retry)$/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toHaveAttribute(
      "aria-label",
      "trayPanel.tabsLabel",
    );
  });
});
