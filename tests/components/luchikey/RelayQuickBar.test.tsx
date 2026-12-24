import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Provider } from "@/types";
import type {
  RelayAccountStatus,
  RelayDashboardStats,
} from "@/lib/api/relayAccount";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { buildRelayProvider } from "@/config/edition";

const providersApi = vi.hoisted(() => ({
  getAll: vi.fn(),
  getCurrent: vi.fn(),
  add: vi.fn(),
  update: vi.fn(),
  switch: vi.fn(),
  updateTrayMenu: vi.fn(),
}));
const settingsApi = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  applyClaudeOnboardingSkip: vi.fn(),
  openExternal: vi.fn(),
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
// 横幅左边的余额小卡读账号状态和首页数据
const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  dashboard: vi.fn(),
  keys: vi.fn().mockResolvedValue([]),
  groups: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/lib/api/providers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/providers")>()),
  providersApi,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  providersApi,
  settingsApi,
  relayConsoleApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/toast", () => ({
  toast,
  showScopedSuccess: (_app: string, msg: string, opts?: unknown) =>
    toast.success(msg, opts),
}));

import { RelayQuickBar } from "@/components/luchikey/RelayQuickBar";
import { relayQueryKeys } from "@/components/luchikey/account/queries";

const codexOfficial: Provider = {
  id: "codex-official",
  name: "OpenAI Official",
  category: "official",
  settingsConfig: { auth: {}, config: "" },
};
const codexRelay = buildRelayProvider("codex", "sk-relay");
const otherCodex: Provider = {
  id: "default",
  name: "default",
  category: "custom",
  settingsConfig: {
    auth: { OPENAI_API_KEY: "sk-x" },
    config:
      'model_provider = "custom"\n\n[model_providers.custom]\nname = "x"\nbase_url = "https://relay.example.com/v1"\nwire_api = "responses"\n',
  },
};

const record = (...providers: Provider[]) =>
  Object.fromEntries(providers.map((provider) => [provider.id, provider]));

const SIGNED_OUT: RelayAccountStatus = {
  signedIn: false,
  user: null,
  remembered: false,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
};
const SIGNED_IN: RelayAccountStatus = {
  ...SIGNED_OUT,
  signedIn: true,
  remembered: true,
  user: { id: 42, email: "user@example.com", username: "lk" },
};

/** 首页数据：小卡上只用到可用余额 */
const DASHBOARD: RelayDashboardStats = {
  balance: 128.5,
  availableBalance: 128.5,
  activeTemporaryBalance: 0,
  temporaryBalanceExpiresAt: null,
  totalApiKeys: 1,
  activeApiKeys: 1,
  todayRequests: 0,
  todayActualCost: 0,
  totalActualCost: 0,
};

type SwitchAction = (provider: Provider) => Promise<void>;

interface RenderOptions {
  /** 左边的余额小卡：默认跟着外壳走（测试里外壳关着，不显示） */
  showBalance?: boolean;
  /** 页面自己的切换动作，默认马上成功 */
  onSwitch?: SwitchAction;
}

function renderBar(
  providers: Record<string, Provider>,
  currentProviderId: string,
  options: RenderOptions = {},
) {
  const onSwitch = options.onSwitch ?? vi.fn().mockResolvedValue(undefined);
  const queryClient = new QueryClient();
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  render(
    <RelayQuickBar
      appId="codex"
      providers={providers}
      currentProviderId={currentProviderId}
      onSwitch={onSwitch}
      showBalance={options.showBalance}
    />,
    { wrapper },
  );
  return { onSwitch, invalidate, queryClient };
}

const mode = () => screen.getByTestId("relay-mode");

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.removeItem("luchikey:codexOfficialHintShown");
  providersApi.getAll.mockReset().mockResolvedValue({});
  providersApi.getCurrent.mockReset().mockResolvedValue("");
  providersApi.add.mockReset().mockResolvedValue(true);
  providersApi.update.mockReset().mockResolvedValue(true);
  providersApi.switch.mockReset().mockResolvedValue({});
  providersApi.updateTrayMenu.mockReset().mockResolvedValue(true);
  settingsApi.openExternal.mockReset().mockResolvedValue(undefined);
  relayConsoleApi.open.mockReset().mockResolvedValue(undefined);
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_OUT);
  relayAccountApi.dashboard.mockReset().mockResolvedValue(DASHBOARD);
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

