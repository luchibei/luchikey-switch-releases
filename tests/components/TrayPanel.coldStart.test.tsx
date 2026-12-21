import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import i18n from "i18next";
import { getI18n, setI18n } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FrontendErrorBoundary } from "@/components/FrontendErrorBoundary";
import { TrayPanel } from "@/tray-panel/TrayPanel";
import {
  trayPanelApi,
  type PanelPlacement,
  type PanelTexts,
  type TrayPanelState,
} from "@/tray-panel/api";
import { createTestQueryClient } from "../utils/testQueryClient";

const deferredI18n = vi.hoisted(() => ({
  resolveReady: null as null | (() => void),
  syncLanguageFromSettings: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/i18n", () => ({
  get i18nReady() {
    return new Promise<void>((resolve) => {
      deferredI18n.resolveReady = resolve;
    });
  },
  syncLanguageFromSettings: deferredI18n.syncLanguageFromSettings,
}));

vi.mock("@/tray-panel/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tray-panel/api")>()),
  trayPanelApi: {
    state: vi.fn(),
    placement: vi.fn(),
    layout: vi.fn().mockResolvedValue(undefined),
    action: vi.fn().mockResolvedValue(undefined),
    hide: vi.fn().mockResolvedValue(undefined),
    relaySubscriptionsSummary: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi: {
    dashboard: vi.fn().mockResolvedValue({
      balance: 42.5,
      availableBalance: 42.5,
      activeTemporaryBalance: 0,
      temporaryBalanceExpiresAt: null,
      totalApiKeys: 1,
      activeApiKeys: 1,
      todayRequests: 3,
      todayActualCost: 1.25,
      totalActualCost: 10,
    }),
    status: vi.fn().mockResolvedValue({
      signedIn: true,
      user: { id: 7 },
      host: "https://relay.example.com",
      effectiveOrigin: "https://relay.example.com",
    }),
  },
}));

const texts: PanelTexts = {
  switchProvider: "Switch provider",
  searchPlaceholder: "Search providers",
  inUse: "In use",
  noMatch: "No match",
  openMain: "Open main window",
  quit: "Quit",
  settings: "Settings",
  lightweightMode: "Lightweight mode",
  openPanel: "Open panel",
  configTab: "Configuration",
  usageTab: "Usage",
  resetsIn: "Resets in {when}",
  durationDays: "{n}d",
  durationHours: "{n}h",
  durationMinutes: "{n}m",
  durationSep: " ",
  resetCredits: "{count} resets",
  paceBehind: "{elapsed}% elapsed ({diff}% under pace)",
  paceAhead: "{elapsed}% elapsed ({diff}% over pace)",
  paceFast: "{elapsed}% elapsed ({diff}% over pace, rapid)",
  paceOnPace: "{elapsed}% elapsed (on pace)",
};

const placement: PanelPlacement = {
  seq: 1,
  platform: "windows",
  scaleFactor: 1,
  side: "left",
  edge: "bottom",
  boundsTop: -1000,
  boundsBottom: 0,
  mainWidth: 320,
  subWidth: 300,
  gap: 0,
  radius: 8,
  layout: "joined",
  glass: "frosted",
  texts,
};

const signedInState: TrayPanelState = {
  problems: [],
  feedback: null,
  luchikey: {
    signedIn: true,
    accountLabel: "coldstart@example.com",
    balance: 42.5,
    todayCost: 1.25,
    subscriptionLabel: "Pro",
    subscriptionRemainingPercent: 60,
    quickLinks: [{ id: "nav:page:lkHome", text: "首页" }],
  },
  apps: [
    {
      app: "claude",
      name: "Claude Code",
      current: "default",
      mode: "Direct",
      modeKind: "direct",
      header: null,
      checkedText: null,
      attention: null,
      quota: null,
      addId: null,
      addText: "Add provider",
      rows: [],
    },
  ],
  lightweight: false,
  quitHint: null,
};

