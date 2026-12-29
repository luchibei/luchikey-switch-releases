import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type {
  RelayDashboardStats,
  RelayRedeemResult,
} from "@/lib/api/relayAccount";
import type { Profile } from "@/lib/api/relayProfile";
import type { GatewaySettings } from "@/lib/api/relayUsage";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  dashboard: vi.fn(),
  redeem: vi.fn(),
}));
const relayConsoleApi = vi.hoisted(() => ({
  open: vi.fn(),
  clearData: vi.fn(),
}));
// 钱包页下面的兑换记录、「订单与其他」看的网关开关（邀请返利、工单）
const redeemHistoryApi = vi.hoisted(() => ({ history: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
// 钱包页「我的优惠券」
const couponsApi = vi.hoisted(() => ({ mine: vi.fn(), quote: vi.fn() }));
// 余额明细里的冻结金额来自账号资料
const profileApi = vi.hoisted(() => ({ get: vi.fn() }));
const affiliateApi = vi.hoisted(() => ({ detail: vi.fn() }));
const checkinApi = vi.hoisted(() => ({ status: vi.fn() }));
const fetchAutoCredit = vi.hoisted(() => vi.fn());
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
  relayConsoleApi,
}));
vi.mock("@/lib/api/relayRedeem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayRedeem")>()),
  redeemHistoryApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api/relayCoupons", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayCoupons")>()),
  couponsApi,
}));
vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi,
}));
vi.mock("@/lib/api/relayAffiliate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAffiliate")>()),
  affiliateApi,
}));
vi.mock("@/lib/api/relayCheckin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayCheckin")>()),
  checkinApi,
}));
vi.mock("@/lib/api/relayBilling", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayBilling")>()),
  fetchAutoCredit,
}));
vi.mock("@/lib/api/relayPlatformQuotas", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPlatformQuotas")>()),
  platformQuotasApi: { list: vi.fn(async () => []) },
}));
// 工单对话框由 SupportCenterProvider 管（这里没挂）：工单入口按「没开」处理
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => ({ openTickets: vi.fn(), enabled: false }),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import {
  RelayAccountProvider,
  useRelayTransientState,
} from "@/components/luchikey/account/RelayAccountProvider";
import { WalletPage } from "@/components/luchikey/wallet/WalletPage";
import {
  requestRedeemFocus,
  takeRedeemFocusRequest,
} from "@/components/luchikey/wallet/redeemIntent";

const signedOut = {
  signedIn: false,
  user: null,
  remembered: false,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
};
const signedIn = {
  ...signedOut,
  signedIn: true,
  remembered: true,
  user: { id: 42, email: "user@example.com", username: "lk" },
};

const stats = (
  availableBalance: number,
  overrides: Partial<RelayDashboardStats> = {},
): RelayDashboardStats => ({
  balance: availableBalance,
  availableBalance,
  activeTemporaryBalance: 0,
  temporaryBalanceExpiresAt: null,
  totalApiKeys: 2,
  activeApiKeys: 1,
  todayRequests: 10,
  todayActualCost: 1.5,
  totalActualCost: 20,
  ...overrides,
});

/** 账号资料：只有余额明细用得上的字段 */
const profileOf = (frozenBalance: number, id = 42) =>
  ({
    id,
    email: "user@example.com",
    balanceNotify: {
      enabled: true,
      thresholdType: "fixed",
      threshold: null,
      extraEmails: [],
    },
    totalRecharged: 0,
    frozenBalance,
  }) as unknown as Profile;

/** 网关回了认不出的内容：不是暂时的错误，查询不自动重试，测试不用等 */
const badResponse = {
  kind: "unexpectedResponse",
  status: 200,
  message: "unexpected body",
};

/** 网关公开设置：邀请返利、工单关着，再加上要看的开关 */
const gatewaySettings = (flags: Partial<GatewaySettings> = {}) => ({
  errorRequestsVisible: false,
  supportTicketsEnabled: false,
  affiliateEnabled: false,
  ...flags,
});

