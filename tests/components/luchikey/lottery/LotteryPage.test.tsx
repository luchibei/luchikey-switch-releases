import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { EDITION } from "@/config/edition";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import {
  EMPTY_RECORDS,
  SIGNED_IN,
  draw,
  pool,
  preferReducedMotion,
  prize,
} from "./lotteryFixtures";

const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const lotteryApi = vi.hoisted(() => ({
  pools: vi.fn(),
  draw: vi.fn(),
  records: vi.fn(),
  invite: vi.fn(),
}));
const account = vi.hoisted(() => ({
  signedIn: true,
  loading: false,
  status: { signedIn: true, user: { id: 42 } },
  reportError: vi.fn(),
  openLogin: vi.fn(),
}));
const payment = vi.hoisted(() => ({ openTopUp: vi.fn(), openOrders: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
const copyText = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api/relayLottery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayLottery")>()),
  lotteryApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/components/luchikey/wallet/payment/PaymentCenter", () => ({
  usePaymentCenter: () => payment,
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/lib/clipboard", () => ({ copyText }));

import { LotteryPage } from "@/components/luchikey/lottery/LotteryPage";

const onNavigate = vi.fn();

function renderPage() {
  const client = createTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <LotteryPage onNavigate={onNavigate} />
    </QueryClientProvider>,
  );
  return client;
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
});

beforeEach(() => {
  preferReducedMotion();
  onNavigate.mockReset();
  copyText.mockClear();
  account.signedIn = true;
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  usageApi.publicSettings
    .mockReset()
    .mockResolvedValue({ lotteryEnabled: true });
  lotteryApi.pools.mockReset().mockResolvedValue([pool()]);
  lotteryApi.draw.mockReset();
  lotteryApi.records.mockReset().mockResolvedValue(EMPTY_RECORDS);
  lotteryApi.invite.mockReset();
});

describe("LotteryPage states", () => {
  it("shows a friendly notice when the site has the lottery off", async () => {
    usageApi.publicSettings.mockResolvedValue({ lotteryEnabled: false });
    renderPage();
    expect(await screen.findByText("抽奖暂未开启")).toBeInTheDocument();
    expect(lotteryApi.pools).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "看看全部功能" }));
    expect(onNavigate).toHaveBeenCalledWith("lkAll");
  });

  it("leaves out 去充值 on the pools when the gateway turned payment off", async () => {
    usageApi.publicSettings.mockResolvedValue({
      lotteryEnabled: true,
      paymentEnabled: false,
    });
    renderPage();
    const card = await screen.findByRole("region", { name: "充值好礼" });
    // 设置是异步读到的：读到之后「去充值」不能在
    await waitFor(() =>
      expect(
        within(card).queryByRole("button", { name: "去充值" }),
      ).not.toBeInTheDocument(),
    );
    expect(within(card).getByRole("button", { name: "抽奖" })).toBeTruthy();
  });

  it("keeps 去充值 on the pools while payment is on", async () => {
    usageApi.publicSettings.mockResolvedValue({
      lotteryEnabled: true,
      paymentEnabled: true,
    });
    renderPage();
    // 奖池要等设置读到（抽奖开着）才出来：这时支付开关也已经知道了
    const card = await screen.findByRole("region", { name: "充值好礼" });
    await userEvent.click(within(card).getByRole("button", { name: "去充值" }));
    expect(payment.openTopUp).toHaveBeenCalledTimes(1);
  });

  it("brings 去充值 back on the pools when 刷新 finds payment on again", async () => {
    // 打开时网关关着在线支付；之后又打开了（公开设置平时缓存 10 分钟，要靠「刷新」重新取）
    usageApi.publicSettings
      .mockResolvedValueOnce({ lotteryEnabled: true, paymentEnabled: false })
      .mockResolvedValue({ lotteryEnabled: true, paymentEnabled: true });
    renderPage();
    // 奖池要等设置读到才出来：这时已经知道支付关着
    const card = await screen.findByRole("region", { name: "充值好礼" });
    expect(within(card).queryByRole("button", { name: "去充值" })).toBeNull();
    const refresh = screen.getByRole("button", { name: "刷新" });
    await waitFor(() => expect(refresh).toBeEnabled());
    const settingsCalls = usageApi.publicSettings.mock.calls.length;

    await userEvent.click(refresh);

    await userEvent.click(
      await within(card).findByRole("button", { name: "去充值" }),
    );
    expect(payment.openTopUp).toHaveBeenCalledTimes(1);
    expect(usageApi.publicSettings).toHaveBeenCalledTimes(settingsCalls + 1);
  });

  it("shows an empty state when no pool is open", async () => {
    lotteryApi.pools.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText("暂无开放的奖池")).toBeInTheDocument();
  });

  it("asks a signed-out user to sign in", async () => {
    account.signedIn = false;
    relayAccountApi.status.mockResolvedValue({ ...SIGNED_IN, signedIn: false });
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "登录" }));
    expect(account.openLogin).toHaveBeenCalled();
    expect(lotteryApi.pools).not.toHaveBeenCalled();
  });

  it("renders pool rules, progress, odds and sold-out prizes", async () => {
    lotteryApi.pools.mockResolvedValue([
      pool({ id: 1, name: "单笔池", available: 1 }),
      pool({
        id: 2,
        name: "累计池",
        mode: "cumulative",
        threshold: 20,
        progress: 5,
        prizes: [
          prize({ id: 21, name: "大奖", probability: 0.125 }),
          prize({
            id: 22,
            name: "抽完了",
            stock: 0,
            available: false,
            probability: 0,
          }),
        ],
      }),
    ]);
    renderPage();
    const single = await screen.findByRole("region", { name: "单笔池" });
    expect(
      within(single).getByText("每笔到账满 $10.00，赠送 1 次"),
    ).toBeTruthy();
    const cumulative = screen.getByRole("region", { name: "累计池" });
    expect(
      within(cumulative).getByText("累计到账每满 $20.00，赠送 1 次"),
    ).toBeTruthy();
    expect(within(cumulative).getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "25",
    );
    expect(within(cumulative).getByText("$5.00 / $20.00")).toBeTruthy();
    expect(within(cumulative).getByText("概率 12.5%")).toBeTruthy();
    expect(within(cumulative).getByText("已抽完")).toBeTruthy();
    expect(
      within(cumulative).getByText("概率随可用奖品和库存变化，以抽奖时为准。"),
    ).toBeTruthy();
  });

  it("folds the grant and draw rules per pool", async () => {
    lotteryApi.pools.mockResolvedValue([
      pool({ id: 1, name: "单笔池" }),
      pool({ id: 2, name: "邀请注册池", mode: "invite_signup" }),
      pool({ id: 3, name: "受邀充值池", mode: "invite_recharge" }),
    ]);
    lotteryApi.invite.mockResolvedValue({
      path: "/register?lottery_invite=abc",
      visits: 0,
      registered: 0,
      qualified: 0,
      incomingProgress: 0,
      invited: false,
    });
    renderPage();
    const credit = /按实际到账的 USD 余额计算/;
    const once = /以首次有效邀请为准，有效期 30 天/;
    const refund = /退款会扣回资格/;

    const single = await screen.findByRole("region", { name: "单笔池" });
    const toggle = within(single).getByRole("button", {
      name: "赠送与抽奖规则",
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(single).queryByText(refund)).toBeNull();
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(within(single).getByText(credit)).toBeTruthy();
    expect(within(single).getByText(refund)).toBeTruthy();
    expect(within(single).queryByText(once)).toBeNull();

    const signup = screen.getByRole("region", { name: "邀请注册池" });
    await userEvent.click(
      within(signup).getByRole("button", { name: "赠送与抽奖规则" }),
    );
    expect(within(signup).getByText(once)).toBeTruthy();
    expect(within(signup).queryByText(credit)).toBeNull();
    expect(within(signup).getByText(refund)).toBeTruthy();

    const recharge = screen.getByRole("region", { name: "受邀充值池" });
    await userEvent.click(
      within(recharge).getByRole("button", { name: "赠送与抽奖规则" }),
    );
    expect(within(recharge).getByText(once)).toBeTruthy();
    expect(within(recharge).getByText(credit)).toBeTruthy();
    await userEvent.click(
      within(single).getByRole("button", { name: "赠送与抽奖规则" }),
    );
    expect(within(single).queryByText(refund)).toBeNull();
  });

  it("disables drawing for a paused pool and for a pool without draws", async () => {
    lotteryApi.pools.mockResolvedValue([
      pool({ id: 1, name: "暂停池", drawEnabled: false }),
      pool({ id: 2, name: "没次数", available: 0 }),
    ]);
    renderPage();
    const paused = await screen.findByRole("region", { name: "暂停池" });
    expect(within(paused).getAllByText("抽奖已暂停").length).toBeGreaterThan(0);
    expect(within(paused).getByRole("button", { name: "抽奖" })).toBeDisabled();
    const empty = screen.getByRole("region", { name: "没次数" });
    expect(within(empty).getByText("暂无可抽次数")).toBeTruthy();
    expect(within(empty).getByRole("button", { name: "抽奖" })).toBeDisabled();
  });

  it("offers a retry when the pools cannot be loaded", async () => {
    lotteryApi.pools.mockRejectedValueOnce({
      kind: "unexpectedResponse",
      message: "bad",
    });
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "重试" }));
    expect(
      await screen.findByRole("region", { name: "充值好礼" }),
    ).toBeInTheDocument();
  });
});

