import { QueryClientProvider } from "@tanstack/react-query";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { http, HttpResponse } from "msw";
import { ThemeProvider } from "@/components/theme-provider";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import type { AppId } from "@/lib/api";
import type { GatewaySettings } from "@/lib/api/relayUsage";
import type { SettingsSection } from "@/lib/navigation";
import type { VisibleApps } from "@/types";
import { server } from "../../../msw/server";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const account = vi.hoisted(() => ({
  signedIn: true,
  status: { user: { id: 42, email: "user@example.com" } } as
    | { user: { id: number; email: string } | null }
    | undefined,
  openLogin: vi.fn(),
  signOut: vi.fn(),
}));
const gateway = vi.hoisted(() => ({
  settings: undefined as Partial<GatewaySettings> | undefined,
}));
const badges = vi.hoisted(() => ({ draws: 0, ticketUnread: 0 }));
const openers = vi.hoisted(() => ({
  openConsole: vi.fn(async () => undefined),
  openTopUp: vi.fn(),
  openOrders: vi.fn(),
  openTickets: vi.fn(),
  openContact: vi.fn(),
  openStudio: vi.fn(async () => undefined),
  openStudioPlain: vi.fn(async () => undefined),
  openDesktopGuide: vi.fn(),
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useOptionalRelayAccount: () => account,
}));
vi.mock("@/components/luchikey/account/queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/luchikey/account/queries")
  >()),
  useGatewaySettings: () => ({ data: gateway.settings }),
}));
vi.mock("@/components/luchikey/account/supportQueries", () => ({
  useTicketSummary: () => ({ data: { unreadCount: badges.ticketUnread } }),
}));
vi.mock("@/components/luchikey/lottery/lotteryBadge", () => ({
  useLotteryDrawsAvailable: () => badges.draws,
}));
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => openers.openConsole,
}));
vi.mock("@/components/luchikey/studio/useOpenStudio", () => ({
  useOpenStudio: () => ({
    open: openers.openStudio,
    openPlain: openers.openStudioPlain,
  }),
}));
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => ({ openTickets: openers.openTickets, enabled: true }),
}));
vi.mock("@/components/luchikey/support/contact/ContactCenter", () => ({
  useContactSupport: () => ({ open: openers.openContact, hasChannels: true }),
}));
vi.mock("@/components/luchikey/wallet/payment/PaymentCenter", () => ({
  usePaymentCenter: () => ({
    openTopUp: openers.openTopUp,
    openOrders: openers.openOrders,
  }),
}));
// 签到、邀请返利、公告对话框各有自己的测试：这里只看打没打开
vi.mock("@/components/luchikey/checkin/CheckinDialog", () => ({
  CheckinDialog: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="checkin-dialog" /> : null,
}));
vi.mock("@/components/luchikey/wallet/AffiliateDialog", () => ({
  AffiliateDialog: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="affiliate-dialog" /> : null,
}));
vi.mock("@/components/luchikey/notices/NoticeCenterDialog", () => ({
  NoticeCenterDialog: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="notices-dialog" /> : null,
}));
vi.mock("@/components/luchikey/guide", () => ({
  openDesktopGuide: openers.openDesktopGuide,
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { AllFeaturesPage } from "@/components/luchikey/hub/AllFeaturesPage";
import { CommandPalette } from "@/components/luchikey/hub/CommandPalette";
import { HUB_FEATURES } from "@/components/luchikey/hub/hubFeatures";
import { useCommandPalette } from "@/components/luchikey/hub/useCommandPalette";
import { readRecentFeatures } from "@/components/luchikey/hub/hubSearch";
import {
  clearPriceViewIntent,
  takePriceViewPayload,
} from "@/components/luchikey/prices/priceIntent";
import type { GlobalPage } from "@/lib/navigation";

const ALL_ON: Partial<GatewaySettings> = {
  lotteryEnabled: true,
  affiliateEnabled: true,
  supportTicketsEnabled: true,
  subscriptionEnabled: true,
  paymentEnabled: true,
  paymentBalanceDisabled: false,
  mcpEnabled: true,
  modelPlazaEnabled: true,
  channelMonitorEnabled: true,
  pelicanShowcaseEnabled: true,
};

function tile(name: string) {
  return screen.getByRole("button", { name: new RegExp(`^${name}`) });
}

function renderPage() {
  const onNavigate = vi.fn<(page: GlobalPage | "settings") => void>();
  render(<AllFeaturesPage onNavigate={onNavigate} />);
  return { onNavigate };
}

function PaletteHarness({
  onNavigate,
}: {
  onNavigate: (page: GlobalPage | "settings") => void;
}) {
  const palette = useCommandPalette();
  return (
    <>
      <button type="button" onClick={palette.show}>
        open-search
      </button>
      <CommandPalette
        open={palette.open}
        onOpenChange={palette.setOpen}
        onNavigate={onNavigate}
      />
    </>
  );
}

function renderPalette() {
  const onNavigate = vi.fn<(page: GlobalPage | "settings") => void>();
  render(<PaletteHarness onNavigate={onNavigate} />);
  return { onNavigate };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  // cmdk 会把选中的一项滚进视野：jsdom 没有 scrollIntoView
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => undefined;
  }
});

beforeEach(() => {
  localStorage.clear();
  clearPriceViewIntent();
  account.signedIn = true;
  account.status = { user: { id: 42, email: "user@example.com" } };
  account.openLogin.mockReset();
  account.signOut.mockReset().mockResolvedValue(undefined);
  gateway.settings = ALL_ON;
  badges.draws = 0;
  badges.ticketUnread = 0;
  Object.values(openers).forEach((fn) => fn.mockClear());
});

describe("AllFeaturesPage", () => {
  it("lists the groups and opens native, dialog and console entries", async () => {
    const user = userEvent.setup();
    const { onNavigate } = renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "全部功能" }),
    ).toBeInTheDocument();
    for (const heading of ["账户与安全", "钱包与订单", "工具与扩展"]) {
      expect(
        screen.getByRole("heading", { level: 2, name: heading }),
      ).toBeInTheDocument();
    }

    await user.click(tile("模型价格"));
    expect(onNavigate).toHaveBeenLastCalledWith("lkPrices");
    await user.click(tile("我的订单"));
    expect(openers.openOrders).toHaveBeenCalledTimes(1);
    await user.click(tile("鹈鹕测智"));
    expect(onNavigate).toHaveBeenLastCalledWith("lkPelican");
    await user.click(tile("批量生图"));
    expect(openers.openConsole).toHaveBeenCalledWith("batchImage");
    await user.click(tile("每日签到"));
    expect(
      screen.getByRole("dialog", { name: "checkin-dialog" }),
    ).toBeInTheDocument();
    await user.click(tile("桌面端使用教程"));
    expect(openers.openDesktopGuide).toHaveBeenCalledTimes(1);
  });

  it("filters tiles while typing and says when nothing matches", async () => {
    const user = userEvent.setup();
    renderPage();
    const search = screen.getByRole("searchbox", { name: "搜索功能" });

    await user.type(search, "cz");
    expect(tile("充值")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^钱包/ })).toBeNull();

    await user.clear(search);
    await user.type(search, "怎么用");
    expect(tile("桌面端使用教程")).toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "不存在的功能");
    expect(screen.getByRole("status")).toHaveTextContent("没有找到");

    await user.keyboard("{Escape}");
    expect(search).toHaveValue("");
    expect(tile("钱包")).toBeInTheDocument();
  });

  it("hides switched-off features and shows badges", () => {
    gateway.settings = { ...ALL_ON, affiliateEnabled: false };
    badges.draws = 3;
    badges.ticketUnread = 2;
    renderPage();
    expect(screen.queryByRole("button", { name: /^邀请返利/ })).toBeNull();
    expect(tile("幸运抽奖")).toHaveAccessibleName(/还能抽 3 次/);
    expect(tile("我的工单")).toHaveTextContent("2");
  });

  it.each([
    ["online payment", { paymentEnabled: false }],
    ["balance top-ups", { paymentBalanceDisabled: true }],
  ] as Array<[string, Partial<GatewaySettings>]>)(
    "keeps 我的订单 but leaves out 充值 and 优惠券 when the gateway turned %s off",
    async (_what, flags) => {
      const user = userEvent.setup();
      gateway.settings = { ...ALL_ON, ...flags };
      renderPage();

      expect(screen.queryByRole("button", { name: /^充值/ })).toBeNull();
      expect(screen.queryByRole("button", { name: /^优惠券/ })).toBeNull();
      // 订阅单要在这里继续付，已付的单要能看、能申请退款
      const orders = tile("我的订单");
      expect(orders).toHaveTextContent("充值和订阅订单、继续支付");
      await user.click(orders);
      expect(openers.openOrders).toHaveBeenCalledTimes(1);
    },
  );

  it("puts sign-in first and hides account features when signed out", async () => {
    const user = userEvent.setup();
    account.signedIn = false;
    account.status = undefined;
    renderPage();
    const firstTile = document.querySelector("[data-hub-feature]");
    expect(firstTile).toHaveAttribute("data-hub-feature", "signIn");
    expect(screen.queryByRole("button", { name: /^新建 Key/ })).toBeNull();
    expect(tile("模型价格")).toBeInTheDocument();

    await user.click(firstTile as HTMLElement);
    expect(account.openLogin).toHaveBeenCalledTimes(1);
  });
});