/** 网关关了充值的两种情况，和会员卡旁边写的原因 */
const TOP_UP_OFF: Array<[string, Partial<GatewaySettings>, string]> = [
  [
    "online payment",
    { paymentEnabled: false },
    "在线支付暂时关闭了，可以改用兑换码",
  ],
  [
    "balance top-ups",
    { paymentEnabled: true, paymentBalanceDisabled: true },
    "站点当前仅开放购买订阅套餐，已关闭余额直充",
  ],
];

/** 测试里没挂登录页：登录页该不该盖上来，用一行字看 */
function LoginProbe() {
  const { loginOpen } = useRelayTransientState();
  return loginOpen ? <div>login-open</div> : null;
}

function renderPage(props: { onOpenPrices?: () => void } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RelayAccountProvider>
        <WalletPage {...props} />
        <LoginProbe />
      </RelayAccountProvider>
    </QueryClientProvider>,
  );
}

/** 等到已登录的钱包出来（状态读完之前先显示的是没登录的卡） */
async function findSignedInWallet() {
  const input = await screen.findByLabelText("兑换码");
  const card = screen.getByRole("group", { name: "会员卡" });
  return { input, card };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  relayAccountApi.status.mockReset().mockResolvedValue(signedIn);
  relayAccountApi.dashboard.mockReset().mockResolvedValue(stats(128.5));
  relayAccountApi.redeem.mockReset();
  redeemHistoryApi.history.mockReset().mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    pages: 0,
  });
  usageApi.publicSettings.mockReset().mockResolvedValue(gatewaySettings());
  couponsApi.mine.mockReset().mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    pages: 0,
  });
  relayConsoleApi.open.mockReset().mockResolvedValue(undefined);
  profileApi.get.mockReset().mockResolvedValue(profileOf(0));
  affiliateApi.detail.mockReset().mockResolvedValue({
    code: "",
    invitedCount: 0,
    available: 0,
    frozen: 0,
    lifetime: 0,
    ratePercent: 0,
    invitees: [],
  });
  checkinApi.status.mockReset().mockResolvedValue({
    currentDate: "2026-12-20",
    wheel: [],
    today: null,
    totalDays: 0,
    nextMilestoneDays: 7,
    weekRecords: [],
    temporaryExpiresAt: "",
  });
  fetchAutoCredit.mockReset().mockResolvedValue({
    enabled: false,
    outstanding: 0,
    entries: [],
    hasMore: false,
    nextBeforeId: null,
  });
  toast.success.mockReset();
  toast.error.mockReset();
  // 上一个用例留下的「兑换码」请求不带进下一个
  takeRedeemFocusRequest();
});