describe("LotteryPage invite pool", () => {
  it("prefixes the relative invite path and copies the full link", async () => {
    lotteryApi.pools.mockResolvedValue([
      pool({
        id: 5,
        name: "邀请池",
        mode: "invite_signup",
        inviteConfig: {
          rewardTo: "both",
          tickets: 2,
          dailyLimit: 10,
          ipDailyLimit: 3,
        },
      }),
    ]);
    lotteryApi.invite.mockResolvedValue({
      path: "/register?lottery_invite=abc",
      visits: 7,
      registered: 4,
      qualified: 2,
      incomingProgress: 0,
      invited: false,
    });
    renderPage();
    const link = `${EDITION.consoleUrl}/register?lottery_invite=abc`;
    const input = await screen.findByLabelText("专属邀请链接");
    expect(input).toHaveValue(link);
    expect(lotteryApi.invite).toHaveBeenCalledWith(5);
    const card = screen.getByRole("region", { name: "邀请池" });
    expect(within(card).getByText(/邀请好友注册，每位得 2 次/)).toBeTruthy();
    expect(within(card).getByText("7")).toBeTruthy();
    // qualified > 0 时使用绿色高亮胶囊
    expect(
      within(card)
        .getByText("已达标")
        .closest("[data-qualified-highlight='true']"),
    ).not.toBeNull();
    // 邀请注册的奖池不给充值入口
    expect(within(card).queryByRole("button", { name: "去充值" })).toBeNull();
    await userEvent.click(
      within(card).getByRole("button", { name: "复制邀请链接" }),
    );
    expect(copyText).toHaveBeenCalledWith(link);
    const limits = within(card).getByText(/每个奖池每天最多接受 10 位好友/);
    expect(limits.textContent).toContain("同一 IP 每天最多 3 次有效访问");
    expect(limits.textContent).not.toMatch(/UTC/);
    expect(within(card).queryByText(/不限人数/)).toBeNull();
    // 邀请注册的奖池不说「访问成功先奖励邀请人」
    expect(within(card).queryByText(/访问成功先奖励邀请人/)).toBeNull();
  });

  it("explains the visit reward for both sides and falls back to default limits", async () => {
    lotteryApi.pools.mockResolvedValue([
      pool({
        id: 6,
        name: "访问池",
        mode: "invite_visit",
        inviteConfig: {
          rewardTo: "both",
          tickets: 1,
          dailyLimit: 0,
          ipDailyLimit: 0,
        },
      }),
    ]);
    lotteryApi.invite.mockResolvedValue({
      path: "/register?lottery_invite=abc",
      visits: 0,
      registered: 0,
      qualified: 0,
      incomingProgress: 0,
      invited: false,
    });
    renderPage();
    const card = await screen.findByRole("region", { name: "访问池" });
    expect(within(card).getByText(/访问成功先奖励邀请人/)).toBeInTheDocument();
    const limits = within(card).getByText(/每个奖池每天最多接受 10 位好友/);
    expect(limits.textContent).toContain("同一 IP 每天最多 1 次有效访问");
    expect(within(card).queryByText(/不限人数/)).toBeNull();
  });

  it("shows a non-blank fallback with retry when invite path is empty", async () => {
    lotteryApi.pools.mockResolvedValue([
      pool({
        id: 7,
        name: "空链接池",
        mode: "invite_signup",
      }),
    ]);
    lotteryApi.invite.mockResolvedValue({
      path: "",
      visits: 0,
      registered: 0,
      qualified: 0,
      incomingProgress: 0,
      invited: false,
    });
    renderPage();
    const card = await screen.findByRole("region", { name: "空链接池" });
    expect(
      await within(card).findByText(/暂未生成专属邀请链接/),
    ).toBeInTheDocument();
    expect(
      within(card).getByRole("button", { name: "重试" }),
    ).toBeInTheDocument();
  });
});

