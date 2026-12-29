import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import type { ReactElement } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { buildRelayProvider } from "@/config/edition";
import type { RelayApiKey, RelayDashboardStats } from "@/lib/api/relayAccount";
import type { Profile } from "@/lib/api/relayProfile";
import type { Provider } from "@/types";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const account = vi.hoisted(() => ({
  signedIn: true,
  status: { user: { id: 7, email: "user@example.com", username: "" } },
  openLogin: vi.fn(),
  reportError: vi.fn(),
  watchRecharge: vi.fn(),
}));
const relay = vi.hoisted(() => ({
  dashboard: {} as Record<string, unknown>,
  keys: {} as Record<string, unknown>,
  settings: {} as Record<string, unknown>,
}));
const profileApi = vi.hoisted(() => ({ get: vi.fn() }));
const payment = vi.hoisted(() => ({
  openTopUp: vi.fn(),
  openOrders: vi.fn(),
}));
const redeem = vi.hoisted(() => ({ requestRedeemFocus: vi.fn() }));
const providersApi = vi.hoisted(() => ({
  getAll: vi.fn(),
  getCurrent: vi.fn(),
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayTransientState: () => ({
    loginOpen: false,
    loginNotice: null,
    gatewayError: null,
  }),
}));
vi.mock("@/components/luchikey/account/queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/luchikey/account/queries")
  >()),
  useRelaySignedIn: () => account.signedIn,
  usePublicSettings: () => relay.settings,
  useRelayDashboard: () => relay.dashboard,
  useRelayKeys: () => relay.keys,
}));
vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi,
}));
vi.mock("@/components/luchikey/wallet/payment/PaymentCenter", () => ({
  usePaymentCenter: () => payment,
}));
vi.mock("@/components/luchikey/wallet/redeemIntent", () => redeem);
vi.mock("@/lib/api/providers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/providers")>()),
  providersApi,
}));

import { LowBalanceBanner } from "@/components/luchikey/home/LowBalanceBanner";
import { LOW_BALANCE_DISMISS_KEY } from "@/components/luchikey/home/lowBalance";
import { NewUserChecklist } from "@/components/luchikey/home/NewUserChecklist";
import { TodayStrip } from "@/components/luchikey/home/TodayStrip";

const STATS: RelayDashboardStats = {
  balance: 128.5,
  availableBalance: 128.5,
  activeTemporaryBalance: 0,
  temporaryBalanceExpiresAt: null,
  totalApiKeys: 2,
  activeApiKeys: 1,
  todayRequests: 1284,
  todayActualCost: 6.42,
  totalActualCost: 312.77,
  totalRequests: 5000,
};

