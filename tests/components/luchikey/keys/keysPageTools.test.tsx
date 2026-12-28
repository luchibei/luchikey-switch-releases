import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { createTestQueryClient } from "../../../utils/testQueryClient";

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
const providersApi = vi.hoisted(() => ({
  getAll: vi.fn(async () => ({})),
  getCurrent: vi.fn(async () => ""),
  updateTrayMenu: vi.fn(async () => true),
}));
const keyEditApi = vi.hoisted(() => ({ detail: vi.fn(), update: vi.fn() }));
const keyRiskApi = vi.hoisted(() => ({
  list: vi.fn(async () => []),
  acknowledge: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
const copySecret = vi.hoisted(() => vi.fn(async () => undefined));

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
  relayConsoleApi: { open: vi.fn(), clearData: vi.fn() },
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
    publicSettings: vi.fn(async () => ({
      mcpEnabled: false,
      apiBaseUrl: "https://api.example.test",
    })),
  },
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/lib/luchikey/secretClipboard", () => ({ copySecret }));

import { RelayAccountProvider } from "@/components/luchikey/account/RelayAccountProvider";
import { KeysPage } from "@/components/luchikey/keys/KeysPage";

const groups: RelayGroup[] = [
  {
    id: 3,
    name: "Claude 标准",
    description: "",
    platform: "anthropic",
    rateMultiplier: 1,
    subscriptionType: "standard",
    claudeCodeOnly: false,
    allowMessagesDispatch: false,
  },
];
const apiKey = (
  id: number,
  overrides: Partial<RelayApiKey> = {},
): RelayApiKey => ({
  id,
  key: `sk-test-fixture-000${id}abcd`,
  name: `电脑 ${id}`,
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
  createdAt: `2026-11-0${id}T00:00:00Z`,
  lastUsedAt: null,
  ...overrides,
});
const KEYS: RelayApiKey[] = [
  apiKey(1, { name: "办公室" }),
  apiKey(2, { name: "备用", status: "inactive" }),
  apiKey(3, {
    name: "额度用完的",
    status: "quota_exhausted",
    quota: 5,
    quotaUsed: 5,
  }),
  apiKey(4, {
    name: "过期的",
    status: "expired",
    expiresAt: "2026-11-20T00:00:00Z",
  }),
  apiKey(5),
  apiKey(6),
  apiKey(7),
  apiKey(8),
  apiKey(9, { name: "Agent" }),
];

/** 页面上 Key 行的顺序（ID） */
const rowIds = () =>
  screen
    .getAllByTestId(/^lk-key-\d+$/)
    .map((row) => Number(row.dataset.testid?.replace("lk-key-", "")));

function renderPage() {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <RelayAccountProvider>
        <KeysPage />
      </RelayAccountProvider>
    </QueryClientProvider>,
  );
}

async function openMenuItem(
  user: ReturnType<typeof userEvent.setup>,
  keyId: number,
  name: string,
) {
  const row = await screen.findByTestId(`lk-key-${keyId}`);
  await user.click(within(row).getByRole("button", { name: "更多操作" }));
  await user.click(await screen.findByRole("menuitem", { name }));
  return row;
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
});

beforeEach(() => {
  window.localStorage.removeItem("luchikey.keys.listPrefs.v1");
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  });
  relayAccountApi.keys.mockReset().mockResolvedValue(KEYS);
  relayAccountApi.groups.mockReset().mockResolvedValue(groups);
  relayAccountApi.keysUsage.mockReset().mockResolvedValue([]);
  relayAccountApi.testKey.mockReset();
  keyEditApi.detail.mockReset().mockResolvedValue({
    ipWhitelist: [],
    ipBlacklist: [],
    concurrencyLimit: 0,
  });
});

