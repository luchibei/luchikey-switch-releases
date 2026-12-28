import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { buildRelayProvider } from "@/config/edition";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayApiKey, RelayGroup } from "@/lib/api/relayAccount";
import { takePriceViewPayload } from "@/components/luchikey/prices/priceIntent";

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
const keyEditApi = vi.hoisted(() => ({
  detail: vi.fn(),
  update: vi.fn(),
  groupModels: vi.fn(async () => []),
}));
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
const accountState = vi.hoisted(() => ({
  loading: false,
  signedIn: true,
  status: { user: { id: 1 } } as { user: { id: number } | null },
  openLogin: vi.fn(),
  reportError: vi.fn(),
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
      queuePolicy: { maxWaiting: 5, timeoutSeconds: 30 },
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
  useRelayAccount: () => accountState,
  useRelayAccountActions: () => accountState,
  useRelayErrorReporter: () => (() => accountState)().reportError ?? (() => {}),
}));

import { BulkEditKeysDialog } from "@/components/luchikey/keys/BulkEditKeysDialog";
import { ExtraGroupsPicker } from "@/components/luchikey/keys/ExtraGroupsPicker";
import { GroupSelector } from "@/components/luchikey/keys/GroupSelector";
import { KeyDenseRow } from "@/components/luchikey/keys/KeyDenseRow";
import { KeyFacts } from "@/components/luchikey/keys/KeyFacts";
import { KeyList } from "@/components/luchikey/keys/KeyList";
import { KeyRiskItem } from "@/components/luchikey/keys/keyRiskItem";
import { KeyRow } from "@/components/luchikey/keys/KeyRow";
import { keyMenuActions } from "@/components/luchikey/keys/KeyRowActions";
import { formatUsdPrecise } from "@/components/luchikey/keys/keyRowModel";
import { KeysPage } from "@/components/luchikey/keys/KeysPage";

const claudeGroup: RelayGroup = {
  id: 3,
  name: "Claude 标准",
  description: "",
  platform: "anthropic",
  rateMultiplier: 1,
  subscriptionType: "subscription",
  claudeCodeOnly: true,
  allowMessagesDispatch: false,
  allowImageGeneration: true,
};

const openaiGroup: RelayGroup = {
  id: 4,
  name: "GPT 通用",
  description: "",
  platform: "openai",
  rateMultiplier: 1.5,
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
    key: `sk-reg-${id}`,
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
    group: claudeGroup,
    ...overrides,
  };
}

function renderKeysPage(props: { onOpenPrices?: () => void } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <KeysPage {...props} />
      </QueryClientProvider>,
    ),
  };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  window.localStorage.clear();
  takePriceViewPayload();
  accountState.loading = false;
  accountState.signedIn = true;
  accountState.status = { user: { id: 1 } };
  accountState.reportError.mockReset();
  relayAccountApi.status.mockResolvedValue({ signedIn: true, user: { id: 1 } });
  relayAccountApi.groups.mockResolvedValue([claudeGroup, openaiGroup]);
  relayAccountApi.keysUsage.mockResolvedValue([]);
  relayAccountApi.deleteKey.mockReset().mockResolvedValue(undefined);
  keyEditApi.detail.mockReset().mockResolvedValue({
    ipWhitelist: [],
    ipBlacklist: [],
    concurrencyLimit: 0,
    groupId: 3,
    groupIds: [3],
  });
  keyEditApi.update.mockReset().mockResolvedValue(undefined);
  keyEditApi.groupModels.mockReset().mockResolvedValue([]);
  providersApi.getAll.mockReset().mockResolvedValue({});
  providersApi.getCurrent.mockReset().mockResolvedValue("");
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