const apiKey = (overrides: Partial<RelayApiKey>): RelayApiKey => ({
  id: 1,
  key: "sk-test-0001",
  name: "测试",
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

function profileWith(
  threshold: number | null,
  thresholdType: "fixed" | "percentage" = "fixed",
  enabled = true,
): Profile {
  return {
    id: 7,
    email: "user@example.com",
    username: "",
    role: "user",
    status: "active",
    balance: 0,
    concurrency: 1,
    createdAt: null,
    avatarUrl: null,
    balanceNotify: {
      enabled,
      thresholdType,
      threshold,
      extraEmails: [],
    },
    totalRecharged: 0,
    emailBound: true,
    thirdParty: { linuxdo: false, oidc: false, wechat: false, dingtalk: false },
  } as Profile;
}

function withBalance(availableBalance: number) {
  relay.dashboard = {
    data: { ...STATS, availableBalance, balance: availableBalance },
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  };
}

/** 网关的支付开关；不给时按能充值算 */
interface PaymentSwitches {
  paymentEnabled?: boolean;
  paymentBalanceDisabled?: boolean;
}

function siteSettings(
  enabled: boolean,
  threshold: number,
  switches: PaymentSwitches = {},
) {
  relay.settings = {
    data: {
      balanceLowNotifyEnabled: enabled,
      balanceLowNotifyThreshold: threshold,
      ...switches,
    },
    isError: false,
    fetchStatus: "idle",
  };
}

function renderUi(ui: ReactElement) {
  const client = createTestQueryClient();
  const view = render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
  return {
    rerender: (next: ReactElement) =>
      view.rerender(
        <QueryClientProvider client={client}>{next}</QueryClientProvider>,
      ),
  };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  account.signedIn = true;
  sessionStorage.removeItem(LOW_BALANCE_DISMISS_KEY);
  localStorage.removeItem("luchikey-onboarding-hidden:7");
  withBalance(128.5);
  siteSettings(false, 0);
  relay.keys = { data: [apiKey({})] };
  profileApi.get.mockReset().mockResolvedValue(profileWith(null));
  providersApi.getAll.mockReset().mockResolvedValue({});
  providersApi.getCurrent.mockReset().mockResolvedValue("");
});

describe("LowBalanceBanner", () => {
  it("warns below the user's own alert amount", async () => {
    profileApi.get.mockResolvedValue(profileWith(5));
    siteSettings(true, 2);
    withBalance(3);
    renderUi(<LowBalanceBanner onNavigate={vi.fn()} />);
    const banner = await screen.findByRole("status");
    expect(banner).toHaveAttribute("data-level", "low");
    expect(banner).toHaveTextContent("余额不足");
    expect(banner).toHaveTextContent("可用余额 $3.00，低于提醒金额 $5.00");
  });

  it("ignores the user's own amount once their alert emails are off", async () => {
    // 邮件关着：账号页看不到也改不了用户自己的金额，应用里按站点默认金额提示
    profileApi.get.mockResolvedValue(profileWith(5, "fixed", false));
    siteSettings(true, 2);
    withBalance(1.5);
    const { rerender } = renderUi(<LowBalanceBanner onNavigate={vi.fn()} />);
    const banner = await screen.findByRole("status");
    expect(banner).toHaveTextContent("低于提醒金额 $2.00");
    expect(banner).not.toHaveTextContent("$5.00");

    // $3 低于用户的 $5、高于站点默认 $2：不再提示
    withBalance(3);
    rerender(<LowBalanceBanner onNavigate={vi.fn()} />);
    await waitFor(() =>
      expect(screen.queryByTestId("lk-low-balance-banner")).toBeNull(),
    );
  });

  it("uses the site amount even while the site alert emails are off", async () => {
    profileApi.get.mockResolvedValue(profileWith(5));
    siteSettings(false, 2);
    withBalance(1.5);
    renderUi(<LowBalanceBanner onNavigate={vi.fn()} />);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "低于提醒金额 $2.00",
    );
  });

  it("uses the site default when the user set no amount", async () => {
    siteSettings(true, 2);
    withBalance(1.5);
    renderUi(<LowBalanceBanner onNavigate={vi.fn()} />);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "低于提醒金额 $2.00",
    );
  });

  it("falls back to 1 USD and stays quiet above it", async () => {
    withBalance(0.5);
    const { rerender } = renderUi(<LowBalanceBanner onNavigate={vi.fn()} />);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "低于提醒金额 $1.00",
    );

    withBalance(1.5);
    rerender(<LowBalanceBanner onNavigate={vi.fn()} />);
    expect(screen.queryByTestId("lk-low-balance-banner")).toBeNull();
  });

  it("says the balance is used up at zero, as an alert", async () => {
    withBalance(0);
    renderUi(<LowBalanceBanner onNavigate={vi.fn()} />);
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveAttribute("data-level", "empty");
    expect(banner).toHaveTextContent("余额已用完");
    expect(banner).toHaveTextContent(
      "可用余额 $0.00，工具的请求会失败。充值或使用兑换码后马上恢复。",
    );
    expect(banner).not.toHaveTextContent("余额不足");
  });

  it("tops up and opens the redeem code box", async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    siteSettings(false, 0, { paymentEnabled: true });
    withBalance(0.5);
    renderUi(<LowBalanceBanner onNavigate={onNavigate} />);
    const banner = await screen.findByRole("status");
    expect(banner).toHaveTextContent(
      "可用余额 $0.50，低于提醒金额 $1.00。及时充值，免得工具的请求中断。",
    );
    expect(banner).not.toHaveTextContent("暂时不能在线充值");
    await user.click(within(banner).getByRole("button", { name: "去充值" }));
    expect(payment.openTopUp).toHaveBeenCalledTimes(1);
    await user.click(within(banner).getByRole("button", { name: "兑换码" }));
    expect(redeem.requestRedeemFocus).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith("lkWallet");
  });

  it.each([
    ["online payment", { paymentEnabled: false }],
    ["balance top-ups", { paymentEnabled: true, paymentBalanceDisabled: true }],
  ])(
    "offers only the redeem code when the gateway turned %s off",
    async (_case, switches) => {
      const user = userEvent.setup();
      const onNavigate = vi.fn();
      siteSettings(false, 0, switches);
      withBalance(0.5);
      renderUi(<LowBalanceBanner onNavigate={onNavigate} />);
      const banner = await screen.findByRole("status");
      expect(banner).toHaveTextContent(
        "可用余额 $0.50，低于提醒金额 $1.00。暂时不能在线充值，可以用兑换码补充余额，免得工具的请求中断。",
      );
      expect(banner).not.toHaveTextContent("及时充值");
      expect(
        within(banner).queryByRole("button", { name: "去充值" }),
      ).not.toBeInTheDocument();
      await user.click(within(banner).getByRole("button", { name: "兑换码" }));
      expect(redeem.requestRedeemFocus).toHaveBeenCalledTimes(1);
      expect(onNavigate).toHaveBeenCalledWith("lkWallet");
      expect(payment.openTopUp).not.toHaveBeenCalled();
    },
  );

  it("points to a redeem code when the balance is used up and top-ups are off", async () => {
    siteSettings(false, 0, { paymentEnabled: false });
    withBalance(0);
    renderUi(<LowBalanceBanner onNavigate={vi.fn()} />);
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveAttribute("data-level", "empty");
    expect(banner).toHaveTextContent(
      "可用余额 $0.00，工具的请求会失败。暂时不能在线充值，使用兑换码后马上恢复。",
    );
    expect(banner).not.toHaveTextContent("充值或使用兑换码");
    expect(
      within(banner).queryByRole("button", { name: "去充值" }),
    ).not.toBeInTheDocument();
    expect(
      within(banner).getByRole("button", { name: "兑换码" }),
    ).toBeInTheDocument();
  });

  it("stays dismissed until the balance changes", async () => {
    const user = userEvent.setup();
    withBalance(0.5);
    const { rerender } = renderUi(<LowBalanceBanner onNavigate={vi.fn()} />);
    const banner = await screen.findByRole("status");
    await user.click(
      within(banner).getByRole("button", { name: "关闭余额提醒" }),
    );
    expect(screen.queryByTestId("lk-low-balance-banner")).toBeNull();
    expect(sessionStorage.getItem(LOW_BALANCE_DISMISS_KEY)).toContain(
      '"userId":7',
    );

    rerender(<LowBalanceBanner onNavigate={vi.fn()} />);
    expect(screen.queryByTestId("lk-low-balance-banner")).toBeNull();

    withBalance(0.2);
    rerender(<LowBalanceBanner onNavigate={vi.fn()} />);
    expect(await screen.findByRole("status")).toHaveTextContent("$0.20");
  });

  it("yields to NewUserChecklist for fresh $0 accounts and takes over once checklist is hidden (UX-14)", async () => {
    relay.keys = { data: [] };
    relay.dashboard = {
      ...relay.dashboard,
      data: {
        ...STATS,
        availableBalance: 0,
        balance: 0,
        todayRequests: 0,
        totalRequests: 0,
      },
    };
    const { rerender } = renderUi(<LowBalanceBanner onNavigate={vi.fn()} />);
    await waitFor(() => {
      expect(screen.queryByTestId("lk-low-balance-banner")).toBeNull();
    });

    // Once user hides the onboarding checklist, LowBalanceBanner takes over with neutral 'no balance yet' copy
    window.localStorage.setItem("luchikey-onboarding-hidden:7", "1");
    rerender(<LowBalanceBanner onNavigate={vi.fn()} />);
    const banner = await screen.findByRole("status");
    expect(banner).toHaveAttribute("data-level", "empty");
    expect(banner.className).toContain("bg-[var(--lk-fill)]");
    expect(banner).toHaveTextContent("还没有余额");
  });

  it("shows nothing when signed out", async () => {
    account.signedIn = false;
    withBalance(0);
    renderUi(<LowBalanceBanner onNavigate={vi.fn()} />);
    await waitFor(() =>
      expect(screen.queryByTestId("lk-low-balance-banner")).toBeNull(),
    );
    expect(profileApi.get).not.toHaveBeenCalled();
  });
});

