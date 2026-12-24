import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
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
const keyEditApi = vi.hoisted(() => ({
  detail: vi.fn(),
  update: vi.fn(),
}));
// Key 风险提醒（页面顶上的提醒卡、Key 卡上的「风险」）：默认没有
const keyRiskApi = vi.hoisted(() => ({
  list: vi.fn(),
  acknowledge: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
const copySecret = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/providers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/providers")>()),
  providersApi,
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
vi.mock("@/lib/api/relayKeyEdit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayKeyEdit")>()),
  keyEditApi,
}));
vi.mock("@/lib/api/relayKeyRisk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayKeyRisk")>()),
  keyRiskApi,
}));
vi.mock("@/lib/api/relayPricing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPricing")>()),
  pricingApi: { groupRates: vi.fn(async () => ({})) },
}));
vi.mock("@/lib/api/relayKeyConcurrency", () => ({
  keyConcurrencyApi: {
    list: vi.fn(async () => ({
      queuePolicy: { maxWaiting: 0, timeoutSeconds: 0 },
      items: [],
    })),
  },
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi: {
    publicSettings: vi.fn(async () => ({ mcpEnabled: false })),
  },
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/lib/luchikey/secretClipboard", () => ({ copySecret }));

import { RelayAccountProvider } from "@/components/luchikey/account/RelayAccountProvider";
import { KeysPage } from "@/components/luchikey/keys/KeysPage";
import {
  requestCreateKey,
  takeCreateKeyRequest,
} from "@/components/luchikey/keys/createKeyIntent";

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
  // 「新建 Key」的请求是模块里的一次性标志：不能从一个用例带到下一个
  takeCreateKeyRequest();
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
  keyEditApi.detail.mockReset().mockResolvedValue({
    ipWhitelist: [],
    ipBlacklist: [],
    concurrencyLimit: 0,
  });
  keyEditApi.update.mockReset().mockResolvedValue(undefined);
  keyRiskApi.list.mockReset().mockResolvedValue([]);
  keyRiskApi.acknowledge.mockReset().mockResolvedValue(undefined);
  relayAccountApi.createKey.mockReset();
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
  copySecret.mockReset().mockResolvedValue(undefined);
});

describe("KeysPage", () => {
  it("lists the account's keys as cards with their tools, cost and the tool using them", async () => {
    renderPage();
    const row = await screen.findByTestId("lk-key-1");
    // 名字在卡面上和右边的标题里各出现一次：按标题找
    expect(
      within(row).getByRole("heading", { name: "我的电脑" }),
    ).toBeInTheDocument();
    expect(
      within(row).getByRole("img", {
        name: "我的电脑 · sk-cla…aaaa · 长期有效",
      }),
    ).toHaveAttribute("data-tone", "claude");
    expect(within(row).getByText("sk-cla…aaaa")).toBeTruthy();
    expect(within(row).getByText("正在用于 Claude Code")).toBeTruthy();
    await waitFor(() =>
      expect(within(row).getByText("今日 $1.50")).toBeTruthy(),
    );
    expect(
      within(screen.getByTestId("lk-key-2")).getByText("已过期"),
    ).toBeTruthy();
    expect(screen.getByText("2 张 Key · 1 张可用")).toBeInTheDocument();
    // 完整的 Key 不出现在界面上
    expect(screen.queryByText(/sk-claude-0001aaaa/)).toBeNull();
  });

  it("asks to sign in when signed out, without the key actions", async () => {
    relayAccountApi.status.mockResolvedValue({
      signedIn: false,
      remembered: false,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: null,
    });
    renderPage();
    // 状态读完之前画的是轮廓，读完才是登录卡
    expect(await screen.findByText("登录后查看余额和 Key")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "登录" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "新建 Key" })).toBeNull();
    expect(screen.queryByRole("button", { name: "刷新" })).toBeNull();
    expect(relayAccountApi.keys).not.toHaveBeenCalled();
  });

  it("only offers the tools the key's group supports, then applies the key", async () => {
    const user = userEvent.setup();
    renderPage();
    const row = await screen.findByTestId("lk-key-1");
    await user.click(within(row).getByRole("button", { name: /配置到/ }));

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

  it("edits a key in the app and sends only what changed", async () => {
    const user = userEvent.setup();
    renderPage();
    const row = await screen.findByTestId("lk-key-1");
    await user.click(within(row).getByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: /编辑/ }));

    const dialog = await screen.findByTestId("lk-edit-key-dialog");
    const name = await within(dialog).findByLabelText("名称");
    expect(name).toHaveValue("我的电脑");
    await user.clear(name);
    await user.type(name, "办公室");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(keyEditApi.update).toHaveBeenCalledWith(1, { name: "办公室" }),
    );
    expect(toast.success).toHaveBeenCalledWith("已保存「办公室」");
    expect(keyEditApi.detail).toHaveBeenCalledWith(1);
  });

  it("asks before disabling a key a tool is using", async () => {
    const user = userEvent.setup();
    renderPage();
    const row = await screen.findByTestId("lk-key-1");
    await user.click(within(row).getByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: "停用" }));

    const confirm = await screen
      .findByRole("alertdialog")
      .catch(() => screen.findByRole("dialog"));
    expect(confirm).toHaveTextContent("Claude Code 正在用它");
    await user.click(within(confirm).getByRole("button", { name: "停用" }));
    await waitFor(() =>
      expect(keyEditApi.update).toHaveBeenCalledWith(1, { status: "inactive" }),
    );
    expect(toast.success).toHaveBeenCalledWith("已停用「我的电脑」");
  });

  it("offers no one-click toggle for an expired key", async () => {
    const user = userEvent.setup();
    renderPage();
    const row = await screen.findByTestId("lk-key-2");
    await user.click(within(row).getByRole("button", { name: "更多操作" }));
    expect(
      await screen.findByRole("menuitem", { name: /编辑/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "启用" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "停用" }),
    ).not.toBeInTheDocument();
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

  it("shows the fullest limit: amber from 80%, orange once it is used up", async () => {
    relayAccountApi.keys.mockResolvedValue([
      // 4.6 / 5 按浮点算是 91.999…%，要写成 92%
      apiKey({ usage5h: 4.6 }),
      apiKey({
        id: 2,
        key: "sk-other-0002bbbb",
        name: "Codex 专用",
        status: "quota_exhausted",
        rateLimit5h: 0,
        usage5h: 0,
        quota: 20,
        quotaUsed: 20,
      }),
    ]);
    renderPage();

    const nearlyFull = await screen.findByRole("progressbar", {
      name: "5 小时额度 已用 92%",
    });
    expect(nearlyFull).toHaveAttribute("data-tone", "warn");
    expect(nearlyFull.parentElement).toHaveAttribute("data-level", "warn");

    const usedUp = screen.getByRole("progressbar", { name: "额度 已用 100%" });
    expect(usedUp).toHaveAttribute("data-tone", "exhausted");
    expect(
      within(screen.getByTestId("lk-key-2")).getByText("额度已用完"),
    ).toBeTruthy();
  });

  it("opens the create dialog when 新建 Key is requested while the page is already open", async () => {
    renderPage();
    await screen.findByTestId("lk-key-1");
    expect(screen.queryByTestId("lk-create-key-dialog")).toBeNull();

    // 钱包栏的「新建 Key」：页面不会重新挂载，只能靠订阅收到
    act(() => requestCreateKey());
    expect(
      await screen.findByTestId("lk-create-key-dialog"),
    ).toBeInTheDocument();
    expect(takeCreateKeyRequest()).toBe(false);
  });

  it("opens the create dialog requested before the page was opened", async () => {
    requestCreateKey();
    renderPage();
    expect(
      await screen.findByTestId("lk-create-key-dialog"),
    ).toBeInTheDocument();
    expect(takeCreateKeyRequest()).toBe(false);
  });

  it("creates a key from the dashed row and uses it for the chosen tool", async () => {
    const user = userEvent.setup();
    relayAccountApi.createKey.mockResolvedValue(
      apiKey({ id: 3, key: "sk-new-0003cccc", name: "公司电脑" }),
    );
    renderPage();
    const addRow = await screen.findByRole("button", { name: /再加一张 Key/ });
    await waitFor(() => expect(addRow).toBeEnabled());
    await user.click(addRow);

    const dialog = await screen.findByTestId("lk-create-key-dialog");
    await user.type(within(dialog).getByLabelText("名称"), "公司电脑");
    await user.click(within(dialog).getByRole("button", { name: "创建" }));
    await waitFor(() =>
      expect(relayAccountApi.createKey).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "公司电脑",
          groupId: 3,
          quota: null,
          expiresInDays: null,
        }),
      ),
    );
    expect(toast.success).toHaveBeenCalledWith("已创建 Key「公司电脑」");

    await user.click(
      await within(dialog).findByRole("button", { name: "用于选中的工具" }),
    );
    await waitFor(() =>
      expect(relayHelpers.applyRelayKey).toHaveBeenCalledWith(
        expect.objectContaining({
          apiKey: "sk-new-0003cccc",
          apps: ["claude-desktop"],
        }),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("lk-create-key-dialog")).toBeNull(),
    );
  });

  it("requires disable confirmation when a local tool config is still loading", async () => {
    const user = userEvent.setup();
    relayAccountApi.keys.mockResolvedValue([
      apiKey({ id: 10, key: "sk-plain-0010ffff", name: "普通密钥" }),
    ]);
    // 模拟 Codex 本地配置一直处于加载中，Claude / Gemini 已返回空配置
    providersApi.getAll.mockImplementation((app: string) =>
      app === "codex" ? new Promise(() => {}) : Promise.resolve({}),
    );
    providersApi.getCurrent.mockImplementation((app: string) =>
      app === "codex" ? new Promise(() => {}) : Promise.resolve(""),
    );

    renderPage();
    const row = await screen.findByTestId("lk-key-10");
    await user.click(within(row).getByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: "停用" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("停用这把 Key？");
    expect(dialog).toHaveTextContent("Codex");
    expect(dialog).toHaveTextContent("尚未确认");
    expect(keyEditApi.update).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "停用" }));
    await waitFor(() =>
      expect(keyEditApi.update).toHaveBeenCalledWith(10, {
        status: "inactive",
      }),
    );
  });

  it("requires disable confirmation when reading a local tool config fails", async () => {
    const user = userEvent.setup();
    relayAccountApi.keys.mockResolvedValue([
      apiKey({ id: 11, key: "sk-plain-0011ffff", name: "备用密钥" }),
    ]);
    providersApi.getAll.mockImplementation((app: string) =>
      app === "codex"
        ? Promise.reject(new Error("permission denied"))
        : Promise.resolve({}),
    );
    providersApi.getCurrent.mockResolvedValue("");

    renderPage();
    const row = await screen.findByTestId("lk-key-11");
    await user.click(within(row).getByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: "停用" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Codex");
    expect(dialog).toHaveTextContent("尚未确认");
    expect(keyEditApi.update).not.toHaveBeenCalled();
  });

  it("warns about unready tools in delete confirmation when reading a local tool config fails", async () => {
    const user = userEvent.setup();
    relayAccountApi.keys.mockResolvedValue([
      apiKey({ id: 12, key: "sk-plain-0012ffff", name: "待删密钥" }),
    ]);
    providersApi.getAll.mockImplementation((app: string) =>
      app === "codex"
        ? Promise.reject(new Error("permission denied"))
        : Promise.resolve({}),
    );
    providersApi.getCurrent.mockResolvedValue("");

    renderPage();
    const row = await screen.findByTestId("lk-key-12");
    await user.click(within(row).getByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: /^删除/ }));
    const deleteDialog = await screen.findByRole("dialog");
    expect(deleteDialog).toHaveTextContent("Codex");
    expect(deleteDialog).toHaveTextContent("尚未确认");
  });
});
