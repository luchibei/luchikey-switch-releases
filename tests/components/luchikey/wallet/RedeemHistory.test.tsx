import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { Page } from "@/lib/api/relayGateway";
import type { RedeemRecord } from "@/lib/api/relayRedeem";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const redeemHistoryApi = vi.hoisted(() => ({ history: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  redeem: vi.fn(),
}));
const copyText = vi.hoisted(() => vi.fn());
const account = vi.hoisted(() => ({ reportError: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayRedeem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayRedeem")>()),
  redeemHistoryApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/clipboard", () => ({ copyText }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
}));
vi.mock("@/lib/toast", () => ({ toast }));
// 兑换框里的抽奖入口由抽奖负责人管（会查抽奖接口）：这里换成空的，只看兑换记录
vi.mock("@/components/luchikey/lottery/LotteryAfterCredit", () => ({
  LotteryAfterCredit: () => null,
}));
vi.mock("@/components/luchikey/lottery/LotteryRechargeHint", () => ({
  LotteryRechargeHint: () => null,
}));

import { RedeemBox } from "@/components/luchikey/wallet/RedeemBox";
import { RedeemHistory } from "@/components/luchikey/wallet/RedeemHistory";

const record = (
  id: number,
  type: string,
  value: number,
  extra: Partial<RedeemRecord> = {},
): RedeemRecord => ({
  id,
  code: `CODE${id}-ABCDEFGHIJKLMNOP`,
  type,
  value,
  status: "used",
  usedAt: "2026-11-24T10:00:00Z",
  validityDays: 0,
  groupName: null,
  notes: null,
  ...extra,
});

const pageOf = (
  items: RedeemRecord[],
  page = 1,
  total = items.length,
  pageSize = 20,
): Page<RedeemRecord> => ({
  items,
  total,
  page,
  pageSize,
  pages: Math.ceil(total / pageSize),
});

const RECORDS = [
  record(1, "balance", 10),
  record(2, "admin_balance", -2.5, { notes: "退款扣回" }),
  record(3, "concurrency", 2),
  record(4, "subscription", 0, { validityDays: 30, groupName: "Claude 标准" }),
  record(5, "invitation", 0),
  record(6, "affiliate_balance", 3.2),
  // 网关以后加的类型：原样显示类型名
  record(7, "lottery_prize", 1),
];

/** 网关回了认不出的内容：不是暂时的错误，查询不自动重试，测试不用等 */
const badResponse = {
  kind: "unexpectedResponse",
  status: 200,
  message: "unexpected body",
};

function renderWithClient(ui: ReactElement) {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      {ui}
    </QueryClientProvider>,
  );
}

