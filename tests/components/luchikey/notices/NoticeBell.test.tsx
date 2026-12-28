import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import { notice, readNotice, signedIn } from "./noticeFixtures";

const noticesApi = vi.hoisted(() => ({ list: vi.fn(), markRead: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
// 铃铛和公告里的「待抽奖」读公开设置和奖池
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const lotteryApi = vi.hoisted(() => ({ pools: vi.fn() }));
const lotteryIntent = vi.hoisted(() => ({ openLotteryPage: vi.fn() }));
const account = vi.hoisted(() => ({
  signedIn: true,
  status: undefined as unknown,
  reportError: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("@/lib/api/relayNotices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayNotices")>()),
  noticesApi,
}));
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
vi.mock("@/components/luchikey/lottery/lotteryIntent", () => lotteryIntent);
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { NoticeBell } from "@/components/luchikey/notices/NoticeBell";

function renderBell() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <NoticeBell />
    </QueryClientProvider>,
  );
}

function rowOf(dialog: HTMLElement, title: string): HTMLElement {
  const row = within(dialog).getByText(title).closest("li");
  if (!row) throw new Error(`no row for ${title}`);
  return row;
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  account.signedIn = true;
  account.status = signedIn();
  account.reportError.mockReset();
  relayAccountApi.status.mockReset().mockResolvedValue(signedIn());
  usageApi.publicSettings
    .mockReset()
    .mockResolvedValue({ lotteryEnabled: false });
  lotteryApi.pools.mockReset().mockResolvedValue([]);
  noticesApi.list.mockReset().mockResolvedValue([]);
  noticesApi.markRead.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("NoticeBell", () => {
  it("renders nothing while signed out", () => {
    account.signedIn = false;
    const { container } = renderBell();
    expect(container).toBeEmptyDOMElement();
    expect(noticesApi.list).not.toHaveBeenCalled();
  });

  it("shows the unread count and opens the announcement list", async () => {
    const user = userEvent.setup();
    noticesApi.list.mockResolvedValue([
      notice(3, { title: "春节放假安排" }),
      notice(2, { title: "新模型上线" }),
      readNotice(1, { title: "上个月的公告" }),
    ]);
    renderBell();
    const bell = await screen.findByRole("button", {
      name: "公告，2 条未读",
    });
    expect(screen.getByTestId("lk-notice-badge")).toHaveTextContent("2");

    await user.click(bell);
    const dialog = await screen.findByRole("dialog", { name: "公告" });
    expect(within(dialog).getByText("2 条未读")).toBeInTheDocument();
    const list = within(dialog).getByRole("list", { name: "公告列表" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(
      within(rowOf(dialog, "春节放假安排")).getByText("未读"),
    ).toBeInTheDocument();
    expect(
      within(rowOf(dialog, "上个月的公告")).queryByText("未读"),
    ).not.toBeInTheDocument();
  });

  it("caps the badge at 99+", async () => {
    noticesApi.list.mockResolvedValue(
      Array.from({ length: 120 }, (_, index) => notice(index + 1)),
    );
    renderBell();
    expect(
      await screen.findByRole("button", { name: "公告，120 条未读" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("lk-notice-badge")).toHaveTextContent("99+");
  });

  it("drops the badge once the only unread notice has been read", async () => {
    const user = userEvent.setup();
    noticesApi.list.mockResolvedValue([notice(5, { title: "唯一的新公告" })]);
    renderBell();
    await user.click(
      await screen.findByRole("button", { name: "公告，1 条未读" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "公告" });
    await user.click(
      within(dialog).getByRole("button", { name: /唯一的新公告/ }),
    );
    await screen.findByRole("dialog", { name: "唯一的新公告" });
    await waitFor(() => expect(noticesApi.markRead).toHaveBeenCalledWith(5));

    // 关掉对话框：铃铛上的数字跟着没了（和对话框共用一份缓存）
    await user.keyboard("{Escape}");
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "公告" })).toBeInTheDocument();
    expect(screen.queryByTestId("lk-notice-badge")).not.toBeInTheDocument();
  });

  it("gives focus back to the bell when the list closes", async () => {
    const user = userEvent.setup();
    noticesApi.list.mockResolvedValue([readNotice(6, { title: "读过的公告" })]);
    renderBell();
    const bell = await screen.findByRole("button", { name: "公告" });
    await user.click(bell);
    const dialog = await screen.findByRole("dialog", { name: "公告" });
    await within(dialog).findByText("读过的公告");
    await user.click(
      within(dialog).getByRole("button", { name: "common.close" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    // 不掉到页面最前面：键盘用户接着从铃铛往下走
    await waitFor(() => expect(bell).toHaveFocus());

    // 用 Esc 关掉也一样
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog", { name: "公告" });
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(bell).toHaveFocus());
  });
});

describe("NoticeBell lottery draws", () => {
  // 奖池的形状只取铃铛用到的字段（解析后的 LotteryPool）
  function pools(...available: [number, boolean][]) {
    return available.map(([count, drawEnabled], index) => ({
      id: index + 1,
      name: `池${index + 1}`,
      mode: "single",
      threshold: 10,
      grantEnabled: true,
      drawEnabled,
      sortOrder: index,
      available: count,
      debt: 0,
      progress: 0,
      prizes: [],
      inviteConfig: null,
    }));
  }

  beforeEach(() => {
    usageApi.publicSettings.mockResolvedValue({ lotteryEnabled: true });
  });

  it("shows a draws mark when only draws are waiting", async () => {
    lotteryApi.pools.mockResolvedValue(pools([3, true], [5, false]));
    renderBell();
    expect(
      await screen.findByRole("button", { name: "公告；3 次待抽奖" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("lk-notice-draws-mark")).toBeInTheDocument();
    expect(screen.queryByTestId("lk-notice-badge")).toBeNull();
  });

  it("shows both the top-end unread badge and bottom-start draws mark without colliding (P2-8)", async () => {
    noticesApi.list.mockResolvedValue([notice(3), notice(2)]);
    lotteryApi.pools.mockResolvedValue(pools([3, true]));
    renderBell();
    expect(
      await screen.findByRole("button", {
        name: "公告，2 条未读；3 次待抽奖",
      }),
    ).toBeInTheDocument();
    const unreadBadge = screen.getByTestId("lk-notice-badge");
    const drawsMark = screen.getByTestId("lk-notice-draws-mark");
    expect(unreadBadge).toHaveTextContent("2");
    expect(drawsMark).toBeInTheDocument();
    expect(drawsMark.className).toContain("-bottom-1");
    expect(drawsMark.className).toContain("-start-1.5");
  });

  it.each([
    ["the lottery is off", false, pools([3, true])],
    ["no draws are waiting", true, pools([0, true], [4, false])],
  ])("looks as before when %s", async (_name, lotteryEnabled, list) => {
    usageApi.publicSettings.mockResolvedValue({ lotteryEnabled });
    lotteryApi.pools.mockResolvedValue(list);
    noticesApi.list.mockResolvedValue([notice(1)]);
    renderBell();
    await screen.findByRole("button", { name: "公告，1 条未读" });
    await waitFor(() => expect(usageApi.publicSettings).toHaveBeenCalled());
    if (lotteryEnabled) {
      await waitFor(() => expect(lotteryApi.pools).toHaveBeenCalled());
    }
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(
      screen.getByRole("button", { name: "公告，1 条未读" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("lk-notice-draws-mark")).toBeNull();
  });

  it("leaves focus on the lottery page when a waiting pool is opened", async () => {
    const user = userEvent.setup();
    lotteryApi.pools.mockResolvedValue(pools([3, true]));
    // 抽奖页定位到奖池后把焦点放到卡片标题上（真实页面在下一次渲染之后才放）
    const poolTitle = document.createElement("h2");
    poolTitle.tabIndex = -1;
    document.body.append(poolTitle);
    lotteryIntent.openLotteryPage.mockReset().mockImplementation(() => {
      window.setTimeout(() => poolTitle.focus(), 0);
    });
    renderBell();
    const bell = await screen.findByRole("button", {
      name: "公告；3 次待抽奖",
    });
    await user.click(bell);
    const dialog = await screen.findByRole("dialog", { name: "公告" });
    await user.click(
      await within(dialog).findByRole("button", { name: /池1/ }),
    );
    expect(lotteryIntent.openLotteryPage).toHaveBeenCalledWith(1);
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    // 等关掉后的自动聚焦跑完：不把焦点抢回铃铛
    await act(async () => {
      await new Promise((done) => setTimeout(done, 20));
    });
    expect(poolTitle).toHaveFocus();
    expect(bell).not.toHaveFocus();
    poolTitle.remove();

    // 下一次照常关掉时焦点还是回到铃铛
    await user.click(bell);
    const again = await screen.findByRole("dialog", { name: "公告" });
    await user.click(
      within(again).getByRole("button", { name: "common.close" }),
    );
    await waitFor(() => expect(bell).toHaveFocus());
  });

  it("closes the open notice dialog when switching signed-in accounts", async () => {
    const user = userEvent.setup();
    account.status = { ...(signedIn() as object), user: { id: 1 } };
    const client = createTestQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <NoticeBell />
      </QueryClientProvider>,
    );

    const bell = await screen.findByRole("button", { name: "公告" });
    await user.click(bell);
    expect(
      await screen.findByRole("dialog", { name: "公告" }),
    ).toBeInTheDocument();

    account.status = { ...(signedIn() as object), user: { id: 2 } };
    rerender(
      <QueryClientProvider client={client}>
        <NoticeBell />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "公告" }),
      ).not.toBeInTheDocument(),
    );
  });
});
