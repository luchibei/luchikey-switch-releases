import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { EDITION_MESSAGES, editionTranslation } from "@/i18n/brand";
import { createTestQueryClient } from "../../utils/testQueryClient";

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

const settingsApi = vi.hoisted(() => ({
  openExternal: vi.fn(),
  openPortableUpdateDownload: vi.fn(),
  installUpdateAndRestart: vi.fn(),
  checkUpdates: vi.fn(),
}));

const providersApi = vi.hoisted(() => ({
  getAll: vi.fn(),
  getCurrent: vi.fn(),
  updateTrayMenu: vi.fn().mockResolvedValue(undefined),
  getOpenCodeLiveProviderIds: vi.fn().mockResolvedValue([]),
}));

const trayPanelApi = vi.hoisted(() => ({
  state: vi.fn(),
  action: vi.fn(),
  layout: vi.fn().mockResolvedValue(undefined),
  hide: vi.fn().mockResolvedValue(undefined),
  ready: vi.fn().mockResolvedValue(undefined),
  placement: vi.fn().mockResolvedValue({
    seq: 1,
    platform: "windows",
    scaleFactor: 1,
    side: "right",
    edge: "bottom",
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
      inUse: "使用中",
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
      durationMinutes: "{n}分",
      durationSep: " ",
      resetCredits: "{count}",
    },
  }),
  openUsage: vi.fn(),
}));

const updateState = vi.hoisted(() => ({
  hasUpdate: true,
  updateInfo: { availableVersion: "2.0.0", notes: "" },
  checkUpdate: vi.fn(),
  resetDismiss: vi.fn(),
  isChecking: false,
  autoUpdateSupported: false,
  autoUpdateDownloading: false,
  readyUpdate: null,
  refreshAutoUpdate: vi.fn(),
  startAutoDownload: vi.fn(),
}));

vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/lib/api/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/providers")>();
  return {
    ...actual,
    providersApi,
  };
});
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    settingsApi,
    providersApi,
  };
});
vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn().mockResolvedValue("1.0.0"),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => undefined),
}));
vi.mock("@/contexts/UpdateContext", () => ({
  useUpdate: () => updateState,
  useOptionalUpdate: () => updateState,
  useUpdateDownloadProgress: () => null,
  useUpdateActiveConnections: () => 0,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useOptionalRelayAccount: () => null,
}));
vi.mock("@/components/luchikey/account/queries", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/components/luchikey/account/queries")
    >();
  return {
    ...actual,
    useGatewaySettings: () => ({ data: undefined }),
  };
});
vi.mock("@/tray-panel/api", () => ({
  CHANGED_EVENT: "tray-panel:changed",
  GLASS_EVENT: "tray-panel:glass",
  HIDE_EVENT: "tray-panel:hide",
  SHOW_EVENT: "tray-panel:show",
  trayPanelApi,
}));
vi.mock("@/tray-panel/usePanelTheme", () => ({
  usePanelTheme: () => ({ dark: false, explicit: false }),
}));

import { QuotaLines } from "@/components/quota/QuotaLines";
import { failedLines } from "@/components/quota/quotaRules";
import { providersQueryOptions } from "@/lib/query/queries";
import { ProviderList } from "@/components/providers/ProviderList";
import { EditionAboutSection } from "@/components/luchikey/EditionAboutSection";
import { TrayPanel } from "@/tray-panel/TrayPanel";

function renderWithQuery(ui: ReactNode) {
  const queryClient = createTestQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle("en", "translation", EDITION_MESSAGES.en, true, true);
});

beforeEach(() => {
  vi.clearAllMocks();
  updateState.hasUpdate = true;
});

