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
vi.mock("@/lib/toast", () => ({ toast }));

import { RelaySetupDialog } from "@/components/luchikey/RelaySetupDialog";

const KEY = "sk-test-0123456789abcdef";

function renderDialog(
  props: Partial<Parameters<typeof RelaySetupDialog>[0]> = {},
) {
  const onOpenChange = vi.fn();
  const queryClient = new QueryClient();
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
  return { onOpenChange, invalidate };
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
      await screen.findByText("这把 Key 可用于：Claude Code、Codex"),
    ).toBeInTheDocument();
    expect(fetchModelsForConfig).toHaveBeenLastCalledWith(
      "https://sub2api.luchi.cc",
      KEY,
    );
    expect(checkbox("Claude Code").checked).toBe(true);
    expect(checkbox("Codex").checked).toBe(true);
    expect(checkbox("Gemini CLI").checked).toBe(false);
    expect(
      screen.getByText("这把 Key 的分组里没有 Gemini CLI 可用的模型"),
    ).toBeInTheDocument();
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
    // 用的是这把 Key 实际有的模型，并写入带 model 的 model_catalog_url 且保留生图扩展标记
    expect(provider.settingsConfig.config).toContain('model = "gpt-7-test"');
    expect(provider.settingsConfig.config).toContain(
      'model_catalog_url = "https://sub2api.luchi.cc/v1/models?format=codex&model=gpt-7-test"',
    );
    expect(provider.settingsConfig.config).toContain(
      '"x-openai-actor-authorization" = "local-image-extension"',
    );
    expect(providersApi.switch).toHaveBeenCalledWith("luchikey-codex", "codex");
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["providers", "codex"],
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

  it("still lets the user save by hand when recognition cannot reach the relay", async () => {
    fetchModelsForConfig.mockRejectedValue(new Error("network unreachable"));
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog({ initialApp: "claude" });

    await user.type(screen.getByLabelText("API Key"), KEY);
    expect(
      await screen.findByText(
        "没能自动识别（network unreachable），可以手动勾选后保存。",
      ),
    ).toBeInTheDocument();
    // 原来勾着的不动
    expect(checkbox("Claude Code").checked).toBe(true);
    await user.click(screen.getByRole("button", { name: "保存并切换" }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(providersApi.add.mock.calls[0][1]).toBe("claude");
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
      'model_catalog_url = "https://sub2api.luchi.cc/v1/models?format=codex&model=gpt-6.2-sol"',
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
    await screen.findByText("这把 Key 可用于：Claude Code、Codex");
    await user.click(checkbox("Claude Code"));
    await user.click(screen.getByRole("button", { name: "保存并切换" }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(providersApi.update).toHaveBeenCalledTimes(1);
    const updated = providersApi.update.mock.calls[0]?.[0] as {
      settingsConfig: { config: string };
    };
    expect(updated.settingsConfig.config).toContain('model = "gpt-6.3-astra"');
    expect(updated.settingsConfig.config).toContain(
      'model_catalog_url = "https://sub2api.luchi.cc/v1/models?format=codex&model=gpt-6.3-astra"',
    );
    expect(updated.settingsConfig.config).toContain(
      '"x-openai-actor-authorization" = "local-image-extension"',
    );
    expect(updated.settingsConfig.config).toContain(
      "supports_websockets = true",
    );
    expect(updated.settingsConfig.config).toContain("image_generation = true");
  });
});
