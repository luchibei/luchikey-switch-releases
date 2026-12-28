import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { parse as parseToml } from "smol-toml";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { buildRelayProvider } from "@/config/edition";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";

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
  applyClaudePluginConfig: vi.fn(),
}));
const usageApi = vi.hoisted(() => ({
  publicSettings: vi.fn(),
}));
const fetchModelsForConfig = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));
const createKeyMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/providers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/providers")>()),
  providersApi,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  providersApi,
  settingsApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api/model-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/model-fetch")>()),
  fetchModelsForConfig,
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/relayAccount")>();
  return {
    ...actual,
    relayAccountApi: {
      ...actual.relayAccountApi,
      createKey: createKeyMock,
    },
  };
});
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({ reportError: vi.fn() }),
  useRelayAccountActions: () => ({ reportError: vi.fn() }),
  useRelayErrorReporter: () =>
    (() => ({ reportError: vi.fn() }))().reportError ?? (() => {}),
}));

import { HomeQuickSetupDialog } from "@/components/luchikey/home/HomeQuickSetupDialog";
import { resetPreferredRelayOriginForTests } from "@/lib/luchikey/relay";

const makeGroup = (
  id: number,
  platform: string,
  allowImageGeneration: boolean,
): RelayGroup => ({
  id,
  name: `group-${id}`,
  description: "",
  platform,
  rateMultiplier: 1,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
  allowImageGeneration,
});

const makeKey = (overrides: Partial<RelayApiKey>): RelayApiKey => ({
  id: 1,
  key: "sk-multi-0123456789abcdef",
  name: "Multi-group Astra",
  groupId: 1,
  groupIds: [1, 2],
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
  ...overrides,
});

function renderDialog(
  props: Partial<Parameters<typeof HomeQuickSetupDialog>[0]> = {},
) {
  const onOpenChange = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  render(
    <HomeQuickSetupDialog
      appId="codex"
      keys={[]}
      groups={[]}
      loading={false}
      loadError={null}
      onRetry={vi.fn()}
      onOpenKeysPage={vi.fn()}
      onOpenChange={onOpenChange}
      {...props}
    />,
    { wrapper },
  );
  return { onOpenChange };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  resetPreferredRelayOriginForTests();
  providersApi.getAll.mockReset().mockResolvedValue({});
  providersApi.getCurrent.mockReset().mockResolvedValue("");
  providersApi.add.mockReset().mockResolvedValue(true);
  providersApi.update.mockReset().mockResolvedValue(true);
  providersApi.switch.mockReset().mockResolvedValue({});
  providersApi.updateTrayMenu.mockReset().mockResolvedValue(true);
  settingsApi.get.mockReset().mockResolvedValue({ skipClaudeOnboarding: true });
  usageApi.publicSettings.mockReset().mockResolvedValue({
    codexImageFallbackEnabled: false,
  });
  fetchModelsForConfig.mockReset().mockResolvedValue([]);
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
  toast.warning.mockReset();
  createKeyMock.mockReset();
});

