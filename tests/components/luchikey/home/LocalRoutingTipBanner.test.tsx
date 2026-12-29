import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { buildRelayProvider } from "@/config/edition";
import { DEFAULT_VISIBLE_APPS } from "@/config/appConfig";
import type { Provider, Settings, VisibleApps } from "@/types";
import type { AppModeView } from "@/types/proxy";

const settingsApi = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  setAutoLaunch: vi.fn(),
}));
const providersApi = vi.hoisted(() => ({
  getAll: vi.fn(),
  getCurrent: vi.fn(),
}));
const proxyApi = vi.hoisted(() => ({
  getAppMode: vi.fn(),
  getProxyStatus: vi.fn(),
  getCodexWebSocketState: vi.fn(),
  setProxyTakeoverForApp: vi.fn(),
  getGlobalProxyConfig: vi.fn(),
  updateGlobalProxyConfig: vi.fn(),
  startProxyServer: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("@/lib/api/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/settings")>()),
  settingsApi,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  settingsApi,
  providersApi,
}));
vi.mock("@/lib/api/providers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/providers")>()),
  providersApi,
}));
vi.mock("@/lib/api/proxy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/proxy")>()),
  proxyApi,
}));
vi.mock("@/lib/toast", () => ({
  toast,
  showScopedSuccess: (_app: string, msg: string, opts?: unknown) =>
    toast.success(msg, opts),
}));
vi.mock("@/utils/desktopRestartToast", () => ({
  showDesktopRestartableToast: ({
    message,
    options,
  }: {
    message: string;
    options?: unknown;
  }) => toast.success(message, options),
}));
vi.mock("@/components/luchikey/localRoutingAutostart", () => ({
  maybePromptAutostartForLocalRouting: vi.fn().mockResolvedValue(undefined),
}));

import { LocalRoutingTipBanner } from "@/components/luchikey/home/LocalRoutingTipBanner";

const DISMISSED_KEY = "luchikey-local-routing-tip-dismissed";

const claudeDesktopRelay = buildRelayProvider("claude-desktop", "sk-cd-1");
const claudeRelay = buildRelayProvider("claude", "sk-cl-1");
const codexRelay = buildRelayProvider("codex", "sk-cx-1");

let providersByApp: Record<string, Record<string, Provider>> = {};
let currentByApp: Record<string, string> = {};
let appModeByApp: Record<string, AppModeView> = {};

function renderBanner(
  props: Partial<Parameters<typeof LocalRoutingTipBanner>[0]> = {},
) {
  const onOpenApp = vi.fn();
  const onOpenAppRoute = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const result = render(
    <QueryClientProvider client={queryClient}>
      <LocalRoutingTipBanner
        visibleApps={DEFAULT_VISIBLE_APPS}
        proxyRunning={false}
        onOpenApp={onOpenApp}
        onOpenAppRoute={onOpenAppRoute}
        {...props}
      />
    </QueryClientProvider>,
  );
  return { ...result, onOpenApp, onOpenAppRoute, queryClient };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  window.localStorage.clear();
  providersByApp = {
    "claude-desktop": {},
    claude: { [claudeRelay.id]: claudeRelay },
    codex: {},
    gemini: {},
  };
  currentByApp = {
    "claude-desktop": "",
    claude: claudeRelay.id,
    codex: "",
    gemini: "",
  };
  appModeByApp = {
    "claude-desktop": {
      mode: "direct",
      attached: false,
      routeProviderId: null,
      directProviderId: null,
    },
    claude: {
      mode: "direct",
      attached: false,
      routeProviderId: null,
      directProviderId: claudeRelay.id,
    },
    codex: {
      mode: "direct",
      attached: false,
      routeProviderId: null,
      directProviderId: null,
    },
    gemini: {
      mode: "direct",
      attached: false,
      routeProviderId: null,
      directProviderId: null,
    },
  };

  settingsApi.get.mockReset().mockResolvedValue({
    localRoutingNoticeConfirmed: true,
  } as Settings);
  providersApi.getAll
    .mockReset()
    .mockImplementation(async (app: string) => providersByApp[app] ?? {});
  providersApi.getCurrent
    .mockReset()
    .mockImplementation(async (app: string) => currentByApp[app] ?? "");
  proxyApi.getAppMode
    .mockReset()
    .mockImplementation(async (app: string) => appModeByApp[app]);
  proxyApi.getProxyStatus.mockReset().mockResolvedValue({ running: false });
  proxyApi.getCodexWebSocketState
    .mockReset()
    .mockResolvedValue("notApplicable");
  proxyApi.setProxyTakeoverForApp.mockReset().mockResolvedValue(undefined);
  proxyApi.getGlobalProxyConfig.mockReset().mockResolvedValue({
    proxyEnabled: false,
    listenAddress: "127.0.0.1",
    listenPort: 15721,
    enableLogging: false,
  });
  proxyApi.updateGlobalProxyConfig.mockReset().mockResolvedValue(undefined);
  proxyApi.startProxyServer.mockReset().mockResolvedValue({
    address: "127.0.0.1",
    port: 15722,
    started_at: "2026-12-29T00:00:00Z",
  });
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
  toast.warning.mockReset();
});