describe("WalletPage", () => {
  it("keeps only the balance on the card and moves the bonus into the breakdown", async () => {
    relayAccountApi.dashboard.mockResolvedValue(
      stats(128.5, { balance: 125, activeTemporaryBalance: 3.5 }),
    );
    renderPage();
    const { card } = await findSignedInWallet();

    await waitFor(() => expect(card).toHaveTextContent("$128.50"));
    expect(card).toHaveTextContent("可用余额");
    // 钱包栏的卡和页头已经有打码账号；签到赠送挪进下面的余额明细
    expect(card).not.toHaveTextContent("其中签到赠送");
    expect(card).not.toHaveTextContent("us•••@example.com");
    const breakdown = screen.getByRole("region", { name: "余额明细" });
    expect(breakdown).toHaveTextContent("永久余额");
    expect(breakdown).toHaveTextContent("$125.00");
    expect(breakdown).toHaveTextContent("签到赠送");
    expect(breakdown).toHaveTextContent("$3.50");
    expect(screen.getByRole("heading", { name: "钱包" })).toBeTruthy();
  });

  it("adds the frozen amount and the total once the profile has one", async () => {
    profileApi.get.mockResolvedValue(profileOf(2.25));
    renderPage();
    await findSignedInWallet();

    const breakdown = await screen.findByRole("region", { name: "余额明细" });
    expect(breakdown).toHaveTextContent("冻结金额");
    expect(breakdown).toHaveTextContent("$2.25");
    // 总余额 = 可用 $128.50 + 冻结 $2.25
    expect(breakdown).toHaveTextContent("总余额");
    expect(breakdown).toHaveTextContent("$130.75");
  });

  it("re-reads the frozen amount when 刷新 is pressed", async () => {
    const user = userEvent.setup();
    // 批量生图结束了：冻结金额结算掉，「刷新」后冻结和总余额两格不能还停在旧数
    profileApi.get
      .mockResolvedValueOnce(profileOf(2.25))
      .mockResolvedValue(profileOf(0));
    renderPage();
    await findSignedInWallet();
    const breakdown = await screen.findByRole("region", { name: "余额明细" });
    await waitFor(() => expect(breakdown).toHaveTextContent("$2.25"));

    const refresh = screen.getByRole("button", { name: "刷新" });
    await waitFor(() => expect(refresh).toBeEnabled());
    await user.click(refresh);
    await waitFor(() => expect(profileApi.get).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "余额明细" })).toBeNull(),
    );
  });

  it("redeems a code, says what arrived and refreshes the balance", async () => {
    const user = userEvent.setup();
    relayAccountApi.dashboard
      .mockResolvedValueOnce(stats(128.5))
      .mockResolvedValue(stats(138.5));
    relayAccountApi.redeem.mockResolvedValue({
      type: "balance",
      value: 10,
      validityDays: 0,
      group: null,
    });
    renderPage();
    const { input, card } = await findSignedInWallet();
    await waitFor(() => expect(card).toHaveTextContent("$128.50"));

    await user.type(input, "  SMOKE-10 ");
    await user.click(screen.getByRole("button", { name: "兑换" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "兑换成功，余额增加 $10.00，现在可用 $138.50",
      ),
    );
    expect(relayAccountApi.redeem).toHaveBeenCalledWith("SMOKE-10");
    await waitFor(() => expect(card).toHaveTextContent("$138.50"));
    expect(input).toHaveValue("");
    // 下面的兑换记录也重新取了（打开时一次，兑换后一次）
    await waitFor(() =>
      expect(redeemHistoryApi.history).toHaveBeenCalledTimes(2),
    );
  });

  it("explains why a code did not work and keeps it for another try", async () => {
    const user = userEvent.setup();
    relayAccountApi.redeem.mockRejectedValue({
      kind: "conflict",
      reason: "REDEEM_CODE_USED",
      status: 409,
      message: "redeem code already used",
    });
    renderPage();
    const { input } = await findSignedInWallet();

    await user.type(input, "USED");
    await user.click(screen.getByRole("button", { name: "兑换" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "这个兑换码已经用过了",
    );
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveValue("USED");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("opens top-up and the order pages in the console window", async () => {
    const user = userEvent.setup();
    renderPage();
    await findSignedInWallet();

    await user.click(screen.getByRole("button", { name: "充值" }));
    await waitFor(() =>
      expect(relayConsoleApi.open).toHaveBeenCalledWith(
        "/purchase",
        expect.any(String),
      ),
    );
    await user.click(screen.getByRole("button", { name: "我的订单" }));
    await waitFor(() =>
      expect(relayConsoleApi.open).toHaveBeenCalledWith(
        "/orders",
        expect.any(String),
      ),
    );
    expect(screen.getByRole("heading", { name: "订单与其他" })).toHaveAttribute(
      "id",
      "lk-wallet-more",
    );
  });

  it.each(TOP_UP_OFF)(
    "leaves out 充值 and says why when the gateway turned %s off",
    async (_what, flags, hint) => {
      usageApi.publicSettings.mockResolvedValue(gatewaySettings(flags));
      renderPage({ onOpenPrices: vi.fn() });
      await findSignedInWallet();

      const reason = await screen.findByText(hint);
      expect(
        screen.queryByRole("button", { name: "充值" }),
      ).not.toBeInTheDocument();
      // 原因单独一行，在卡旁边的「查看模型价格」上面（另一个在下面的「订单与其他」里）
      const [prices] = screen.getAllByRole("button", { name: "查看模型价格" });
      const more = screen.getByRole("heading", { name: "订单与其他" });
      expect(
        reason.compareDocumentPosition(prices) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        prices.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      // 兑换码还能用
      expect(screen.getByLabelText("兑换码")).toBeEnabled();
    },
  );

  it("lists my coupons while balance top-ups are on", async () => {
    renderPage();
    await findSignedInWallet();

    expect(
      await screen.findByRole("heading", { name: "我的优惠券" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^优惠券/ })).toBeInTheDocument();
  });

  it.each(TOP_UP_OFF)(
    "leaves out my coupons when the gateway turned %s off",
    async (_what, flags, hint) => {
      usageApi.publicSettings.mockResolvedValue(gatewaySettings(flags));
      renderPage();
      await findSignedInWallet();

      // 卡旁边写了原因：设置已经读到
      await screen.findByText(hint);
      // 券只能在余额充值时用：「我的优惠券」和「订单与其他」里的入口都不放
      expect(
        screen.queryByRole("heading", { name: "我的优惠券" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /^优惠券/ }),
      ).not.toBeInTheDocument();
    },
  );

  it.each(TOP_UP_OFF)(
    "brings 充值 and my coupons back when 刷新 finds %s turned back on",
    async (_what, flags, hint) => {
      const user = userEvent.setup();
      // 打开钱包时网关关着；之后网关又打开了（公开设置平时缓存 10 分钟，要靠「刷新」重新取）
      usageApi.publicSettings
        .mockResolvedValueOnce(gatewaySettings(flags))
        .mockResolvedValue(
          gatewaySettings({
            paymentEnabled: true,
            paymentBalanceDisabled: false,
          }),
        );
      renderPage();
      await findSignedInWallet();
      await screen.findByText(hint);
      expect(
        screen.queryByRole("button", { name: "充值" }),
      ).not.toBeInTheDocument();
      const refresh = screen.getByRole("button", { name: "刷新" });
      await waitFor(() => expect(refresh).toBeEnabled());
      const settingsCalls = usageApi.publicSettings.mock.calls.length;

      await user.click(refresh);

      expect(
        await screen.findByRole("button", { name: "充值" }),
      ).toBeInTheDocument();
      expect(usageApi.publicSettings).toHaveBeenCalledTimes(settingsCalls + 1);
      expect(screen.queryByText(hint)).not.toBeInTheDocument();
      expect(
        await screen.findByRole("heading", { name: "我的优惠券" }),
      ).toBeInTheDocument();
    },
  );

  it("shows a sign-in panel, not a second signed-out card, when signed out", async () => {
    const user = userEvent.setup();
    relayAccountApi.status.mockResolvedValue(signedOut);
    // 点过「先不登录」：启动时登录页不自己盖上来，点了「登录」才盖
    localStorage.setItem("luchikey-login-skipped", "1");
    renderPage();
    await waitFor(() => expect(relayAccountApi.status).toHaveBeenCalled());

    const hint = await screen.findByText("登录后查看余额、充值和兑换码");
    // 未登录的会员卡只在钱包栏里（这里没挂钱包栏），钱包页不再画大卡
    expect(screen.queryByRole("group", { name: "会员卡" })).toBeNull();
    expect(screen.queryByText("登录后查看余额和 Key")).toBeNull();
    expect(screen.queryByLabelText("兑换码")).toBeNull();
    expect(screen.queryByRole("button", { name: "刷新" })).toBeNull();
    expect(screen.queryByText("login-open")).toBeNull();

    const panel = hint.parentElement as HTMLElement;
    await user.click(within(panel).getByRole("button", { name: "登录" }));
    expect(await screen.findByText("login-open")).toBeTruthy();
    expect(relayAccountApi.dashboard).not.toHaveBeenCalled();
    expect(profileApi.get).not.toHaveBeenCalled();
  });

  it("says why the balance did not load and retries", async () => {
    const user = userEvent.setup();
    relayAccountApi.dashboard
      .mockRejectedValueOnce(badResponse)
      .mockResolvedValue(stats(128.5));
    renderPage();
    const { card } = await findSignedInWallet();

    expect(await screen.findByText(/余额没加载出来/)).toBeTruthy();
    expect(card).not.toHaveTextContent("$");

    await user.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(card).toHaveTextContent("$128.50"));
    expect(screen.queryByText(/余额没加载出来/)).toBeNull();
  });

  it("keeps the last balance on the card when a refresh fails", async () => {
    const user = userEvent.setup();
    relayAccountApi.dashboard
      .mockResolvedValueOnce(stats(128.5))
      .mockRejectedValue(badResponse);
    renderPage();
    const { card } = await findSignedInWallet();
    await waitFor(() => expect(card).toHaveTextContent("$128.50"));

    await user.click(screen.getByRole("button", { name: "刷新" }));
    // 卡上还是上次的余额：卡里给读屏说明是什么时候的数据（文字不变淡），
    // 卡下面那行同一句只给眼睛看，读屏不念第二遍
    await waitFor(() => expect(card).toHaveTextContent(/暂时连不上 LuchiKey/));
    const notes = screen.getAllByText(/暂时连不上 LuchiKey/);
    expect(notes).toHaveLength(2);
    expect(
      notes.filter((note) => note.closest("[aria-hidden='true']")),
    ).toHaveLength(1);
    expect(card).not.toHaveClass("opacity-70");
    expect(card).toHaveTextContent("$128.50");
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
  });

  it("waits for a code and shows the redeem in progress", async () => {
    const user = userEvent.setup();
    let finish: (result: RelayRedeemResult) => void = () => undefined;
    relayAccountApi.redeem.mockImplementation(
      () =>
        new Promise<RelayRedeemResult>((resolve) => {
          finish = resolve;
        }),
    );
    renderPage();
    const { input } = await findSignedInWallet();

    // 空的、只有空格的兑换码不能提交
    const submit = screen.getByRole("button", { name: "兑换" });
    expect(submit).toBeDisabled();
    await user.type(input, "   ");
    expect(submit).toBeDisabled();

    await user.type(input, "CODE-2");
    await user.click(submit);
    expect(
      await screen.findByRole("button", { name: "正在兑换…" }),
    ).toBeDisabled();
    expect(relayAccountApi.redeem).toHaveBeenCalledWith("CODE-2");

    finish({ type: "concurrency", value: 2, validityDays: 0, group: null });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("兑换成功，并发数增加 2"),
    );
    // 刷新完余额才结束「正在兑换」；输入框清空了，按钮回到不能点
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "兑换" })).toBeDisabled(),
    );
    expect(input).toHaveValue("");
  });

  it("puts the cursor in the redeem box when the wallet column asks", async () => {
    // 在别的页上点了钱包栏的「兑换码」：钱包页打开时光标就在兑换码框里
    requestRedeemFocus();
    renderPage();
    const { input } = await findSignedInWallet();
    await waitFor(() => expect(input).toHaveFocus());

    // 已经在钱包页上再点一次：页面不重新挂载，也要把光标放回去
    act(() => input.blur());
    expect(input).not.toHaveFocus();
    act(() => requestRedeemFocus());
    expect(input).toHaveFocus();
    expect(takeRedeemFocusRequest()).toBe(false);
  });
});