/** 按标题（类型名）找到那一条 */
function row(title: string): HTMLElement {
  const item = screen.getByText(title).closest("li");
  if (!item) throw new Error(`no row for ${title}`);
  return item;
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
  relayAccountApi.redeem.mockReset();
  redeemHistoryApi.history.mockReset().mockResolvedValue(pageOf(RECORDS));
  copyText.mockReset().mockResolvedValue(undefined);
  account.reportError.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("RedeemHistory", () => {
  it("says what each code brought in, with signed amounts and a masked code", async () => {
    renderWithClient(<RedeemHistory />);
    await screen.findByText("余额");

    const balance = row("余额");
    expect(balance).toHaveTextContent("+$10.00");
    expect(balance).toHaveTextContent("CODE1-AB…");
    // 完整的兑换码不显示，只能复制
    expect(balance).not.toHaveTextContent("CODE1-ABCDEFGH");

    const admin = row("管理员调整余额");
    // 管理员扣的：真正的减号，红色
    expect(admin).toHaveTextContent("−$2.50");
    expect(admin).toHaveTextContent("备注：退款扣回");
    expect(row("并发")).toHaveTextContent("+2");
    expect(row("订阅 · Claude 标准")).toHaveTextContent("30 天");
    expect(row("返利转入")).toHaveTextContent("+$3.20");
    expect(row("邀请码")).not.toHaveTextContent("$");
    expect(row("lottery_prize")).toHaveTextContent("+1");
    expect(screen.getByText("共 7 条")).toBeInTheDocument();
    expect(redeemHistoryApi.history).toHaveBeenCalledWith(1);
  });

  it("copies the whole code", async () => {
    const user = userEvent.setup();
    redeemHistoryApi.history.mockResolvedValue(
      pageOf([record(1, "balance", 10)]),
    );
    renderWithClient(<RedeemHistory />);

    await user.click(
      await screen.findByRole("button", { name: "复制兑换码 CODE1-AB…" }),
    );
    expect(copyText).toHaveBeenCalledWith("CODE1-ABCDEFGHIJKLMNOP");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("兑换码已复制"),
    );
  });

  it("loads more records page by page", async () => {
    const user = userEvent.setup();
    redeemHistoryApi.history.mockImplementation(async (pageNo: number) =>
      pageNo === 1
        ? pageOf([record(1, "balance", 10), record(2, "balance", 5)], 1, 3, 2)
        : pageOf([record(3, "balance", 1)], 2, 3, 2),
    );
    renderWithClient(<RedeemHistory />);

    expect(await screen.findByText("+$10.00")).toBeInTheDocument();
    expect(screen.queryByText("+$1.00")).toBeNull();
    await user.click(screen.getByRole("button", { name: "加载更多" }));

    expect(await screen.findByText("+$1.00")).toBeInTheDocument();
    expect(redeemHistoryApi.history).toHaveBeenLastCalledWith(2);
    expect(screen.getByText("+$5.00")).toBeInTheDocument();
    // 三条都在了：不再有「加载更多」
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "加载更多" })).toBeNull(),
    );
  });

  it("keeps the loaded records when the next page fails, and loads it on another try", async () => {
    const user = userEvent.setup();
    let failNextPage = true;
    redeemHistoryApi.history.mockImplementation(async (pageNo: number) => {
      if (pageNo === 1) {
        return pageOf(
          [record(1, "balance", 10), record(2, "balance", 5)],
          1,
          3,
          2,
        );
      }
      if (failNextPage) {
        failNextPage = false;
        throw badResponse;
      }
      return pageOf([record(3, "balance", 1)], 2, 3, 2);
    });
    renderWithClient(<RedeemHistory />);

    expect(await screen.findByText("+$10.00")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "加载更多" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "兑换记录没加载出来",
    );
    // 已经取到的照样在；再点「加载更多」就是重试，不另给会重取全部的「重试」
    expect(screen.getByText("+$5.00")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "加载更多" }));
    expect(await screen.findByText("+$1.00")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(redeemHistoryApi.history).toHaveBeenLastCalledWith(2);
  });

  it("says there is nothing yet", async () => {
    redeemHistoryApi.history.mockResolvedValue(pageOf([]));
    renderWithClient(<RedeemHistory />);

    expect(
      await screen.findByText(
        "还没有兑换记录。在上面输入兑换码兑换后，记录会出现在这里。",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/共 \d+ 条/)).toBeNull();
    expect(screen.queryByRole("button", { name: "加载更多" })).toBeNull();
  });

  it("says why the history did not load and retries", async () => {
    const user = userEvent.setup();
    redeemHistoryApi.history
      .mockRejectedValueOnce(badResponse)
      .mockResolvedValue(pageOf([record(1, "balance", 10)]));
    renderWithClient(<RedeemHistory />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "兑换记录没加载出来",
    );
    // 没取到不等于没有记录
    expect(screen.queryByText(/还没有兑换记录/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("+$10.00")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows a freshly redeemed code without a manual refresh", async () => {
    const user = userEvent.setup();
    redeemHistoryApi.history
      .mockResolvedValueOnce(pageOf([record(1, "balance", 10)]))
      .mockResolvedValue(
        pageOf([record(9, "balance", 20), record(1, "balance", 10)]),
      );
    relayAccountApi.redeem.mockResolvedValue({
      type: "balance",
      value: 20,
      validityDays: 0,
      group: null,
    });
    renderWithClient(
      <>
        <RedeemBox />
        <RedeemHistory />
      </>,
    );
    await screen.findByText("+$10.00");

    await user.type(screen.getByLabelText("兑换码"), "NEW-20");
    await user.click(screen.getByRole("button", { name: "兑换" }));

    expect(await screen.findByText("+$20.00")).toBeInTheDocument();
    expect(relayAccountApi.redeem).toHaveBeenCalledWith("NEW-20");
    expect(redeemHistoryApi.history).toHaveBeenCalledTimes(2);
    expect(screen.getByText("共 2 条")).toBeInTheDocument();
  });
});