describe("LotteryPage records", () => {
  it("pages through wins and filters by pool", async () => {
    lotteryApi.pools.mockResolvedValue([
      pool({ id: 1, name: "单笔池" }),
      pool({ id: 2, name: "累计池", mode: "cumulative" }),
    ]);
    lotteryApi.records.mockResolvedValue({
      items: [draw()],
      total: 25,
      page: 1,
      pageSize: 10,
      pages: 3,
    });
    renderPage();
    expect(await screen.findByText("第 1 / 3 页")).toBeInTheDocument();
    expect(lotteryApi.records).toHaveBeenCalledWith(1, null);
    await userEvent.click(screen.getByRole("button", { name: "下一页" }));
    await waitFor(() =>
      expect(lotteryApi.records).toHaveBeenCalledWith(2, null),
    );
    await userEvent.click(screen.getByRole("combobox", { name: "奖池" }));
    await userEvent.click(
      await screen.findByRole("option", { name: "累计池" }),
    );
    await waitFor(() => expect(lotteryApi.records).toHaveBeenCalledWith(1, 2));

    await userEvent.click(
      screen.getByRole("button", { name: /1\.5 美元余额/ }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("中奖详情")).toBeTruthy();
  });

  it("resets stale pool filter when selected pool disappears and keeps server-confirmed page on next-page error", async () => {
    lotteryApi.pools.mockResolvedValue([
      pool({ id: 1, name: "单笔池" }),
      pool({ id: 2, name: "累计池", mode: "cumulative" }),
    ]);
    const allDraw = draw({
      id: 701,
      prize: prize({ id: 71, name: "全池奖品" }),
    });
    const pool2Draw = draw({
      id: 702,
      poolId: 2,
      prize: prize({ id: 72, name: "二号池奖品", poolName: "累计池" }),
    });
    lotteryApi.records.mockImplementation(
      async (p: number, pid: number | null) => ({
        items: [pid === 2 ? pool2Draw : allDraw],
        total: 25,
        page: p,
        pageSize: 10,
        pages: 3,
      }),
    );
    const client = renderPage();
    await screen.findByText("第 1 / 3 页");
    expect(screen.getByText("全池奖品")).toBeInTheDocument();

    // 切到奖池 2 后，管理员下线了奖池 2（只剩 1 个奖池）：筛选下拉框卸载的同时，列表切回全部奖池
    await userEvent.click(screen.getByRole("combobox", { name: "奖池" }));
    await userEvent.click(
      await screen.findByRole("option", { name: "累计池" }),
    );
    expect(await screen.findByText("二号池奖品")).toBeInTheDocument();
    lotteryApi.pools.mockResolvedValue([pool({ id: 1, name: "单笔池" })]);
    await act(async () => {
      await client.invalidateQueries({
        queryKey: ["luchikey-relay", "lottery", "pools"],
      });
    });
    expect(await screen.findByText("全池奖品")).toBeInTheDocument();
    expect(screen.queryByLabelText("奖池")).toBeNull();

    // 翻第 2 页失败时保留服务端确认的「第 1 / 3 页」，且加载中禁用翻页按钮
    let rejectNext: (reason: unknown) => void = () => {};
    lotteryApi.records.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectNext = reject;
        }),
    );
    const nextBtn = screen.getByRole("button", { name: "下一页" });
    await userEvent.click(nextBtn);
    expect(nextBtn).toBeDisabled();
    expect(screen.getByText("第 1 / 3 页")).toBeInTheDocument();

    await act(async () => {
      rejectNext({ kind: "unexpectedResponse", message: "bad" });
    });
    expect(await screen.findByText(/中奖记录没有取到/)).toBeInTheDocument();
    expect(screen.queryByText("第 2 / 3 页")).toBeNull();

    // 点击重试成功后展示服务端确认的第 2 页
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("第 2 / 3 页")).toBeInTheDocument();
  });
});
