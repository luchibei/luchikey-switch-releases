import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { AffiliateDetail } from "@/lib/api/relayAffiliate";
import { formatJoinedAt } from "@/components/luchikey/wallet/affiliateText";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const affiliateApi = vi.hoisted(() => ({ detail: vi.fn(), transfer: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const profileApi = vi.hoisted(() => ({ get: vi.fn() }));
const qrApi = vi.hoisted(() => ({ matrix: vi.fn() }));
const copyText = vi.hoisted(() => vi.fn());
const account = vi.hoisted(() => ({ reportError: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayAffiliate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAffiliate")>()),
  affiliateApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi,
}));
vi.mock("@/lib/api/relayQr", () => ({ qrApi }));
vi.mock("@/lib/clipboard", () => ({ copyText }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { AffiliateDialog } from "@/components/luchikey/wallet/AffiliateDialog";

const LINK = "https://luchikeyai.com/register?aff=ABCDEFGHJKLM";
const JOINED = "2026-11-20T12:00:00Z";

const DETAIL: AffiliateDetail = {
  code: "ABCDEFGHJKLM",
  invitedCount: 3,
  available: 3.2,
  frozen: 0,
  lifetime: 12.3,
  ratePercent: 12.5,
  invitees: [
    {
      userId: 7,
      email: "a***@g***.com",
      username: "alice",
      joinedAt: JOINED,
      totalRebate: 1.2,
    },
    {
      userId: 8,
      email: "b***@q***.com",
      username: "",
      joinedAt: null,
      totalRebate: 0,
    },
  ],
};

/** 网关回了认不出的内容：不是暂时的错误，查询不自动重试，测试不用等 */
const badResponse = {
  kind: "unexpectedResponse",
  status: 200,
  message: "unexpected body",
};

function renderDialog() {
  const client = createTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <AffiliateDialog open onOpenChange={vi.fn()} />
    </QueryClientProvider>,
  );
  return client;
}

/** 等到邀请返利的数据出来，返回对话框 */
async function findLoadedDialog(): Promise<HTMLElement> {
  const dialog = await screen.findByRole("dialog", { name: "邀请返利" });
  await within(dialog).findByText("ABCDEFGHJKLM");
  return dialog;
}

/** 指标格：标签和数值在同一张小卡里 */
function tile(dialog: HTMLElement, label: string): HTMLElement {
  const card = within(dialog).getByText(label).closest(".lk-shadow-card");
  if (!card) throw new Error(`no tile for ${label}`);
  return card as HTMLElement;
}

/** 点「转入余额」，等确认框出来 */
async function openTransferConfirm(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
): Promise<HTMLElement> {
  await user.click(within(dialog).getByRole("button", { name: "转入余额" }));
  return screen.findByRole("dialog", { name: "转入余额" });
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
  affiliateApi.detail.mockReset().mockResolvedValue(DETAIL);
  profileApi.get.mockReset().mockResolvedValue({
    id: 1,
    email: "user@example.com",
    username: "",
    role: "user",
    status: "active",
    balance: 50,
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
    totalRecharged: 60,
    emailBound: true,
    thirdParty: {
      linuxdo: false,
      oidc: false,
      wechat: false,
      dingtalk: false,
    },
  });
  affiliateApi.transfer
    .mockReset()
    .mockResolvedValue({ transferred: 3.2, balance: 53.2 });
  qrApi.matrix
    .mockReset()
    .mockResolvedValue({ size: 21, path: "M0 0h7v1h-7z" });
  copyText.mockReset().mockResolvedValue(undefined);
  account.reportError.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});

describe("AffiliateDialog", () => {
  it("shows the invite code, the link with its QR code and the rebate numbers", async () => {
    renderDialog();
    const dialog = await findLoadedDialog();

    expect(within(dialog).getByText(LINK)).toBeInTheDocument();
    expect(
      await within(dialog).findByRole("img", { name: "邀请链接的二维码" }),
    ).toBeInTheDocument();
    expect(qrApi.matrix).toHaveBeenCalledWith(LINK);
    // 返利比例去掉末尾的 0
    expect(tile(dialog, "返利比例")).toHaveTextContent("12.5%");
    expect(tile(dialog, "已邀请")).toHaveTextContent("3");
    expect(tile(dialog, "可转入余额")).toHaveTextContent("$3.20");
    expect(tile(dialog, "累计返利")).toHaveTextContent("$12.30");
    // 没有冻结中的额度：不显示那一格，也不说冻结期
    expect(within(dialog).queryByText("冻结中")).toBeNull();
    expect(within(dialog).queryByText(/冻结一段时间/)).toBeNull();
    expect(
      within(dialog).getByText(
        "朋友每次充值后，你能得到充值金额 12.5% 的返利。",
      ),
    ).toBeInTheDocument();
    // 用户这边没有提现：说明里一律是「转入余额」
    expect(dialog).not.toHaveTextContent("提现");
    expect(
      within(dialog).getByRole("button", { name: "转入余额" }),
    ).toBeEnabled();
  });

  it("copies the code, the link and a share message with the rate", async () => {
    const user = userEvent.setup();
    renderDialog();
    const dialog = await findLoadedDialog();

    await user.click(
      within(dialog).getByRole("button", { name: "复制邀请码" }),
    );
    expect(copyText).toHaveBeenLastCalledWith("ABCDEFGHJKLM");
    await waitFor(() =>
      expect(toast.success).toHaveBeenLastCalledWith("邀请码已复制"),
    );

    await user.click(
      within(dialog).getByRole("button", { name: "复制邀请链接" }),
    );
    expect(copyText).toHaveBeenLastCalledWith(LINK);
    await waitFor(() =>
      expect(toast.success).toHaveBeenLastCalledWith("邀请链接已复制"),
    );

    await user.click(
      within(dialog).getByRole("button", { name: "复制分享文案" }),
    );
    const share = String(copyText.mock.lastCall?.[0]);
    expect(share).toContain("12.5%");
    // 链接在最后一行：聊天软件认链接时不会把后面的字也算进去
    expect(share.endsWith(`\n${LINK}`)).toBe(true);
    await waitFor(() =>
      expect(toast.success).toHaveBeenLastCalledWith(
        "分享文案已复制，发给朋友吧",
      ),
    );
  });

  it("says so when the clipboard refuses", async () => {
    const user = userEvent.setup();
    copyText.mockRejectedValue(new Error("clipboard busy"));
    renderDialog();
    const dialog = await findLoadedDialog();

    await user.click(
      within(dialog).getByRole("button", { name: "复制邀请码" }),
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("没复制上，请手动选中后复制"),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("moves all of the rebate to the balance after a confirmation", async () => {
    const user = userEvent.setup();
    const client = renderDialog();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const dialog = await findLoadedDialog();
    // 转完再取：可转入的变成 0
    affiliateApi.detail.mockResolvedValue({ ...DETAIL, available: 0 });

    const confirm = await openTransferConfirm(user, dialog);
    expect(confirm).toHaveTextContent("把 $3.20 全部转入余额？转入后不能撤回");
    expect(affiliateApi.transfer).not.toHaveBeenCalled();

    await user.click(within(confirm).getByRole("button", { name: "确认转入" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("已转入余额 $3.20"),
    );
    expect(affiliateApi.transfer).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.affiliate,
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.dashboard,
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["luchikey-relay", "billing"],
    });
    // 确认框关掉；没有可转的了，按钮变灰
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "转入余额" })).toBeNull(),
    );
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "转入余额" }),
      ).toBeDisabled(),
    );
    expect(tile(dialog, "可转入余额")).toHaveTextContent("$0.00");
  });

  it("moves nothing when the confirmation is declined", async () => {
    const user = userEvent.setup();
    renderDialog();
    const dialog = await findLoadedDialog();

    const confirm = await openTransferConfirm(user, dialog);
    await user.click(within(confirm).getByRole("button", { name: "先不转" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "转入余额" })).toBeNull(),
    );
    expect(affiliateApi.transfer).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("cannot move anything when nothing is available", async () => {
    affiliateApi.detail.mockResolvedValue({ ...DETAIL, available: 0 });
    renderDialog();
    const dialog = await findLoadedDialog();

    expect(
      within(dialog).getByRole("button", { name: "转入余额" }),
    ).toBeDisabled();
  });

  it("says there is nothing to move when the gateway finds the quota empty, and refreshes", async () => {
    const user = userEvent.setup();
    affiliateApi.transfer.mockRejectedValue({
      kind: "invalidRequest",
      reason: "AFFILIATE_QUOTA_EMPTY",
      status: 400,
      message: "no affiliate quota available to transfer",
    });
    renderDialog();
    const dialog = await findLoadedDialog();
    // 比如在网页上已经转过了：重新取到的可转入是 0
    affiliateApi.detail.mockResolvedValue({ ...DETAIL, available: 0 });

    const confirm = await openTransferConfirm(user, dialog);
    await user.click(within(confirm).getByRole("button", { name: "确认转入" }));

    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith("现在没有可转入的额度"),
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(account.reportError).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(affiliateApi.detail.mock.calls.length).toBeGreaterThanOrEqual(2),
    );
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "转入余额" }),
      ).toBeDisabled(),
    );
  });

  it("explains a failed transfer", async () => {
    const user = userEvent.setup();
    affiliateApi.transfer.mockRejectedValue({
      kind: "network",
      message: "connection reset",
    });
    renderDialog();
    const dialog = await findLoadedDialog();

    const confirm = await openTransferConfirm(user, dialog);
    await user.click(within(confirm).getByRole("button", { name: "确认转入" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "转入失败：连不上 LuchiKey，请检查网络或代理设置",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    // 断网不是登录失效：不让界面回到未登录
    expect(account.reportError).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "转入余额" })).toBeNull(),
    );
  });

  it("hands an expired session to the account instead of complaining", async () => {
    const user = userEvent.setup();
    const expired = {
      kind: "sessionExpired",
      status: 401,
      message: "session expired",
    };
    affiliateApi.transfer.mockRejectedValue(expired);
    renderDialog();
    const dialog = await findLoadedDialog();

    const confirm = await openTransferConfirm(user, dialog);
    await user.click(within(confirm).getByRole("button", { name: "确认转入" }));

    await waitFor(() =>
      expect(account.reportError).toHaveBeenCalledWith(expired),
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("shows the frozen rebate and when it becomes movable", async () => {
    affiliateApi.detail.mockResolvedValue({ ...DETAIL, frozen: 1.5 });
    renderDialog();
    const dialog = await findLoadedDialog();

    const frozen = tile(dialog, "冻结中");
    expect(frozen).toHaveTextContent("$1.50");
    expect(frozen).toHaveTextContent("冻结期结束后自动变成可转");
    expect(
      within(dialog).getByText(
        "新得到的返利要先冻结一段时间，冻结期结束后自动变成可转入。",
      ),
    ).toBeInTheDocument();
  });

  it("lists the invited friends with their rebate and join date", async () => {
    renderDialog();
    const dialog = await findLoadedDialog();

    const alice = within(dialog).getByText("a***@g***.com").closest("li");
    expect(alice).toHaveTextContent("alice");
    expect(alice).toHaveTextContent(`${formatJoinedAt(JOINED, "zh")} 注册`);
    expect(alice).toHaveTextContent("返利 $1.20");
    const bob = within(dialog).getByText("b***@q***.com").closest("li");
    expect(bob).toHaveTextContent("返利 $0.00");
    expect(bob).not.toHaveTextContent("注册");
    expect(within(dialog).getByText("最多列出最近 100 位")).toBeInTheDocument();
  });

  it("says no friend has joined yet", async () => {
    affiliateApi.detail.mockResolvedValue({
      ...DETAIL,
      invitedCount: 0,
      invitees: [],
    });
    renderDialog();
    const dialog = await findLoadedDialog();

    expect(
      within(dialog).getByText(
        "还没有朋友用你的邀请链接注册，把链接发给朋友试试吧。",
      ),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText("最多列出最近 100 位")).toBeNull();
  });

  it("says why the referral data did not load and retries", async () => {
    const user = userEvent.setup();
    affiliateApi.detail
      .mockRejectedValueOnce(badResponse)
      .mockResolvedValue(DETAIL);
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "邀请返利" });

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "邀请返利没加载出来",
    );
    expect(
      within(dialog).getByRole("button", { name: "转入余额" }),
    ).toBeDisabled();

    await user.click(within(dialog).getByRole("button", { name: "重试" }));
    expect(await within(dialog).findByText("ABCDEFGHJKLM")).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("shows $50 unlock progress bar, $200/invitee cap badge, and invitee signup rewards (W-P1-1)", async () => {
    profileApi.get.mockResolvedValue({
      id: 1,
      email: "user@example.com",
      username: "",
      role: "user",
      status: "active",
      balance: 20,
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
      totalRecharged: 20,
      emailBound: true,
      thirdParty: {
        linuxdo: false,
        oidc: false,
        wechat: false,
        dingtalk: false,
      },
    });
    affiliateApi.detail.mockResolvedValue({
      ...DETAIL,
      inviteeSignupBalance: 2,
      inviteeSignupBalanceLimit: 10,
      inviteeSignupBalanceGranted: 3,
      inviteeSignupBalanceRemaining: 7,
      inviteeCoupon: {
        templateId: 5,
        name: "新人券",
        kind: "fixed",
        currency: "CNY",
        minAmount: 100,
        value: 15,
        maxDiscount: 0,
        validDays: 30,
        stackable: true,
      },
      invitees: [
        {
          userId: 7,
          email: "capped@g***.com",
          username: "whale",
          joinedAt: JOINED,
          totalRebate: 200,
        },
        {
          userId: 8,
          email: "normal@q***.com",
          username: "bob",
          joinedAt: null,
          totalRebate: 12,
        },
      ],
    });
    renderDialog();
    const dialog = await findLoadedDialog();

    const progress = await within(dialog).findByTestId(
      "lk-affiliate-unlock-progress",
    );
    expect(progress).toHaveTextContent("好友注册奖励解锁进度");
    expect(progress).not.toHaveTextContent("返利解锁进度");
    expect(progress).toHaveTextContent("还差 $30.00");
    expect(progress).toHaveTextContent("$20.00 / $50.00");
    expect(within(progress).getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "20",
    );
    expect(dialog).toHaveTextContent("你自己的充值返利无此门槛");

    const rewards = within(dialog).getByTestId("lk-affiliate-invitee-rewards");
    expect(rewards).toHaveTextContent("$2.00");
    expect(rewards).toHaveTextContent("剩余 7 个名额");
    expect(rewards).toHaveTextContent("¥100");
    expect(rewards).toHaveTextContent("¥15");

    // $200/invitee cap rule & badge
    expect(dialog).toHaveTextContent("$200.00");
    const cappedRow = within(dialog).getByText("capped@g***.com").closest("li");
    expect(cappedRow).toHaveTextContent("已达上限");
    const normalRow = within(dialog).getByText("normal@q***.com").closest("li");
    expect(normalRow).not.toHaveTextContent("已达上限");
  });

  it("hides $50 invitee-bonus unlock bar when no invitee signup rewards are configured (P1-3)", async () => {
    renderDialog();
    const dialog = await findLoadedDialog();
    expect(
      within(dialog).queryByTestId("lk-affiliate-unlock-progress"),
    ).toBeNull();
    expect(dialog).not.toHaveTextContent("才能获得返利");
  });

  it("blocks duplicate transfer across fast close/reopen for the same user without blocking another user", async () => {
    const user = userEvent.setup();
    let finishTransfer: (value: {
      transferred: number;
      balance: number;
    }) => void = () => undefined;
    affiliateApi.transfer.mockReturnValue(
      new Promise((resolve) => {
        finishTransfer = resolve;
      }),
    );

    const client1 = createTestQueryClient();
    const first = render(
      <QueryClientProvider client={client1}>
        <AffiliateDialog open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    const dialog1 = await findLoadedDialog();
    const confirm1 = await openTransferConfirm(user, dialog1);
    await user.click(
      within(confirm1).getByRole("button", { name: "确认转入" }),
    );
    await waitFor(() => expect(affiliateApi.transfer).toHaveBeenCalledTimes(1));

    // Close/unmount and immediately reopen as the same user while transfer is still in flight
    first.unmount();
    const client2 = createTestQueryClient();
    client2.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "user@example.com", username: "" },
    });
    const second = render(
      <QueryClientProvider client={client2}>
        <AffiliateDialog open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    const dialog2 = await findLoadedDialog();
    expect(
      within(dialog2).getByRole("button", { name: "转入余额" }),
    ).toBeDisabled();
    expect(affiliateApi.transfer).toHaveBeenCalledTimes(1);
    expect(toast.info).not.toHaveBeenCalled();

    // Switching to another user is NOT blocked by user 1's in-flight transfer
    second.unmount();
    const clientOther = createTestQueryClient();
    clientOther.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 2, email: "other@example.com", username: "" },
    });
    relayAccountApi.status.mockResolvedValue({
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 2, email: "other@example.com", username: "" },
    });
    render(
      <QueryClientProvider client={clientOther}>
        <AffiliateDialog open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );
    const dialogOther = await findLoadedDialog();
    expect(
      within(dialogOther).getByRole("button", { name: "转入余额" }),
    ).toBeEnabled();

    // Cleanly settle the in-flight transfer
    finishTransfer({ transferred: 3.2, balance: 53.2 });
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
  });
});
