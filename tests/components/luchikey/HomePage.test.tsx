import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { http, HttpResponse } from "msw";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { server } from "../../msw/server";
import { emitTauriEvent } from "../../msw/tauriMocks";
import { buildRelayProvider } from "@/config/edition";
import { DEFAULT_VISIBLE_APPS } from "@/config/appConfig";
import type { Provider, VisibleApps } from "@/types";
import type {
  RelayAccountStatus,
  RelayApiKey,
  RelayDashboardStats,
  RelayGroup,
  RelayUsageTrend,
} from "@/lib/api/relayAccount";
import type { GatewaySettings } from "@/lib/api/relayUsage";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  keys: vi.fn(),
  dashboard: vi.fn(),
  usageTrend: vi.fn(),
  groups: vi.fn(),
  createKey: vi.fn(),
}));
const pricingApi = vi.hoisted(() => ({
  groupRates: vi.fn(),
}));
const providersApi = vi.hoisted(() => ({
  getAll: vi.fn(),
  getCurrent: vi.fn(),
  update: vi.fn(),
  updateTrayMenu: vi.fn(),
}));
const relayConsoleApi = vi.hoisted(() => ({
  open: vi.fn(),
  clearData: vi.fn(),
}));
const settingsApi = vi.hoisted(() => ({
  get: vi.fn(),
  getToolVersions: vi.fn(),
  openExternal: vi.fn(),
}));
const relayHelpers = vi.hoisted(() => ({
  switchRelayMode: vi.fn(),
  applyRelayKey: vi.fn(),
  checkRelayKey: vi.fn(),
}));
// 首页的余额提醒会取一次账号资料（用户自己设的提醒金额）
const profileApi = vi.hoisted(() => ({ get: vi.fn() }));
// 网关公开设置：余额提醒给不给「去充值」看里面的支付开关
const usageApi = vi.hoisted(() => ({
  publicSettings: vi.fn(),
  list: vi.fn(),
}));
const platformQuotasApi = vi.hoisted(() => ({ list: vi.fn() }));
const subscriptionsApi = vi.hoisted(() => ({ list: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi,
}));
vi.mock("@/lib/api/relayPricing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPricing")>()),
  pricingApi,
}));
vi.mock("@/lib/api/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/settings")>()),
  settingsApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api/relayPlatformQuotas", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPlatformQuotas")>()),
  platformQuotasApi,
}));
vi.mock("@/lib/api/relaySubscriptions", () => ({
  subscriptionsApi,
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
vi.mock("@/lib/toast", () => ({ toast }));

import {
  RelayAccountProvider,
  useRelayTransientState,
} from "@/components/luchikey/account/RelayAccountProvider";
import { HomePage } from "@/components/luchikey/home/HomePage";
import { takeCreateKeyRequest } from "@/components/luchikey/keys/createKeyIntent";

/** 点过「先不登录」：启动时不自动打开登录页（和 RelayAccountProvider 里的键一致） */
const SKIP_LOGIN_STORAGE_KEY = "luchikey-login-skipped";

const signedInStatus: RelayAccountStatus = {
  signedIn: true,
  remembered: true,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
  user: { id: 1, email: "smoke@example.com", username: "" },
};
const signedOutStatus: RelayAccountStatus = {
  signedIn: false,
  remembered: false,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
  user: null,
};
const stats: RelayDashboardStats = {
  balance: 128.5,
  availableBalance: 128.5,
  activeTemporaryBalance: 3.5,
  temporaryBalanceExpiresAt: "2099-11-30T12:00:00Z",
  totalApiKeys: 2,
  activeApiKeys: 1,
  todayRequests: 1284,
  todayActualCost: 6.42,
  totalActualCost: 312.77,
};

/** 网关公开设置：功能都关着（在线支付也关着），用例里再打开要看的开关 */
const gatewaySettings = (flags: Partial<GatewaySettings> = {}) => ({
  errorRequestsVisible: false,
  supportTicketsEnabled: false,
  affiliateEnabled: false,
  registrationEnabled: false,
  emailVerifyEnabled: false,
  invitationCodeEnabled: false,
  promoCodeEnabled: false,
  passwordResetEnabled: false,
  emailSuffixWhitelist: [],
  emailDomainQuotaEnabled: false,
  lotteryAffiliateCompatEnabled: false,
  totpEnabled: false,
  passkeyEnabled: false,
  externalCaptcha: false,
  balanceLowNotifyEnabled: false,
  balanceLowNotifyThreshold: 0,
  contactInfo: "",
  docUrl: "",
  channelMonitorEnabled: false,
  channelMonitorMode: "v1" as const,
  subscriptionEnabled: false,
  modelPlazaEnabled: false,
  modelPlazaRequireAuth: false,
  pelicanShowcaseEnabled: false,
  mcpEnabled: false,
  paymentEnabled: false,
  paymentBalanceDisabled: false,
  serverTimezone: "",
  serverUtcOffset: "",
  ...flags,
});

/**
 * 网关按天的花费（截至网关的「今天」11-24，周二）：11-17 是第 8 天，不画；11-22 没有用量，
 * 网关不给这一天。今天的 $1.50 故意和「今日花费」的 $6.42 不同，好分清两处。
 */
const trend: RelayUsageTrend = {
  days: [
    { date: "2026-11-17", requests: 9, actualCost: 9.99 },
    { date: "2026-11-18", requests: 30, actualCost: 4.8 },
    { date: "2026-11-19", requests: 40, actualCost: 7.15 },
    { date: "2026-11-20", requests: 25, actualCost: 5.32 },
    { date: "2026-11-21", requests: 50, actualCost: 8.9 },
    { date: "2026-11-23", requests: 20, actualCost: 5.1 },
    { date: "2026-11-24", requests: 10, actualCost: 1.5 },
  ],
  endDate: "2026-11-24",
};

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
  group: null,
  ...overrides,
});

const claudeRelay = buildRelayProvider("claude", "sk-claude-0001aaaa");
const codexRelay = buildRelayProvider("codex", "sk-codex-0002bbbb");
const codexOfficial: Provider = {
  id: "codex-official",
  name: "OpenAI Official",
  category: "official",
  settingsConfig: { auth: {}, config: "" },
};
const record = (...providers: Provider[]) =>
  Object.fromEntries(providers.map((provider) => [provider.id, provider]));
// Claude Code 在用中转站，Codex 配了中转站但在用官方，Gemini CLI 什么都没配
const providersByApp: Record<string, Record<string, Provider>> = {
  claude: record(claudeRelay),
  codex: record(codexRelay, codexOfficial),
  gemini: {},
};
const currentByApp: Record<string, string> = {
  claude: claudeRelay.id,
  codex: codexOfficial.id,
  gemini: "",
};

function LoginProbe() {
  const { loginOpen } = useRelayTransientState();
  return <output data-testid="login-open">{String(loginOpen)}</output>;
}

function renderHome({
  visibleApps = DEFAULT_VISIBLE_APPS,
}: { visibleApps?: VisibleApps } = {}) {
  const onNavigate = vi.fn();
  const onOpenApp = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RelayAccountProvider>
        <HomePage
          visibleApps={visibleApps}
          onNavigate={onNavigate}
          onOpenApp={onOpenApp}
        />
        <LoginProbe />
      </RelayAccountProvider>
    </QueryClientProvider>,
  );
  return { onNavigate, onOpenApp, queryClient };
}

