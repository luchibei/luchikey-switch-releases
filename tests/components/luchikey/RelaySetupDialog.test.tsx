import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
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
const fetchModelsForConfig = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({
  keys: vi.fn(),
  groups: vi.fn(),
}));
const usageApi = vi.hoisted(() => ({
  publicSettings: vi.fn(),
}));

const relayConsoleApi = vi.hoisted(() => ({
  open: vi.fn(),
  clearData: vi.fn(),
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
vi.mock("@/lib/api/model-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/model-fetch")>()),
  fetchModelsForConfig,
}));
vi.mock("@/lib/toast", () => ({
  toast,
  showScopedSuccess: (_scope: string, message: unknown, options?: unknown) =>
    toast.success(message, options),
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/relayAccount")>();
  return {
    ...actual,
    relayAccountApi: {
      ...actual.relayAccountApi,
      keys: relayAccountApi.keys,
      groups: relayAccountApi.groups,
    },
  };
});
vi.mock("@/lib/api/relayUsage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/relayUsage")>();
  return {
    ...actual,
    usageApi: {
      ...actual.usageApi,
      publicSettings: usageApi.publicSettings,
    },
  };
});

import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { RelaySetupDialog } from "@/components/luchikey/RelaySetupDialog";

const KEY = "sk-test-0123456789abcdef";

function renderDialog(
  props: Partial<Parameters<typeof RelaySetupDialog>[0]> = {},
  options?: { signedIn?: boolean },
) {
  const onOpenChange = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (options?.signedIn) {
    queryClient.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchi.cc",
      user: { id: 7, email: "u@example.com", username: "u" },
    });
  }
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  render(
    <RelaySetupDialog
      open
      onOpenChange={onOpenChange}
      initialApp="codex"
      {...props}
    />,
    { wrapper },
  );
  return { onOpenChange, invalidate, queryClient };
}

const checkbox = (name: string) =>
  screen.getByRole("checkbox", { name }) as HTMLInputElement;

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  providersApi.getAll.mockReset().mockResolvedValue({});
  providersApi.getCurrent.mockReset().mockResolvedValue("");
  providersApi.add.mockReset().mockResolvedValue(true);
  providersApi.update.mockReset().mockResolvedValue(true);
  providersApi.switch.mockReset().mockResolvedValue({});
  providersApi.updateTrayMenu.mockReset().mockResolvedValue(true);
  settingsApi.get.mockReset().mockResolvedValue({ skipClaudeOnboarding: true });
  settingsApi.save.mockReset().mockResolvedValue(true);
  settingsApi.applyClaudeOnboardingSkip.mockReset().mockResolvedValue(true);
  settingsApi.openExternal.mockReset().mockResolvedValue(undefined);
  relayConsoleApi.open.mockReset().mockResolvedValue(undefined);
  fetchModelsForConfig.mockReset().mockResolvedValue([]);
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
  toast.warning.mockReset();
  relayAccountApi.keys.mockReset().mockResolvedValue([]);
  relayAccountApi.groups.mockReset().mockResolvedValue([]);
  usageApi.publicSettings.mockReset().mockResolvedValue({});
});