describe("TrayPanel cold-start uninitialized i18n regression (P0-1)", () => {
  const originalI18n = getI18n();
  const originalIsInitialized = i18n.isInitialized;
  const originalLang = document.documentElement.lang;

  beforeEach(() => {
    deferredI18n.resolveReady = null;
    deferredI18n.syncLanguageFromSettings.mockClear();
    vi.mocked(trayPanelApi.placement).mockResolvedValue(placement);
    vi.mocked(trayPanelApi.state).mockResolvedValue(signedInState);
    window.localStorage.setItem("language", "zh");
    document.documentElement.lang = "zh";
    // 真实模拟独立入口 tray-panel.html 冷启动：react-i18next 尚未注册任何 i18n 实例
    setI18n(undefined as unknown as typeof i18n);
    i18n.isInitialized = false;
  });

  afterEach(() => {
    window.localStorage.removeItem("language");
    setI18n(originalI18n);
    i18n.isInitialized = originalIsInitialized;
    document.documentElement.lang = originalLang;
    vi.restoreAllMocks();
  });

  it("renders signed-in LuchikeyTrayCard with getI18n() === undefined and transitions through ensureTrayI18n() with zero Hooks crash", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(getI18n()).toBeUndefined();
    expect(i18n.isInitialized).toBe(false);

    const client = createTestQueryClient();
    render(
      <FrontendErrorBoundary>
        <QueryClientProvider client={client}>
          <TrayPanel />
        </QueryClientProvider>
      </FrontendErrorBoundary>,
    );

    // 第 1 帧：i18n 尚未就绪时已登录卡片正常渲染兜底文案，不崩进错误边界
    expect(await screen.findByTestId("tray-luchikey-card")).toBeVisible();
    expect(screen.getByTestId("tray-luchikey-balance")).toHaveTextContent(
      "$42.50",
    );
    expect(screen.getByTestId("tray-luchikey-today-cost")).toHaveTextContent(
      "今日花费 $1.25",
    );
    expect(screen.getByTestId("tray-luchikey-sub-meter")).toHaveTextContent(
      "Pro 剩 60%",
    );
    expect(screen.queryByRole("alert")).toBeNull();

    // 第 2 帧：ensureTrayI18n() 完成加载，全局 react-i18next 与 i18n 实例就绪，触发重渲染
    await waitFor(() => expect(deferredI18n.resolveReady).not.toBeNull());
    await act(async () => {
      i18n.addResourceBundle(
        "zh",
        "translation",
        {
          luchikey: {
            shell: {
              tray: {
                todayCost: "今日实付",
                subscriptionLeft: "{{group}} 剩余 {{percent}}%",
              },
            },
          },
        },
        true,
        true,
      );
      i18n.isInitialized = true;
      setI18n(i18n);
      deferredI18n.resolveReady?.();
    });

    await waitFor(() => {
      expect(screen.getByTestId("tray-luchikey-today-cost")).toHaveTextContent(
        "今日实付 $1.25",
      );
      expect(screen.getByTestId("tray-luchikey-sub-meter")).toHaveTextContent(
        "Pro 剩余 60%",
      );
    });

    // 全程零错误边界崩溃、零 react-i18next NO_I18NEXT_INSTANCE 警告、零 Hooks 错误
    expect(screen.queryByRole("alert")).toBeNull();
    const errorOutput = errorSpy.mock.calls.flat().map(String).join("\n");
    const warnOutput = warnSpy.mock.calls.flat().map(String).join("\n");
    expect(errorOutput).not.toMatch(
      /Hooks|Cannot read properties of undefined/i,
    );
    expect(warnOutput).not.toContain("NO_I18NEXT_INSTANCE");
  });

  it("synchronously registers an isolated react-i18next placeholder before mounting tray-panel/main.tsx", async () => {
    vi.resetModules();
    setI18n(undefined as unknown as typeof i18n);
    i18n.isInitialized = false;

    let instanceAtRender: unknown = null;
    const renderMock = vi.fn(() => {
      instanceAtRender = getI18n();
    });
    vi.doMock("react-dom/client", () => ({
      default: {
        createRoot: vi.fn(() => ({ render: renderMock })),
      },
    }));

    const rootEl = document.createElement("div");
    rootEl.id = "root";
    document.body.append(rootEl);
    try {
      await import("@/tray-panel/main");
      expect(renderMock).toHaveBeenCalledTimes(1);
      expect(instanceAtRender).toBeDefined();
      // 占位实例是独立的，不会污染默认 i18n 单例（留给 ensureTrayI18n 按需加载完整词包）
      expect(instanceAtRender).not.toBe(i18n);
      expect(i18n.isInitialized).toBe(false);
    } finally {
      rootEl.remove();
      vi.doUnmock("react-dom/client");
    }
  });
});