describe("HomeQuickSetupDialog Codex model_catalog_url integration", () => {
  it("emits model-scoped model_catalog_url and preserves image extension header for a multi-group restricted-model key", async () => {
    const groups = [
      makeGroup(1, "anthropic", false),
      makeGroup(2, "openai", true),
    ];
    const key = makeKey({
      id: 10,
      key: "sk-multi-astra-0001",
      name: "Astra Multi",
      groupId: 1,
      groupIds: [1, 2],
    });
    fetchModelsForConfig.mockResolvedValue([
      { id: "claude-sonnet-4-6", ownedBy: null },
      { id: "gpt-6.3-astra", ownedBy: null },
    ]);

    const user = userEvent.setup();
    const { onOpenChange } = renderDialog({ keys: [key], groups });

    await user.click(screen.getByRole("button", { name: "一键配置并启用" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));

    expect(providersApi.add).toHaveBeenCalledTimes(1);
    const [provider, appId] = providersApi.add.mock.calls[0];
    expect(appId).toBe("codex");
    const parsed = parseToml(provider.settingsConfig.config) as Record<
      string,
      any
    >;
    expect(parsed.model).toBe("gpt-6.3-astra");
    expect(parsed.model_providers.custom.base_url).toBe(
      "https://luchikeyai.com/v1",
    );
    expect(parsed.model_providers.custom.model_catalog_url).toBe(
      "https://luchikeyai.com/v1/models?format=codex&model=gpt-6.3-astra",
    );
    expect(parsed.model_providers.custom.http_headers).toEqual({
      "x-openai-actor-authorization": "local-image-extension",
    });
  });

  it("omits image header on text-only group while updating model_catalog_url on an existing Codex card", async () => {
    const existing = buildRelayProvider("codex", "sk-old-0001");
    const wsLine = /^\s*supports_websockets\s*=/m.test(
      existing.settingsConfig.config,
    )
      ? ""
      : "\nsupports_websockets = true";
    existing.settingsConfig.config = `${existing.settingsConfig.config}${wsLine}\n\n[features]\nimage_generation = true`;
    providersApi.getAll.mockResolvedValue({ [existing.id]: existing });
    providersApi.getCurrent.mockResolvedValue(existing.id);

    const groups = [
      makeGroup(1, "anthropic", false),
      makeGroup(2, "openai", false),
    ];
    const key = makeKey({
      id: 11,
      key: "sk-multi-text-0002",
      name: "Text-only Multi",
      groupId: 1,
      groupIds: [1, 2],
    });
    fetchModelsForConfig.mockResolvedValue([
      { id: "gpt-6.3-astra", ownedBy: null },
    ]);

    const user = userEvent.setup();
    const { onOpenChange } = renderDialog({ keys: [key], groups });

    await user.click(screen.getByRole("button", { name: "一键配置并启用" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));

    expect(providersApi.update).toHaveBeenCalledTimes(1);
    const [updated, appId] = providersApi.update.mock.calls[0];
    expect(appId).toBe("codex");
    const parsed = parseToml(updated.settingsConfig.config) as Record<
      string,
      any
    >;
    expect(parsed.model).toBe("gpt-6.3-astra");
    expect(parsed.model_providers.custom.model_catalog_url).toBe(
      "https://luchikeyai.com/v1/models?format=codex&model=gpt-6.3-astra",
    );
    expect(parsed.model_providers.custom.http_headers).toBeUndefined();
    expect(parsed.model_providers.custom.supports_websockets).toBe(true);
    expect(parsed.features.image_generation).toBe(true);
  });

  it("shows loading and error states independently when groups are cached but keys are loading or errored", async () => {
    const groups = [makeGroup(2, "openai", true)];
    const onRetry = vi.fn();
    const { rerender } = render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <HomeQuickSetupDialog
          appId="codex"
          keys={[]}
          groups={groups}
          loading={false}
          keysLoading
          groupsLoading={false}
          loadError={null}
          keysError={null}
          groupsError={null}
          onRetry={onRetry}
          onOpenKeysPage={vi.fn()}
          onOpenChange={vi.fn()}
        />
      </QueryClientProvider>,
    );
    // 缓存里有分组但 keys 仍在加载：不能误闪“当前没有可用 Key”
    expect(screen.queryByRole("button", { name: "新建并启用" })).toBeNull();

    rerender(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <HomeQuickSetupDialog
          appId="codex"
          keys={[]}
          groups={groups}
          loading={false}
          keysLoading={false}
          groupsLoading={false}
          loadError={null}
          keysError={{ kind: "network", message: "keys failed" }}
          groupsError={null}
          onRetry={onRetry}
          onOpenKeysPage={vi.fn()}
          onOpenChange={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("defaults to create tab when preferImageKey is true, existing keys are text-only, and an image group exists", () => {
    const groups = [
      makeGroup(1, "openai", false),
      makeGroup(2, "openai", true),
    ];
    const textOnlyKey = makeKey({
      id: 12,
      key: "sk-text-only-1234567890",
      name: "Text Only Key",
      groupId: 1,
      groupIds: [1],
    });
    renderDialog({
      keys: [textOnlyKey],
      groups,
      preferImageKey: true,
    });
    expect(
      screen.getByRole("button", { name: "建 Key 并配置到 Codex" }),
    ).toBeInTheDocument();
  });

  it("separates apply errors from create errors and resets createdKeyRef on tab change", async () => {
    const groups = [makeGroup(2, "openai", true)];
    const existingKey = makeKey({
      id: 21,
      key: "sk-existing-1234567890",
      name: "Existing Key",
      groupId: 2,
      groupIds: [2],
    });
    createKeyMock.mockResolvedValueOnce(
      makeKey({
        id: 22,
        key: "sk-created-first-12345",
        name: "Created First",
        groupId: 2,
        groupIds: [2],
      }),
    );
    providersApi.add.mockRejectedValueOnce(new Error("config write denied"));
    const user = userEvent.setup();
    renderDialog({ keys: [existingKey], groups });

    await user.click(screen.getByRole("button", { name: "新建一把 Key" }));
    await user.click(
      screen.getByRole("button", { name: "建 Key 并配置到 Codex" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("config write denied");
    expect(createKeyMock).toHaveBeenCalledTimes(1);

    // 切到“选已有 Key”再切回“新建一把 Key”后，createdKeyRef 已清空，不会把上一次建好的 Key 错误复用
    await user.click(screen.getByRole("button", { name: "选已有 Key" }));
    await user.click(screen.getByRole("button", { name: "新建一把 Key" }));
    createKeyMock.mockResolvedValueOnce(
      makeKey({
        id: 23,
        key: "sk-created-second-67890",
        name: "Created Second",
        groupId: 2,
        groupIds: [2],
      }),
    );
    providersApi.add.mockResolvedValueOnce(true);
    await user.click(
      screen.getByRole("button", { name: "建 Key 并配置到 Codex" }),
    );

    await waitFor(() => expect(createKeyMock).toHaveBeenCalledTimes(2));
  });
});
