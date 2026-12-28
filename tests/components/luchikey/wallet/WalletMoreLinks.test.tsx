import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import type { AffiliateDetail } from "@/lib/api/relayAffiliate";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const openShopSso = vi.hoisted(() => vi.fn());
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const ticketsApi = vi.hoisted(() => ({ summary: vi.fn() }));
const affiliateApi = vi.hoisted(() => ({ detail: vi.fn(), transfer: vi.fn() }));
const profileApi = vi.hoisted(() => ({ get: vi.fn() }));
const qrApi = vi.hoisted(() => ({ matrix: vi.fn() }));
/** 「优惠券」那一格写几张可用（和「我的优惠券」同一个查询） */
const couponsApi = vi.hoisted(() => ({ mine: vi.fn(), quote: vi.fn() }));
const openExternal = vi.hoisted(() => vi.fn());
const openConsole = vi.hoisted(() => vi.fn());
const support = vi.hoisted(() => ({ openTickets: vi.fn(), enabled: true }));
const account = vi.hoisted(() => ({
  reportError: vi.fn(),
  watchRecharge: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
  openShopSso,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api/relayTickets", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayTickets")>()),
  ticketsApi,
}));
vi.mock("@/lib/api/relayAffiliate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAffiliate")>()),
  affiliateApi,
}));
vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi,
}));
vi.mock("@/lib/api/relayQr", () => ({ qrApi }));
vi.mock("@/lib/api/relayCoupons", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayCoupons")>()),
  couponsApi,
}));
vi.mock("@/lib/api/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/settings")>();
  return { ...actual, settingsApi: { ...actual.settingsApi, openExternal } };
});
// 工单对话框由 SupportCenterProvider 统一管；这里只看入口有没有、点了开没开
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => support,
}));
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => openConsole,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { WalletMoreLinks } from "@/components/luchikey/wallet/WalletMoreLinks";
import { takeCouponsViewRequest } from "@/components/luchikey/wallet/coupons/couponsIntent";

const SHOP_URL = "https://home.luchikey.org/?src=ai&theme=light&lang=zh-CN";

const DETAIL: AffiliateDetail = {
  code: "ABCDEFGHJKLM",
  invitedCount: 0,
  available: 0,
  frozen: 0,
  lifetime: 0,
  ratePercent: 20,
  invitees: [],
};

function settings(on: boolean) {
  return {
    errorRequestsVisible: false,
    supportTicketsEnabled: on,
    affiliateEnabled: on,
  };
}

function renderLinks(onOpenUsage?: () => void) {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <WalletMoreLinks onOpenUsage={onOpenUsage} />
    </QueryClientProvider>,
  );
}

/** 行尾的图标：› 在应用里打开，↗ 开到别的窗口 */
function trailing(button: HTMLElement): "native" | "external" | null {
  if (button.querySelector(".lucide-chevron-right")) return "native";
  if (button.querySelector(".lucide-arrow-up-right")) return "external";
  return null;
}