describe("KeysPage toolbar", () => {
  it("searches by name and shows an empty result with 清除筛选", async () => {
    const user = userEvent.setup();
    renderPage();
    const toolbar = await screen.findByTestId("lk-keys-toolbar");
    expect(toolbar).toHaveTextContent("共 9 张 Key");

    const search = within(toolbar).getByRole("searchbox", { name: "搜索 Key" });
    await user.type(search, "备用");
    expect(rowIds()).toEqual([2]);
    expect(toolbar).toHaveTextContent("筛选后 1 张 · 共 9 张");

    await user.clear(search);
    await user.type(search, "没有这把");
    expect(screen.getByText("没有符合条件的 Key")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(rowIds()).toHaveLength(9);
    expect(search).toHaveValue("");
  });

  it("filters by status with counts and remembers the choice", async () => {
    const user = userEvent.setup();
    renderPage();
    const chips = await screen.findByRole("group", { name: "按状态筛选" });
    const inactive = within(chips).getByRole("button", { name: /已停用\s*1/ });
    expect(
      within(chips).getByRole("button", { name: /全部\s*9/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await user.click(inactive);
    expect(inactive).toHaveAttribute("aria-pressed", "true");
    expect(rowIds()).toEqual([2]);
    expect(
      JSON.parse(
        window.localStorage.getItem("luchikey.keys.listPrefs.v1") ?? "{}",
      ),
    ).toMatchObject({ status: "inactive" });
  });

  it("sorts by name and switches to the compact list", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId("lk-keys-toolbar");
    // 默认最近创建的在前
    expect(rowIds()).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
    await user.click(screen.getByRole("combobox", { name: "排序" }));
    await user.click(await screen.findByRole("option", { name: "名称" }));
    // 按拼音：办公室（bàn）、备用（bèi）、电脑 5…8（数字按大小）、额度、过期；中文排在英文前面
    expect(rowIds()).toEqual([1, 2, 5, 6, 7, 8, 3, 4, 9]);

    await user.click(screen.getByRole("combobox", { name: "排序" }));
    await user.click(await screen.findByRole("option", { name: "到期时间" }));
    // 已过期的 #4 排最前
    expect(rowIds()[0]).toBe(4);

    const view = screen.getByRole("group", { name: "列表样式" });
    await user.click(within(view).getByRole("button", { name: "紧凑" }));
    expect(screen.getByTestId("lk-key-1")).toHaveAttribute(
      "data-dense",
      "true",
    );
  });

  it("shows the toolbar even with fewer than four keys and hides it when empty (P1-13)", async () => {
    relayAccountApi.keys.mockResolvedValue(KEYS.slice(0, 3));
    renderPage();
    await screen.findByTestId("lk-key-1");
    expect(screen.getByTestId("lk-keys-toolbar")).toBeInTheDocument();
    cleanup();

    relayAccountApi.keys.mockResolvedValue([]);
    renderPage();
    await waitFor(() =>
      expect(screen.queryByTestId("lk-keys-toolbar")).toBeNull(),
    );
  });
});

describe("KeysPage key actions", () => {
  it("tests a key's connection without claiming the balance is fine", async () => {
    const user = userEvent.setup();
    relayAccountApi.testKey.mockResolvedValue({
      ok: true,
      status: 200,
      latencyMs: 120,
      modelCount: 5,
    });
    renderPage();
    await openMenuItem(user, 1, "测试连接");
    expect(relayAccountApi.testKey).toHaveBeenCalledWith(1);
    const result = await screen.findByTestId("lk-key-test-1");
    await waitFor(() =>
      expect(result).toHaveTextContent(
        "连接正常 · 延迟 120 ms · 可用模型 5 个",
      ),
    );
    expect(result).toHaveTextContent("不检查余额和额度");
  });

  it("explains a failed test and offers support with the key name", async () => {
    const user = userEvent.setup();
    relayAccountApi.testKey.mockResolvedValue({
      ok: false,
      status: 403,
      latencyMs: 30,
      errorKind: "forbidden",
      reason: "ACCESS_DENIED",
    });
    renderPage();
    await openMenuItem(user, 1, "测试连接");
    const result = await screen.findByTestId("lk-key-test-1");
    await waitFor(() =>
      expect(result).toHaveTextContent(
        "连接失败：访问被拒绝（IP 不在允许名单内，或在禁止名单里）（HTTP 403）",
      ),
    );
    expect(
      within(result).getByRole("button", { name: /联系客服/ }),
    ).toBeInTheDocument();
    await user.click(within(result).getByRole("button", { name: "再测一次" }));
    await waitFor(() =>
      expect(relayAccountApi.testKey).toHaveBeenCalledTimes(2),
    );
  });

  it("shows the base URLs and snippets with the key masked until revealed", async () => {
    const user = userEvent.setup();
    renderPage();
    await openMenuItem(user, 1, "在其他软件中使用");
    const dialog = await screen.findByTestId("lk-key-elsewhere-dialog");
    await waitFor(() =>
      expect(dialog).toHaveTextContent("https://api.example.test/v1"),
    );
    const key = within(dialog).getByTestId("lk-key-elsewhere-key");
    expect(key).toHaveTextContent("sk-tes…abcd");
    const snippet = within(dialog).getAllByTestId("lk-key-snippet")[0];
    expect(snippet).toHaveTextContent("ANTHROPIC_BASE_URL");
    expect(snippet).not.toHaveTextContent(KEYS[0].key);

    await user.click(
      within(dialog).getByRole("button", { name: "显示完整 Key" }),
    );
    expect(key).toHaveTextContent(KEYS[0].key);
    expect(snippet).toHaveTextContent(KEYS[0].key);

    await user.click(
      within(dialog).getAllByRole("button", { name: "复制代码" })[0],
    );
    await waitFor(() =>
      expect(copySecret).toHaveBeenCalledWith(
        expect.stringContaining(`"${KEYS[0].key}"`),
      ),
    );
  });

  it("opens the edit dialog on the quota field from 调整额度", async () => {
    const user = userEvent.setup();
    renderPage();
    const row = await screen.findByTestId("lk-key-3");
    await user.click(within(row).getByRole("button", { name: "调整额度" }));
    const dialog = await screen.findByTestId("lk-edit-key-dialog");
    const quota = await within(dialog).findByLabelText("额度上限（¥ / $ 1:1）");
    await waitFor(() => expect(quota).toHaveFocus());
  });

  it("opens the edit dialog on the expiry date from 续期", async () => {
    const user = userEvent.setup();
    renderPage();
    const row = await screen.findByTestId("lk-key-4");
    expect(
      within(screen.getByTestId("lk-key-1")).queryByRole("button", {
        name: "续期",
      }),
    ).toBeNull();
    await user.click(within(row).getByRole("button", { name: "续期" }));
    const dialog = await screen.findByTestId("lk-edit-key-dialog");
    const expiry = await within(dialog).findByLabelText("到期时间");
    await waitFor(() => expect(expiry).toHaveFocus());
    expect(keyEditApi.detail).toHaveBeenCalledWith(4);
  });
});
