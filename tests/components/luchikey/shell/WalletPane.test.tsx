import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { DEFAULT_VISIBLE_APPS } from "@/config/appConfig";
import type { AppId } from "@/lib/api";
import type { RelayApiKey, RelayDashboardStats } from "@/lib/api/relayAccount";
import type { CheckinStatus } from "@/lib/api/relayCheckin";
import type { View } from "@/lib/navigation";
import { defaultView, isAppPage, parseView } from "@/lib/navigation";
import type { VisibleApps } from "@/types";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const account = vi.hoisted(() => ({
  signedIn: false,
  status: undefined as { user: { email: string } | null } | undefined,
  openLogin: vi.fn(),
  watchRecharge: vi.fn(),
}));
const relay = vi.hoisted(() => ({
  dashboard: {
    data: undefined as RelayDashboardStats | undefined,
    isError: false,
    dataUpdatedAt: 0,
  },
  keys: { data: undefined as RelayApiKey[] | undefined },
  checkin: {
    data: undefined as CheckinStatus | undefined,
    isError: false,
    error: null,
    isFetching: false,
    refetch: vi.fn(),
  },
}));
const sidebar = vi.hoisted(() => ({
  modes: {} as Record<string, "direct" | "route" | "stack">,
  alerts: [] as string[],
  authNeedsAttention: false,
}));
const openConsole = vi.hoisted(() => vi.fn());
/** 网关公开设置（只放用到的支付开关；undefined = 还没读到） */
const publicSettings = vi.hoisted(() => ({
  data: undefined as
    | { paymentEnabled?: boolean; paymentBalanceDisabled?: boolean }
    | undefined,
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => () => {},
}));
vi.mock("@/components/luchikey/account/queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/luchikey/account/queries")
  >()),
  useRelaySignedIn: () => account.signedIn,
  usePublicSettings: () => ({
    data: publicSettings.data,
    isLoading: false,
    isError: false,
  }),
  useRelayDashboard: () => relay.dashboard,
  useRelayKeys: () => relay.keys,
  useCheckinStatus: () => relay.checkin,
}));
// 会员卡登录后会取账号资料（里面有用户自己设的余额提醒金额）；
// 用同步 mock 工厂，避免 accountQueries 动态 import() 时与 async importOriginal 并发竞态漏发真实请求
vi.mock("@/lib/api/relayProfile", () => ({
  profileApi: {
    get: vi.fn(async () => ({ id: 1, email: "user@example.com" })),
  },
}));
vi.mock("@/components/luchikey/account/subscriptionQueries", () => ({
  useSubscriptions: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
  }),
}));
vi.mock("@/hooks/useSidebarStatus", () => ({
  useSidebarStatus: () => ({
    appStatus: (app: string) => ({
      mode: sidebar.modes[app] ?? "direct",
      alert: sidebar.alerts.includes(app),
    }),
    todayCost: 0,
    todayTokens: 0,
    todayRequests: 0,
    todayHitRate: 0,
    authNeedsAttention: sidebar.authNeedsAttention,
  }),
}));
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => openConsole,
}));

import { WalletPane } from "@/components/luchikey/shell/WalletPane";
import { ShellRailContext } from "@/components/luchikey/shell/rail";
import { dockApps } from "@/components/luchikey/shell/ToolDock";
import { takeCreateKeyRequest } from "@/components/luchikey/keys/createKeyIntent";

const STATS: RelayDashboardStats = {
  balance: 128.5,
  availableBalance: 128.5,
  activeTemporaryBalance: 3.5,
  temporaryBalanceExpiresAt: "2099-11-30T12:00:00Z",
  totalApiKeys: 3,
  activeApiKeys: 3,
  todayRequests: 0,
  todayActualCost: 0,
  totalActualCost: 0,
};

/** 分组平台为 platform 的一把 Key（会员卡后面的卡边按它上色） */
const keyOn = (id: number, platform: string): RelayApiKey => ({
  id,
  key: `sk-test-000${id}`,
  name: `Key ${id}`,
  groupId: id,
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
  group: {
    id,
    name: platform,
    description: "",
    platform,
    rateMultiplier: 1,
    subscriptionType: "standard",
    claudeCodeOnly: false,
    allowMessagesDispatch: false,
  },
});