/** 「优惠券」那一格的名字（后面跟着一行「充值时抵扣」） */
const COUPONS_TILE = { name: /^优惠券/ };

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
  usageApi.publicSettings.mockReset().mockResolvedValue(settings(true));
  ticketsApi.summary.mockReset().mockResolvedValue({
    unreadCount: 2,
    openCount: 1,
    maxOpen: 5,
    categories: [],
    notice: "",
  });
  affiliateApi.detail.mockReset().mockResolvedValue(DETAIL);
  affiliateApi.transfer.mockReset();
  profileApi.get.mockReset().mockResolvedValue({
    id: 1,
    email: "user@example.com",
    username: "",
    role: "user",
    status: "active",
    balance: 10,
    frozenBalance: 0,
    concurrency: 5,
    createdAt: null,
    avatarUrl: null,
    balanceNotify: {
      enabled: true,
      thresholdType: "fixed",
      threshold: null,
      extraEmails: [],
    },
    totalRecharged: 50,
    emailBound: true,
    thirdParty: {
      linuxdo: false,
      oidc: false,
      wechat: false,
      dingtalk: false,
    },
  });
  couponsApi.mine.mockReset().mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    pages: 0,
  });
  qrApi.matrix
    .mockReset()
    .mockResolvedValue({ size: 21, path: "M0 0h7v1h-7z" });
  openExternal.mockReset().mockResolvedValue(undefined);
  openShopSso.mockReset().mockRejectedValue(new Error("sso unavailable"));
  openConsole.mockReset().mockResolvedValue(undefined);
  support.openTickets.mockReset();
  support.enabled = true;
  account.reportError.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("WalletMoreLinks", () => {
  it("opens tickets in the app and shows how many have new replies", async () => {
    const user = userEvent.setup();
    renderLinks(vi.fn());

    const tickets = await screen.findByRole("button", { name: /我的工单/ });
    await waitFor(() => expect(tickets).toHaveTextContent("2 张工单有新回复"));
    expect(trailing(tickets)).toBe("native");

    await user.click(tickets);
    expect(support.openTickets).toHaveBeenCalledTimes(1);
    expect(support.openTickets).toHaveBeenCalledWith();
    expect(openConsole).not.toHaveBeenCalled();
  });

  it("opens referrals in the app", async () => {
    const user = userEvent.setup();
    renderLinks(vi.fn());

    const referrals = await screen.findByRole("button", { name: "邀请返利" });
    expect(trailing(referrals)).toBe("native");
    await user.click(referrals);

    expect(
      await screen.findByRole("dialog", { name: "邀请返利" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(affiliateApi.detail).toHaveBeenCalled());
    expect(openConsole).not.toHaveBeenCalled();
  });

  it("gives focus back to the referrals tile when the dialog closes", async () => {
    const user = userEvent.setup();
    renderLinks(vi.fn());

    const referrals = await screen.findByRole("button", { name: "邀请返利" });
    await user.click(referrals);
    await screen.findByRole("dialog", { name: "邀请返利" });
    // 打开后焦点在对话框里
    await waitFor(() => expect(referrals).not.toHaveFocus());

    // 不是用 DialogTrigger 打开的，Radix 不知道还给谁：关掉后要回到这一格，不能落到 <body>
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "邀请返利" }),
      ).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(referrals).toHaveFocus());
  });

  it("hides referrals and tickets when the gateway has them switched off", async () => {
    usageApi.publicSettings.mockResolvedValue(settings(false));
    support.enabled = false;
    renderLinks(vi.fn());

    expect(
      await screen.findByRole("button", { name: /会员代充/ }),
    ).toBeInTheDocument();
    await waitFor(() => expect(usageApi.publicSettings).toHaveBeenCalled());
    expect(
      screen.getByRole("button", { name: "我的订单" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "使用记录" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "邀请返利" })).toBeNull();
    expect(screen.queryByRole("button", { name: /我的工单/ })).toBeNull();
    expect(ticketsApi.summary).not.toHaveBeenCalled();
    // 开关关闭时会后台查一次剩余可转返利；available 为 0 时依然隐藏入口
    await waitFor(() => expect(affiliateApi.detail).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: "邀请返利" })).toBeNull();
  });

  it("fetches residual affiliate quota on cold cache when disabled and shows tile when available > 0 (W-P1-1)", async () => {
    usageApi.publicSettings.mockResolvedValue(settings(false));
    support.enabled = false;
    affiliateApi.detail.mockResolvedValue({ ...DETAIL, available: 8.5 });
    renderLinks(vi.fn());

    const referrals = await screen.findByRole("button", { name: /邀请返利/ });
    expect(referrals).toHaveTextContent("可转入 $8.50");
    expect(affiliateApi.detail).toHaveBeenCalledTimes(1);
  });

  it("offers coupons in the app while balance top-ups are available", async () => {
    const user = userEvent.setup();
    usageApi.publicSettings.mockResolvedValue({
      ...settings(true),
      paymentEnabled: true,
      paymentBalanceDisabled: false,
    });
    renderLinks(vi.fn());

    // 邀请返利出来了：设置已经读到
    await screen.findByRole("button", { name: "邀请返利" });
    const coupons = screen.getByRole("button", COUPONS_TILE);
    expect(coupons).toHaveTextContent("充值时抵扣");
    expect(trailing(coupons)).toBe("native");

    // 点了让钱包页滚到「我的优惠券」
    await user.click(coupons);
    expect(takeCouponsViewRequest()).toBe(true);
    expect(openConsole).not.toHaveBeenCalled();
  });

  it.each([
    ["online payment", { paymentEnabled: false }],
    ["balance top-ups", { paymentEnabled: true, paymentBalanceDisabled: true }],
  ])(
    "leaves out coupons when the gateway turned %s off",
    async (_what, flags) => {
      usageApi.publicSettings.mockResolvedValue({
        ...settings(true),
        ...flags,
      });
      renderLinks(vi.fn());

      await screen.findByRole("button", { name: "邀请返利" });
      // 券只能在余额充值时用
      expect(
        screen.queryByRole("button", COUPONS_TILE),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "我的订单" }),
      ).toBeInTheDocument();
    },
  );

  it("says how many coupons are available on the coupons tile", async () => {
    usageApi.publicSettings.mockResolvedValue({
      ...settings(true),
      paymentEnabled: true,
      paymentBalanceDisabled: false,
    });
    couponsApi.mine.mockResolvedValue({
      items: [],
      total: 3,
      page: 1,
      pageSize: 20,
      pages: 1,
    });
    renderLinks(vi.fn());
    await waitFor(() =>
      expect(screen.getByRole("button", COUPONS_TILE)).toHaveTextContent(
        "3 张可用",
      ),
    );
    expect(couponsApi.mine).toHaveBeenCalledWith({
      page: 1,
      pageSize: 20,
      status: "available",
    });
  });

  it("keeps the plain coupons hint when none are available or they did not load", async () => {
    usageApi.publicSettings.mockResolvedValue({
      ...settings(true),
      paymentEnabled: true,
      paymentBalanceDisabled: false,
    });
    couponsApi.mine.mockRejectedValue({
      kind: "unexpectedResponse",
      message: "bad",
    });
    renderLinks(vi.fn());
    await waitFor(() => expect(couponsApi.mine).toHaveBeenCalled());
    await screen.findByRole("button", { name: "邀请返利" });
    expect(screen.getByRole("button", COUPONS_TILE)).toHaveTextContent(
      "充值时抵扣",
    );
    expect(screen.getByRole("button", COUPONS_TILE)).not.toHaveTextContent(
      "张可用",
    );
  });

  it("does not ask for coupons while balance top-ups are off", async () => {
    usageApi.publicSettings.mockResolvedValue({
      ...settings(true),
      paymentEnabled: true,
      paymentBalanceDisabled: true,
    });
    renderLinks(vi.fn());
    await screen.findByRole("button", { name: "邀请返利" });
    expect(couponsApi.mine).not.toHaveBeenCalled();
  });

  it("opens the member shop via SSO when available and falls back to plain URL", async () => {
    const user = userEvent.setup();
    openShopSso.mockResolvedValueOnce(undefined);
    renderLinks(vi.fn());

    const shop = await screen.findByRole("button", { name: /会员代充/ });
    expect(shop).toHaveTextContent("已有兑换码？在上面兑换");
    expect(trailing(shop)).toBe("external");

    await user.click(shop);
    await waitFor(() =>
      expect(openShopSso).toHaveBeenCalledWith("light", "zh-CN"),
    );
    expect(openExternal).not.toHaveBeenCalled();
    expect(openConsole).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();

    // SSO 失败时优雅回退到普通商店 URL
    openShopSso.mockRejectedValueOnce(new Error("handoff failed"));
    await user.click(shop);
    await waitFor(() => expect(openExternal).toHaveBeenCalledWith(SHOP_URL));
  });

  it("gives the shop address when the browser does not open", async () => {
    const user = userEvent.setup();
    openExternal.mockRejectedValue(new Error("no browser"));
    renderLinks(vi.fn());

    await user.click(await screen.findByRole("button", { name: /会员代充/ }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        `商店没打开，请在浏览器里打开 ${SHOP_URL}`,
      ),
    );
  });

  it("opens usage in the app, or in the console window when the app has no usage page", async () => {
    const user = userEvent.setup();
    const onOpenUsage = vi.fn();
    const { unmount } = renderLinks(onOpenUsage);

    const usage = await screen.findByRole("button", { name: "使用记录" });
    expect(trailing(usage)).toBe("native");
    await user.click(usage);
    expect(onOpenUsage).toHaveBeenCalledTimes(1);
    unmount();

    renderLinks();
    const fallback = await screen.findByRole("button", { name: "使用记录" });
    expect(trailing(fallback)).toBe("external");
    await user.click(fallback);
    expect(openConsole).toHaveBeenCalledWith("usage");
  });

  it("keeps referrals visible from cache without eager fetch when transferable balance exists", async () => {
    usageApi.publicSettings.mockResolvedValue(settings(false));
    support.enabled = false;
    const client = createTestQueryClient();
    client.setQueryData<AffiliateDetail>(relayQueryKeys.affiliate, {
      ...DETAIL,
      available: 12.5,
    });
    render(
      <QueryClientProvider client={client}>
        <WalletMoreLinks onOpenUsage={vi.fn()} />
      </QueryClientProvider>,
    );

    const referrals = await screen.findByRole("button", { name: /邀请返利/ });
    expect(referrals).toHaveTextContent("可转入 $12.50");
    await waitFor(() => expect(usageApi.publicSettings).toHaveBeenCalled());
    expect(affiliateApi.detail).not.toHaveBeenCalled();
  });

  it("shows referrals/agent tile when affiliateEnabled is false but user is an agent (P1-1)", async () => {
    usageApi.publicSettings.mockResolvedValue(settings(false));
    support.enabled = false;
    affiliateApi.detail.mockResolvedValue({
      ...DETAIL,
      available: 0,
      isAgent: true,
    });
    renderLinks(vi.fn());

    const referrals = await screen.findByRole("button", { name: /邀请返利/ });
    expect(referrals).toHaveTextContent("代理商分销");
  });
});