describe("TodayStrip", () => {
  it("shows today's cost, requests and keys in one row", async () => {
    const user = userEvent.setup();
    const onShowOverview = vi.fn();
    relay.keys = {
      data: [apiKey({}), apiKey({ id: 2, status: "quota_exhausted" })],
    };
    renderUi(<TodayStrip onShowOverview={onShowOverview} />);
    const strip = screen.getByRole("region", { name: "今日概况" });
    expect(
      within(strip).getByTestId("lk-home-today-todayCost"),
    ).toHaveTextContent("今日花费$6.42");
    expect(
      within(strip).getByTestId("lk-home-today-todayRequests"),
    ).toHaveTextContent("1,284");
    const keys = within(strip).getByTestId("lk-home-today-keys");
    expect(keys).toHaveTextContent("1 / 2");
    expect(keys).toHaveTextContent("1 张已用完");

    await user.click(within(strip).getByRole("button", { name: "看用量概览" }));
    expect(onShowOverview).toHaveBeenCalledTimes(1);
  });

  it("says when today's usage did not load and retries", async () => {
    const user = userEvent.setup();
    const refetch = vi.fn();
    relay.dashboard = {
      data: undefined,
      isError: true,
      error: { kind: "forbidden", message: "no" },
      isFetching: false,
      refetch,
    };
    renderUi(<TodayStrip onShowOverview={vi.fn()} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("今日用量没加载出来：没有权限做这个操作");
    await user.click(within(alert).getByRole("button", { name: "重试" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});

describe("NewUserChecklist", () => {
  const handlers = () => ({
    onCreateKey: vi.fn(),
    onSetUpTool: vi.fn(),
    onOpenTutorial: vi.fn(),
  });

  it("walks a new user through fund, key, tool and first message", async () => {
    const user = userEvent.setup();
    const actions = handlers();
    relay.keys = { data: [] };
    withBalance(0);
    relay.dashboard = {
      ...relay.dashboard,
      data: {
        ...STATS,
        availableBalance: 0,
        balance: 0,
        todayRequests: 0,
        totalRequests: 0,
      },
    };
    renderUi(<NewUserChecklist {...actions} />);
    const card = await screen.findByRole("region", { name: /四步开始使用/ });
    expect(card).toHaveTextContent("已完成 0/4");
    await user.click(within(card).getByRole("button", { name: "去充值" }));
    expect(payment.openTopUp).toHaveBeenCalledTimes(1);
    await user.click(within(card).getByRole("button", { name: "新建 Key" }));
    expect(actions.onCreateKey).toHaveBeenCalledTimes(1);
    await user.click(within(card).getByRole("button", { name: "去配置" }));
    expect(actions.onSetUpTool).toHaveBeenCalledTimes(1);
    await user.click(within(card).getByRole("button", { name: "看教程" }));
    expect(actions.onOpenTutorial).toHaveBeenCalledTimes(1);
  });

  it("marks the fund and key steps done and keeps going until a tool is set up", async () => {
    relay.dashboard = {
      ...relay.dashboard,
      data: { ...STATS, todayRequests: 0, totalRequests: 0 },
    };
    renderUi(<NewUserChecklist {...handlers()} />);
    const card = await screen.findByRole("region", { name: /四步开始使用/ });
    expect(card).toHaveTextContent("已完成 2/4");
    expect(within(card).getByTestId("lk-home-checklist-fund")).toHaveAttribute(
      "data-done",
      "true",
    );
    expect(within(card).getByTestId("lk-home-checklist-key")).toHaveAttribute(
      "data-done",
      "true",
    );
    expect(within(card).queryByRole("button", { name: "新建 Key" })).toBeNull();
  });

  it("hides once a key exists and a tool uses the relay", async () => {
    const relayCard: Provider = buildRelayProvider("claude", "sk-test-0001");
    providersApi.getAll.mockImplementation(async (app: string) =>
      app === "claude" ? { [relayCard.id]: relayCard } : {},
    );
    relay.dashboard = {
      ...relay.dashboard,
      data: { ...STATS, todayRequests: 0, totalRequests: 0 },
    };
    renderUi(<NewUserChecklist {...handlers()} />);
    await waitFor(() => expect(providersApi.getAll).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByTestId("lk-home-checklist")).toBeNull(),
    );
  });

  it("does not show for users who already use their key", async () => {
    renderUi(<NewUserChecklist {...handlers()} />);
    await waitFor(() => expect(providersApi.getAll).toHaveBeenCalled());
    expect(screen.queryByTestId("lk-home-checklist")).toBeNull();
  });

  it("can be hidden for this account", async () => {
    const user = userEvent.setup();
    relay.keys = { data: [] };
    renderUi(<NewUserChecklist {...handlers()} />);
    const card = await screen.findByRole("region", { name: /四步开始使用/ });
    await user.click(
      within(card).getByRole("button", { name: "隐藏新手引导" }),
    );
    expect(screen.queryByTestId("lk-home-checklist")).toBeNull();
    expect(localStorage.getItem("luchikey-onboarding-hidden:7")).toBe("1");
  });
});