/** 今天还没签的签到状态（轮盘两格） */
const CHECKIN: CheckinStatus = {
  currentDate: "2026-11-24",
  wheel: [
    { reward: 0.1, weight: 60 },
    { reward: 1, weight: 40 },
  ],
  today: null,
  totalDays: 3,
  nextMilestoneDays: 7,
  weekRecords: [],
  temporaryExpiresAt: "2026-11-30T16:00:00Z",
};

const RELAY_TOOLS = {
  claude: true,
  codex: true,
  gemini: true,
} as VisibleApps;

function signIn() {
  account.signedIn = true;
  account.status = { user: { email: "smoke@example.com" } };
  relay.dashboard = { data: STATS, isError: false, dataUpdatedAt: 0 };
  relay.keys = {
    data: [keyOn(1, "anthropic"), keyOn(2, "openai"), keyOn(3, "gemini")],
  };
}

function renderPane({
  view = "lkHome",
  activeApp = "claude",
  visibleApps = RELAY_TOOLS,
  appOrder,
  appsUpdateAvailable = false,
  rail = false,
}: {
  view?: View;
  activeApp?: AppId;
  visibleApps?: VisibleApps;
  appOrder?: string[];
  appsUpdateAvailable?: boolean;
  /** 窗口窄、钱包栏收成图标轨 */
  rail?: boolean;
} = {}) {
  const onSelectPage = vi.fn();
  const onSelectApp = vi.fn();
  const client = createTestQueryClient();
  // 设置已经读到（工具顺序、显示哪些），不去请求
  client.setQueryDefaults(["settings"], { staleTime: Infinity });
  client.setQueryData(["settings"], appOrder ? { appOrder } : {});
  render(
    <QueryClientProvider client={client}>
      <ShellRailContext.Provider value={rail}>
        <WalletPane
          view={view}
          activeApp={activeApp}
          visibleApps={visibleApps}
          onSelectApp={onSelectApp}
          onSelectPage={onSelectPage}
          appsUpdateAvailable={appsUpdateAvailable}
        />
      </ShellRailContext.Provider>
    </QueryClientProvider>,
  );
  return { onSelectPage, onSelectApp };
}

const dock = () => screen.getByRole("group", { name: "接入工具" });
const shortcuts = () => screen.getByRole("group", { name: "常用操作" });

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  account.signedIn = false;
  account.status = undefined;
  relay.dashboard = { data: undefined, isError: false, dataUpdatedAt: 0 };
  relay.keys = { data: undefined };
  relay.checkin = {
    data: undefined,
    isError: false,
    error: null,
    isFetching: false,
    refetch: vi.fn(),
  };
  sidebar.modes = {};
  sidebar.alerts = [];
  sidebar.authNeedsAttention = false;
  publicSettings.data = undefined;
  // 上一个用例点过「新建 Key」的话，请求还挂着
  takeCreateKeyRequest();
});

describe("LuchiKey client navigation", () => {
  it("opens the client home by default and maps the old account page to it", () => {
    expect(defaultView(true)).toBe("lkHome");
    expect(defaultView(false)).toBe("providers");
    expect(parseView("luchikeyAccount")).toBe("lkHome");
    for (const view of ["lkHome", "lkKeys", "lkWallet"]) {
      expect(parseView(view)).toBe(view);
      expect(isAppPage(view as View)).toBe(false);
    }
  });
});