describe("RelayQuickBar", () => {
  it("opens the console in the app from the More menu", async () => {
    const user = userEvent.setup();
    renderBar(record(codexOfficial, codexRelay), codexOfficial.id);

    await user.click(screen.getByRole("button", { name: /更多/ }));
    await user.click(await screen.findByRole("menuitem", { name: /控制台/ }));

    expect(relayConsoleApi.open).toHaveBeenCalledWith(
      "/dashboard",
      "LuchiKey 控制台",
    );
    expect(settingsApi.openExternal).not.toHaveBeenCalled();
  });

  it("offers to set up the relay when it has not been configured", async () => {
    const user = userEvent.setup();
    const { onSwitch } = renderBar(record(codexOfficial), codexOfficial.id);

    expect(mode()).toHaveAttribute("data-mode", "official");
    expect(mode()).toHaveTextContent("当前：官方账号");
    // 已经在官方：不再给「切到官方账号」
    expect(
      screen.queryByRole("button", { name: "切到官方账号" }),
    ).not.toBeInTheDocument();
    // 还没有中转站卡片：不给「更换 Key」
    expect(
      screen.queryByRole("button", { name: "更换 Key" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "配置中转站" }));

    expect(await screen.findByTestId("relay-setup-dialog")).toBeInTheDocument();
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it("switches to the relay through the page's own switch action", async () => {
    const user = userEvent.setup();
    const { onSwitch } = renderBar(
      record(codexOfficial, codexRelay),
      codexOfficial.id,
    );

    await user.click(screen.getByRole("button", { name: "切到中转站" }));

    await waitFor(() => expect(onSwitch).toHaveBeenCalledWith(codexRelay));
    expect(screen.queryByTestId("relay-setup-dialog")).not.toBeInTheDocument();
  });

  it("switches back to the official account", async () => {
    const user = userEvent.setup();
    const { onSwitch } = renderBar(
      record(codexOfficial, codexRelay),
      codexRelay.id,
    );

    expect(mode()).toHaveAttribute("data-mode", "relay");
    expect(mode()).toHaveTextContent("当前：中转站");
    expect(
      screen.queryByRole("button", { name: "切到中转站" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "切到官方账号" }));

    await waitFor(() => expect(onSwitch).toHaveBeenCalledWith(codexOfficial));
  });

  it("offers both directions when some other provider is in use", () => {
    renderBar(record(codexOfficial, codexRelay, otherCodex), otherCodex.id);

    expect(mode()).toHaveAttribute("data-mode", "other");
    expect(mode()).toHaveTextContent("当前：default");
    expect(screen.getByRole("button", { name: "切到中转站" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "切到官方账号" })).toBeEnabled();
  });

  it("re-creates a deleted official card when switching back", async () => {
    providersApi.getAll.mockResolvedValue(record(codexRelay));
    providersApi.getCurrent.mockResolvedValue(codexRelay.id);
    const user = userEvent.setup();
    const { onSwitch, invalidate } = renderBar(
      record(codexRelay),
      codexRelay.id,
    );

    await user.click(screen.getByRole("button", { name: "切到官方账号" }));

    await waitFor(() =>
      expect(providersApi.switch).toHaveBeenCalledWith(
        "codex-official",
        "codex",
      ),
    );
    expect(providersApi.add.mock.calls[0][0]).toMatchObject({
      id: "codex-official",
      category: "official",
    });
    // 页面的切换动作要的是一张已有的卡，这条路不走它
    expect(onSwitch).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["providers", "codex"],
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "已切到官方账号：Codex",
        expect.anything(),
      ),
    );
  });

  it("opens the setup dialog to change the key", async () => {
    const user = userEvent.setup();
    renderBar(record(codexOfficial, codexRelay), codexRelay.id);

    await user.click(screen.getByRole("button", { name: /更换 Key/ }));

    expect(await screen.findByTestId("relay-setup-dialog")).toBeInTheDocument();
  });

  it("switches all three tools to official accounts from the menu", async () => {
    const relayFor = (app: "claude" | "codex" | "gemini") =>
      buildRelayProvider(app, "sk-relay");
    const officialFor = (app: string): Provider => ({
      id: `${app}-official`,
      name: "Official",
      category: "official",
      settingsConfig: app === "codex" ? { auth: {}, config: "" } : { env: {} },
    });
    providersApi.getAll.mockImplementation(async (app: string) =>
      record(officialFor(app), relayFor(app as "codex")),
    );
    // Gemini 已经在官方，另外两个在中转站
    providersApi.getCurrent.mockImplementation(async (app: string) =>
      app === "gemini" ? "gemini-official" : `luchikey-${app}`,
    );
    const user = userEvent.setup();
    const { invalidate } = renderBar(
      record(codexOfficial, codexRelay),
      codexRelay.id,
    );

    await user.click(screen.getByRole("button", { name: /更多/ }));
    await user.click(
      await screen.findByRole("menuitem", {
        name: "全部工具切到官方账号",
      }),
    );

    await waitFor(() => expect(providersApi.switch).toHaveBeenCalledTimes(3));
    expect(providersApi.switch).toHaveBeenCalledWith(
      "claude-desktop-official",
      "claude-desktop",
    );
    expect(providersApi.switch).toHaveBeenCalledWith(
      "claude-official",
      "claude",
    );
    expect(providersApi.switch).toHaveBeenCalledWith("codex-official", "codex");
    for (const app of ["claude-desktop", "claude", "codex", "gemini"]) {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["providers", app] });
    }
    expect(providersApi.updateTrayMenu).toHaveBeenCalled();
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "已切到官方账号：Claude Desktop、Claude Code、Codex",
        expect.anything(),
      ),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("opens setup when asked to switch everything but nothing is configured", async () => {
    providersApi.getAll.mockImplementation(async (app: string) =>
      record({
        id: `${app}-official`,
        name: "Official",
        category: "official",
        settingsConfig:
          app === "codex" ? { auth: {}, config: "" } : { env: {} },
      }),
    );
    providersApi.getCurrent.mockImplementation(
      async (app: string) => `${app}-official`,
    );
    const user = userEvent.setup();
    renderBar(record(codexOfficial), codexOfficial.id);

    await user.click(screen.getByRole("button", { name: /更多/ }));
    await user.click(
      await screen.findByRole("menuitem", {
        name: "全部工具切到中转站",
      }),
    );

    expect(await screen.findByTestId("relay-setup-dialog")).toBeInTheDocument();
    expect(providersApi.switch).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("还没有配置中转站，先粘贴 API Key");
  });

  it("names the tool whose switch failed and still reports the others", async () => {
    providersApi.getAll.mockImplementation(async (app: string) =>
      record(
        {
          id: `${app}-official`,
          name: "Official",
          category: "official",
          settingsConfig:
            app === "codex" ? { auth: {}, config: "" } : { env: {} },
        },
        buildRelayProvider(app as "codex", "sk-relay"),
      ),
    );
    providersApi.getCurrent.mockImplementation(
      async (app: string) => `${app}-official`,
    );
    providersApi.switch.mockImplementation(async (_id: string, app: string) => {
      if (app === "codex") throw new Error("profile overrides route");
      return {};
    });
    const user = userEvent.setup();
    renderBar(record(codexOfficial, codexRelay), codexOfficial.id);

    await user.click(screen.getByRole("button", { name: /更多/ }));
    await user.click(
      await screen.findByRole("menuitem", {
        name: "全部工具切到中转站",
      }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Codex 切换失败：profile overrides route",
        expect.anything(),
      ),
    );
    expect(toast.success).toHaveBeenCalledWith(
      "已切到 LuchiKey 中转站：Claude Desktop、Claude Code、Gemini CLI",
      expect.anything(),
    );
  });
  it("explains once that relay-era Codex sessions may not continue on the official account", async () => {
    const user = userEvent.setup();
    providersApi.getCurrent.mockResolvedValue(codexOfficial.id);
    renderBar(record(codexOfficial, codexRelay), codexRelay.id);

    await user.click(screen.getByRole("button", { name: "切到官方账号" }));
    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith(
        expect.stringContaining("encrypted content could not be verified"),
        expect.objectContaining({ closeButton: true }),
      ),
    );
    expect(toast.info).toHaveBeenCalledTimes(1);

    // 第二次切到官方不再提示
    await user.click(screen.getByRole("button", { name: "切到官方账号" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "切到官方账号" }),
      ).toBeEnabled(),
    );
    expect(toast.info).toHaveBeenCalledTimes(1);
  });

  it("keeps the Codex hint for later when the switch did not take effect", async () => {
    const user = userEvent.setup();
    // 页面的切换动作被拦下了：当前还是中转站
    providersApi.getCurrent.mockResolvedValue(codexRelay.id);
    const { onSwitch } = renderBar(
      record(codexOfficial, codexRelay),
      codexRelay.id,
    );

    await user.click(screen.getByRole("button", { name: "切到官方账号" }));
    await waitFor(() => expect(onSwitch).toHaveBeenCalledWith(codexOfficial));
    await waitFor(() =>
      expect(providersApi.getCurrent).toHaveBeenCalledWith("codex"),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "切到官方账号" }),
      ).toBeEnabled(),
    );
    expect(toast.info).not.toHaveBeenCalled();
    expect(localStorage.getItem("luchikey:codexOfficialHintShown")).toBeNull();

    // 之后真的切过去了才提示
    providersApi.getCurrent.mockResolvedValue(codexOfficial.id);
    await user.click(screen.getByRole("button", { name: "切到官方账号" }));
    await waitFor(() => expect(toast.info).toHaveBeenCalledTimes(1));
  });

  it("shows the balance on the small card once signed in", async () => {
    relayAccountApi.status.mockResolvedValue(SIGNED_IN);
    renderBar(record(codexOfficial, codexRelay), codexOfficial.id, {
      showBalance: true,
    });

    const bar = screen.getByTestId("relay-quick-bar");
    expect(await within(bar).findByText("$128.50")).toBeInTheDocument();
  });

  it("leaves the small card out when signed out", async () => {
    const { queryClient } = renderBar(
      record(codexOfficial, codexRelay),
      codexOfficial.id,
      { showBalance: true },
    );

    await waitFor(() =>
      expect(queryClient.getQueryState(relayQueryKeys.status)?.status).toBe(
        "success",
      ),
    );
    // 等查询结果通知到组件、重新渲染完
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // 没登录时卡上会是「—」：整张卡都不该出现
    const bar = screen.getByTestId("relay-quick-bar");
    expect(within(bar).queryByText("—")).not.toBeInTheDocument();
    expect(relayAccountApi.dashboard).not.toHaveBeenCalled();
    // 横幅本身照常可用
    expect(
      within(bar).getByRole("button", { name: "切到中转站" }),
    ).toBeEnabled();
  });

  it("names the tool when the page's own switch action throws", async () => {
    const user = userEvent.setup();
    renderBar(record(codexOfficial, codexRelay), codexOfficial.id, {
      onSwitch: vi.fn().mockRejectedValue(new Error("config locked")),
    });

    await user.click(screen.getByRole("button", { name: "切到中转站" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Codex 切换失败：config locked",
        expect.objectContaining({ closeButton: true }),
      ),
    );
    // 出错之后按钮放开，可以再试一次
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "切到中转站" })).toBeEnabled(),
    );
  });

  it("spins the pressed button and holds the others until the switch ends", async () => {
    let finish: () => void = () => undefined;
    const onSwitch = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = () => resolve();
        }),
    );
    const user = userEvent.setup();
    renderBar(record(codexOfficial, codexRelay), codexOfficial.id, {
      onSwitch,
    });

    await user.click(screen.getByRole("button", { name: "切到中转站" }));

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "切到中转站" }),
      ).toHaveAttribute("aria-busy", "true"),
    );
    expect(onSwitch).toHaveBeenCalledWith(codexRelay);
    expect(screen.getByRole("button", { name: "切到中转站" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "更换 Key" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /更多/ })).toBeDisabled();

    finish();

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "切到中转站" })).toBeEnabled(),
    );
    expect(
      screen.getByRole("button", { name: "切到中转站" }),
    ).not.toHaveAttribute("aria-busy");
    expect(screen.getByRole("button", { name: "更换 Key" })).toBeEnabled();
  });

  it("toggles Codex direct image generation from the banner and links to the plugin tutorial", async () => {
    const codexRelay = buildRelayProvider("codex", "sk-codex");
    providersApi.getAll.mockResolvedValue({ [codexRelay.id]: codexRelay });
    providersApi.getCurrent.mockResolvedValue(codexRelay.id);

    const user = userEvent.setup();
    renderBar({ [codexRelay.id]: codexRelay }, codexRelay.id);

    const toggleBtn = screen.getByTestId("lk-bar-codex-image-toggle");
    expect(toggleBtn).toHaveTextContent("直接生图：已开");
    expect(toggleBtn).toHaveAttribute("aria-pressed", "true");

    await user.click(toggleBtn);
    await waitFor(() => expect(providersApi.update).toHaveBeenCalledTimes(1));
    const updatedCfg = (providersApi.update.mock.calls[0]?.[0] as Provider)
      .settingsConfig?.config as string;
    expect(updatedCfg).not.toContain("local-image-extension");
  });
});
