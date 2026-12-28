import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { buildRelayProvider } from "@/config/edition";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  keys: vi.fn(),
  groups: vi.fn(),
  keysUsage: vi.fn(),
  deleteKey: vi.fn(),
  createKey: vi.fn(),
  dashboard: vi.fn(),
  testKey: vi.fn(),
}));
const keyEditApi = vi.hoisted(() => ({ detail: vi.fn(), update: vi.fn() }));
const providersApi = vi.hoisted(() => ({
  getAll: vi.fn(async (_app?: string) => ({})),
  getCurrent: vi.fn(async (_app?: string) => ""),
  updateTrayMenu: vi.fn(async () => true),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayKeyEdit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayKeyEdit")>()),
  keyEditApi,
}));
vi.mock("@/lib/api/providers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/providers")>()),
  providersApi,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  providersApi,
}));
vi.mock("@/lib/api/relayKeyConcurrency", () => ({
  keyConcurrencyApi: {
    list: vi.fn(async () => ({
      queuePolicy: { maxWaiting: 0, timeoutSeconds: 0 },
      items: [],
    })),
  },
}));
vi.mock("@/lib/api/relayKeyRisk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayKeyRisk")>()),
  keyRiskApi: { list: vi.fn(async () => []), acknowledge: vi.fn() },
}));
vi.mock("@/lib/api/relayPricing", () => ({
  pricingApi: { groupRates: vi.fn(async () => ({})) },
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi: {
    publicSettings: vi.fn(async () => ({ serverUtcOffset: "+08:00" })),
  },
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    loading: false,
    signedIn: true,
    status: { user: { id: 1 } },
    openLogin: vi.fn(),
    reportError: vi.fn(),
  }),
  useRelayAccountActions: () => ({
    loading: false,
    signedIn: true,
    status: { user: { id: 1 } },
    openLogin: vi.fn(),
    reportError: vi.fn(),
  }),
  useRelayErrorReporter: () =>
    (() => ({
      loading: false,
      signedIn: true,
      status: { user: { id: 1 } },
      openLogin: vi.fn(),
      reportError: vi.fn(),
    }))().reportError ?? (() => {}),
}));

import { KeysPage } from "@/components/luchikey/keys/KeysPage";

const group: RelayGroup = {
  id: 3,
  name: "Claude",
  description: "",
  platform: "anthropic",
  rateMultiplier: 1,
  subscriptionType: "standard",
  claudeCodeOnly: false,
  allowMessagesDispatch: false,
};

function makeKey(
  id: number,
  overrides: Partial<RelayApiKey> = {},
): RelayApiKey {
  return {
    id,
    key: `sk-key-${id}`,
    name: `Key ${id}`,
    groupId: 3,
    groupIds: [3],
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
    group,
    ...overrides,
  };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <KeysPage />
      </QueryClientProvider>,
    ),
  };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  window.localStorage.clear();
  relayAccountApi.status.mockResolvedValue({ signedIn: true, user: { id: 1 } });
  relayAccountApi.groups.mockResolvedValue([group]);
  relayAccountApi.keysUsage.mockResolvedValue([]);
  relayAccountApi.deleteKey.mockResolvedValue(undefined);
  keyEditApi.update.mockReset().mockResolvedValue(undefined);
  providersApi.getAll.mockResolvedValue({});
  providersApi.getCurrent.mockResolvedValue("");
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