const tile = (app: string) => screen.getByTestId(`lk-tool-card-${app}`);

/** 三个工具的配置都读完了 */
async function waitForTools() {
  await waitFor(() => {
    expect(tile("claude")).toHaveAttribute("data-mode", "relay");
    expect(tile("codex")).toHaveAttribute("data-mode", "official");
    expect(tile("gemini")).not.toHaveAttribute("aria-busy");
  });
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.setItem(SKIP_LOGIN_STORAGE_KEY, "1");
  relayAccountApi.status.mockReset().mockResolvedValue(signedInStatus);
  relayAccountApi.keys.mockReset().mockResolvedValue([
    apiKey({}),
    apiKey({
      id: 2,
      key: "sk-other-0002bbbb",
      name: "备用",
      status: "quota_exhausted",
    }),
  ]);
  relayAccountApi.dashboard.mockReset().mockResolvedValue(stats);
  relayAccountApi.usageTrend.mockReset().mockResolvedValue(trend);
  relayAccountApi.groups.mockReset().mockResolvedValue([]);
  relayAccountApi.createKey.mockReset().mockResolvedValue(
    apiKey({
      id: 99,
      key: "sk-gemini-9999zzzz",
      name: "gemini",
      group: {
        id: 2,
        name: "Gemini",
        platform: "gemini",
        description: "",
        rateMultiplier: 1,
        subscriptionType: "standard",
        claudeCodeOnly: false,
        allowMessagesDispatch: false,
      },
    }),
  );
  pricingApi.groupRates.mockReset().mockResolvedValue({});
  usageApi.publicSettings.mockReset().mockResolvedValue(gatewaySettings());
  usageApi.list
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 5, pages: 0 });
  platformQuotasApi.list.mockReset().mockResolvedValue([]);
  subscriptionsApi.list.mockReset().mockResolvedValue([]);
  profileApi.get.mockReset().mockResolvedValue({
    id: 1,
    email: "smoke@example.com",
    balanceNotify: {
      enabled: true,
      thresholdType: "fixed",
      threshold: null,
      extraEmails: [],
    },
    totalRecharged: 0,
  });
  localStorage.removeItem("luchikey-codex-ws-reminder-dismissed");
  settingsApi.get
    .mockReset()
    .mockResolvedValue({ localRoutingNoticeConfirmed: true });
  settingsApi.getToolVersions.mockReset().mockResolvedValue([
    { name: "claude", version: "1.0.0", latestVersion: null, error: null },
    { name: "codex", version: "1.0.0", latestVersion: null, error: null },
    { name: "gemini", version: "1.0.0", latestVersion: null, error: null },
  ]);
  settingsApi.openExternal.mockReset().mockResolvedValue(undefined);
  providersApi.getAll
    .mockReset()
    .mockImplementation(async (app: string) => providersByApp[app] ?? {});
  providersApi.getCurrent
    .mockReset()
    .mockImplementation(async (app: string) => currentByApp[app] ?? "");
  providersApi.update.mockReset().mockResolvedValue(true);
  providersApi.updateTrayMenu.mockReset().mockResolvedValue(true);
  relayConsoleApi.open.mockReset().mockResolvedValue(undefined);
  relayHelpers.switchRelayMode
    .mockReset()
    .mockImplementation(async (appId: string) => ({ appId, ok: true }));
  relayHelpers.applyRelayKey
    .mockReset()
    .mockImplementation(async ({ apps }: { apps: readonly string[] }) =>
      apps.map((appId) => ({ appId, ok: true })),
    );
  relayHelpers.checkRelayKey.mockReset().mockResolvedValue({
    status: "ok",
    apps: ["claude"],
    models: {},
    catalog: { codex: [], gemini: [] },
  });
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

afterEach(() => {
  localStorage.removeItem(SKIP_LOGIN_STORAGE_KEY);
});

