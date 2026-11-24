import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { EDITION, buildRelayProvider } from "@/config/edition";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  keys: vi.fn(),
  groups: vi.fn(),
  keysUsage: vi.fn(),
  deleteKey: vi.fn(),
  createKey: vi.fn(),
  dashboard: vi.fn(),
}));
const providersApi = vi.hoisted(() => ({
  getAll: vi.fn(),
  getCurrent: vi.fn(),
  updateTrayMenu: vi.fn(),
}));
const relayConsoleApi = vi.hoisted(() => ({
  open: vi.fn(),
  clearData: vi.fn(),
}));
const relayHelpers = vi.hoisted(() => ({
  applyRelayKey: vi.fn(),
  checkRelayKey: vi.fn(),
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
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  providersApi,
  relayConsoleApi,
}));
vi.mock("@/lib/luchikey/relay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/luchikey/relay")>()),
  ...relayHelpers,
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { RelayAccountProvider } from "@/components/luchikey/account/RelayAccountProvider";
import { KeysPage } from "@/components/luchikey/keys/KeysPage";

const groups: RelayGroup[] = [
  {
    id: 3,
    name: "Claude",
    description: "",
    platform: "anthropic",
    rateMultiplier: 1,
    subscriptionType: "standard",
    claudeCodeOnly: false,
    allowMessagesDispatch: false,
  },
];
const apiKey = (overrides: Partial<RelayApiKey>): RelayApiKey => ({
  id: 1,
  key: "sk-claude-0001aaaa",
  name: "我的电脑",
  groupId: 3,
  groupIds: null,
  status: "active",
  quota: 0,
  quotaUsed: 0,
  expiresAt: null,
  rateLimit5h: 5,
  usage5h: 3,
  reset5hAt: null,
  rateLimit1d: 0,
  usage1d: 0,
  rateLimit7d: 0,
  usage7d: 0,
  group: groups[0],
  ...overrides,
});
const claudeRelay = buildRelayProvider("claude", "sk-claude-0001aaaa");

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RelayAccountProvider>
        <KeysPage />
      </RelayAccountProvider>
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  });
  relayAccountApi.keys.mockReset().mockResolvedValue([
    apiKey({}),
    apiKey({
      id: 2,
      key: "sk-other-0002bbbb",
      name: "备用",
      status: "expired",
    }),
  ]);
  relayAccountApi.groups.mockReset().mockResolvedValue(groups);
  relayAccountApi.keysUsage
    .mockReset()
    .mockResolvedValue([
      { apiKeyId: 1, todayActualCost: 1.5, totalActualCost: 9 },
    ]);
  relayAccountApi.deleteKey.mockReset().mockResolvedValue(undefined);
  providersApi.getAll
    .mockReset()
    .mockImplementation(async (app: string) =>
      app === "claude" ? { [claudeRelay.id]: claudeRelay } : {},
    );
  providersApi.getCurrent
    .mockReset()
    .mockImplementation(async (app: string) =>
      app === "claude" ? claudeRelay.id : "",
    );
  providersApi.updateTrayMenu.mockReset().mockResolvedValue(true);
  relayHelpers.checkRelayKey.mockReset().mockResolvedValue({
    status: "ok",
    apps: ["claude"],
    models: {},
    catalog: { codex: [], gemini: [] },
  });
  relayHelpers.applyRelayKey
    .mockReset()
    .mockResolvedValue([{ appId: "claude", ok: true }]);
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("KeysPage", () => {
  it("lists the account's keys with their tools, cost and the tool using them", async () => {
    renderPage();
    const row = await screen.findByTestId("lk-key-1");
    expect(within(row).getByText("我的电脑")).toBeTruthy();
    expect(within(row).getByText("sk-cla…aaaa")).toBeTruthy();
    expect(within(row).getByText("正在用于 Claude Code")).toBeTruthy();
    await waitFor(() =>
      expect(within(row).getByText("今日 $1.50")).toBeTruthy(),
    );
    expect(
      within(screen.getByTestId("lk-key-2")).getByText("已过期"),
    ).toBeTruthy();
  });

  it("only offers the tools the key's group supports, then applies the key", async () => {
    const user = userEvent.setup();
    renderPage();
    const row = await screen.findByTestId("lk-key-1");
    await user.click(within(row).getByRole("button", { name: /用于…/ }));

    const codex = await screen.findByRole("menuitem", { name: /用于 Codex/ });
    expect(codex).toHaveAttribute("aria-disabled", "true");
    expect(codex).toHaveTextContent("这个分组不能用于 Codex");

    await user.click(
      screen.getByRole("menuitem", { name: /用于 Claude Code/ }),
    );
    await waitFor(() =>
      expect(relayHelpers.applyRelayKey).toHaveBeenCalledWith(
        expect.objectContaining({
          apiKey: "sk-claude-0001aaaa",
          apps: ["claude"],
          activate: true,
          baseUrl: EDITION.relayBaseUrl,
        }),
      ),
    );
    expect(toast.success).toHaveBeenCalled();
  });

  it("warns before deleting a key a tool is using", async () => {
    const user = userEvent.setup();
    renderPage();
    const row = await screen.findByTestId("lk-key-1");
    await user.click(within(row).getByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: /删除/ }));

    const dialog = await screen
      .findByRole("alertdialog")
      .catch(() => screen.findByRole("dialog"));
    expect(dialog).toHaveTextContent("Claude Code 正在用这把 Key");
    await user.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() =>
      expect(relayAccountApi.deleteKey).toHaveBeenCalledWith(1),
    );
    expect(toast.success).toHaveBeenCalledWith("已删除 Key「我的电脑」");
  });
});
