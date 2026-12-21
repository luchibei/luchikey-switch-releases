import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LocalRoutingNotice } from "@/components/luchikey/LocalRoutingNotice";
import { resetAutostartPromptForTest } from "@/components/luchikey/localRoutingAutostart";
import {
  isPopupsDeferredThisSession,
  resetPopupDeferForTest,
} from "@/components/luchikey/notices/noticeSession";
import type { Provider, Settings } from "@/types";
import type { AppModeView } from "@/types/proxy";
import { createTestQueryClient } from "../utils/testQueryClient";

const { settingsApiMock, providersApiMock, proxyApiMock, toastMock } =
  vi.hoisted(() => ({
    settingsApiMock: {
      get: vi.fn(),
      save: vi.fn(),
    },
    providersApiMock: {
      getAll: vi.fn(),
      getCurrent: vi.fn(),
    },
    proxyApiMock: {
      getAppMode: vi.fn(),
      getCodexWebSocketState: vi.fn(),
      setProxyTakeoverForApp: vi.fn(),
      getGlobalProxyConfig: vi.fn(),
      updateGlobalProxyConfig: vi.fn(),
      startProxyServer: vi.fn(),
    },
    toastMock: {
      success: vi.fn(),
      info: vi.fn(),
      error: vi.fn(),
      warning: vi.fn(),
    },
  }));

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

vi.mock("@/lib/api/providers", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/providers")>(
    "@/lib/api/providers",
  );
  return {
    ...actual,
    providersApi: {
      ...actual.providersApi,
      ...providersApiMock,
    },
  };
});

vi.mock("@/lib/api/proxy", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/api/proxy")>("@/lib/api/proxy");
  return {
    ...actual,
    proxyApi: {
      ...actual.proxyApi,
      ...proxyApiMock,
    },
  };
});

vi.mock("@/lib/toast", () => ({
  toast: toastMock,
}));

const relayCodexProvider: Provider = {
  id: "luchikey-codex",
  name: "LuchiKey",
  settingsConfig: {
    config:
      'model_provider = "custom"\n[model_providers.custom]\nbase_url = "https://sub2api.luchi.cc/v1"\n',
  },
};

const officialCodexProvider: Provider = {
  id: "codex-official",
  name: "OpenAI Official",
  category: "official",
  settingsConfig: {},
};

const directMode = (
  directProviderId: string | null,
  routeProviderId: string | null = null,
): AppModeView => ({
  mode: "direct",
  attached: false,
  routeProviderId,
  directProviderId,
});

function renderNotice() {
  const client = createTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <LocalRoutingNotice />
    </QueryClientProvider>,
  );
}

