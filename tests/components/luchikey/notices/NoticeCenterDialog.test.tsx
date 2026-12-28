import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import type { Announcement } from "@/lib/api/relayNotices";
import { lotteryQueryKeys } from "@/components/luchikey/lottery/lotteryQueries";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import { lotteryPool } from "./lotteryPools";
import {
  notice,
  pause,
  readNotice,
  relayError,
  signedIn,
} from "./noticeFixtures";

const noticesApi = vi.hoisted(() => ({ list: vi.fn(), markRead: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
// 铃铛和公告里的「待抽奖」读公开设置和奖池
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const lotteryApi = vi.hoisted(() => ({ pools: vi.fn() }));
const lotteryIntent = vi.hoisted(() => ({ openLotteryPage: vi.fn() }));
const account = vi.hoisted(() => ({ signedIn: true, reportError: vi.fn() }));
const copyText = vi.hoisted(() => vi.fn());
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
vi.mock("@/lib/clipboard", () => ({ copyText }));

import { NoticeCenterDialog } from "@/components/luchikey/notices/NoticeCenterDialog";

const NETWORK_TEXT = "连不上 LuchiKey，请检查网络或代理设置";
const READ_AT = "2026-11-25T04:00:00Z";

function renderCenter() {
  const client: QueryClient = createTestQueryClient();
  const onOpenChange = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <NoticeCenterDialog open onOpenChange={onOpenChange} />
    </QueryClientProvider>,
  );
  return { client, onOpenChange };
}

async function findList(): Promise<HTMLElement> {
  const dialog = await screen.findByRole("dialog", { name: "公告" });
  await within(dialog).findByRole("list", { name: "公告列表" });
  return dialog;
}

function rowOf(title: string): HTMLElement {
  const row = screen.getByText(title).closest("li");
  if (!row) throw new Error(`no row for ${title}`);
  return row;
}

function isMarkedUnread(title: string): boolean {
  return within(rowOf(title)).queryByText("未读") !== null;
}

/** 缓存里这一条的已读时间 */
function readAtOf(client: QueryClient, id: number): string | null | undefined {
  return client
    .getQueryData<Announcement[]>(relayQueryKeys.announcements)
    ?.find((item) => item.id === id)?.readAt;
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  account.reportError.mockReset();
  relayAccountApi.status.mockReset().mockResolvedValue(signedIn());
  usageApi.publicSettings
    .mockReset()
    .mockResolvedValue({ lotteryEnabled: false });
  lotteryApi.pools.mockReset().mockResolvedValue([]);
  noticesApi.list.mockReset().mockResolvedValue([]);
  noticesApi.markRead.mockReset().mockResolvedValue(undefined);
  copyText.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("NoticeCenterDialog", () => {
  it("marks a notice read when it is opened and renders its body", async () => {
    const user = userEvent.setup();
    noticesApi.list.mockResolvedValue([
      notice(7, {
        title: "今晚维护",
        content:
          "今晚 **22:00** 维护，详见 [状态页](https://status.example.com)",
      }),
      readNotice(6, { title: "上周的公告" }),
    ]);
    renderCenter();
    const dialog = await findList();
    expect(within(dialog).getByText("1 条未读")).toBeInTheDocument();
    expect(isMarkedUnread("今晚维护")).toBe(true);

    await user.click(within(dialog).getByRole("button", { name: /今晚维护/ }));
    const detail = await screen.findByRole("dialog", { name: "今晚维护" });
    expect(within(detail).getByText("22:00").tagName).toBe("STRONG");
    expect(
      within(detail).getByRole("link", { name: /状态页/ }),
    ).toHaveAttribute("title", "在浏览器中打开：status.example.com");
    await waitFor(() => expect(noticesApi.markRead).toHaveBeenCalledWith(7));

    await user.click(
      within(detail).getByRole("button", { name: "返回公告列表" }),
    );
    await findList();
    await waitFor(() => expect(isMarkedUnread("今晚维护")).toBe(false));
    expect(
      screen.getByText("LuchiKey 发布的系统公告和通知"),
    ).toBeInTheDocument();
    // 读过的不再标
    await user.click(screen.getByRole("button", { name: /上周的公告/ }));
    await screen.findByRole("dialog", { name: "上周的公告" });
    expect(noticesApi.markRead).toHaveBeenCalledTimes(1);
  });

  it("puts a notice back to unread when marking it fails", async () => {
    const user = userEvent.setup();
    const offline = relayError("network");
    noticesApi.list.mockResolvedValue([notice(3, { title: "没标上的公告" })]);
    noticesApi.markRead.mockRejectedValue(offline);
    renderCenter();
    const dialog = await findList();
    await user.click(
      within(dialog).getByRole("button", { name: /没标上的公告/ }),
    );
    await screen.findByRole("dialog", { name: "没标上的公告" });
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(`没标上已读：${NETWORK_TEXT}`),
    );
    expect(account.reportError).toHaveBeenCalledWith(offline);

    await user.click(screen.getByRole("button", { name: "返回公告列表" }));
    await findList();
    await waitFor(() => expect(isMarkedUnread("没标上的公告")).toBe(true));
  });

  it("marks everything read and reports the ones that failed", async () => {
    const user = userEvent.setup();
    noticesApi.list.mockResolvedValue([
      notice(5, { title: "五" }),
      notice(4, { title: "四" }),
      notice(3, { title: "三" }),
      notice(2, { title: "二" }),
      notice(1, { title: "一" }),
      readNotice(9, { title: "早就读过" }),
    ]);
    noticesApi.markRead.mockImplementation((id: number) =>
      id === 3 ? Promise.reject(relayError("network")) : Promise.resolve(),
    );
    renderCenter();
    const dialog = await findList();
    expect(within(dialog).getByText("5 条未读")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "全部已读" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        `1 条没标上已读：${NETWORK_TEXT}`,
      ),
    );
    // 网关没有「全部已读」：每条未读的各标一次，读过的不发
    expect(noticesApi.markRead).toHaveBeenCalledTimes(5);
    expect(noticesApi.markRead).not.toHaveBeenCalledWith(9);
    expect(toast.success).not.toHaveBeenCalled();
    // 没标上的那条改回未读，别的都是已读
    await waitFor(() => expect(isMarkedUnread("三")).toBe(true));
    for (const title of ["五", "四", "二", "一"]) {
      expect(isMarkedUnread(title)).toBe(false);
    }
    expect(await within(dialog).findByText("1 条未读")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "全部已读" }),
      ).toBeEnabled(),
    );
  });

  it("says so when everything was marked read", async () => {
    const user = userEvent.setup();
    noticesApi.list.mockResolvedValue([
      notice(2, { title: "第二条" }),
      notice(1, { title: "第一条" }),
    ]);
    renderCenter();
    const dialog = await findList();
    await user.click(within(dialog).getByRole("button", { name: "全部已读" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("所有公告已标为已读"),
    );
    await waitFor(() =>
      expect(
        within(dialog).queryByRole("button", { name: "全部已读" }),
      ).not.toBeInTheDocument(),
    );
    expect(isMarkedUnread("第一条")).toBe(false);
    expect(isMarkedUnread("第二条")).toBe(false);
  });

  it("keeps notices read when the list refreshes while they are being marked", async () => {
    const user = userEvent.setup();
    // 网关记下了的已读：标的请求回来之前，刷新拿到的还是未读
    const recorded = new Set<number>();
    const finishes: Array<() => void> = [];
    noticesApi.list.mockImplementation(async () => [
      notice(2, { title: "第二条", readAt: recorded.has(2) ? READ_AT : null }),
      notice(1, { title: "第一条", readAt: recorded.has(1) ? READ_AT : null }),
    ]);
    noticesApi.markRead.mockImplementation(
      (id: number) =>
        new Promise<void>((resolve) => {
          finishes.push(() => {
            recorded.add(id);
            resolve();
          });
        }),
    );
    renderCenter();
    const dialog = await findList();
    await user.click(within(dialog).getByRole("button", { name: "全部已读" }));
    await waitFor(() => expect(finishes).toHaveLength(2));

    // 标的过程中点了刷新：两条又成了未读
    await user.click(within(dialog).getByRole("button", { name: "刷新公告" }));
    await waitFor(() => expect(isMarkedUnread("第一条")).toBe(true));
    expect(isMarkedUnread("第二条")).toBe(true);

    await act(async () => {
      for (const finish of finishes) finish();
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("所有公告已标为已读"),
    );
    // 标完了按结果再改一次：都是已读，「全部已读」也收起来了
    await waitFor(() => expect(isMarkedUnread("第一条")).toBe(false));
    expect(isMarkedUnread("第二条")).toBe(false);
    expect(
      within(dialog).getByText("LuchiKey 发布的系统公告和通知"),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(dialog).queryByRole("button", { name: "全部已读" }),
      ).not.toBeInTheDocument(),
    );
  });

  it("fetches the list again when a refresh sent before the mark comes back after it", async () => {
    const user = userEvent.setup();
    const recorded = new Set<number>();
    const serverList = () => [
      notice(4, {
        title: "慢慢标上的公告",
        readAt: recorded.has(4) ? READ_AT : null,
      }),
    ];
    let finishMark = () => {};
    let releaseList = () => {};
    noticesApi.list.mockImplementation(async () => serverList());
    noticesApi.markRead.mockImplementation(
      (id: number) =>
        new Promise<void>((resolve) => {
          finishMark = () => {
            recorded.add(id);
            resolve();
          };
        }),
    );
    const { client } = renderCenter();
    const dialog = await findList();
    await user.click(
      within(dialog).getByRole("button", { name: /慢慢标上的公告/ }),
    );
    await screen.findByRole("dialog", { name: "慢慢标上的公告" });
    await waitFor(() => expect(noticesApi.markRead).toHaveBeenCalledWith(4));

    // 定时刷新在标的时候发出去，标完了才回来（回来的是网关记下之前的样子）
    noticesApi.list.mockImplementationOnce(() => {
      const before = serverList();
      return new Promise((resolve) => {
        releaseList = () => resolve(before);
      });
    });
    void client.refetchQueries({ queryKey: relayQueryKeys.announcements });
    await waitFor(() => expect(noticesApi.list).toHaveBeenCalledTimes(2));

    await act(async () => finishMark());
    // 标完了：缓存里改成已读，并且重新取一次，不等那个旧的
    await waitFor(() => expect(noticesApi.list).toHaveBeenCalledTimes(3));
    await act(async () => releaseList());
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await pause(20);
    expect(readAtOf(client, 4)).toEqual(expect.any(String));
  });

  it("filters to unread only and keeps the one just read in view", async () => {
    const user = userEvent.setup();
    noticesApi.list.mockResolvedValue([
      notice(2, { title: "没读的" }),
      readNotice(1, { title: "读过的" }),
    ]);
    renderCenter();
    const dialog = await findList();
    const filter = within(dialog).getByRole("button", { name: "只看未读" });
    await user.click(filter);
    expect(filter).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).queryByText("读过的")).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: /没读的/ }));
    await user.click(
      await screen.findByRole("button", { name: "返回公告列表" }),
    );
    // 刚读的这条留在眼前（不会一读就从「只看未读」里消失）
    await findList();
    expect(screen.getByText("没读的")).toBeInTheDocument();
    await waitFor(() => expect(isMarkedUnread("没读的")).toBe(false));
    // 焦点回到刚才那一行
    expect(screen.getByRole("button", { name: /没读的/ })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "只看未读" }));
    expect(screen.getByText("读过的")).toBeInTheDocument();
  });

  it("offers the full list when nothing is unread", async () => {
    const user = userEvent.setup();
    noticesApi.list.mockResolvedValue([readNotice(1, { title: "读过的" })]);
    renderCenter();
    const dialog = await findList();
    await user.click(within(dialog).getByRole("button", { name: "只看未读" }));
    expect(within(dialog).getByText("没有未读公告")).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "查看全部公告" }),
    );
    expect(within(dialog).getByText("读过的")).toBeInTheDocument();
  });

  it("steps through notices and goes back to the list on Escape before closing", async () => {
    const user = userEvent.setup();
    noticesApi.list.mockResolvedValue([
      notice(2, { title: "较新的" }),
      notice(1, { title: "较早的" }),
    ]);
    const { onOpenChange } = renderCenter();
    const dialog = await findList();
    await user.click(within(dialog).getByRole("button", { name: /较新的/ }));
    const detail = await screen.findByRole("dialog", { name: "较新的" });
    expect(
      within(detail).getByRole("button", { name: "上一条" }),
    ).toBeDisabled();
    await user.click(within(detail).getByRole("button", { name: "下一条" }));
    await screen.findByRole("dialog", { name: "较早的" });
    await waitFor(() => expect(noticesApi.markRead).toHaveBeenCalledWith(1));
    expect(noticesApi.markRead).toHaveBeenCalledWith(2);

    await user.keyboard("{Escape}");
    await findList();
    expect(onOpenChange).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("copies the text that is shown, not the Markdown source", async () => {
    const user = userEvent.setup();
    noticesApi.list.mockResolvedValue([
      readNotice(12, {
        title: "维护通知",
        content:
          "**今晚维护**<br>详见 [状态页](https://status.example) 和 `luchikey doctor`",
      }),
    ]);
    renderCenter();
    const dialog = await findList();
    await user.click(within(dialog).getByRole("button", { name: /维护通知/ }));
    const detail = await screen.findByRole("dialog", { name: "维护通知" });
    await user.click(within(detail).getByRole("button", { name: "复制全文" }));
    // 没有 **、<br> 和 [文字](地址) 的写法；链接写成「文字 (地址)」
    expect(copyText).toHaveBeenCalledWith(
      "维护通知\n\n今晚维护\n详见 状态页 (https://status.example/) 和 luchikey doctor",
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("已复制公告全文"),
    );
  });

  it("says a notice was taken down when it disappears while open", async () => {
    const user = userEvent.setup();
    noticesApi.list.mockResolvedValue([notice(8, { title: "限时活动" })]);
    const { client } = renderCenter();
    const dialog = await findList();
    await user.click(within(dialog).getByRole("button", { name: /限时活动/ }));
    await screen.findByRole("dialog", { name: "限时活动" });

    // 刷新后网关不再给这一条（到期下线了）
    client.setQueryData(relayQueryKeys.announcements, []);
    expect(
      await screen.findByRole("dialog", { name: "公告已下线" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("这条公告已经过期或下线，返回列表看看别的吧"),
    ).toBeInTheDocument();

    // 返回空列表时焦点应落在对话框内的兜底容器，而不掉回 document.body
    await user.click(screen.getByRole("button", { name: "返回公告列表" }));
    const listDialog = await screen.findByRole("dialog", { name: "公告" });
    expect(within(listDialog).getByText("暂无公告")).toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(listDialog.contains(document.activeElement)).toBe(true);
  });

  it("shows an empty state", async () => {
    renderCenter();
    const dialog = await screen.findByRole("dialog", { name: "公告" });
    expect(await within(dialog).findByText("暂无公告")).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "只看未读" }),
    ).not.toBeInTheDocument();
  });

  it("explains a failed load and retries", async () => {
    const user = userEvent.setup();
    noticesApi.list
      .mockRejectedValueOnce(relayError("unexpectedResponse"))
      .mockResolvedValue([notice(1, { title: "重试后出来了" })]);
    renderCenter();
    const dialog = await screen.findByRole("dialog", { name: "公告" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "公告没加载出来：LuchiKey 返回了无法识别的内容，请更新到最新版本",
    );
    await user.click(within(dialog).getByRole("button", { name: "重试" }));
    expect(await within(dialog).findByText("重试后出来了")).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("NoticeCenterDialog lottery section", () => {
  function renderWith(client: QueryClient) {
    const onOpenChange = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <NoticeCenterDialog open onOpenChange={onOpenChange} />
      </QueryClientProvider>,
    );
    return onOpenChange;
  }

  beforeEach(() => {
    usageApi.publicSettings.mockResolvedValue({ lotteryEnabled: true });
    lotteryApi.pools.mockResolvedValue([
      lotteryPool({ id: 4, name: "四号池" }),
    ]);
  });

  it("shows the waiting draws above the empty state and closes before jumping", async () => {
    const onOpenChange = renderWith(createTestQueryClient());
    const dialog = await screen.findByRole("dialog", { name: "公告" });
    const section = await within(dialog).findByRole("region", {
      name: "待抽奖",
    });
    const empty = within(dialog).getByText("暂无公告");
    expect(
      section.compareDocumentPosition(empty) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await userEvent.click(
      within(section).getByRole("button", { name: /四号池/ }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(lotteryIntent.openLotteryPage).toHaveBeenCalledWith(4);
  });

  it("refreshes the pools on open only when they are older than a minute", async () => {
    const stale = createTestQueryClient();
    stale.setQueryData(lotteryQueryKeys.pools, [lotteryPool()], {
      updatedAt: Date.now() - 61_000,
    });
    const invalidateStale = vi.spyOn(stale, "invalidateQueries");
    renderWith(stale);
    await screen.findByRole("dialog", { name: "公告" });
    await waitFor(() =>
      expect(invalidateStale).toHaveBeenCalledWith({
        queryKey: lotteryQueryKeys.pools,
      }),
    );
  });

  it("leaves fresh pools alone", async () => {
    const fresh = createTestQueryClient();
    fresh.setQueryData(lotteryQueryKeys.pools, [lotteryPool()], {
      updatedAt: Date.now() - 10_000,
    });
    const invalidateFresh = vi.spyOn(fresh, "invalidateQueries");
    renderWith(fresh);
    const dialog = await screen.findByRole("dialog", { name: "公告" });
    await within(dialog).findByRole("region", { name: "待抽奖" });
    expect(invalidateFresh).not.toHaveBeenCalledWith({
      queryKey: lotteryQueryKeys.pools,
    });
  });
});