afterEach(() => {
  window.localStorage.clear();
});

describe("LocalRoutingTipBanner", () => {
  it("gates outer mount before subscribing to providers/appMode when dismissed, pending invitation, or routing feature disabled", async () => {
    window.localStorage.setItem(DISMISSED_KEY, "1");
    const { unmount } = renderBanner();
    await waitFor(() => expect(settingsApi.get).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("lk-local-routing-tip")).toBeNull();
    expect(providersApi.getAll).not.toHaveBeenCalled();
    expect(proxyApi.getAppMode).not.toHaveBeenCalled();
    expect(proxyApi.getProxyStatus).not.toHaveBeenCalled();
    unmount();

    window.localStorage.clear();
    settingsApi.get.mockResolvedValue({
      localRoutingNoticeConfirmed: true,
      disabledFeatures: ["routing"],
    } as Settings);
    const second = renderBanner();
    await waitFor(() => expect(settingsApi.get).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("lk-local-routing-tip")).toBeNull();
    expect(providersApi.getAll).not.toHaveBeenCalled();
    expect(proxyApi.getAppMode).not.toHaveBeenCalled();
    second.unmount();

    settingsApi.get.mockResolvedValue({
      localRoutingNoticeConfirmed: false,
    } as Settings);
    renderBanner();
    await waitFor(() => expect(settingsApi.get).toHaveBeenCalledTimes(3));
    expect(screen.queryByTestId("lk-local-routing-tip")).toBeNull();
    expect(providersApi.getAll).not.toHaveBeenCalled();
  });

  it("includes claude-desktop, respects visibleApps filtering, and meets region/contrast/icon polish invariants", async () => {
    providersByApp["claude-desktop"] = {
      [claudeDesktopRelay.id]: claudeDesktopRelay,
    };
    currentByApp["claude-desktop"] = claudeDesktopRelay.id;
    appModeByApp["claude-desktop"] = {
      mode: "direct",
      attached: false,
      routeProviderId: null,
      directProviderId: claudeDesktopRelay.id,
    };
    providersByApp.claude = {};
    currentByApp.claude = "";

    const { unmount } = renderBanner();
    const banner = await screen.findByTestId("lk-local-routing-tip");
    expect(banner).toHaveAttribute("role", "region");
    expect(banner.className).toContain("forced-colors:border");
    expect(banner.className).toContain("forced-colors:border-[CanvasText]");
    expect(banner).toHaveTextContent("为 Claude Desktop 开启本地路由");
    // No engineering jargon in Home tip copy
    expect(banner.textContent).not.toMatch(/zstd|deflate|5 域/i);

    // Enable button uses outline variant (avoiding soft collapse on --lk-fill) and does NOT duplicate the Gauge icon
    const enableBtn = screen.getByTestId("lk-local-routing-tip-enable");
    expect(enableBtn.className).toContain("lk-shadow-outline");
    expect(enableBtn.querySelector("svg")).toBeNull();

    // Dismiss button overrides ghost hover to --lk-fill-hover so hover is visible on --lk-fill surface
    const dismissBtn = screen.getByRole("button", { name: "不再提醒" });
    expect(dismissBtn.className).toContain("hover:bg-[var(--lk-fill-hover)]");
    unmount();

    // Hidden claude-desktop is filtered out by visibleApps -> falls back to visible codex
    providersByApp.codex = { [codexRelay.id]: codexRelay };
    currentByApp.codex = codexRelay.id;
    appModeByApp.codex = {
      mode: "direct",
      attached: false,
      routeProviderId: null,
      directProviderId: codexRelay.id,
    };
    const hiddenDesktop: VisibleApps = {
      ...DEFAULT_VISIBLE_APPS,
      "claude-desktop": false,
    };
    renderBanner({ visibleApps: hiddenDesktop });
    const filteredBanner = await screen.findByTestId("lk-local-routing-tip");
    expect(filteredBanner).toHaveTextContent("为 Codex 开启本地路由");
  });

  it("enables local routing inline and supports jumping straight to the tool route tab", async () => {
    const user = userEvent.setup();
    const { onOpenAppRoute } = renderBanner();

    await screen.findByTestId("lk-local-routing-tip");
    await user.click(screen.getByTestId("lk-local-routing-tip-open-route"));
    expect(onOpenAppRoute).toHaveBeenCalledWith("claude");

    await user.click(screen.getByTestId("lk-local-routing-tip-enable"));
    await waitFor(() =>
      expect(proxyApi.setProxyTakeoverForApp).toHaveBeenCalledWith(
        "claude",
        true,
        false,
        claudeRelay.id,
      ),
    );
    expect(toast.success).toHaveBeenCalledWith(
      "已为 Claude Code 开启本地路由",
      expect.anything(),
    );
  });

  it("translates port bind failures and offers one-click free-port recovery", async () => {
    const user = userEvent.setup();
    proxyApi.setProxyTakeoverForApp
      .mockRejectedValueOnce(
        new Error("BindFailed: 127.0.0.1:15721 (os error 10048)"),
      )
      .mockResolvedValueOnce(undefined);

    renderBanner();
    await screen.findByTestId("lk-local-routing-tip");
    await user.click(screen.getByTestId("lk-local-routing-tip-enable"));

    const errorAlert = await screen.findByTestId("lk-local-routing-tip-error");
    expect(errorAlert).toHaveTextContent("15721");
    expect(errorAlert).toHaveTextContent("占用");

    const switchPortBtn = screen.getByTestId(
      "lk-local-routing-tip-switch-port",
    );
    expect(switchPortBtn.className).toContain("lk-shadow-outline");
    await user.click(switchPortBtn);

    await waitFor(() =>
      expect(proxyApi.updateGlobalProxyConfig).toHaveBeenCalledWith(
        expect.objectContaining({ listenPort: 15722 }),
      ),
    );
    expect(proxyApi.startProxyServer).toHaveBeenCalledTimes(1);
    expect(proxyApi.setProxyTakeoverForApp).toHaveBeenCalledTimes(2);
    expect(toast.info).toHaveBeenCalledWith(expect.stringContaining(":15722"));
  });

  it("persists dismissal to localStorage and unmounts cleanly", async () => {
    const user = userEvent.setup();
    renderBanner();
    await screen.findByTestId("lk-local-routing-tip");

    await user.click(screen.getByRole("button", { name: "不再提醒" }));
    expect(window.localStorage.getItem(DISMISSED_KEY)).toBe("1");
    await waitFor(() =>
      expect(screen.queryByTestId("lk-local-routing-tip")).toBeNull(),
    );
  });
});