describe("LocalRoutingNotice", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPopupDeferForTest();
    resetAutostartPromptForTest();
    settingsApiMock.save.mockResolvedValue(true);
    proxyApiMock.setProxyTakeoverForApp.mockResolvedValue(undefined);
    proxyApiMock.getCodexWebSocketState.mockResolvedValue("upgradable");
    proxyApiMock.getGlobalProxyConfig.mockResolvedValue({
      proxyEnabled: false,
      listenAddress: "127.0.0.1",
      listenPort: 15721,
      enableLogging: false,
    });
    proxyApiMock.updateGlobalProxyConfig.mockResolvedValue(undefined);
    proxyApiMock.startProxyServer.mockResolvedValue({
      address: "127.0.0.1",
      port: 15722,
      started_at: "",
    });
  });

  it("auto-enables Codex local routing for a brand-new install without showing the upgrade prompt", async () => {
    const freshSettings: Settings = {
      showInTray: true,
      minimizeToTrayOnClose: true,
      firstRunNoticeConfirmed: true,
      localRoutingNoticeConfirmed: true,
      codexAutoLocalRoutingPending: true,
    };
    settingsApiMock.get.mockResolvedValue(freshSettings);
    proxyApiMock.getAppMode.mockResolvedValue(
      directMode("luchikey-codex", "stale-other-codex"),
    );
    providersApiMock.getAll.mockResolvedValue({
      "luchikey-codex": relayCodexProvider,
    });
    providersApiMock.getCurrent.mockResolvedValue("luchikey-codex");

    renderNotice();

    await waitFor(() => {
      expect(proxyApiMock.setProxyTakeoverForApp).toHaveBeenCalledWith(
        "codex",
        true,
        false,
        "luchikey-codex",
      );
    });
    await waitFor(() => {
      expect(settingsApiMock.save).toHaveBeenCalledTimes(1);
    });
    const savedArg = settingsApiMock.save.mock.calls[0][0] as Settings;
    expect(savedArg.localRoutingNoticeConfirmed).toBe(true);
    expect(savedArg.codexAutoLocalRoutingPending).toBeUndefined();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(isPopupsDeferredThisSession()).toBe(false);
    expect(toastMock.info).toHaveBeenCalledWith(
      "luchikey.localRoutingNotice.autoEnabled",
      expect.objectContaining({
        description: "luchikey.localRoutingNotice.restartHint",
      }),
    );
  });

  it("asks an upgrading direct-mode LuchiKey Codex user once, defers NoticePopup, and enables on confirm", async () => {
    const user = userEvent.setup();
    const upgradeSettings: Settings = {
      showInTray: true,
      minimizeToTrayOnClose: true,
      firstRunNoticeConfirmed: true,
    };
    settingsApiMock.get.mockResolvedValue(upgradeSettings);
    // 即使历史上曾对其他 Codex 供应商开启并退出过路由，开启时仍必须显式路由到当前直连的 LuchiKey 中转站
    proxyApiMock.getAppMode.mockResolvedValue(
      directMode("luchikey-codex", "codex-official"),
    );
    providersApiMock.getAll.mockResolvedValue({
      "luchikey-codex": relayCodexProvider,
      "codex-official": officialCodexProvider,
    });
    providersApiMock.getCurrent.mockResolvedValue("luchikey-codex");

    renderNotice();

    const enableBtn = await screen.findByRole("button", {
      name: "luchikey.localRoutingNotice.enable",
    });
    expect(isPopupsDeferredThisSession()).toBe(true);

    await user.click(enableBtn);

    await waitFor(() => {
      expect(proxyApiMock.setProxyTakeoverForApp).toHaveBeenCalledWith(
        "codex",
        true,
        false,
        "luchikey-codex",
      );
    });
    await waitFor(() => {
      expect(settingsApiMock.save).toHaveBeenCalledTimes(1);
    });
    expect(settingsApiMock.save.mock.calls[0][0]).toMatchObject({
      localRoutingNoticeConfirmed: true,
    });
    expect(toastMock.success).toHaveBeenCalledWith(
      "luchikey.localRoutingNotice.enabled",
      expect.objectContaining({
        description: "luchikey.localRoutingNotice.restartHint",
      }),
    );
  });

  it("records confirmation when upgrading user chooses Later without changing proxy mode", async () => {
    const user = userEvent.setup();
    settingsApiMock.get.mockResolvedValue({ firstRunNoticeConfirmed: true });
    proxyApiMock.getAppMode.mockResolvedValue(directMode("luchikey-codex"));
    providersApiMock.getAll.mockResolvedValue({
      "luchikey-codex": relayCodexProvider,
    });
    providersApiMock.getCurrent.mockResolvedValue("luchikey-codex");

    renderNotice();

    const laterBtn = await screen.findByRole("button", {
      name: "luchikey.localRoutingNotice.later",
    });
    await user.click(laterBtn);

    await waitFor(() => {
      expect(settingsApiMock.save).toHaveBeenCalledTimes(1);
    });
    expect(settingsApiMock.save.mock.calls[0][0]).toMatchObject({
      localRoutingNoticeConfirmed: true,
    });
    expect(proxyApiMock.setProxyTakeoverForApp).not.toHaveBeenCalled();
    // 刚说了不开，就不能再弹「已启用本地路由，建议开机自启」
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(toastMock.info).not.toHaveBeenCalled();
  });

  it("does not ask when the direct Codex already talks WebSocket", async () => {
    settingsApiMock.get.mockResolvedValue({ firstRunNoticeConfirmed: true });
    proxyApiMock.getAppMode.mockResolvedValue(directMode("luchikey-codex"));
    proxyApiMock.getCodexWebSocketState.mockResolvedValue("on");
    providersApiMock.getAll.mockResolvedValue({
      "luchikey-codex": relayCodexProvider,
    });
    providersApiMock.getCurrent.mockResolvedValue("luchikey-codex");

    renderNotice();

    await waitFor(() => {
      expect(proxyApiMock.getCodexWebSocketState).toHaveBeenCalled();
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(isPopupsDeferredThisSession()).toBe(false);
    expect(settingsApiMock.save).not.toHaveBeenCalled();
  });

  it("still asks when the WebSocket state cannot be read", async () => {
    settingsApiMock.get.mockResolvedValue({ firstRunNoticeConfirmed: true });
    proxyApiMock.getAppMode.mockResolvedValue(directMode("luchikey-codex"));
    proxyApiMock.getCodexWebSocketState.mockRejectedValue(new Error("no"));
    providersApiMock.getAll.mockResolvedValue({
      "luchikey-codex": relayCodexProvider,
    });
    providersApiMock.getCurrent.mockResolvedValue("luchikey-codex");

    renderNotice();

    expect(
      await screen.findByRole("button", {
        name: "luchikey.localRoutingNotice.enable",
      }),
    ).toBeInTheDocument();
  });

  it("does not mark confirmed when enabling local routing fails", async () => {
    const user = userEvent.setup();
    settingsApiMock.get.mockResolvedValue({ firstRunNoticeConfirmed: true });
    proxyApiMock.getAppMode.mockResolvedValue(directMode("luchikey-codex"));
    providersApiMock.getAll.mockResolvedValue({
      "luchikey-codex": relayCodexProvider,
    });
    providersApiMock.getCurrent.mockResolvedValue("luchikey-codex");
    proxyApiMock.setProxyTakeoverForApp.mockRejectedValueOnce(
      new Error("port 15721 in use"),
    );

    renderNotice();

    const enableBtn = await screen.findByRole("button", {
      name: "luchikey.localRoutingNotice.enable",
    });
    await user.click(enableBtn);

    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledTimes(1);
    });
    expect(settingsApiMock.save).not.toHaveBeenCalled();
    // Dialog stays open on port conflict and exposes 1-click free-port repair (M3-06)
    expect(screen.getByTestId("local-routing-error")).toBeInTheDocument();
    const switchPortBtn = screen.getByTestId("local-routing-switch-port");
    await user.click(switchPortBtn);

    await waitFor(() => {
      expect(proxyApiMock.updateGlobalProxyConfig).toHaveBeenCalledWith(
        expect.objectContaining({ listenPort: 15722 }),
      );
      expect(proxyApiMock.startProxyServer).toHaveBeenCalledTimes(1);
      expect(proxyApiMock.setProxyTakeoverForApp).toHaveBeenCalledTimes(2);
      expect(settingsApiMock.save).toHaveBeenCalledTimes(1);
    });
  });

  it("does not burn codexAutoLocalRoutingPending when auto takeover fails and falls back to ask dialog", async () => {
    settingsApiMock.get.mockResolvedValue({
      firstRunNoticeConfirmed: true,
      codexAutoLocalRoutingPending: true,
    });
    proxyApiMock.getAppMode.mockResolvedValue(directMode("luchikey-codex"));
    providersApiMock.getAll.mockResolvedValue({
      "luchikey-codex": relayCodexProvider,
    });
    providersApiMock.getCurrent.mockResolvedValue("luchikey-codex");
    proxyApiMock.setProxyTakeoverForApp.mockRejectedValueOnce(
      new Error("port 15721 in use"),
    );

    renderNotice();

    expect(
      await screen.findByRole("button", {
        name: "luchikey.localRoutingNotice.enable",
      }),
    ).toBeInTheDocument();
    expect(settingsApiMock.save).not.toHaveBeenCalled();
  });

  it("skips prompt and does not mark confirmed when Codex is on Official provider", async () => {
    settingsApiMock.get.mockResolvedValue({ firstRunNoticeConfirmed: true });
    proxyApiMock.getAppMode.mockResolvedValue(directMode("codex-official"));
    providersApiMock.getAll.mockResolvedValue({
      "codex-official": officialCodexProvider,
    });
    providersApiMock.getCurrent.mockResolvedValue("codex-official");

    renderNotice();

    await waitFor(() => {
      expect(providersApiMock.getAll).toHaveBeenCalledWith("codex");
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(proxyApiMock.setProxyTakeoverForApp).not.toHaveBeenCalled();
    expect(settingsApiMock.save).not.toHaveBeenCalled();
    expect(isPopupsDeferredThisSession()).toBe(false);
  });

  it("silently marks settled when Codex is already in route mode", async () => {
    settingsApiMock.get.mockResolvedValue({ firstRunNoticeConfirmed: true });
    proxyApiMock.getAppMode.mockResolvedValue({
      mode: "route",
      attached: true,
      routeProviderId: "luchikey-codex",
      directProviderId: "luchikey-codex",
    });

    renderNotice();

    await waitFor(() => {
      expect(settingsApiMock.save).toHaveBeenCalledTimes(1);
    });
    expect(settingsApiMock.save.mock.calls[0][0]).toMatchObject({
      localRoutingNoticeConfirmed: true,
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(proxyApiMock.setProxyTakeoverForApp).not.toHaveBeenCalled();
  });
});
