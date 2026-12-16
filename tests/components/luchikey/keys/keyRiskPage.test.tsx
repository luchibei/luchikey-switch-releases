import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { buildRelayProvider } from "@/config/edition";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import type { KeyRiskNotice } from "@/lib/api/relayKeyRisk";
import { createTestQueryClient } from "../../../utils/testQueryClient";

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
const keyRiskApi = vi.hoisted(() => ({
  list: vi.fn(),
  acknowledge: vi.fn(),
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
  rateLimit5h: 0,
  usage5h: 0,
  reset5hAt: null,
  rateLimit1d: 0,
  usage1d: 0,
  rateLimit7d: 0,
  usage7d: 0,
  group: groups[0],
  ...overrides,
});
// Claude Code 正在用 1 号 Key：停用它之前页面会先问一句
const claudeRelay = buildRelayProvider("claude", "sk-claude-0001aaaa");

const RISK: KeyRiskNotice = {
  id: 41,
  generation: 3,
  rule: "key_ip_spread",
  state: "pending",
  keyIds: [1],
  keys: [{ id: 1, name: "我的电脑" }],
  firstSeen: "2026-11-24T01:00:00Z",
  lastSeen: "2026-11-24T02:30:00Z",
  attempts: 2,
  maxReminders: 3,
  acknowledgedAt: null,
};
const CARD_NAME = "Key 风险提醒 · 1 条待处理";
const BADGE_WAITING = "这把 Key 有 1 条风险提醒待处理，详情在页面上方";
const BADGE_SEEN =
  "这把 Key 有 1 条已知晓的风险提醒，风险未解除，详情在页面上方";

/**
 * API Key 页上的提醒卡是紧凑的：默认只有一行（标题 + 「查看」），点开才看得到每一条。
 * 返回展开后的提醒卡。
 */
async function openRiskCard(
  user: ReturnType<typeof userEvent.setup>,
  name = CARD_NAME,
) {
  const card = await screen.findByRole("region", { name });
  const toggle = within(card).getByRole("button", { name });
  if (toggle.getAttribute("aria-expanded") !== "true") await user.click(toggle);
  return card;
}

function renderPage() {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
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
  relayAccountApi.keys
    .mockReset()
    .mockResolvedValue([
      apiKey({}),
      apiKey({ id: 2, key: "sk-other-0002bbbb", name: "备用" }),
    ]);
  relayAccountApi.groups.mockReset().mockResolvedValue(groups);
  relayAccountApi.keysUsage.mockReset().mockResolvedValue([]);
  relayAccountApi.deleteKey.mockReset().mockResolvedValue(undefined);
  relayAccountApi.createKey.mockReset();
  relayAccountApi.dashboard.mockReset();
  keyEditApi.detail.mockReset().mockResolvedValue({
    ipWhitelist: [],
    ipBlacklist: [],
    concurrencyLimit: 0,
  });
  keyEditApi.update.mockReset().mockResolvedValue(undefined);
  keyRiskApi.list.mockReset().mockResolvedValue([RISK]);
  keyRiskApi.acknowledge.mockReset().mockResolvedValue(undefined);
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
  relayHelpers.checkRelayKey.mockReset();
  relayHelpers.applyRelayKey.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

describe("KeysPage key risk alerts", () => {
  it("marks the affected key and leaves the other keys as they were", async () => {
    renderPage();
    const row = await screen.findByTestId("lk-key-1");
    const badge = await within(row).findByRole("img", { name: BADGE_WAITING });
    expect(badge).toHaveTextContent("风险");
    expect(
      within(screen.getByTestId("lk-key-2")).queryByRole("img", {
        name: /风险提醒/,
      }),
    ).toBeNull();
    expect(screen.getByRole("region", { name: CARD_NAME })).toBeInTheDocument();
  });

  it("keeps a grey risk badge on the key after the alert is acknowledged", async () => {
    const user = userEvent.setup();
    keyRiskApi.list
      .mockResolvedValueOnce([RISK])
      .mockResolvedValue([{ ...RISK, acknowledgedAt: "2026-11-25T08:00:00Z" }]);
    renderPage();
    const row = await screen.findByTestId("lk-key-1");
    await within(row).findByRole("img", { name: BADGE_WAITING });
    // 每张 Key 卡上的「风险」只读页面那份查询，不各自去取
    expect(keyRiskApi.list).toHaveBeenCalledTimes(1);

    const card = await openRiskCard(user);
    await user.click(within(card).getByRole("button", { name: "我已知晓" }));
    await user.click(within(card).getByRole("button", { name: "确认知晓" }));

    // 知晓只是停掉邮件、风险还在：「风险」变灰，不消失；提醒卡也还在
    expect(
      await within(row).findByRole("img", { name: BADGE_SEEN }),
    ).toHaveTextContent("风险");
    expect(
      screen.getByRole("region", {
        name: "Key 风险提醒 · 1 条已知晓，风险未解除",
      }),
    ).toBeInTheDocument();
    await waitFor(() => expect(keyRiskApi.list).toHaveBeenCalledTimes(2));
    expect(within(row).getByRole("img", { name: BADGE_SEEN })).toBeVisible();
  });

  it("drops the badge once the gateway has cleared the alert", async () => {
    keyRiskApi.list.mockResolvedValue([
      { ...RISK, state: "resolved", acknowledgedAt: "2026-11-25T08:00:00Z" },
      {
        ...RISK,
        id: 40,
        keyIds: [2],
        keys: [{ id: 2, name: "备用" }],
        acknowledgedAt: "2026-11-25T08:00:00Z",
      },
    ]);
    renderPage();
    // 2 号 Key 那条知晓过、还没解除：灰色的「风险」；1 号 Key 那条网关已经解除：什么都不显示
    await within(await screen.findByTestId("lk-key-2")).findByRole("img", {
      name: BADGE_SEEN,
    });
    expect(
      within(screen.getByTestId("lk-key-1")).queryByRole("img", {
        name: /风险提醒/,
      }),
    ).toBeNull();
  });

  it("says which keys of an alert were deleted", async () => {
    // 9 号 Key 已经删了：网关只打删除标记，提醒里还带着它的名字
    keyRiskApi.list.mockResolvedValue([
      {
        ...RISK,
        keyIds: [1, 9],
        keys: [
          { id: 1, name: "我的电脑" },
          { id: 9, name: "laptop" },
        ],
      },
    ]);
    const user = userEvent.setup();
    renderPage();
    const card = await openRiskCard(user);
    const [mine, gone] = within(
      await within(card).findByRole("list", { name: "涉及的 Key" }),
    ).getAllByRole("listitem");

    expect(await within(gone).findByText("已删除")).toBeInTheDocument();
    expect(within(gone).getByText("laptop")).toBeInTheDocument();
    expect(within(gone).queryByRole("button")).toBeNull();
    expect(within(mine).queryByText("已删除")).toBeNull();
    expect(
      within(mine).getByRole("button", { name: "编辑…" }),
    ).toBeInTheDocument();
  });

  it("disables an affected key the same way as the key's own menu", async () => {
    const user = userEvent.setup();
    renderPage();
    const card = await openRiskCard(user);
    // 工具的配置读出来了：Claude Code 正在用这把 Key
    await within(await screen.findByTestId("lk-key-1")).findByText(
      "正在用于 Claude Code",
    );
    await user.click(
      await within(card).findByRole("button", { name: "停用这把 Key" }),
    );

    const confirm = await screen.findByRole("dialog");
    expect(confirm).toHaveTextContent("Claude Code 正在用它");
    expect(keyEditApi.update).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole("button", { name: "停用" }));
    await waitFor(() =>
      expect(keyEditApi.update).toHaveBeenCalledWith(1, { status: "inactive" }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("已停用「我的电脑」"),
    );
  });

  it("opens the key's edit dialog from the alert", async () => {
    const user = userEvent.setup();
    renderPage();
    const card = await openRiskCard(user);
    await user.click(
      await within(card).findByRole("button", { name: "编辑…" }),
    );

    const dialog = await screen.findByTestId("lk-edit-key-dialog");
    expect(await within(dialog).findByLabelText("名称")).toHaveValue(
      "我的电脑",
    );
    expect(keyEditApi.detail).toHaveBeenCalledWith(1);
  });

  it("keeps the alert card to one line until 查看 is clicked, so the keys stay in view", async () => {
    const user = userEvent.setup();
    renderPage();
    const card = await screen.findByRole("region", { name: CARD_NAME });
    const toggle = within(card).getByRole("button", { name: CARD_NAME });
    // 有待处理的：琥珀色、带「查看」，但不展开
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("查看");
    expect(within(card).queryByTestId("lk-key-risk-41")).toBeNull();
    expect(await screen.findByTestId("lk-key-1")).toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveTextContent("收起");
    expect(within(card).getByTestId("lk-key-risk-41")).toBeInTheDocument();
  });

  it("looks the same as before when there is no risk alert", async () => {
    const user = userEvent.setup();
    keyRiskApi.list.mockResolvedValue([]);
    renderPage();
    const row = await screen.findByTestId("lk-key-1");
    await waitFor(() => expect(keyRiskApi.list).toHaveBeenCalled());
    expect(screen.queryByTestId("lk-key-risks")).toBeNull();
    expect(within(row).queryByRole("img", { name: /风险提醒/ })).toBeNull();

    // 页头的「刷新」也重新看一次风险提醒
    const calls = keyRiskApi.list.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() =>
      expect(keyRiskApi.list).toHaveBeenCalledTimes(calls + 1),
    );
  });
});