describe("RelaySetupDialog", () => {
  it("starts with the tool it was opened from ticked", () => {
    renderDialog({ initialApp: "gemini" });

    expect(screen.getByText("配置 LuchiKey 中转站")).toBeInTheDocument();
    expect(checkbox("Gemini CLI").checked).toBe(true);
    expect(checkbox("Claude Code").checked).toBe(false);
    expect(checkbox("Codex").checked).toBe(false);
    // 还没输入 Key，不发请求
    expect(fetchModelsForConfig).not.toHaveBeenCalled();
  });

  it("recognises what a pasted key works with and ticks those tools", async () => {
    fetchModelsForConfig.mockResolvedValue([
      { id: "claude-sonnet-4-6", ownedBy: null },
      { id: "gpt-6.2-sol", ownedBy: null },
    ]);
    const user = userEvent.setup();
    renderDialog({ initialApp: "gemini" });

    await user.type(screen.getByLabelText("API Key"), KEY);

    expect(
      await screen.findByText(
        "这把 Key 可用于：Claude Desktop、Claude Code、Codex",
      ),
    ).toBeInTheDocument();
    expect(fetchModelsForConfig).toHaveBeenLastCalledWith(
      "https://luchikeyai.com",
      KEY,
    );
    expect(checkbox("Claude Desktop").checked).toBe(true);
    expect(checkbox("Claude Code").checked).toBe(false);
    expect(checkbox("Codex").checked).toBe(true);
    expect(checkbox("Gemini CLI").checked).toBe(false);
    expect(
      screen.getByText("这把 Key 的分组里没有 Gemini CLI 可用的模型"),
    ).toBeInTheDocument();
  });

  it("does not apply the previous key's automatic tools when the replacement is offline", async () => {
    fetchModelsForConfig.mockResolvedValue([
      { id: "claude-sonnet-4-6", ownedBy: null },
    ]);
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();
    const input = screen.getByLabelText("API Key");
    await user.click(input);
    await user.paste(KEY);
    await screen.findByText("这把 Key 可用于：Claude Desktop、Claude Code");
    expect(checkbox("Claude Desktop")).toBeChecked();
    expect(checkbox("Claude Code")).not.toBeChecked();

    fetchModelsForConfig.mockRejectedValue(new Error("network unreachable"));
    const replacement = KEY + "-replacement";
    await user.clear(input);
    await user.paste(replacement);
    await screen.findByText(/没能自动识别/);
    await user.click(screen.getByRole("button", { name: "保存并切换" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(providersApi.add).toHaveBeenCalledTimes(1);
    const [provider, appId] = providersApi.add.mock.calls[0];
    expect(appId).toBe("codex");
    expect(provider.settingsConfig.auth.OPENAI_API_KEY).toBe(replacement);
    expect(providersApi.switch).toHaveBeenCalledWith("luchikey-codex", "codex");
  });

  it("clears automatic image restrictions when leaving a text-only account key", async () => {
    usageApi.publicSettings.mockResolvedValue({
      codexImageFallbackEnabled: false,
    });
    relayAccountApi.groups.mockResolvedValue([
      { id: 11, name: "Text", platform: "openai", allowImageGeneration: false },
    ]);
    relayAccountApi.keys.mockResolvedValue([
      {
        id: 12,
        name: "Text Key",
        key: KEY,
        groupId: 11,
        groupIds: [11],
        status: "active",
      },
    ]);
    fetchModelsForConfig.mockResolvedValue([
      { id: "gpt-6.2-sol", ownedBy: null },
    ]);
    const user = userEvent.setup();
    renderDialog({}, { signedIn: true });
    await user.click(await screen.findByRole("button", { name: /Text Key/ }));
    await screen.findByText("这把 Key 可用于：Codex");
    const imageSwitch = screen.getByRole("switch", {
      name: "允许 Codex 直接生图",
    });
    await waitFor(() => expect(imageSwitch).not.toBeChecked());
    const input = screen.getByLabelText("API Key");
    await user.clear(input);
    await user.paste(KEY + "-external");
    await screen.findByText("这把 Key 可用于：Codex");
    expect(imageSwitch).toBeChecked();
  });

  it("keeps explicit tool and image choices when replacing a key", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(checkbox("Gemini CLI"));
    const imageSwitch = screen.getByRole("switch", {
      name: "允许 Codex 直接生图",
    });
    await user.click(imageSwitch);
    const input = screen.getByLabelText("API Key");
    await user.click(input);
    await user.paste(KEY);
    await user.clear(input);
    fetchModelsForConfig.mockResolvedValue([
      { id: "claude-sonnet-4-6", ownedBy: null },
    ]);
    await user.paste(KEY + "-replacement");
    await screen.findByText("这把 Key 可用于：Claude Desktop、Claude Code");
    expect(checkbox("Claude Desktop")).not.toBeChecked();
    expect(checkbox("Claude Code")).not.toBeChecked();
    expect(checkbox("Gemini CLI")).toBeChecked();
    expect(checkbox("Codex")).toBeChecked();
    expect(imageSwitch).not.toBeChecked();
  });

  it("saves the key for the ticked tools, switches to the relay and closes", async () => {
    fetchModelsForConfig.mockResolvedValue([
      { id: "gpt-7-test", ownedBy: null },
    ]);
    const user = userEvent.setup();
    const { onOpenChange, invalidate } = renderDialog();

    await user.type(screen.getByLabelText("API Key"), KEY);
    await screen.findByText("这把 Key 可用于：Codex");
    await user.click(screen.getByRole("button", { name: "保存并切换" }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(providersApi.add).toHaveBeenCalledTimes(1);
    const [provider, appId] = providersApi.add.mock.calls[0];
    expect(appId).toBe("codex");
    expect(provider.id).toBe("luchikey-codex");
    expect(provider.settingsConfig.auth).toEqual({ OPENAI_API_KEY: KEY });
    // 用的是这把 Key 实际有的模型，常规模型使用裸 ?format=codex 保留多分组聚合，且保留生图扩展标记
    expect(provider.settingsConfig.config).toContain('model = "gpt-7-test"');
    expect(provider.settingsConfig.config).toContain(
      'model_catalog_url = "https://luchikeyai.com/v1/models?format=codex"',
    );
    expect(provider.settingsConfig.config).toContain(
      '"x-openai-actor-authorization" = "local-image-extension"',
    );
    expect(providersApi.switch).toHaveBeenCalledWith("luchikey-codex", "codex");
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["providers", "codex"],
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["codexWebSocketState"],
    });
    expect(providersApi.updateTrayMenu).toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith(
      "已切到 LuchiKey 中转站：Codex",
      expect.objectContaining({ description: expect.any(String) }),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("only saves when asked not to switch", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();

    await user.type(screen.getByLabelText("API Key"), KEY);
    await user.click(
      screen.getByRole("switch", { name: "保存后立即切到中转站" }),
    );
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(providersApi.add).toHaveBeenCalledTimes(1);
    expect(providersApi.switch).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith(
      "已保存：Codex",
      expect.objectContaining({ description: undefined }),
    );
  });

  it("refuses to save without a key", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();

    await user.click(screen.getByRole("button", { name: "保存并切换" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "请先粘贴 API Key",
    );
    expect(providersApi.add).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("refuses to save a key the relay rejects", async () => {
    fetchModelsForConfig.mockRejectedValue(
      'HTTP 401 Unauthorized: {"code":"INVALID_API_KEY"}',
    );
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();

    await user.type(screen.getByLabelText("API Key"), KEY);
    expect(
      await screen.findByText("API Key 无效，请到控制台核对后重新粘贴。"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存并切换" }));

    expect(providersApi.add).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("refuses to save with no tool ticked", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByLabelText("API Key"), KEY);
    await user.click(checkbox("Codex"));
    await user.click(screen.getByRole("button", { name: "保存并切换" }));

    expect(await screen.findByText("请至少勾选一个工具")).toBeInTheDocument();
    expect(providersApi.add).not.toHaveBeenCalled();
  });

  it("still lets the user save by hand when recognition cannot reach the relay without leaking raw error text", async () => {
    fetchModelsForConfig.mockRejectedValue(new Error("network unreachable"));
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog({ initialApp: "claude" });

    await user.type(screen.getByLabelText("API Key"), KEY);
    const notice = await screen.findByText(
      "没能自动识别（暂时连不上中转站，请检查网络或代理设置后重试），可以手动勾选后保存。",
    );
    expect(notice).toBeInTheDocument();
    expect(notice).not.toHaveAttribute("title");
    // 原来勾着的不动
    expect(checkbox("Claude Code").checked).toBe(true);
    await user.click(screen.getByRole("button", { name: "保存并切换" }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(providersApi.add.mock.calls[0][1]).toBe("claude");
    expect(toast.warning).toHaveBeenCalledTimes(1);
  });

  it("stays open and names the tool when saving fails", async () => {
    providersApi.add.mockRejectedValue(new Error("settings.json is read-only"));
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog({ initialApp: "claude" });

    await user.type(screen.getByLabelText("API Key"), KEY);
    await user.click(screen.getByRole("button", { name: "保存并切换" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Claude Code 配置失败：settings.json is read-only",
        expect.anything(),
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("updates an existing relay card with the new key", async () => {
    const existing = buildRelayProvider("codex", "sk-old-0123456789");
    providersApi.getAll.mockResolvedValue({ [existing.id]: existing });
    providersApi.getCurrent.mockResolvedValue(existing.id);
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();

    await user.type(screen.getByLabelText("API Key"), KEY);
    await user.click(screen.getByRole("button", { name: "保存并切换" }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(providersApi.add).not.toHaveBeenCalled();
    expect(providersApi.update.mock.calls[0][0].settingsConfig.auth).toEqual({
      OPENAI_API_KEY: KEY,
    });
  });

  it("masks the key until the user asks to see it", async () => {
    const user = userEvent.setup();
    renderDialog();
    const input = screen.getByLabelText("API Key") as HTMLInputElement;

    expect(input.type).toBe("password");
    await user.click(screen.getByRole("button", { name: "显示 Key" }));
    expect(input.type).toBe("text");
    await user.click(screen.getByRole("button", { name: "隐藏 Key" }));
    expect(input.type).toBe("password");
  });

  it("opens the console's key page in the app", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByRole("button", { name: /去控制台获取 Key/ }));

    expect(relayConsoleApi.open).toHaveBeenCalledWith(
      "/keys",
      "LuchiKey 控制台",
    );
    expect(settingsApi.openExternal).not.toHaveBeenCalled();
  });

  it("waits for the key check when saved straight after pasting", async () => {
    let finishCheck: (models: { id: string; ownedBy: null }[]) => void = () =>
      undefined;
    fetchModelsForConfig.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishCheck = resolve;
        }),
    );
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();

    await user.click(screen.getByLabelText("API Key"));
    await user.paste(KEY);
    await user.click(screen.getByRole("button", { name: "保存并切换" }));

    // 识别还没回来：什么都没写
    expect(providersApi.add).not.toHaveBeenCalled();
    await waitFor(() => expect(fetchModelsForConfig).toHaveBeenCalled());
    finishCheck([{ id: "gpt-7-test", ownedBy: null }]);

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    const [provider] = providersApi.add.mock.calls[0];
    expect(provider.settingsConfig.config).toContain('model = "gpt-7-test"');
  });

  it("refuses a key rejected by the check it waited for", async () => {
    fetchModelsForConfig.mockRejectedValue("HTTP 401 Unauthorized");
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();

    await user.click(screen.getByLabelText("API Key"));
    await user.paste(KEY);
    await user.click(screen.getByRole("button", { name: "保存并切换" }));

    expect(
      await screen.findAllByText("API Key 无效，请到控制台核对后重新粘贴。"),
    ).not.toHaveLength(0);
    expect(providersApi.add).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("sets up the tools the key works with when saved before recognition finished", async () => {
    const pending: ((models: { id: string; ownedBy: null }[]) => void)[] = [];
    fetchModelsForConfig.mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(resolve);
        }),
    );
    const user = userEvent.setup();
    // 从 Claude Code 页面打开，默认勾的是 Claude Code；这把 Key 只能用于 Codex
    const { onOpenChange } = renderDialog({ initialApp: "claude" });

    await user.click(screen.getByLabelText("API Key"));
    await user.paste(KEY);
    await user.click(screen.getByRole("button", { name: "保存并切换" }));
    await waitFor(() => expect(fetchModelsForConfig).toHaveBeenCalled());
    for (const resolve of pending)
      resolve([{ id: "gpt-7-test", ownedBy: null }]);

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(
      providersApi.add.mock.calls.map(([provider]) => provider.id),
    ).toEqual(["luchikey-codex"]);
  });

  it("lets the user turn off Codex direct image generation in the setup dialog", async () => {
    providersApi.getAll.mockResolvedValue({});
    providersApi.getCurrent.mockResolvedValue("codex-official");
    fetchModelsForConfig.mockResolvedValue([
      { id: "gpt-6.2-sol", ownedBy: null },
    ]);
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog({ initialApp: "codex" });

    await user.click(screen.getByLabelText("API Key"));
    await user.paste(KEY);
    const imgSwitch = screen.getByRole("switch", {
      name: "允许 Codex 直接生图",
    });
    expect(imgSwitch).toBeChecked();
    await user.click(imgSwitch);
    expect(imgSwitch).not.toBeChecked();

    await user.click(screen.getByRole("button", { name: "保存并切换" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    const created = providersApi.add.mock.calls[0]?.[0] as {
      settingsConfig: { config: string };
    };
    expect(created.settingsConfig.config).not.toContain(
      "local-image-extension",
    );
    expect(created.settingsConfig.config).toContain(
      'model_catalog_url = "https://luchikeyai.com/v1/models?format=codex"',
    );
  });

  it("updates model_catalog_url when re-keying an existing Codex relay card to a restricted-model multi-group key", async () => {
    const existing = buildRelayProvider("codex", "sk-old-0123456789");
    existing.settingsConfig.config = `${existing.settingsConfig.config}\nsupports_websockets = true\n\n[features]\nimage_generation = true`;
    providersApi.getAll.mockResolvedValue({ [existing.id]: existing });
    providersApi.getCurrent.mockResolvedValue(existing.id);
    fetchModelsForConfig.mockResolvedValue([
      { id: "claude-sonnet-4-6", ownedBy: null },
      { id: "gpt-6.3-astra", ownedBy: null },
    ]);
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog({ initialApp: "codex" });

    await user.click(screen.getByLabelText("API Key"));
    await user.paste(KEY);
    await screen.findByText(
      "这把 Key 可用于：Claude Desktop、Claude Code、Codex",
    );
    // 工具页单工具换 Key：Key 支持 initialApp（Codex）时默认只勾 Codex，不静默勾选其他工具
    expect(checkbox("Codex")).toBeChecked();
    expect(checkbox("Claude Desktop")).not.toBeChecked();
    expect(checkbox("Claude Code")).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "保存并切换" }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(providersApi.update).toHaveBeenCalledTimes(1);
    const updated = providersApi.update.mock.calls[0]?.[0] as {
      settingsConfig: { config: string };
    };
    expect(updated.settingsConfig.config).toContain('model = "gpt-6.3-astra"');
    expect(updated.settingsConfig.config).toContain(
      'model_catalog_url = "https://luchikeyai.com/v1/models?format=codex&model=gpt-6.3-astra"',
    );
    expect(updated.settingsConfig.config).toContain(
      '"x-openai-actor-authorization" = "local-image-extension"',
    );
    expect(updated.settingsConfig.config).toContain(
      "supports_websockets = true",
    );
    expect(updated.settingsConfig.config).toContain("image_generation = true");
  });

  it("filters Studio-managed keys, renders account key fetch errors with Retry, and keeps initialApp ticked when picking an incompatible key", async () => {
    relayAccountApi.keys.mockRejectedValue({
      kind: "server",
      message: "keys unavailable",
    });
    relayAccountApi.groups.mockResolvedValue([
      {
        id: 1,
        name: "Anthropic Only",
        description: "",
        platform: "anthropic",
        rateMultiplier: 1,
        subscriptionType: "standard",
        claudeCodeOnly: false,
        allowMessagesDispatch: false,
        allowImageGeneration: false,
      },
    ]);
    const user = userEvent.setup();
    renderDialog({ initialApp: "codex" }, { signedIn: true });

    const retryBtn = await screen.findByRole("button", { name: "重试" });
    relayAccountApi.keys.mockResolvedValue([
      {
        id: 1,
        key: "sk-studio-managed-0001",
        name: "luchikey-default-image",
        groupId: 1,
        groupIds: [1],
        status: "active",
        quota: 0,
        quotaUsed: 0,
        expiresAt: null,
        rateLimit5h: 0,
        usage5h: 0,
        reset5hAt: null,
        rateLimit1d: 0,
        usage1d: 0,
        rateLimit7d: 0,
        usage7d: 0,
        group: null,
      },
      {
        id: 2,
        key: "sk-claude-only-0123456789",
        name: "Claude Key",
        groupId: 1,
        groupIds: [1],
        status: "active",
        quota: 0,
        quotaUsed: 0,
        expiresAt: null,
        rateLimit5h: 0,
        usage5h: 0,
        reset5hAt: null,
        rateLimit1d: 0,
        usage1d: 0,
        rateLimit7d: 0,
        usage7d: 0,
        group: null,
      },
    ]);

    await user.click(retryBtn);
    expect(await screen.findByText("Claude Key")).toBeInTheDocument();
    expect(screen.queryByText("luchikey-default-image")).toBeNull();
    expect(
      screen.getByText("这把 Key 的分组里没有 Codex 可用的模型"),
    ).toBeInTheDocument();

    fetchModelsForConfig.mockResolvedValue([
      { id: "claude-sonnet-4-6", ownedBy: null },
    ]);
    await user.click(screen.getByRole("button", { name: /Claude Key/ }));
    expect(screen.getByLabelText("API Key")).toHaveValue(
      "sk-claude-only-0123456789",
    );
    // 点了不兼容 initialApp 的账号 Key，不能静默取消勾选 Codex
    expect(checkbox("Codex").checked).toBe(true);
  });

  it("shows formError instead of leaving saving stuck when handleSave throws unexpectedly", async () => {
    fetchModelsForConfig.mockResolvedValue([
      { id: "gpt-7-test", ownedBy: null },
    ]);
    const user = userEvent.setup();
    const { onOpenChange, invalidate } = renderDialog({ initialApp: "codex" });
    invalidate.mockRejectedValueOnce(new Error("cache invalidate failed"));

    await user.type(screen.getByLabelText("API Key"), KEY);
    await screen.findByText("这把 Key 可用于：Codex");
    await user.click(screen.getByRole("button", { name: "保存并切换" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "cache invalidate failed",
    );
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "保存并切换" })).toBeEnabled();
  });

  it("loads Codex image fallback and renders image badges when Codex is ticked after opening from Claude (C3-FE-P2)", async () => {
    usageApi.publicSettings.mockResolvedValue({
      codexImageFallbackEnabled: true,
      codexImageFallbackGroupName: "Image Fallback",
      codexImageFallbackPrice: 0.08,
    });
    relayAccountApi.groups.mockResolvedValue([
      {
        id: 10,
        name: "Multi Group",
        description: "",
        platform: "openai",
        rateMultiplier: 1,
        subscriptionType: "standard",
        claudeCodeOnly: false,
        allowMessagesDispatch: true,
        allowImageGeneration: true,
      },
    ]);
    relayAccountApi.keys.mockResolvedValue([
      {
        id: 7,
        key: "sk-multi-codex-0123456789",
        name: "Multi Tool Key",
        groupId: 10,
        groupIds: [10],
        status: "active",
        quota: 0,
        quotaUsed: 0,
        expiresAt: null,
        rateLimit5h: 0,
        usage5h: 0,
        reset5hAt: null,
        rateLimit1d: 0,
        usage1d: 0,
        rateLimit7d: 0,
        usage7d: 0,
        group: null,
      },
    ]);

    const user = userEvent.setup();
    renderDialog({ initialApp: "claude" }, { signedIn: true });

    expect(await screen.findByText("Multi Tool Key")).toBeInTheDocument();
    // 未勾选 Codex 时不查 Codex 公开设置，也不展示 Codex 生图徽标
    expect(usageApi.publicSettings).not.toHaveBeenCalled();
    expect(screen.queryByText("支持生图")).toBeNull();

    // 勾选 Codex 后立即触发 publicSettings 查询并展示生图徽标
    await user.click(checkbox("Codex"));
    await waitFor(() => expect(usageApi.publicSettings).toHaveBeenCalled());
    expect(await screen.findByText("支持生图")).toBeInTheDocument();
  });

  it("hardens key input attributes and omits raw check.message from tooltip", async () => {
    fetchModelsForConfig.mockRejectedValueOnce(
      new Error("HTTP 403 forbidden raw-upstream-secret-token"),
    );
    const user = userEvent.setup();
    renderDialog();

    const input = screen.getByLabelText("API Key");
    expect(input).toHaveAttribute("autocomplete", "off");
    expect(input).toHaveAttribute("spellcheck", "false");

    await user.type(input, "sk-forbidden-key");
    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveAttribute("title");
    expect(alert).not.toHaveTextContent("raw-upstream-secret-token");
  });
});