describe("Round-20 Desktop Switch UX fixes", () => {
  it("R20-P1-7: QuotaLines shows full classified error in keyboard-accessible popover without triggering refresh", async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const longReason =
      "代理连接失败（http://127.0.0.1:7890），请检查代理软件状态或关闭系统代理";

    render(
      <QuotaLines
        lines={failedLines(i18n.t.bind(i18n), longReason)}
        onRefresh={onRefresh}
      />,
    );

    const trigger = screen.getByTestId("quota-error-detail-trigger");
    await user.click(trigger);

    expect(onRefresh).not.toHaveBeenCalled();
    expect(screen.getByTestId("quota-error-detail-text")).toHaveTextContent(
      longReason,
    );

    const retryBtn = screen.getByRole("button", { name: /重试|Retry/i });
    await user.click(retryBtn);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("R20-P1-8: globalProxy locale strings reflect system proxy inheritance and use LuchiKey branding", () => {
    const locales = ["zh", "en", "zh-TW", "ja", "ko", "de", "ru", "tr"];
    for (const loc of locales) {
      const raw = JSON.parse(
        readFileSync(
          resolve(process.cwd(), `src/i18n/locales/${loc}.json`),
          "utf-8",
        ),
      ) as Record<string, unknown>;
      const json = editionTranslation(loc, raw) as {
        settings?: {
          advanced?: { globalProxy?: { description?: string } };
          globalProxy?: { hint?: string };
        };
      };
      const desc = json.settings?.advanced?.globalProxy?.description ?? "";
      const expectedAppWord =
        loc === "zh" ? "本应用" : loc === "zh-TW" ? "本應用程式" : "LuchiKey";
      expect(desc).toContain(expectedAppWord);
      expect(desc).not.toContain(["CC", "Switch"].join(" "));
    }

    const zhRaw = JSON.parse(
      readFileSync(resolve(process.cwd(), "src/i18n/locales/zh.json"), "utf-8"),
    ) as Record<string, unknown>;
    const zh = editionTranslation("zh", zhRaw) as {
      settings: { globalProxy: { hint: string } };
    };
    expect(zh.settings.globalProxy.hint).toContain("系统代理");
    expect(zh.settings.globalProxy.hint).not.toContain("留空表示直连");

    const enRaw = JSON.parse(
      readFileSync(resolve(process.cwd(), "src/i18n/locales/en.json"), "utf-8"),
    ) as Record<string, unknown>;
    const en = editionTranslation("en", enRaw) as {
      settings: { globalProxy: { hint: string } };
    };
    expect(en.settings.globalProxy.hint).toContain("system proxy");
    expect(en.settings.globalProxy.hint).not.toContain(
      "Leave empty for direct connection",
    );
  });

  it("R20-P1-9: providersQueryOptions propagates getAll error and ProviderList renders error alert with retry", async () => {
    providersApi.getAll.mockRejectedValueOnce(new Error("database is locked"));

    await expect(providersQueryOptions("claude").queryFn()).rejects.toThrow(
      "database is locked",
    );

    const onRetry = vi.fn();
    renderWithQuery(
      <ProviderList
        providers={{}}
        currentProviderId=""
        appId="claude"
        isError={true}
        error={new Error("database is locked")}
        onRetry={onRetry}
        onSwitch={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onDuplicate={vi.fn()}
        onOpenWebsite={vi.fn()}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("database is locked");
    const retryBtn = screen.getByRole("button", { name: /重试|Retry/i });
    await userEvent.click(retryBtn);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("R20-P1-10: EditionAboutSection shows toast.error when portable update download fails", async () => {
    const user = userEvent.setup();
    settingsApi.openPortableUpdateDownload.mockRejectedValueOnce(
      new Error("network unreachable"),
    );

    renderWithQuery(<EditionAboutSection isPortable={true} />);

    const updateBtn = await screen.findByRole("button", {
      name: /前往下载 v|settings\.goToDownloadVersion/i,
    });
    await user.click(updateBtn);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          description: "network unreachable",
          closeButton: true,
        }),
      );
    });
  });

  it("R20-P2-12: TrayPanel surfaces dismissible alert when tray action fails", async () => {
    const user = userEvent.setup();
    trayPanelApi.state.mockResolvedValue({
      apps: [],
      lightweight: false,
      update: null,
      problems: [],
      feedback: null,
      texts: {
        title: "LuchiKey",
        configTab: "配置",
        usageTab: "用量",
        lightweightMode: "轻量模式",
        openMain: "打开主窗口",
        quit: "退出",
        switchProvider: "切换供应商",
        searchPlaceholder: "搜索",
        noMatches: "无匹配",
        emptyProviders: "暂无供应商",
      },
    });
    trayPanelApi.action.mockRejectedValueOnce(new Error("permission denied"));

    renderWithQuery(<TrayPanel />);

    const openMainBtn = await screen.findByRole("button", {
      name: "打开主窗口",
    });
    await user.click(openMainBtn);

    const alert = await screen.findByTestId("tray-panel-error");
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert).toHaveTextContent(
      /Cannot write the config file due to insufficient permissions|权限不足|權限不足/,
    );

    await user.click(
      screen.getByRole("button", { name: /^(Close|关闭|common\.close)$/i }),
    );
    expect(screen.queryByTestId("tray-panel-error")).not.toBeInTheDocument();
  });

  it("R20-P2-13: EditionAboutSection and GlobalProxySettings use motion-safe:animate-spin on Loader2", () => {
    const aboutSrc = readFileSync(
      resolve(process.cwd(), "src/components/luchikey/EditionAboutSection.tsx"),
      "utf-8",
    );
    const proxySrc = readFileSync(
      resolve(process.cwd(), "src/components/settings/GlobalProxySettings.tsx"),
      "utf-8",
    );

    expect(aboutSrc).not.toMatch(/(?<!motion-safe:)animate-spin/);
    expect(proxySrc).not.toMatch(/(?<!motion-safe:)animate-spin/);
    expect(aboutSrc).toContain("motion-safe:animate-spin");
    expect(proxySrc).toContain("motion-safe:animate-spin");
  });
});