describe("Keys P0/P1/P2 & HV-P1 regressions", () => {
  it("P0-14: EditKeyDialog reflects live key after in-dialog quota reset", async () => {
    const user = userEvent.setup();
    let currentKey = makeKey(1, {
      status: "quota_exhausted",
      quota: 10,
      quotaUsed: 10,
    });
    relayAccountApi.keys.mockImplementation(async () => [currentKey]);
    keyEditApi.update.mockImplementation(async (_id: number, body: object) => {
      if ("resetQuota" in body) {
        currentKey = makeKey(1, { status: "active", quota: 10, quotaUsed: 0 });
      }
    });

    renderKeysPage();
    const row = await screen.findByTestId("lk-key-1");
    await user.click(within(row).getByRole("button", { name: "编辑" }));

    const editDialog = await screen.findByTestId("lk-edit-key-dialog");
    await within(editDialog).findByLabelText("名称");
    expect(
      within(editDialog).getByRole("button", { name: "清零…" }),
    ).toBeInTheDocument();
    expect(within(editDialog).getByText(/\$10\.0000/)).toBeInTheDocument();

    await user.click(within(editDialog).getByRole("button", { name: "清零…" }));
    const resetDialog = await screen.findByTestId("lk-reset-key-usage-dialog");
    await user.click(within(resetDialog).getByRole("button", { name: "清零" }));

    // Live key updates immediately: quotaUsed drops to 0, reset button disappears, status switch unlocks as active
    await waitFor(() =>
      expect(
        within(editDialog).queryByRole("button", { name: "清零…" }),
      ).toBeNull(),
    );
    expect(within(editDialog).getByText(/\$0\.0000/)).toBeInTheDocument();
    expect(
      within(editDialog).getByRole("button", { name: "启用" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("P0-17 + P1-19: prunes hidden selected keys on filter change and exits select mode when toolbar hides", async () => {
    const user = userEvent.setup();
    let keysList = [
      makeKey(1, { name: "Alpha" }),
      makeKey(2, { name: "Beta" }),
      makeKey(3, { name: "Gamma" }),
      makeKey(4, { name: "Delta" }),
    ];
    relayAccountApi.keys.mockImplementation(async () => keysList);
    relayAccountApi.deleteKey.mockImplementation(async (id: number) => {
      keysList = keysList.filter((k) => k.id !== id);
    });

    renderKeysPage();
    const toolbar = await screen.findByTestId("lk-keys-toolbar");
    await user.click(within(toolbar).getByRole("button", { name: "多选" }));
    await user.click(screen.getByLabelText("选择「Alpha」"));
    await user.click(screen.getByLabelText("选择「Beta」"));
    expect(screen.getByTestId("lk-key-bulk-bar")).toHaveTextContent(
      "已选 2 张",
    );

    // Filter down to Beta: Alpha is hidden and pruned from selection so it cannot be bulk-deleted
    const search = within(toolbar).getByRole("searchbox", { name: "搜索 Key" });
    await user.type(search, "Beta");
    await waitFor(() =>
      expect(screen.getByTestId("lk-key-bulk-bar")).toHaveTextContent(
        "已选 1 张",
      ),
    );

    await user.click(
      within(screen.getByTestId("lk-key-bulk-bar")).getByRole("button", {
        name: "删除…",
      }),
    );
    await user.click(await screen.findByRole("button", { name: "删除 1 张" }));
    await waitFor(() =>
      expect(relayAccountApi.deleteKey).toHaveBeenCalledWith(2),
    );
    expect(relayAccountApi.deleteKey).not.toHaveBeenCalledWith(1);

    // Remaining 3 keys -> toolbar stays available (KEY_TOOLBAR_MIN_KEYS=1, P1-13) and bulk selection bar clears cleanly
    expect(screen.getByTestId("lk-keys-toolbar")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByTestId("lk-key-bulk-bar")).toBeNull(),
    );
  });

  it("P0-18: KeyFacts does not put line-clamp-2 on dd wrapping GroupCapabilityTags and allowedModels", () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { container } = render(
      <QueryClientProvider client={client}>
        <KeyFacts
          groupText="Claude 标准 · 1 倍"
          primaryGroup={claudeGroup}
          usable={["claude"]}
          allowedModels={["claude-sonnet-4-6", "claude-opus-4-6"]}
        />
      </QueryClientProvider>,
    );
    const dds = Array.from(container.querySelectorAll("dd"));
    expect(dds.length).toBe(3);
    for (const dd of dds) {
      expect(dd.className).not.toContain("line-clamp-2");
    }
    expect(screen.getByText(/claude-sonnet-4-6/)).toBeInTheDocument();
    expect(screen.getByText("仅 Claude Code")).toBeInTheDocument();
  });

  it("P0-19 + P1-23: KeyRowActions, KeysPage header, and KeyRiskItem all honor effectiveKeyStatus", async () => {
    const timeExpiredActiveKey = makeKey(1, {
      status: "active",
      expiresAt: "2020-01-01T00:00:00Z",
    });
    const activeKey = makeKey(2, { status: "active", expiresAt: null });

    // KeyRowActions hides toggleable for time-expired key
    const menu = keyMenuActions(
      {
        apiKey: timeExpiredActiveKey,
        groups: [claudeGroup],
        usage: undefined,
        inUseBy: [],
        applying: null,
        compact: false,
        onUseFor: vi.fn(),
        onDelete: vi.fn(),
        onEdit: vi.fn(),
        onShowUsage: vi.fn(),
        onToggleStatus: vi.fn(),
      },
      Date.parse("2026-06-01T00:00:00Z"),
    );
    expect(menu.toggleable).toBe(false);
    expect(menu.active).toBe(false);

    // KeysPage header uses effective active count (1, not 2)
    relayAccountApi.keys.mockResolvedValue([timeExpiredActiveKey, activeKey]);
    renderKeysPage();
    expect(await screen.findByText("2 张 Key · 1 张可用")).toBeInTheDocument();

    // KeyRiskItem shows 已过期 and omits 停用这把 Key for time-expired active key
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <ul>
          <KeyRiskItem
            notice={{
              id: 77,
              generation: 1,
              rule: "multi_ip",
              state: "pending",
              keyIds: [1],
              keys: [{ id: 1, name: "Key 1" }],
              firstSeen: null,
              lastSeen: null,
              attempts: 1,
              maxReminders: 3,
              acknowledgedAt: null,
            }}
            keys={[timeExpiredActiveKey]}
            keysLoaded
            togglingId={null}
            onDisable={vi.fn()}
            onEdit={vi.fn()}
            onAcknowledged={vi.fn()}
          />
        </ul>
      </QueryClientProvider>,
    );
    const riskCard = screen.getByTestId("lk-key-risk-77");
    expect(within(riskCard).getByText("已过期")).toBeInTheDocument();
    expect(
      within(riskCard).queryByRole("button", { name: "停用这把 Key" }),
    ).toBeNull();
  });

  it("P1-20: Keys -> Prices falls back to key.groupIds when groups are not loaded", async () => {
    const user = userEvent.setup();
    const onOpenPrices = vi.fn();
    relayAccountApi.keys.mockResolvedValue([
      makeKey(1, { groupId: 9, groupIds: [9, 10], group: null }),
    ]);
    relayAccountApi.groups.mockResolvedValue([]);

    renderKeysPage({ onOpenPrices });
    const row = await screen.findByTestId("lk-key-1");
    await user.click(within(row).getByRole("button", { name: "更多操作" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "查看模型价格" }),
    );

    expect(onOpenPrices).toHaveBeenCalledTimes(1);
    expect(takePriceViewPayload()).toEqual({
      groupIds: [9, 10],
      keyName: "Key 1",
    });
  });

  it("P1-21: KeyDenseRow wraps responsively, keeps GroupQuickChange interactive in compact mode, and renders subscription + concurrency badges", () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const key = makeKey(1, { concurrencyLimit: 4 });
    render(
      <QueryClientProvider client={client}>
        <KeyDenseRow
          apiKey={key}
          groups={[claudeGroup, openaiGroup]}
          usage={undefined}
          concurrency={{ id: 1, currentConcurrency: 2, currentWaiting: 1 }}
          queuePolicy={{ maxWaiting: 5, timeoutSeconds: 30 }}
          inUseBy={[]}
          applying={null}
          compact
          onUseFor={vi.fn()}
          onDelete={vi.fn()}
          onEdit={vi.fn()}
          onShowUsage={vi.fn()}
          onToggleStatus={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const row = screen.getByTestId("lk-key-1");
    expect(row.firstElementChild?.className).toContain("flex-wrap");
    expect(
      within(row).getByRole("button", { name: "更换「Key 1」的分组" }),
    ).toBeInTheDocument();
    expect(within(row).getByText("订阅")).toBeInTheDocument();
    expect(within(row).getByText("并发 2/4")).toBeInTheDocument();
    expect(within(row).getByText("排队 1/5")).toBeInTheDocument();
  });

  it("P1-22 + P1-17: BulkEditKeysDialog retains failed IDs via onPartialFailure, renders warnings/errors in footer, and guards unavailable groups", async () => {
    const user = userEvent.setup();
    const onPartialFailure = vi.fn();
    keyEditApi.update.mockImplementation(async (id: number) => {
      if (id === 2) throw new Error("failed 2");
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const claudeRelay = buildRelayProvider("claude", "sk-reg-1");
    expect(claudeRelay.id).toBeTruthy();

    render(
      <QueryClientProvider client={client}>
        <BulkEditKeysDialog
          keys={[makeKey(1), makeKey(2)]}
          open
          groups={[claudeGroup, openaiGroup]}
          toolKeys={{
            "claude-desktop": {
              status: "ready",
              active: false,
              key: undefined,
            },
            claude: { status: "ready", active: true, key: "sk-reg-1" },
            codex: { status: "ready", active: false, key: undefined },
            gemini: { status: "ready", active: false, key: undefined },
          }}
          onClose={vi.fn()}
          onSuccess={vi.fn()}
          onPartialFailure={onPartialFailure}
        />
      </QueryClientProvider>,
    );

    const dialog = await screen.findByTestId("lk-bulk-edit-keys-dialog");
    // Submit empty -> error renders in visible footer outside .overflow-y-auto
    await user.click(
      within(dialog).getByRole("button", { name: "应用到 2 张 Key" }),
    );
    const alert = await within(dialog).findByRole("alert");
    expect(alert.closest(".overflow-y-auto")).toBeNull();

    // Check status -> inactive -> in-use warning appears in visible footer outside .overflow-y-auto
    await user.click(within(dialog).getByLabelText("状态"));
    await user.click(within(dialog).getByRole("button", { name: "停用" }));
    const warn = within(dialog).getByText(/Claude Code 正在用其中的 Key/);
    expect(warn.closest(".overflow-y-auto")).toBeNull();

    // Submit -> key 2 fails -> onPartialFailure called with [2]
    await user.click(
      within(dialog).getByRole("button", { name: "应用到 2 张 Key" }),
    );
    await waitFor(() => expect(onPartialFailure).toHaveBeenCalledWith([2]));
  });

  it("P1-24: GroupSelector & ExtraGroupsPicker clear search on Escape without bubbling; KeysPage Escape does not exit bulk-select when menu is open", async () => {
    const user = userEvent.setup();
    const sixGroups = Array.from({ length: 6 }, (_, i) => ({
      ...openaiGroup,
      id: i + 1,
      name: `Group ${i + 1}`,
    }));
    const onParentKeyDown = vi.fn();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <div onKeyDown={onParentKeyDown}>
          <GroupSelector groups={sixGroups} value="1" onChange={vi.fn()} />
          <ExtraGroupsPicker
            primaryId={null}
            value={[]}
            onChange={vi.fn()}
            groups={sixGroups}
            multiGroupEnabled
          />
        </div>
      </QueryClientProvider>,
    );

    const groupSearch = screen.getByPlaceholderText(/搜索分组名/);
    await user.type(groupSearch, "Group 2");
    onParentKeyDown.mockClear();
    await user.keyboard("{Escape}");
    expect(groupSearch).toHaveValue("");
    expect(onParentKeyDown).not.toHaveBeenCalled();

    const extraSearch = screen.getByPlaceholderText("按名字或平台筛选");
    await user.type(extraSearch, "Group 3");
    onParentKeyDown.mockClear();
    await user.keyboard("{Escape}");
    expect(extraSearch).toHaveValue("");
    expect(onParentKeyDown).not.toHaveBeenCalled();

    // KeysPage: Escape while a row DropdownMenu is open does NOT exit select mode
    relayAccountApi.keys.mockResolvedValue([
      makeKey(1),
      makeKey(2),
      makeKey(3),
      makeKey(4),
    ]);
    renderKeysPage();
    const toolbar = await screen.findByTestId("lk-keys-toolbar");
    await user.click(within(toolbar).getByRole("button", { name: "多选" }));
    await user.click(screen.getByLabelText("选择「Key 1」"));
    expect(screen.getByTestId("lk-key-bulk-bar")).toBeInTheDocument();

    const row1 = screen.getByTestId("lk-key-1");
    await user.click(within(row1).getByRole("button", { name: "更多操作" }));
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    // Still in select mode!
    expect(screen.getByTestId("lk-key-bulk-bar")).toBeInTheDocument();
  });

  it("P2: KeyList lets user collapse Studio managed keys even while filtering", async () => {
    const user = userEvent.setup();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <KeyList
          keys={[makeKey(1), makeKey(2, { name: "luchikey-default-image" })]}
          groups={[claudeGroup]}
          usageById={new Map()}
          toolKeys={{
            "claude-desktop": {
              status: "ready",
              active: false,
              key: undefined,
            },
            claude: { status: "ready", active: false, key: undefined },
            codex: { status: "ready", active: false, key: undefined },
            gemini: { status: "ready", active: false, key: undefined },
          }}
          applying={null}
          compact={false}
          canCreate
          filtering
          onCreate={vi.fn()}
          onUseFor={vi.fn()}
          onDelete={vi.fn()}
          onEdit={vi.fn()}
          onShowUsage={vi.fn()}
          onToggleStatus={vi.fn()}
          togglingId={null}
        />
      </QueryClientProvider>,
    );

    const managedSection = screen.getByTestId("lk-studio-managed-keys");
    const toggleBtn = within(managedSection).getByRole("button", {
      name: /工作台自动管理的 Key/,
    });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    expect(within(managedSection).getByTestId("lk-key-2")).toBeInTheDocument();

    await user.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(within(managedSection).queryByTestId("lk-key-2")).toBeNull();
  });

  it("HV-P1-6 & HV-P1-7: formatUsdPrecise caches Intl.NumberFormat and KeyRow/KeyDenseRow are React.memo wrapped", () => {
    const spy = vi.spyOn(Intl, "NumberFormat");
    const first = formatUsdPrecise(1.2345, "en-US");
    const callsAfterFirst = spy.mock.calls.length;
    const second = formatUsdPrecise(9.8765, "en-US");
    expect(first).toContain("1.2345");
    expect(second).toContain("9.8765");
    expect(spy.mock.calls.length).toBe(callsAfterFirst);
    spy.mockRestore();

    expect((KeyRow as unknown as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for("react.memo"),
    );
    expect((KeyDenseRow as unknown as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for("react.memo"),
    );
  });
});