describe("Keys bulk operations", () => {
  it("selects all visible regular keys but not studio-managed ones", async () => {
    const user = userEvent.setup();
    relayAccountApi.keys.mockResolvedValue([
      makeKey(1),
      makeKey(2),
      makeKey(3),
      makeKey(4),
      makeKey(5, { name: "luchikey-default-image" }),
    ]);
    renderPage();

    const toolbar = await screen.findByTestId("lk-keys-toolbar");
    await user.click(within(toolbar).getByRole("button", { name: "多选" }));
    await user.click(screen.getByLabelText("全选当前列表（4）"));

    expect(screen.getByTestId("lk-key-bulk-bar")).toHaveTextContent(
      "已选 4 张",
    );
    expect(
      within(screen.getByTestId("lk-studio-managed-keys")).queryByRole(
        "checkbox",
      ),
    ).toBeNull();
  });

  it("asks before disabling keys a tool is using", async () => {
    const user = userEvent.setup();
    relayAccountApi.keys.mockResolvedValue([
      makeKey(1),
      makeKey(2),
      makeKey(3),
      makeKey(4),
    ]);
    const relayProvider = buildRelayProvider("claude", "sk-key-1");
    providersApi.getAll.mockImplementation(async (app?: string) =>
      app === "claude" ? { [relayProvider.id]: relayProvider } : {},
    );
    providersApi.getCurrent.mockImplementation(async (app?: string) =>
      app === "claude" ? relayProvider.id : "",
    );
    renderPage();

    const toolbar = await screen.findByTestId("lk-keys-toolbar");
    await user.click(within(toolbar).getByRole("button", { name: "多选" }));
    await user.click(screen.getByLabelText("选择「Key 1」"));
    await user.click(
      within(screen.getByTestId("lk-key-bulk-bar")).getByRole("button", {
        name: "停用",
      }),
    );

    expect(
      await screen.findByText(/正在用其中的 Key，停用后它们的请求会失败/),
    ).toBeInTheDocument();
  });

  it("skips used-up and expired keys when enabling", async () => {
    const user = userEvent.setup();
    relayAccountApi.keys.mockResolvedValue([
      makeKey(1, { status: "inactive" }),
      makeKey(2, { status: "quota_exhausted" }),
      makeKey(3, { status: "expired" }),
      makeKey(4, { status: "inactive" }),
    ]);
    renderPage();

    const toolbar = await screen.findByTestId("lk-keys-toolbar");
    await user.click(within(toolbar).getByRole("button", { name: "多选" }));
    await user.click(screen.getByLabelText("全选当前列表（4）"));
    await user.click(
      within(screen.getByTestId("lk-key-bulk-bar")).getByRole("button", {
        name: "启用",
      }),
    );

    await waitFor(() => expect(keyEditApi.update).toHaveBeenCalledTimes(2));
    expect(toast.info).toHaveBeenCalledWith(expect.stringContaining("2 张"));
  });

  it("retries only the keys that failed during bulk edit", async () => {
    const user = userEvent.setup();
    relayAccountApi.keys.mockResolvedValue([
      makeKey(1),
      makeKey(2),
      makeKey(3),
      makeKey(4),
    ]);
    keyEditApi.update.mockImplementation(async (id: number) => {
      if (id === 2) throw new Error("fail 2");
    });
    renderPage();

    const toolbar = await screen.findByTestId("lk-keys-toolbar");
    await user.click(within(toolbar).getByRole("button", { name: "多选" }));
    await user.click(screen.getByLabelText("选择「Key 1」"));
    await user.click(screen.getByLabelText("选择「Key 2」"));
    await user.click(
      within(screen.getByTestId("lk-key-bulk-bar")).getByRole("button", {
        name: "批量编辑…",
      }),
    );

    const dialog = await screen.findByTestId("lk-bulk-edit-keys-dialog");
    await user.click(within(dialog).getByLabelText("额度上限（¥ / $ 1:1）"));
    await user.click(
      within(dialog).getByRole("button", { name: "应用到 2 张 Key" }),
    );

    await waitFor(() =>
      expect(within(dialog).getByText(/#2 Key 2/)).toBeInTheDocument(),
    );
    expect(
      within(dialog).getByRole("button", { name: "应用到 1 张 Key" }),
    ).toBeInTheDocument();
  });

  it("deletes the selected keys after confirming", async () => {
    const user = userEvent.setup();
    relayAccountApi.keys.mockResolvedValue([
      makeKey(1),
      makeKey(2),
      makeKey(3),
      makeKey(4),
    ]);
    renderPage();

    const toolbar = await screen.findByTestId("lk-keys-toolbar");
    await user.click(within(toolbar).getByRole("button", { name: "多选" }));
    await user.click(screen.getByLabelText("选择「Key 1」"));
    await user.click(
      within(screen.getByTestId("lk-key-bulk-bar")).getByRole("button", {
        name: "删除…",
      }),
    );
    await user.click(await screen.findByRole("button", { name: "删除 1 张" }));

    await waitFor(() =>
      expect(relayAccountApi.deleteKey).toHaveBeenCalledWith(1),
    );
  });

  it("preserves user input and failure list when keys refresh while bulk edit dialog is open", async () => {
    const user = userEvent.setup();
    relayAccountApi.keys.mockResolvedValue([
      makeKey(1),
      makeKey(2),
      makeKey(3),
      makeKey(4),
    ]);
    keyEditApi.update.mockImplementation(async (id: number) => {
      if (id === 2) throw new Error("fail 2");
    });
    const { client } = renderPage();

    const toolbar = await screen.findByTestId("lk-keys-toolbar");
    await user.click(within(toolbar).getByRole("button", { name: "多选" }));
    await user.click(screen.getByLabelText("选择「Key 1」"));
    await user.click(screen.getByLabelText("选择「Key 2」"));
    await user.click(
      within(screen.getByTestId("lk-key-bulk-bar")).getByRole("button", {
        name: "批量编辑…",
      }),
    );

    const dialog = await screen.findByTestId("lk-bulk-edit-keys-dialog");
    await user.click(within(dialog).getByLabelText("额度上限（¥ / $ 1:1）"));
    const quotaInput = within(dialog).getByPlaceholderText("不限");
    await user.type(quotaInput, "50");
    await user.click(
      within(dialog).getByRole("button", { name: "应用到 2 张 Key" }),
    );
    await waitFor(() =>
      expect(within(dialog).getByText(/#2 Key 2/)).toBeInTheDocument(),
    );

    // 模拟后台刷新返回新数组引用
    const callsBefore = relayAccountApi.keys.mock.calls.length;
    relayAccountApi.keys.mockResolvedValue([
      makeKey(1, { quota: 50 }),
      makeKey(2),
      makeKey(3),
      makeKey(4),
    ]);
    await client.invalidateQueries({ queryKey: ["luchikey-relay", "keys"] });
    await waitFor(() =>
      expect(relayAccountApi.keys.mock.calls.length).toBeGreaterThan(
        callsBefore,
      ),
    );

    expect(quotaInput).toHaveValue("50");
    expect(within(dialog).getByText(/#2 Key 2/)).toBeInTheDocument();
  });

  it("shows per-item failure reasons when bulk status or delete partially fails", async () => {
    const user = userEvent.setup();
    relayAccountApi.keys.mockResolvedValue([
      makeKey(1),
      makeKey(2),
      makeKey(3),
      makeKey(4),
    ]);
    relayAccountApi.deleteKey.mockImplementation(async (id: number) => {
      if (id === 2) throw new Error("delete blocked");
    });
    renderPage();

    const toolbar = await screen.findByTestId("lk-keys-toolbar");
    await user.click(within(toolbar).getByRole("button", { name: "多选" }));
    await user.click(screen.getByLabelText("选择「Key 1」"));
    await user.click(screen.getByLabelText("选择「Key 2」"));
    await user.click(
      within(screen.getByTestId("lk-key-bulk-bar")).getByRole("button", {
        name: "删除…",
      }),
    );
    await user.click(await screen.findByRole("button", { name: "删除 2 张" }));

    const alert = await screen.findByTestId("lk-key-bulk-failures");
    expect(alert).toHaveTextContent("#2 Key 2");
    expect(alert).toHaveTextContent("delete blocked");
  });
});