describe("HomePage", () => {
  it("greets the user and shows the tools and today's usage, not the balance", async () => {
    renderHome();
    expect(
      screen.getByRole("heading", { level: 1, name: "首页" }),
    ).toBeInTheDocument();
    expect(await screen.findByText(/，smoke$/)).toBeInTheDocument();
    await waitForTools();

    const claude = tile("claude");
    expect(within(claude).getByText("中转站 · 已配置")).toBeInTheDocument();
    expect(
      await within(claude).findByText("Key：我的电脑"),
    ).toBeInTheDocument();
    const claudeSwitch = within(claude).getByRole("group", {
      name: "Claude Code",
    });
    expect(
      within(claudeSwitch).getByRole("button", { name: "中转站" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(claudeSwitch).getByRole("button", { name: "官方" }),
    ).toHaveAttribute("aria-pressed", "false");

    const gemini = tile("gemini");
    expect(gemini).toHaveAttribute("data-mode", "none");
    expect(within(gemini).getByText("未配置")).toBeInTheDocument();
    const geminiSwitch = within(gemini).getByRole("group", {
      name: "Gemini CLI",
    });
    for (const name of ["中转站", "官方"]) {
      expect(
        within(geminiSwitch).getByRole("button", { name }),
      ).toHaveAttribute("aria-pressed", "false");
    }

    expect(
      screen.getByRole("heading", { level: 2, name: "用量概览" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("$6.42")).toBeInTheDocument();
    expect(screen.getByText("1,284")).toBeInTheDocument();
    expect(screen.getByText("$312.77")).toBeInTheDocument();
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    expect(await screen.findByText("1 张已用完")).toBeInTheDocument();
    expect(screen.getByText(/余额含签到赠送 \$3\.50/)).toBeInTheDocument();
    expect(screen.getByText(/永久余额 \$128\.50/)).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "最近使用" }),
    ).toBeInTheDocument();
    // 余额和常用操作在左边的钱包栏，首页不重复
    expect(screen.queryByText("$128.50")).not.toBeInTheDocument();
    expect(screen.queryByText("常用操作")).not.toBeInTheDocument();
  });

  it("draws the last 7 days of spending, ending on the gateway's today", async () => {
    renderHome();
    const chart = await screen.findByRole("img", { name: /^近 7 天花费：/ });
    expect(chart).toHaveAccessibleName(
      "近 7 天花费：周三 $4.80，周四 $7.15，周五 $5.32，周六 $8.90，周日 $0.00，周一 $5.10，今天 $1.50",
    );
    const card = screen.getByRole("region", { name: "近 7 天花费" });
    expect(within(card).getByText("$32.77")).toBeInTheDocument();
    expect(within(card).getByText("$1.50")).toBeInTheDocument();
    expect(within(card).getByText("今天")).toBeInTheDocument();
    // 纵轴：最高的一天 $8.90 → 顶上 $10，中间 $5
    for (const tick of ["$0", "$5", "$10"]) {
      expect(within(card).getByText(tick)).toBeInTheDocument();
    }
  });

  it("keeps a problem with the chart inside the chart", async () => {
    const user = userEvent.setup();
    relayAccountApi.usageTrend
      .mockReset()
      .mockRejectedValueOnce({ kind: "forbidden", message: "no" })
      .mockResolvedValue(trend);
    renderHome();

    const card = await screen.findByRole("region", { name: "近 7 天花费" });
    expect(
      await within(card).findByText(
        "近 7 天的花费没加载出来：没有权限做这个操作",
      ),
    ).toBeInTheDocument();
    // 四格照常
    expect(await screen.findByText("$6.42")).toBeInTheDocument();

    await user.click(within(card).getByRole("button", { name: "重试" }));
    expect(
      await within(card).findByRole("img", { name: /^近 7 天花费：/ }),
    ).toBeInTheDocument();
  });

  it("switches a tool to the official account and keeps the switch busy meanwhile", async () => {
    const user = userEvent.setup();
    let finish: (value: unknown) => void = () => undefined;
    relayHelpers.switchRelayMode.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderHome();
    await waitForTools();
    const group = within(tile("claude")).getByRole("group", {
      name: "Claude Code",
    });

    // 点已经选中的一边什么都不做
    await user.click(within(group).getByRole("button", { name: "中转站" }));
    expect(relayHelpers.switchRelayMode).not.toHaveBeenCalled();

    await user.click(within(group).getByRole("button", { name: "官方" }));
    expect(relayHelpers.switchRelayMode).toHaveBeenCalledWith(
      "claude",
      "official",
    );
    expect(group).toHaveAttribute("aria-busy", "true");
    expect(
      within(group).getByRole("button", { name: "中转站" }),
    ).toBeDisabled();

    finish({ appId: "claude", ok: true });
    await waitFor(() => expect(group).not.toHaveAttribute("aria-busy"));
    expect(toast.success).toHaveBeenCalledWith(
      "已切到官方账号：Claude Code",
      expect.objectContaining({ description: expect.any(String) }),
    );
  });

  it("tells the user when a switch fails unexpectedly and frees the switch", async () => {
    const user = userEvent.setup();
    relayHelpers.switchRelayMode.mockRejectedValue(new Error("boom"));
    renderHome();
    await waitForTools();
    const group = within(tile("claude")).getByRole("group", {
      name: "Claude Code",
    });

    await user.click(within(group).getByRole("button", { name: "官方" }));
    await waitFor(() => expect(group).not.toHaveAttribute("aria-busy"));
    expect(toast.error).toHaveBeenCalledWith(
      "Claude Code 切换失败：boom",
      expect.objectContaining({ closeButton: true }),
    );
    expect(within(group).getByRole("button", { name: "官方" })).toBeEnabled();
  });

  it("shows a tool on another provider as neither relay nor official", async () => {
    const custom: Provider = {
      id: "claude-custom",
      name: "Custom",
      category: "custom",
      settingsConfig: { env: { ANTHROPIC_BASE_URL: "https://example.com" } },
    };
    providersApi.getAll.mockImplementation(async (app: string) =>
      app === "claude" ? record(custom) : (providersByApp[app] ?? {}),
    );
    providersApi.getCurrent.mockImplementation(async (app: string) =>
      app === "claude" ? custom.id : (currentByApp[app] ?? ""),
    );
    renderHome();

    await waitFor(() =>
      expect(tile("claude")).toHaveAttribute("data-mode", "other"),
    );
    const claude = tile("claude");
    expect(within(claude).getByText("其他")).toBeInTheDocument();
    const group = within(claude).getByRole("group", { name: "Claude Code" });
    for (const name of ["中转站", "官方"]) {
      expect(within(group).getByRole("button", { name })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    }
  });

  it("opens quick setup dialog for tools without a relay and falls back to API Keys page", async () => {
    const user = userEvent.setup();
    const { onNavigate, onOpenApp } = renderHome({
      visibleApps: { ...DEFAULT_VISIBLE_APPS, gemini: false },
    });
    // 登录了：点无 Key 的工具打开首页一键配置弹窗，也可跳转 Key 页
    await screen.findByText(/，smoke$/);
    await waitForTools();
    const gemini = tile("gemini");

    await user.click(within(gemini).getByRole("button", { name: "中转站" }));
    const quickDialog = await screen.findByTestId("lk-home-quick-setup-dialog");
    expect(relayHelpers.switchRelayMode).not.toHaveBeenCalled();

    await user.click(
      within(quickDialog).getByRole("button", { name: "去 API Key 页管理" }),
    );
    expect(onNavigate).toHaveBeenCalledWith("lkKeys");

    onNavigate.mockClear();
    await user.click(
      within(gemini).getByRole("button", { name: "配置中转站" }),
    );
    const secondDialog = await screen.findByTestId(
      "lk-home-quick-setup-dialog",
    );
    await user.click(
      within(secondDialog).getByRole("button", { name: "去 API Key 页管理" }),
    );
    expect(onNavigate).toHaveBeenCalledWith("lkKeys");

    expect(
      within(gemini).queryByRole("button", { name: "高级设置" }),
    ).not.toBeInTheDocument();
    await user.click(
      within(tile("claude")).getByRole("button", { name: "高级设置" }),
    );
    expect(onOpenApp).toHaveBeenCalledWith("claude");
  });

  it("points out a problem with the key a tool is using", async () => {
    const user = userEvent.setup();
    relayAccountApi.keys
      .mockReset()
      .mockResolvedValue([apiKey({ status: "quota_exhausted" })]);
    const { onNavigate } = renderHome();
    await waitForTools();
    const claude = tile("claude");

    expect(
      await within(claude).findByText("正在用的 Key：额度已用完"),
    ).toBeInTheDocument();
    await user.click(within(claude).getByRole("button", { name: "去处理" }));
    expect(onNavigate).toHaveBeenCalledWith("lkKeys");
  });

  it("warns when the tool uses a key from another account", async () => {
    relayAccountApi.keys
      .mockReset()
      .mockResolvedValue([apiKey({ key: "sk-someone-else-0009" })]);
    renderHome();
    await waitForTools();
    expect(
      await within(tile("claude")).findByText("这把 Key 不属于当前账号"),
    ).toBeInTheDocument();
  });

  it("refreshes the usage and the keys", async () => {
    const user = userEvent.setup();
    renderHome();
    await screen.findByText("$6.42");
    const refresh = screen.getByRole("button", { name: "刷新" });
    await waitFor(() => expect(refresh).toBeEnabled());
    const dashboardCalls = relayAccountApi.dashboard.mock.calls.length;
    const trendCalls = relayAccountApi.usageTrend.mock.calls.length;
    const keysCalls = relayAccountApi.keys.mock.calls.length;
    const recentCalls = usageApi.list.mock.calls.length;

    await user.click(refresh);
    await waitFor(() => {
      expect(relayAccountApi.dashboard).toHaveBeenCalledTimes(
        dashboardCalls + 1,
      );
      expect(relayAccountApi.usageTrend).toHaveBeenCalledTimes(trendCalls + 1);
      expect(relayAccountApi.keys).toHaveBeenCalledTimes(keysCalls + 1);
      expect(usageApi.list).toHaveBeenCalledTimes(recentCalls + 1);
    });
  });

  it("opens the usage records in the app, not the console", async () => {
    const user = userEvent.setup();
    const { onNavigate } = renderHome();
    await user.click(
      await screen.findByRole("button", { name: "查看用量明细" }),
    );
    expect(onNavigate).toHaveBeenCalledWith("usage");
    expect(relayConsoleApi.open).not.toHaveBeenCalled();
    expect(
      JSON.parse(localStorage.getItem("luchikey-usage-filters") ?? "{}").range,
    ).toBe("7d");
  });

  it("offers a retry when the usage does not load", async () => {
    const user = userEvent.setup();
    relayAccountApi.dashboard
      .mockReset()
      .mockRejectedValueOnce({ kind: "forbidden", message: "no" })
      .mockResolvedValue(stats);
    renderHome();

    expect(
      await screen.findByText("用量没加载出来：没有权限做这个操作"),
    ).toBeInTheDocument();
    // 第一屏的今日概况条也说了一声
    expect(
      screen.getByText("今日用量没加载出来：没有权限做这个操作"),
    ).toBeInTheDocument();
    const usage = screen.getByRole("region", { name: "用量概览" });
    await user.click(within(usage).getByRole("button", { name: "重试" }));
    expect(await screen.findByText("$6.42")).toBeInTheDocument();
  });

  it("asks to sign in when signed out, and sets tools up with a pasted key", async () => {
    const user = userEvent.setup();
    relayAccountApi.status.mockReset().mockResolvedValue(signedOutStatus);
    renderHome();

    expect(await screen.findByText("登录后查看余额和 Key")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "刷新" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("用量概览")).not.toBeInTheDocument();
    expect(relayAccountApi.dashboard).not.toHaveBeenCalled();
    expect(relayAccountApi.usageTrend).not.toHaveBeenCalled();

    expect(screen.getByTestId("login-open")).toHaveTextContent("false");
    await user.click(screen.getByRole("button", { name: "登录" }));
    expect(screen.getByTestId("login-open")).toHaveTextContent("true");

    await waitForTools();
    await user.click(
      within(tile("claude")).getByRole("button", { name: "配置中转站" }),
    );
    expect(await screen.findByTestId("relay-setup-dialog")).toBeInTheDocument();
  });

  it("offers to sign in again when the session expires", async () => {
    const user = userEvent.setup();
    const expired = { kind: "sessionExpired", message: "expired" };
    relayAccountApi.status
      .mockReset()
      .mockResolvedValueOnce(signedInStatus)
      .mockResolvedValue(signedOutStatus);
    relayAccountApi.dashboard.mockReset().mockRejectedValue(expired);
    relayAccountApi.usageTrend.mockReset().mockRejectedValue(expired);
    relayAccountApi.keys.mockReset().mockRejectedValue(expired);
    renderHome();

    expect(
      await screen.findByText(
        "登录已过期，重新登录后可查看余额。工具切换不受影响。",
      ),
    ).toBeInTheDocument();
    // 一条提示就够：不再叠一张「登录后查看余额和 Key」的卡
    expect(screen.queryByText("登录后查看余额和 Key")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重新登录" }));
    expect(screen.getByTestId("login-open")).toHaveTextContent("true");
  });

  it("picks an existing key inline from quick setup", async () => {
    const user = userEvent.setup();
    const geminiGroup = {
      id: 2,
      name: "Gemini",
      platform: "gemini",
      description: "",
      rateMultiplier: 1,
      subscriptionType: "standard",
      claudeCodeOnly: false,
      allowMessagesDispatch: false,
    };
    relayAccountApi.groups.mockResolvedValue([geminiGroup]);
    relayAccountApi.keys.mockResolvedValue([
      apiKey({
        id: 10,
        groupId: 2,
        key: "sk-gemini-existing",
        name: "Gemini 已有",
        group: geminiGroup,
      }),
    ]);

    renderHome();
    await screen.findByText(/，smoke$/);
    await waitForTools();

    await user.click(
      within(tile("gemini")).getByRole("button", { name: "配置中转站" }),
    );
    const pickDialog = await screen.findByTestId("lk-home-quick-setup-dialog");
    await user.click(
      within(pickDialog).getByRole("button", { name: "一键配置并启用" }),
    );
    await waitFor(() =>
      expect(relayHelpers.applyRelayKey).toHaveBeenCalledWith(
        expect.objectContaining({
          apiKey: "sk-gemini-existing",
          apps: ["gemini"],
        }),
      ),
    );
  });

  it("creates and applies a new key inline when no compatible key exists", async () => {
    const user = userEvent.setup();
    const geminiGroup = {
      id: 2,
      name: "Gemini",
      platform: "gemini",
      description: "",
      rateMultiplier: 1,
      subscriptionType: "standard",
      claudeCodeOnly: false,
      allowMessagesDispatch: false,
    };
    relayAccountApi.groups.mockResolvedValue([geminiGroup]);
    relayAccountApi.keys.mockResolvedValue([]);

    renderHome();
    await screen.findByText(/，smoke$/);
    await waitForTools();

    await user.click(
      within(tile("gemini")).getByRole("button", { name: "配置中转站" }),
    );
    const createDialog = await screen.findByTestId(
      "lk-home-quick-setup-dialog",
    );
    await user.click(
      within(createDialog).getByRole("button", {
        name: "建 Key 并配置到 Gemini CLI",
      }),
    );
    await waitFor(() =>
      expect(relayAccountApi.createKey).toHaveBeenCalledWith(
        expect.objectContaining({ groupId: 2, name: "Gemini CLI" }),
      ),
    );
    await waitFor(() =>
      expect(relayHelpers.applyRelayKey).toHaveBeenCalledWith(
        expect.objectContaining({
          apiKey: "sk-gemini-9999zzzz",
          apps: ["gemini"],
        }),
      ),
    );
  });

  it("tests connectivity inline and shows CLI install hint when missing", async () => {
    const user = userEvent.setup();
    settingsApi.getToolVersions.mockResolvedValue([
      { name: "claude", version: "1.0.0", latestVersion: null, error: null },
      { name: "codex", version: "1.0.0", latestVersion: null, error: null },
      { name: "gemini", version: null, latestVersion: null, error: null },
    ]);
    const { onNavigate } = renderHome();
    await waitForTools();
    // 首页只看装没装，不联网查最新版
    expect(settingsApi.getToolVersions).toHaveBeenCalledWith(
      ["claude", "codex", "gemini"],
      undefined,
      { localOnly: true },
    );

    const claude = tile("claude");
    await user.click(
      within(claude).getByRole("button", { name: "测试连通性" }),
    );
    expect(relayHelpers.checkRelayKey).toHaveBeenCalledWith(
      "sk-claude-0001aaaa",
    );
    expect(
      await within(claude).findByText(/连通正常（1 个模型/),
    ).toBeInTheDocument();

    const gemini = tile("gemini");
    expect(
      await within(gemini).findByText("未检测到本机 CLI"),
    ).toBeInTheDocument();
    await user.click(within(gemini).getByRole("button", { name: "去安装" }));
    expect(onNavigate).toHaveBeenCalledWith("apps");
  });

  it("does not ask for a CLI when the Codex desktop app brings its own", async () => {
    settingsApi.getToolVersions.mockResolvedValue([
      { name: "claude", version: null, desktop_bundled_only: false },
      { name: "codex", version: null, desktop_bundled_only: true },
      { name: "gemini", version: "1.0.0", desktop_bundled_only: false },
    ]);
    renderHome();
    await waitForTools();

    expect(
      await within(tile("claude")).findByText("未检测到本机 CLI"),
    ).toBeInTheDocument();
    expect(
      within(tile("codex")).queryByText("未检测到本机 CLI"),
    ).not.toBeInTheDocument();
  });

  it("puts a low balance warning and today's usage above the tools", async () => {
    relayAccountApi.dashboard
      .mockReset()
      .mockResolvedValue({ ...stats, availableBalance: 0.4, balance: 0.4 });
    renderHome();
    const banner = await screen.findByTestId("lk-low-balance-banner");
    expect(banner).toHaveTextContent("余额不足");
    expect(banner).toHaveTextContent("低于提醒金额 $1.00");
    const strip = screen.getByRole("region", { name: "今日概况" });
    expect(await within(strip).findByText("$6.42")).toBeInTheDocument();
    const tools = screen.getByRole("heading", { level: 2, name: "我的工具" });
    const usage = screen.getByRole("heading", { level: 2, name: "用量概览" });
    expect(
      banner.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      strip.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      tools.compareDocumentPosition(usage) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("offers 去充值 in the low balance warning again when 刷新 finds online payment back on", async () => {
    const user = userEvent.setup();
    relayAccountApi.dashboard
      .mockReset()
      .mockResolvedValue({ ...stats, availableBalance: 0.4, balance: 0.4 });
    // 打开首页时网关关着在线支付；之后又打开了（公开设置平时缓存 10 分钟，要靠「刷新」重新取）
    usageApi.publicSettings
      .mockResolvedValueOnce(gatewaySettings())
      .mockResolvedValue(gatewaySettings({ paymentEnabled: true }));
    renderHome();
    const banner = await screen.findByTestId("lk-low-balance-banner");
    // 关着在线支付：只给兑换码
    expect(banner).toHaveTextContent("暂时不能在线充值");
    expect(
      within(banner).getByRole("button", { name: "兑换码" }),
    ).toBeInTheDocument();
    expect(within(banner).queryByRole("button", { name: "去充值" })).toBeNull();
    const refresh = screen.getByRole("button", { name: "刷新" });
    await waitFor(() => expect(refresh).toBeEnabled());
    const settingsCalls = usageApi.publicSettings.mock.calls.length;

    await user.click(refresh);

    expect(
      await within(banner).findByRole("button", { name: "去充值" }),
    ).toBeInTheDocument();
    expect(usageApi.publicSettings).toHaveBeenCalledTimes(settingsCalls + 1);
    expect(banner).toHaveTextContent("及时充值");
    expect(banner).not.toHaveTextContent("暂时不能在线充值");
  });

  it("guides a new user without keys to create one", async () => {
    const user = userEvent.setup();
    relayAccountApi.keys.mockReset().mockResolvedValue([]);
    relayAccountApi.dashboard.mockReset().mockResolvedValue({
      ...stats,
      todayRequests: 0,
      totalRequests: 0,
      activeApiKeys: 0,
      totalApiKeys: 0,
    });
    const { onNavigate } = renderHome();
    const checklist = await screen.findByRole("region", {
      name: /四步开始使用/,
    });
    const toolsHeading = screen.getByRole("heading", {
      level: 2,
      name: "我的工具",
    });
    // 默认 1000×650 首屏预算：「我的工具」排在四步引导之前，避免 4 张工具卡被顶出首屏
    expect(
      toolsHeading.compareDocumentPosition(checklist) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Claude Code 已经配了中转站：第 2 步算完成
    expect(
      within(checklist).getByTestId("lk-home-checklist-tool"),
    ).toHaveAttribute("data-done", "true");
    await user.click(
      within(checklist).getByRole("button", { name: "新建 Key" }),
    );
    expect(onNavigate).toHaveBeenCalledWith("lkKeys");
    expect(takeCreateKeyRequest()).toBe(true);
  });

  it("upgrades an old direct Codex config to WebSocket and then shows the badge", async () => {
    const user = userEvent.setup();
    const codexCard = buildRelayProvider("codex", "sk-codex-ws");
    const prevCodex = providersByApp.codex;
    const prevCurrent = currentByApp.codex;
    providersByApp.codex = record(codexCard, codexOfficial);
    currentByApp.codex = codexCard.id;
    let state = "upgradable";
    server.use(
      http.post("http://tauri.local/get_codex_websocket_state", () =>
        HttpResponse.json(state),
      ),
      http.post("http://tauri.local/upgrade_codex_websocket", () => {
        state = "on";
        return HttpResponse.json({ status: "upgraded", latencyMs: 80 });
      }),
    );
    try {
      renderHome();
      const tile = await screen.findByTestId("lk-tool-card-codex");
      await user.click(
        await within(tile).findByRole("button", { name: "升级到 WebSocket" }),
      );
      expect(
        await within(tile).findByTestId("lk-codex-ws-badge"),
      ).toHaveTextContent("WS");
      expect(within(tile).queryByTestId("lk-codex-ws-upgrade")).toBeNull();
      expect(toast.success).toHaveBeenCalledWith(
        "Codex 已升级到 WebSocket",
        expect.objectContaining({
          description: "完全重启 Codex 并新建会话后生效。",
        }),
      );
      // 只有 Codex 有这个入口
      expect(screen.queryAllByTestId("lk-codex-ws-badge")).toHaveLength(1);
    } finally {
      providersByApp.codex = prevCodex;
      currentByApp.codex = prevCurrent;
    }
  });

  describe("Codex WebSocket reminder", () => {
    /** Codex 直连中转站；`state` 是后端给的 WebSocket 状态 */
    const withCodexRelay = async (
      state: string,
      run: () => Promise<void>,
    ): Promise<void> => {
      const codexCard = buildRelayProvider("codex", "sk-codex-ws");
      const prevCodex = providersByApp.codex;
      const prevCurrent = currentByApp.codex;
      providersByApp.codex = record(codexCard, codexOfficial);
      currentByApp.codex = codexCard.id;
      server.use(
        http.post("http://tauri.local/get_codex_websocket_state", () =>
          HttpResponse.json(state),
        ),
      );
      try {
        await run();
      } finally {
        providersByApp.codex = prevCodex;
        currentByApp.codex = prevCurrent;
      }
    };
    const reminder = () => screen.queryByTestId("lk-codex-ws-reminder");
    const upgradeLink = async () =>
      within(await screen.findByTestId("lk-tool-card-codex")).findByTestId(
        "lk-codex-ws-upgrade",
      );

    it("reminds once: closing it is remembered, the card link stays", async () => {
      await withCodexRelay("upgradable", async () => {
        const user = userEvent.setup();
        renderHome();
        const banner = await screen.findByTestId("lk-codex-ws-reminder");
        expect(banner).toHaveTextContent("Codex 还在用较慢的连接方式");
        await user.click(
          within(banner).getByRole("button", { name: "不再提醒" }),
        );
        expect(reminder()).toBeNull();
        cleanup();
        renderHome();
        await upgradeLink();
        expect(reminder()).toBeNull();
      });
    });

    it("stops reminding when this network cannot carry WebSocket", async () => {
      await withCodexRelay("upgradable", async () => {
        server.use(
          http.post("http://tauri.local/upgrade_codex_websocket", () =>
            HttpResponse.json({ status: "kept", reason: "10 秒内没有回应" }),
          ),
        );
        const user = userEvent.setup();
        renderHome();
        const banner = await screen.findByTestId("lk-codex-ws-reminder");
        await user.click(
          within(banner).getByRole("button", { name: "升级到 WebSocket" }),
        );
        await waitFor(() => expect(reminder()).toBeNull());
        expect(toast.warning).toHaveBeenCalled();
        await upgradeLink();
      });
    });

    it("keeps quiet when the app itself turned WebSocket off here", async () => {
      await withCodexRelay("blocked", async () => {
        renderHome();
        await upgradeLink();
        expect(reminder()).toBeNull();
      });
    });

    it.each([
      {},
      { localRoutingNoticeConfirmed: true, codexAutoLocalRoutingPending: true },
    ])("waits for the local routing invitation first: %o", async (settings) => {
      settingsApi.get.mockResolvedValue(settings);
      await withCodexRelay("upgradable", async () => {
        renderHome();
        await upgradeLink();
        expect(reminder()).toBeNull();
      });
    });
  });

  describe("quick model menu", () => {
    const openMenu = async (
      check: () => Promise<unknown>,
      inspect: (
        user: ReturnType<typeof userEvent.setup>,
        menu: HTMLElement,
      ) => Promise<void>,
    ) => {
      const user = userEvent.setup();
      const codexCard = buildRelayProvider("codex", "sk-codex-models");
      const prevCodex = providersByApp.codex;
      const prevCurrent = currentByApp.codex;
      providersByApp.codex = record(codexCard, codexOfficial);
      currentByApp.codex = codexCard.id;
      relayHelpers.checkRelayKey.mockReset().mockImplementation(check);
      try {
        renderHome();
        const tile = await screen.findByTestId("lk-tool-card-codex");
        const trigger = await within(tile).findByTestId(
          "lk-tool-model-trigger",
        );
        // 没打开菜单就不去要列表
        expect(relayHelpers.checkRelayKey).not.toHaveBeenCalled();
        await user.click(trigger);
        await inspect(user, await screen.findByRole("menu"));
      } finally {
        providersByApp.codex = prevCodex;
        currentByApp.codex = prevCurrent;
      }
    };
    const names = (menu: HTMLElement) =>
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent);

    it("lists what the key can really use, newest first", async () => {
      let answer: (value: unknown) => void = () => {};
      await openMenu(
        () => new Promise((resolve) => (answer = resolve)),
        async (_user, menu) => {
          expect(names(menu)).toEqual([
            "正在读取这把 Key 能用的模型…",
            "gpt-6.2-sol",
          ]);
          answer({
            status: "ok",
            apps: ["codex"],
            models: {},
            catalog: {
              codex: ["gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.3-astra"],
              gemini: [],
            },
          });
          await waitFor(() =>
            expect(names(menu)).toEqual([
              "gpt-6.2-sol",
              "gpt-6.3-astra",
              "gpt-6.1-terra",
            ]),
          );
          expect(relayHelpers.checkRelayKey).toHaveBeenCalledWith(
            "sk-codex-models",
          );
        },
      );
    });

    it("falls back to the presets when the list cannot be read", async () => {
      await openMenu(
        async () => ({ status: "error", message: "offline" }),
        async (_user, menu) => {
          await waitFor(() => expect(names(menu)).toContain("gpt-6.3-astra"));
          expect(names(menu)[0]).toBe("gpt-6.2-sol");
        },
      );
    });
  });

  it("follows the background check that turns WebSocket off on a filtering network", async () => {
    const codexCard = buildRelayProvider("codex", "sk-codex-ws");
    const prevCodex = providersByApp.codex;
    const prevCurrent = currentByApp.codex;
    providersByApp.codex = record(codexCard, codexOfficial);
    currentByApp.codex = codexCard.id;
    let state = "on";
    server.use(
      http.post("http://tauri.local/get_codex_websocket_state", () =>
        HttpResponse.json(state),
      ),
    );
    try {
      renderHome();
      const tile = await screen.findByTestId("lk-tool-card-codex");
      await within(tile).findByTestId("lk-codex-ws-badge");
      state = "upgradable";
      emitTauriEvent("codex-websocket-changed", null);
      await within(tile).findByTestId("lk-codex-ws-upgrade");
      expect(within(tile).queryByTestId("lk-codex-ws-badge")).toBeNull();
    } finally {
      providersByApp.codex = prevCodex;
      currentByApp.codex = prevCurrent;
    }
  });

  it("supports one-click Codex direct image toggle and text-only group guard on HomePage", async () => {
    const user = userEvent.setup();
    const codexCard = buildRelayProvider("codex", "sk-codex-img");
    const prevCodex = providersByApp.codex;
    const prevCurrent = currentByApp.codex;
    providersByApp.codex = record(codexCard, codexOfficial);
    currentByApp.codex = codexCard.id;
    try {
      const imgGroup: RelayGroup = {
        id: 21,
        name: "Codex 生图",
        description: "",
        platform: "openai",
        rateMultiplier: 1,
        subscriptionType: "standard",
        claudeCodeOnly: false,
        allowMessagesDispatch: false,
        allowImageGeneration: true,
      };
      const textGroup: RelayGroup = {
        id: 22,
        name: "Codex 纯文本",
        description: "",
        platform: "openai",
        rateMultiplier: 1,
        subscriptionType: "standard",
        claudeCodeOnly: false,
        allowMessagesDispatch: false,
        allowImageGeneration: false,
      };
      relayAccountApi.groups.mockResolvedValue([imgGroup, textGroup]);
      relayAccountApi.keys.mockResolvedValue([
        {
          id: 1,
          key: "sk-codex-img",
          name: "img-key",
          groupId: 21,
          groupIds: [21],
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
          group: imgGroup,
        },
      ]);

      renderHome();
      const codexTile = await screen.findByTestId("lk-tool-card-codex");
      const imgSwitch = await within(codexTile).findByTestId(
        "lk-codex-image-switch",
      );
      expect(imgSwitch).toHaveAttribute("aria-checked", "true");
      await user.click(imgSwitch);
      await waitFor(() => expect(providersApi.update).toHaveBeenCalledTimes(1));
      expect(
        (
          (providersApi.update.mock.calls[0]?.[0] as Provider)
            .settingsConfig as {
            config: string;
          }
        ).config,
      ).not.toContain("local-image-extension");
    } finally {
      providersByApp.codex = prevCodex;
      currentByApp.codex = prevCurrent;
    }
  });

  it("shows text-only guard and one-click disable/switch-key actions on HomePage", async () => {
    const user = userEvent.setup();
    const textCard = buildRelayProvider("codex", "sk-codex-text");
    const prevCodex = providersByApp.codex;
    const prevCurrent = currentByApp.codex;
    providersByApp.codex = record(textCard, codexOfficial);
    currentByApp.codex = textCard.id;
    try {
      const imgGroup: RelayGroup = {
        id: 21,
        name: "Codex 生图",
        description: "",
        platform: "openai",
        rateMultiplier: 1,
        subscriptionType: "standard",
        claudeCodeOnly: false,
        allowMessagesDispatch: false,
        allowImageGeneration: true,
      };
      const textGroup: RelayGroup = {
        id: 22,
        name: "Codex 纯文本",
        description: "",
        platform: "openai",
        rateMultiplier: 1,
        subscriptionType: "standard",
        claudeCodeOnly: false,
        allowMessagesDispatch: false,
        allowImageGeneration: false,
      };
      relayAccountApi.groups.mockResolvedValue([imgGroup, textGroup]);
      relayAccountApi.keys.mockResolvedValue([
        {
          id: 2,
          key: "sk-codex-text",
          name: "text-key",
          groupId: 22,
          groupIds: [22],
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
          group: textGroup,
        },
      ]);

      renderHome();
      const textTile = await screen.findByTestId("lk-tool-card-codex");
      expect(
        await within(textTile).findByText("仅文本分组"),
      ).toBeInTheDocument();
      await user.click(
        within(textTile).getByRole("button", { name: "关闭生图" }),
      );
      await waitFor(() => expect(providersApi.update).toHaveBeenCalledTimes(1));
      cleanup();

      providersByApp.codex = record(
        buildRelayProvider("codex", "sk-codex-text", {}, 1234, undefined, {
          codexAllowImageGeneration: false,
        }),
        codexOfficial,
      );
      renderHome();
      const refreshedTile = await screen.findByTestId("lk-tool-card-codex");
      expect(
        await within(refreshedTile).findByRole("button", {
          name: "换生图 Key",
        }),
      ).toBeInTheDocument();
    } finally {
      providersByApp.codex = prevCodex;
      currentByApp.codex = prevCurrent;
    }
  });

  it("closes open HomeQuickSetupDialog when switching signed-in accounts", async () => {
    const user = userEvent.setup();
    const { queryClient } = renderHome();
    await waitForTools();

    const gemini = tile("gemini");
    await user.click(
      within(gemini).getByRole("button", { name: "配置中转站" }),
    );
    expect(
      await screen.findByTestId("lk-home-quick-setup-dialog"),
    ).toBeInTheDocument();

    relayAccountApi.status.mockResolvedValue({
      ...signedInStatus,
      user: { ...signedInStatus.user, id: 999, email: "other@example.com" },
    });
    await queryClient.invalidateQueries({
      queryKey: ["luchikey-relay", "status"],
    });

    await waitFor(() =>
      expect(
        screen.queryByTestId("lk-home-quick-setup-dialog"),
      ).not.toBeInTheDocument(),
    );
  });

  it("raises 4-col tool grid to 1500px, collapses >2 top alerts with expand toggle, and places low-urgency nudges below tools (A4)", async () => {
    const user = userEvent.setup();
    const codexCard = buildRelayProvider("codex", "sk-codex-ws");
    const prevCodex = providersByApp.codex;
    const prevCurrent = currentByApp.codex;
    providersByApp.codex = record(codexCard, codexOfficial);
    currentByApp.codex = codexCard.id;
    server.use(
      http.post("http://tauri.local/get_codex_websocket_state", () =>
        HttpResponse.json("upgradable"),
      ),
    );
    const soonIso = new Date(Date.now() + 2 * 24 * 3_600_000).toISOString();
    relayAccountApi.dashboard
      .mockReset()
      .mockResolvedValue({ ...stats, availableBalance: 0.4, balance: 0.4 });
    usageApi.publicSettings.mockResolvedValue(
      gatewaySettings({ subscriptionEnabled: true }),
    );
    subscriptionsApi.list.mockResolvedValue([
      {
        id: 101,
        groupId: 11,
        status: "active",
        expiresAt: soonIso,
        dailyUsageUsd: 0,
        weeklyUsageUsd: 0,
        monthlyUsageUsd: 10,
        group: {
          id: 11,
          name: "订阅甲",
          platform: "anthropic",
          monthlyLimitUsd: 10,
          dailyLimitUsd: null,
          weeklyLimitUsd: null,
          rateMultiplier: 1,
          peakRateEnabled: false,
          peakStart: "",
          peakEnd: "",
          peakRateMultiplier: 1,
          description: "",
        },
      },
      {
        id: 102,
        groupId: 12,
        status: "active",
        expiresAt: soonIso,
        dailyUsageUsd: 0,
        weeklyUsageUsd: 0,
        monthlyUsageUsd: 0,
        group: {
          id: 12,
          name: "订阅乙",
          platform: "openai",
          monthlyLimitUsd: 10,
          dailyLimitUsd: null,
          weeklyLimitUsd: null,
          rateMultiplier: 1,
          peakRateEnabled: false,
          peakStart: "",
          peakEnd: "",
          peakRateMultiplier: 1,
          description: "",
        },
      },
    ]);

    try {
      renderHome();
      const stack = await screen.findByTestId("lk-home-alert-stack");
      expect(stack.className).toContain("gap-2");

      // Top 2 alerts visible (low balance + exhausted sub 1), 3rd alert (expiring sub 2) collapsed
      expect(
        within(stack).getByTestId("lk-low-balance-banner"),
      ).toBeInTheDocument();
      expect(within(stack).getByText(/订阅甲/)).toBeInTheDocument();
      expect(within(stack).queryByText(/订阅乙/)).toBeNull();

      const toggle = within(stack).getByTestId("lk-home-alert-toggle");
      expect(toggle).toHaveTextContent("还有 1 条提醒");
      await user.click(toggle);
      expect(within(stack).getByText(/订阅乙/)).toBeInTheDocument();
      expect(toggle).toHaveTextContent("收起提醒");
      await user.click(toggle);
      expect(within(stack).queryByText(/订阅乙/)).toBeNull();

      // Dismissing low balance immediately promotes the hidden 3rd alert into slot #2
      await user.click(
        within(stack).getByRole("button", { name: "关闭余额提醒" }),
      );
      expect(within(stack).queryByTestId("lk-low-balance-banner")).toBeNull();
      expect(within(stack).getByText(/订阅乙/)).toBeInTheDocument();
      expect(within(stack).queryByTestId("lk-home-alert-toggle")).toBeNull();

      // Tool grid uses 1500px 4-col threshold
      const toolGrid = tile("claude").parentElement;
      expect(toolGrid?.className).toContain("min-[1500px]:grid-cols-4");
      expect(toolGrid?.className).not.toContain("min-[1360px]:grid-cols-4");

      // Low-urgency CodexWsReminder sits below 「我的工具」 heading
      const toolsHeading = screen.getByRole("heading", {
        level: 2,
        name: "我的工具",
      });
      const wsReminder = await screen.findByTestId("lk-codex-ws-reminder");
      expect(
        toolsHeading.compareDocumentPosition(wsReminder) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    } finally {
      providersByApp.codex = prevCodex;
      currentByApp.codex = prevCurrent;
    }
  });
});