describe("WalletPane navigation pills", () => {
  it("marks the current page and navigates to the client pages", async () => {
    const user = userEvent.setup();
    const { onSelectPage } = renderPane({ view: "lkHome" });
    const home = screen.getByRole("button", { name: "首页" });
    expect(home).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "API Key" })).not.toHaveAttribute(
      "aria-current",
    );

    await user.click(screen.getByRole("button", { name: "API Key" }));
    expect(onSelectPage).toHaveBeenLastCalledWith("lkKeys");
    await user.click(screen.getByRole("button", { name: "钱包" }));
    expect(onSelectPage).toHaveBeenLastCalledWith("lkWallet");
    await user.click(screen.getByRole("button", { name: "用量" }));
    expect(onSelectPage).toHaveBeenLastCalledWith("usage");
    await user.click(home);
    expect(onSelectPage).toHaveBeenLastCalledWith("lkHome");
  });

  it("treats the old account page as home", () => {
    renderPane({ view: "luchikeyAccount" });
    expect(screen.getByRole("button", { name: "首页" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("counts the keys on the API Key pill only when signed in", () => {
    signIn();
    renderPane({ view: "lkKeys" });
    const keys = screen.getByRole("button", { name: "API Key" });
    expect(keys).toHaveAttribute("aria-current", "page");
    expect(keys).toHaveTextContent("3");
    expect(keys).toHaveAccessibleDescription("共 3 张");
  });

  it("shows no key count when signed out", () => {
    renderPane();
    expect(screen.getByRole("button", { name: "API Key" })).not.toHaveAttribute(
      "aria-describedby",
    );
  });
});

describe("WalletPane member card", () => {
  it("shows the balance, the bonus and the masked account, and opens the wallet", async () => {
    const user = userEvent.setup();
    signIn();
    const { onSelectPage } = renderPane();
    const card = screen.getByRole("button", {
      name: "会员卡，可用余额 $128.50，打开钱包",
    });
    expect(card).toHaveTextContent("$128.50");
    expect(card).toHaveTextContent(/其中签到赠送 \$3\.50/);
    expect(card).toHaveTextContent("sm•••@example.com");
    // 后面露出前两把 Key 的卡边，后面的先画：Codex 在最下面，Claude 紧贴卡背
    const edges = [...document.querySelectorAll(".lk-peek")];
    expect(edges.map((edge) => edge.getAttribute("data-tone"))).toEqual([
      "codex",
      "claude",
    ]);

    await user.click(card);
    expect(onSelectPage).toHaveBeenLastCalledWith("lkWallet");
  });

  it("asks to sign in from the card and from the shortcuts when signed out", async () => {
    const user = userEvent.setup();
    const { onSelectPage } = renderPane();
    const card = screen.getByRole("group", { name: "会员卡" });
    expect(card).toHaveTextContent("登录后显示余额");
    await user.click(within(card).getByRole("button", { name: "登录" }));
    expect(account.openLogin).toHaveBeenCalledTimes(1);

    await user.click(within(shortcuts()).getByRole("button", { name: "充值" }));
    expect(account.openLogin).toHaveBeenCalledTimes(2);
    expect(account.watchRecharge).not.toHaveBeenCalled();
    expect(openConsole).not.toHaveBeenCalled();
    expect(onSelectPage).not.toHaveBeenCalled();
  });
});

describe("WalletPane shortcuts", () => {
  it("shows when today's check-in is done", () => {
    signIn();
    relay.checkin = {
      ...relay.checkin,
      data: {
        ...CHECKIN,
        today: {
          id: 9,
          signedDate: "2026-11-24",
          dailyReward: 1,
          milestoneDays: null,
          milestoneReward: null,
          totalReward: 1,
          expiresAt: "2026-11-30T16:00:00Z",
        },
      },
    };
    renderPane();
    expect(
      within(shortcuts()).getByRole("button", { name: "今日已签" }),
    ).toBeInTheDocument();
  });

  it("tops up, checks in, redeems and creates a key", async () => {
    const user = userEvent.setup();
    signIn();
    const { onSelectPage } = renderPane({ view: "lkKeys" });
    const shortcut = (name: string) =>
      within(shortcuts()).getByRole("button", { name });

    await user.click(shortcut("充值"));
    expect(account.watchRecharge).toHaveBeenCalledTimes(1);
    expect(openConsole).toHaveBeenLastCalledWith("purchase");

    // 签到在应用里转轮盘，不再打开网页控制台
    relay.checkin = { ...relay.checkin, data: CHECKIN };
    await user.click(shortcut("每日签到"));
    const checkin = await screen.findByRole("dialog", { name: "每日签到" });
    expect(
      within(checkin).getByRole("button", { name: "立即签到" }),
    ).toBeEnabled();
    expect(openConsole).not.toHaveBeenCalledWith("checkin");
    await user.keyboard("{Escape}");

    await user.click(shortcut("兑换码"));
    expect(onSelectPage).toHaveBeenLastCalledWith("lkWallet");

    // 已经在 Key 页上也要弹出新建对话框：请求记下来，再去 Key 页
    await user.click(shortcut("新建 Key"));
    expect(takeCreateKeyRequest()).toBe(true);
    expect(onSelectPage).toHaveBeenLastCalledWith("lkKeys");
    expect(account.openLogin).not.toHaveBeenCalled();
  });

  it("keeps 充值 when payment and balance top-ups are on", () => {
    signIn();
    publicSettings.data = {
      paymentEnabled: true,
      paymentBalanceDisabled: false,
    };
    renderPane();
    expect(
      within(shortcuts()).getByRole("button", { name: "充值" }),
    ).toBeInTheDocument();
  });

  it.each([
    ["online payment", { paymentEnabled: false }],
    ["balance top-ups", { paymentEnabled: true, paymentBalanceDisabled: true }],
  ])("leaves out 充值 when the gateway turned %s off", (_what, settings) => {
    signIn();
    publicSettings.data = settings;
    renderPane();
    expect(
      within(shortcuts()).queryByRole("button", { name: "充值" }),
    ).not.toBeInTheDocument();
    for (const name of ["兑换码", "每日签到", "新建 Key"]) {
      expect(
        within(shortcuts()).getByRole("button", { name }),
      ).toBeInTheDocument();
    }
  });

  it.each([
    ["wide pane", false],
    ["icon rail", true],
  ])(
    "lets 新建 Key fill the last row when 充值 is left out (%s)",
    (_mode, rail) => {
      signIn();
      publicSettings.data = { paymentEnabled: false };
      renderPane({ rail });
      const buttons = within(shortcuts()).getAllByRole("button");
      expect(buttons).toHaveLength(3);
      // 剩三个：最后一个占满第二行，不在右下角空出一格
      expect(buttons[2]).toHaveAccessibleName("新建 Key");
      expect(buttons[2]).toHaveClass("col-span-2");
      expect(buttons[0]).not.toHaveClass("col-span-2");
      expect(buttons[1]).not.toHaveClass("col-span-2");
    },
  );

  it.each([
    ["wide pane", false],
    ["icon rail", true],
  ])(
    "keeps the four shortcuts two by two while top-ups are on (%s)",
    (_mode, rail) => {
      signIn();
      publicSettings.data = {
        paymentEnabled: true,
        paymentBalanceDisabled: false,
      };
      renderPane({ rail });
      const buttons = within(shortcuts()).getAllByRole("button");
      expect(buttons).toHaveLength(4);
      for (const button of buttons) {
        expect(button).not.toHaveClass("col-span-2");
      }
    },
  );
});

describe("WalletPane tool dock", () => {
  it("lists the shown tools relay-first in the user's order, then official accounts and more tools", async () => {
    const user = userEvent.setup();
    const { onSelectApp, onSelectPage } = renderPane({
      visibleApps: {
        opencode: true,
        claude: true,
        codex: true,
        gemini: false,
      } as VisibleApps,
      appOrder: ["opencode", "codex", "claude", "gemini"],
    });
    const names = within(dock())
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    expect(names).toEqual([
      "Codex",
      "Claude Code",
      "OpenCode",
      "官方账号",
      "更多工具",
    ]);
    // 圆钮下面写短名，读屏读全名
    expect(
      within(dock()).getByRole("button", { name: "Claude Code" }),
    ).toHaveTextContent("Claude");

    await user.click(within(dock()).getByRole("button", { name: "Codex" }));
    expect(onSelectApp).toHaveBeenLastCalledWith("codex");
    await user.click(within(dock()).getByRole("button", { name: "官方账号" }));
    expect(onSelectPage).toHaveBeenLastCalledWith("auth");
    await user.click(within(dock()).getByRole("button", { name: "更多工具" }));
    expect(onSelectPage).toHaveBeenLastCalledWith("apps");
  });

  it("rings the tool whose page is open", () => {
    renderPane({ view: "providers", activeApp: "codex" });
    expect(
      within(dock()).getByRole("button", { name: "Codex" }),
    ).toHaveAttribute("aria-current", "page");
    expect(
      within(dock()).getByRole("button", { name: "Claude Code" }),
    ).not.toHaveAttribute("aria-current");
  });

  it("rings no tool on a client page", () => {
    renderPane({ view: "lkHome", activeApp: "codex" });
    for (const button of within(dock()).getAllByRole("button")) {
      expect(button).not.toHaveAttribute("aria-current");
    }
  });

  it("tells screen readers about routing, problems and updates", () => {
    sidebar.modes = { codex: "route" };
    sidebar.alerts = ["gemini"];
    sidebar.authNeedsAttention = true;
    renderPane({ appsUpdateAvailable: true });
    const tool = (name: string) => within(dock()).getByRole("button", { name });
    expect(tool("Codex")).toHaveAccessibleDescription("nav.mode.route");
    expect(tool("Gemini CLI")).toHaveAccessibleDescription(
      "nav.needsAttention",
    );
    expect(tool("官方账号")).toHaveAccessibleDescription("nav.authNeedsReauth");
    expect(tool("更多工具")).toHaveAccessibleDescription("nav.appsHasUpdate");
    expect(tool("Claude Code")).not.toHaveAttribute("aria-describedby");
  });

  it("lists only the relay tools until the settings are read", () => {
    expect(dockApps(undefined, DEFAULT_VISIBLE_APPS, false)).toEqual([
      "claude",
      "claude-desktop",
      "codex",
      "gemini",
    ]);
    const all = dockApps(undefined, DEFAULT_VISIBLE_APPS, true);
    expect(all.slice(0, 4)).toEqual([
      "claude",
      "claude-desktop",
      "codex",
      "gemini",
    ]);
    expect(all).toContain("opencode");
  });
});

describe("WalletPane extensions", () => {
  it("opens the upstream extension pages from the 扩展 pill", async () => {
    const user = userEvent.setup();
    const { onSelectPage } = renderPane();
    const extensions = screen.getByRole("button", { name: "扩展" });
    expect(extensions).toHaveAccessibleDescription(
      "nav.skills · MCP 服务器 · nav.prompts · nav.sessions · nav.plugins",
    );

    await user.click(extensions);
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "nav.skills",
      "MCP 服务器",
      "nav.prompts",
      "nav.sessions",
      "nav.plugins",
    ]);
    await user.click(screen.getByRole("menuitem", { name: "MCP 服务器" }));
    expect(onSelectPage).toHaveBeenLastCalledWith("mcp");
  });

  it("marks the pill and the item while an extension page is open", async () => {
    const user = userEvent.setup();
    renderPane({ view: "skillsDiscovery" });
    const extensions = screen.getByRole("button", { name: "扩展" });
    expect(extensions).toHaveAttribute("aria-current", "page");

    await user.click(extensions);
    expect(
      await screen.findByRole("menuitem", { name: "nav.skills" }),
    ).toHaveAttribute("aria-current", "page");
    expect(
      screen.getByRole("menuitem", { name: "MCP 服务器" }),
    ).not.toHaveAttribute("aria-current");
  });
});

describe("WalletPane as an icon rail (narrow window)", () => {
  it("keeps every entry reachable by name, with icons only", async () => {
    const user = userEvent.setup();
    signIn();
    const { onSelectPage, onSelectApp } = renderPane({
      rail: true,
      view: "lkKeys",
    });

    // 小卡：读屏读完整的一句，卡下面只写余额
    const card = screen.getByRole("button", {
      name: "会员卡，可用余额 $128.50，打开钱包",
    });
    expect(card).toHaveTextContent("$128.50");
    expect(card).not.toHaveTextContent("sm•••@example.com");

    // 导航只剩图标：名字和计数在 aria-label / 描述里，不写在按钮上
    const keys = screen.getByRole("button", { name: "API Key" });
    expect(keys).toHaveAttribute("aria-current", "page");
    expect(keys).toHaveAccessibleDescription("共 3 张");
    expect(keys).not.toHaveTextContent("API Key");

    expect(
      within(shortcuts())
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["充值", "兑换码", "每日签到", "新建 Key"]);
    await user.click(
      within(shortcuts()).getByRole("button", { name: "兑换码" }),
    );
    expect(onSelectPage).toHaveBeenLastCalledWith("lkWallet");

    const codex = within(dock()).getByRole("button", { name: "Codex" });
    expect(codex).not.toHaveTextContent("Codex");
    await user.click(codex);
    expect(onSelectApp).toHaveBeenLastCalledWith("codex");

    await user.click(screen.getByRole("button", { name: "扩展" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "MCP 服务器" }),
    );
    expect(onSelectPage).toHaveBeenLastCalledWith("mcp");
  });

  it("asks to sign in from the small card when signed out", async () => {
    const user = userEvent.setup();
    renderPane({ rail: true });
    await user.click(screen.getByRole("button", { name: "登录后显示余额" }));
    expect(account.openLogin).toHaveBeenCalledTimes(1);
  });
});

describe("WalletPane member card with old data", () => {
  it("says the balance is old instead of fading the card", () => {
    signIn();
    relay.dashboard = {
      data: STATS,
      isError: true,
      dataUpdatedAt: new Date(2026, 10, 24, 14, 30).getTime(),
    };
    renderPane();
    const card = screen.getByRole("button", {
      name: /^会员卡，可用余额 \$128\.50，打开钱包 暂时连不上 LuchiKey，显示的是 .+ 的数据$/,
    });
    expect(card).not.toHaveClass("opacity-70");
    expect(card).toHaveTextContent("$128.50");
  });
});