describe("CommandPalette", () => {
  it("opens with Ctrl+K, runs the chosen action and closes", async () => {
    const user = userEvent.setup();
    renderPalette();
    expect(screen.queryByTestId("lk-command-palette")).toBeNull();

    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByTestId("lk-command-palette");
    const input = within(palette).getByRole("combobox");
    expect(input).toHaveFocus();

    await user.type(input, "签到");
    expect(
      within(palette).getByRole("option", { name: /每日签到/ }),
    ).toBeInTheDocument();
    expect(within(palette).queryByRole("option", { name: /^充值/ })).toBeNull();
    await user.keyboard("{Enter}");

    expect(
      await screen.findByRole("dialog", { name: "checkin-dialog" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("lk-command-palette")).toBeNull();
    expect(readRecentFeatures()[0]).toBe("checkin");
  });

  it("opens from the button, navigates to a page and toggles with Ctrl+K", async () => {
    const user = userEvent.setup();
    const { onNavigate } = renderPalette();

    await user.click(screen.getByRole("button", { name: "open-search" }));
    const palette = await screen.findByTestId("lk-command-palette");
    await user.click(within(palette).getByRole("option", { name: /^首页/ }));
    await vi.waitFor(() => expect(onNavigate).toHaveBeenCalledWith("lkHome"));

    await user.keyboard("{Control>}k{/Control}");
    expect(await screen.findByTestId("lk-command-palette")).toBeVisible();
    // 「最近使用」排在最前
    expect(screen.getByRole("group", { name: "最近使用" })).toBeInTheDocument();
    await user.keyboard("{Control>}k{/Control}");
    await vi.waitFor(() =>
      expect(screen.queryByTestId("lk-command-palette")).toBeNull(),
    );
  });

  it("does not open over another dialog", async () => {
    const user = userEvent.setup();
    renderPalette();
    const other = document.createElement("div");
    other.setAttribute("role", "dialog");
    document.body.appendChild(other);
    try {
      await user.keyboard("{Control>}k{/Control}");
      expect(screen.queryByTestId("lk-command-palette")).toBeNull();
    } finally {
      other.remove();
    }
  });

  it("opens availableChannels with channels priceIntent, uses openPlain for signed-out studio, and has unique shortcuts", async () => {
    const user = userEvent.setup();
    gateway.settings = { ...ALL_ON, availableChannelsEnabled: true };
    const { onNavigate } = renderPage();
    await user.click(tile("可用渠道"));
    expect(onNavigate).toHaveBeenCalledWith("lkPrices");
    expect(takePriceViewPayload()).toEqual({ section: "channels" });

    // 快捷键无重复冲突且包含全部功能入口
    const shortcuts = HUB_FEATURES.map((f) => f.shortcut).filter(
      (s): s is string => Boolean(s),
    );
    expect(new Set(shortcuts).size).toBe(shortcuts.length);
    const ids = new Set(HUB_FEATURES.map((f) => f.id));
    expect(ids.has("allFeatures")).toBe(true);
    expect(ids.has("switchMirror")).toBe(true);
    expect(ids.has("networkSelfCheck")).toBe(true);
    expect(ids.has("signOut")).toBe(true);
    expect(ids.has("auth")).toBe(true);

    // 未登录点生图工作台走 openPlain
    account.signedIn = false;
    account.status = undefined;
    const signedOutRender = render(<AllFeaturesPage onNavigate={vi.fn()} />);
    const studioBtns = signedOutRender.getAllByRole("button", {
      name: /^生图工作台/,
    });
    await user.click(studioBtns[studioBtns.length - 1]);
    expect(openers.openStudioPlain).toHaveBeenCalledWith("image");
    expect(openers.openStudio).not.toHaveBeenCalled();
  });

  it("switches theme in-place from CommandPalette without navigating to settings (UX-06)", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("http://tauri.local/set_window_theme", () =>
        HttpResponse.json(null),
      ),
    );
    const onNavigate = vi.fn<(page: GlobalPage | "settings") => void>();
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    try {
      document.documentElement.classList.remove("dark");
      render(
        <ThemeProvider defaultTheme="light" storageKey="test-palette-theme">
          <PaletteHarness onNavigate={onNavigate} />
        </ThemeProvider>,
      );

      await user.click(screen.getByRole("button", { name: "open-search" }));
      const palette = await screen.findByTestId("lk-command-palette");
      const input = within(palette).getByRole("combobox");
      await user.type(input, "深色");
      await user.click(
        within(palette).getByRole("option", { name: /切换外观主题/ }),
      );

      // Enters inline theme picker without closing or navigating to settings
      expect(onNavigate).not.toHaveBeenCalled();
      const darkOption = await within(palette).findByRole("option", {
        name: /深色/,
      });
      await user.click(darkOption);

      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(onNavigate).not.toHaveBeenCalled();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("supports dynamic enabled tools, cached API key entity search, and settings sub-sections in CommandPalette (UX-12)", async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn<(page: GlobalPage | "settings") => void>();
    const onSelectApp = vi.fn<(app: AppId) => void>();
    const onSelectSettingsSection = vi.fn<(section: SettingsSection) => void>();
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.keys, [
      {
        id: 901,
        name: "Production Deploy Key",
        key: "sk-prod-1234567890abcd",
        status: "active",
        group: { id: 1, name: "Claude Pro", platform: "anthropic" },
      },
    ]);

    render(
      <QueryClientProvider client={client}>
        <CommandPalette
          open
          onOpenChange={vi.fn()}
          onNavigate={onNavigate}
          onSelectApp={onSelectApp}
          onSelectSettingsSection={onSelectSettingsSection}
          visibleApps={{ claude: true, opencode: true } as VisibleApps}
        />
      </QueryClientProvider>,
    );

    const palette = await screen.findByTestId("lk-command-palette");
    const input = within(palette).getByRole("combobox");

    // 1. Dynamic enabled tool search (OpenCode)
    await user.type(input, "OpenCode");
    const opencodeOpt = await within(palette).findByRole("option", {
      name: /OpenCode/,
    });
    await user.click(opencodeOpt);
    await vi.waitFor(() =>
      expect(onSelectApp).toHaveBeenCalledWith("opencode"),
    );

    // 2. Dynamic cached API key entity search
    await user.clear(input);
    await user.type(input, "Production Deploy");
    const keyOpt = await within(palette).findByRole("option", {
      name: /Production Deploy Key/,
    });
    await user.click(keyOpt);
    await vi.waitFor(() => expect(onNavigate).toHaveBeenCalledWith("lkKeys"));

    // 3. Settings sub-section shortcut
    await user.clear(input);
    await user.type(input, "WebDAV");
    const dataOpt = await within(palette).findByRole("option", {
      name: /设置：数据与同步/,
    });
    await user.click(dataOpt);
    await vi.waitFor(() => {
      expect(onSelectSettingsSection).toHaveBeenCalledWith("data");
      expect(onNavigate).toHaveBeenCalledWith("settings");
    });
  });

  it("uses atomic onOpenSettingsSection, hides invisible relay apps, and shows key status badges", async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn<(page: GlobalPage | "settings") => void>();
    const onSelectSettingsSection = vi.fn<(section: SettingsSection) => void>();
    const onOpenSettingsSection = vi.fn<(section: SettingsSection) => void>();
    const client = createTestQueryClient();
    client.setQueryData(relayQueryKeys.keys, [
      {
        id: 1,
        name: "Inactive Key Alpha",
        key: "sk-inact-1234567890",
        status: "inactive",
        group: { id: 1, name: "Default", platform: "anthropic" },
      },
      {
        id: 2,
        name: "Quota Exhausted Beta",
        key: "sk-quota-1234567890",
        status: "quota_exhausted",
        group: { id: 1, name: "Default", platform: "anthropic" },
      },
      {
        id: 3,
        name: "Time Expired Gamma",
        key: "sk-expire-1234567890",
        status: "active",
        expiresAt: "2020-01-01T00:00:00Z",
        group: { id: 1, name: "Default", platform: "anthropic" },
      },
      {
        id: 4,
        name: "Disabled Legacy Delta",
        key: "sk-disab-1234567890",
        status: "disabled",
        group: { id: 1, name: "Default", platform: "anthropic" },
      },
    ]);

    render(
      <QueryClientProvider client={client}>
        <CommandPalette
          open
          onOpenChange={vi.fn()}
          onNavigate={onNavigate}
          onSelectSettingsSection={onSelectSettingsSection}
          onOpenSettingsSection={onOpenSettingsSection}
          visibleApps={{ claude: true, codex: false } as VisibleApps}
        />
      </QueryClientProvider>,
    );

    const palette = await screen.findByTestId("lk-command-palette");
    const input = within(palette).getByRole("combobox");

    // Hidden relay app (codex) must not appear
    expect(
      within(palette).queryByRole("option", { name: /^Codex 配置/ }),
    ).toBeNull();
    expect(
      within(palette).getByRole("option", { name: /^Claude Code 配置/ }),
    ).toBeInTheDocument();

    // Key status badges cover inactive, disabled, quota_exhausted, and time-expired keys
    await user.type(input, "sk-");
    expect(
      within(palette).getByRole("option", { name: /Inactive Key Alpha/ }),
    ).toHaveTextContent("已停用");
    expect(
      within(palette).getByRole("option", { name: /Disabled Legacy Delta/ }),
    ).toHaveTextContent("已停用");
    expect(
      within(palette).getByRole("option", { name: /Quota Exhausted Beta/ }),
    ).toHaveTextContent("额度已用完");
    expect(
      within(palette).getByRole("option", { name: /Time Expired Gamma/ }),
    ).toHaveTextContent("已过期");

    // Atomic onOpenSettingsSection skips separate onNavigate("settings")
    await user.clear(input);
    await user.type(input, "WebDAV");
    await user.click(
      await within(palette).findByRole("option", { name: /设置：数据与同步/ }),
    );
    await vi.waitFor(() => {
      expect(onOpenSettingsSection).toHaveBeenCalledWith("data");
    });
    expect(onSelectSettingsSection).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalledWith("settings");
  });

  it("clears sub-picker search on Escape before exiting and ignores IME Escape", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    server.use(
      http.post("http://tauri.local/set_window_theme", () =>
        HttpResponse.json(null),
      ),
    );
    try {
      render(
        <ThemeProvider defaultTheme="light" storageKey="test-palette-esc">
          <CommandPalette
            open
            onOpenChange={onOpenChange}
            onNavigate={vi.fn()}
          />
        </ThemeProvider>,
      );

      const palette = await screen.findByTestId("lk-command-palette");
      await user.type(within(palette).getByRole("combobox"), "切换外观主题");
      await user.click(
        within(palette).getByRole("option", { name: /切换外观主题/ }),
      );

      const subInput = await within(palette).findByRole("combobox", {
        name: /选择外观主题/,
      });
      await user.type(subInput, "深");
      expect(subInput).toHaveValue("深");

      // IME composition Escape (keyCode 229) must not clear search or exit sub-picker
      subInput.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          keyCode: 229,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(subInput).toHaveValue("深");
      expect(onOpenChange).not.toHaveBeenCalled();

      // First real Escape clears search while staying in sub-picker
      await user.keyboard("{Escape}");
      expect(subInput).toHaveValue("");
      expect(onOpenChange).not.toHaveBeenCalled();

      // Second Escape exits sub-picker back to main palette
      await user.keyboard("{Escape}");
      expect(
        await within(palette).findByRole("combobox", {
          name: /快捷搜索/,
        }),
      ).toBeInTheDocument();
      expect(onOpenChange).not.toHaveBeenCalled();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});
