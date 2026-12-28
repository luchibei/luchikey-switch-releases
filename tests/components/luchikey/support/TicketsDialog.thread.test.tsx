import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { TicketDetail } from "@/lib/api/relayTickets";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import {
  SIGNED_IN,
  detail,
  message,
  page,
  relayError,
  summary,
  ticket,
} from "./ticketFixtures";

const ticketsApi = vi.hoisted(() => ({
  summary: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  get: vi.fn(),
  reply: vi.fn(),
  close: vi.fn(),
  reopen: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const account = vi.hoisted(() => ({ reportError: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));
const settingsApi = vi.hoisted(() => ({ openExternal: vi.fn() }));
const clipboard = vi.hoisted(() => ({ copyText: vi.fn() }));
const openConsolePath = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/relayTickets", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayTickets")>()),
  ticketsApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/components/luchikey/useOpenRelayConsole", () => ({
  useOpenRelayConsole: () => vi.fn(),
  useOpenRelayConsolePath: () => openConsolePath,
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/lib/api/settings", () => ({ settingsApi }));
vi.mock("@/lib/clipboard", () => clipboard);

import { TicketsDialog } from "@/components/luchikey/support/TicketsDialog";

const IMAGE_URL = "https://img.example.com/a.png";
const BASE = ticket(7, {
  title: "充值没到账",
  status: "replied",
  unread: true,
  messageCount: 2,
});
const FIRST = detail(BASE, [
  message(1, "充值 100 元没到账"),
  message(2, `请提供订单号，截图见 ${IMAGE_URL}，谢谢`, true),
]);

type User = ReturnType<typeof userEvent.setup>;

/** 从列表点进「充值没到账」（不等对话） */
async function clickIntoThread(user: User, onOpenChange = vi.fn()) {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <TicketsDialog open onOpenChange={onOpenChange} prefill={null} />
    </QueryClientProvider>,
  );
  const list = await screen.findByRole("dialog", { name: "我的工单" });
  await user.click(await within(list).findByText("充值没到账"));
  // 顶部先用列表里的那一行：标题马上就是这张工单的
  return screen.findByRole("dialog", { name: "充值没到账" });
}

/** 从列表点进「充值没到账」，等对话取到 */
async function openThread(user: User, onOpenChange = vi.fn()) {
  const thread = await clickIntoThread(user, onOpenChange);
  await within(thread).findByRole("log", { name: "对话记录" });
  return thread;
}

/** 一直不回的请求，测试里自己决定什么时候回 */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  ticketsApi.summary.mockReset().mockResolvedValue(summary());
  ticketsApi.list.mockReset().mockResolvedValue(page([BASE]));
  ticketsApi.get.mockReset().mockResolvedValue(FIRST);
  ticketsApi.reply.mockReset();
  ticketsApi.close.mockReset();
  ticketsApi.reopen.mockReset();
  account.reportError.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  settingsApi.openExternal.mockReset().mockResolvedValue(undefined);
  clipboard.copyText.mockReset().mockResolvedValue(undefined);
  openConsolePath.mockReset().mockResolvedValue(undefined);
});

describe("TicketsDialog thread", () => {
  it("shows the conversation and sends a reply with Ctrl+Enter", async () => {
    const user = userEvent.setup();
    const replied = detail({ ...BASE, status: "pending", messageCount: 3 }, [
      ...FIRST.messages,
      message(3, "订单号 LK123"),
    ]);
    ticketsApi.reply.mockResolvedValue(replied);
    const thread = await openThread(user);
    expect(ticketsApi.get).toHaveBeenCalledWith(7);

    const log = within(thread).getByRole("log", { name: "对话记录" });
    expect(within(log).getByText("充值 100 元没到账")).toBeInTheDocument();
    expect(within(log).getByText("我")).toBeInTheDocument();
    expect(within(log).getByText("客服")).toBeInTheDocument();
    // 消息是纯文本，只有链接能点，用系统浏览器打开
    await user.click(
      within(log).getByRole("button", { name: `在浏览器中打开 ${IMAGE_URL}` }),
    );
    expect(settingsApi.openExternal).toHaveBeenCalledWith(IMAGE_URL);

    await user.click(
      within(thread).getByRole("button", { name: "复制工单号" }),
    );
    expect(clipboard.copyText).toHaveBeenCalledWith("#7");
    expect(toast.success).toHaveBeenCalledWith("工单号已复制");

    const box = within(thread).getByLabelText("回复客服");
    await user.type(box, "订单号 LK123");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() =>
      expect(ticketsApi.reply).toHaveBeenCalledWith(7, "订单号 LK123"),
    );
    expect(await within(log).findByText("订单号 LK123")).toBeInTheDocument();
    expect(box).toHaveValue("");
    await waitFor(() =>
      expect(within(thread).getByText("待处理")).toBeInTheDocument(),
    );
  });

  it("keeps the reply when it could not be sent", async () => {
    const user = userEvent.setup();
    const refusal = relayError("SUPPORT_TICKET_TOO_FAST", "rateLimited", 429);
    ticketsApi.reply.mockRejectedValue(refusal);
    const thread = await openThread(user);

    const box = within(thread).getByLabelText("回复客服");
    await user.type(box, "还没到账");
    await user.click(within(thread).getByRole("button", { name: "发送" }));
    expect(
      await within(thread).findByText("发得太快了，请稍等一分钟再发"),
    ).toBeInTheDocument();
    expect(box).toHaveValue("还没到账");
    expect(
      within(within(thread).getByRole("log")).queryByText("还没到账"),
    ).not.toBeInTheDocument();
    expect(account.reportError).toHaveBeenCalledWith(refusal);
  });

  it("closes a ticket only after confirming, then reopens it", async () => {
    const user = userEvent.setup();
    const closed = detail(
      { ...BASE, status: "closed", closedBy: "user" },
      FIRST.messages,
    );
    const reopened = detail({ ...BASE, status: "pending" }, FIRST.messages);
    ticketsApi.close.mockImplementation(() => {
      ticketsApi.get.mockResolvedValue(closed);
      return Promise.resolve(closed);
    });
    ticketsApi.reopen.mockImplementation(() => {
      ticketsApi.get.mockResolvedValue(reopened);
      return Promise.resolve(reopened);
    });
    const thread = await openThread(user);

    // 「先不关」：什么都不发
    await user.click(within(thread).getByRole("button", { name: "关闭工单" }));
    const confirm = await screen.findByRole("dialog", {
      name: "关闭这张工单？",
    });
    await user.click(within(confirm).getByRole("button", { name: "先不关" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "关闭这张工单？" }),
      ).not.toBeInTheDocument(),
    );
    expect(ticketsApi.close).not.toHaveBeenCalled();

    await user.click(within(thread).getByRole("button", { name: "关闭工单" }));
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "关闭这张工单？" }),
      ).getByRole("button", { name: "关闭工单" }),
    );
    await waitFor(() => expect(ticketsApi.close).toHaveBeenCalledWith(7));
    expect(
      await within(thread).findByText("你已关闭这张工单。"),
    ).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith("工单已关闭");
    expect(within(thread).queryByLabelText("回复客服")).not.toBeInTheDocument();
    expect(
      within(thread).queryByRole("button", { name: "关闭工单" }),
    ).not.toBeInTheDocument();

    // 关闭的回应处理完之前「重新打开」先灰着（同一时间只做一件）
    const reopen = within(thread).getByRole("button", { name: "重新打开" });
    await waitFor(() => expect(reopen).toBeEnabled());
    await user.click(reopen);
    await waitFor(() => expect(ticketsApi.reopen).toHaveBeenCalledWith(7));
    expect(
      await within(thread).findByLabelText("回复客服"),
    ).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith("工单已重新打开");
  });

  it("shows the ticket from the list while the conversation loads", async () => {
    const user = userEvent.setup();
    let deliver: (value: typeof FIRST) => void = () => undefined;
    ticketsApi.get.mockReturnValue(
      new Promise<typeof FIRST>((resolve) => {
        deliver = resolve;
      }),
    );
    const thread = await clickIntoThread(user);
    expect(
      within(thread).getByText(/工单 #7 · API 使用问题/),
    ).toBeInTheDocument();
    expect(within(thread).getByText("已回复")).toBeInTheDocument();
    // 还没取到：没有对话、回复框，也不能关
    expect(within(thread).queryByRole("log")).not.toBeInTheDocument();
    expect(within(thread).queryByLabelText("回复客服")).not.toBeInTheDocument();
    expect(
      within(thread).queryByRole("button", { name: "关闭工单" }),
    ).not.toBeInTheDocument();

    deliver(FIRST);
    expect(
      await within(thread).findByRole("log", { name: "对话记录" }),
    ).toBeInTheDocument();
    expect(within(thread).getByLabelText("回复客服")).toBeInTheDocument();
  });

  it("clears the new-reply mark in the list once the ticket is opened", async () => {
    const user = userEvent.setup();
    const thread = await openThread(user);
    // 回到列表时重新取的那一次先不回：列表先用刚打开过的这张
    ticketsApi.list.mockReturnValue(new Promise(() => undefined));
    await user.click(
      within(thread).getByRole("button", { name: "返回工单列表" }),
    );
    const list = await screen.findByRole("dialog", { name: "我的工单" });
    const title = await within(list).findByText("充值没到账");
    const row = title.closest("li");
    if (!row) throw new Error("no row for 充值没到账");
    expect(within(row).queryByText("有新回复")).not.toBeInTheDocument();
    expect(within(row).getByText("已回复")).toBeInTheDocument();
  });

  it("goes back to the list and keeps the unsent reply for that ticket", async () => {
    const user = userEvent.setup();
    const thread = await openThread(user);
    await user.type(within(thread).getByLabelText("回复客服"), "草稿还在吗");

    await user.click(
      within(thread).getByRole("button", { name: "返回工单列表" }),
    );
    const list = await screen.findByRole("dialog", { name: "我的工单" });
    await user.click(await within(list).findByText("充值没到账"));
    const again = await screen.findByRole("dialog", { name: "充值没到账" });
    expect(within(again).getByLabelText("回复客服")).toHaveValue("草稿还在吗");
  });

  it("goes back to the list on Esc before closing, keeping the reply", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const thread = await openThread(user, onOpenChange);
    await user.type(within(thread).getByLabelText("回复客服"), "Esc 之后还在");

    await user.keyboard("{Escape}");
    const list = await screen.findByRole("dialog", { name: "我的工单" });
    expect(onOpenChange).not.toHaveBeenCalled();
    await user.click(await within(list).findByText("充值没到账"));
    const again = await screen.findByRole("dialog", { name: "充值没到账" });
    expect(within(again).getByLabelText("回复客服")).toHaveValue(
      "Esc 之后还在",
    );

    await user.keyboard("{Escape}");
    await screen.findByRole("dialog", { name: "我的工单" });
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("drops a reply error once the reply is edited", async () => {
    const user = userEvent.setup();
    const thread = await openThread(user);
    const box = within(thread).getByLabelText("回复客服");
    await user.click(box);
    await user.paste("长".repeat(5001));
    await user.click(within(thread).getByRole("button", { name: "发送" }));
    expect(
      await within(thread).findByText("回复最多 5000 字"),
    ).toBeInTheDocument();
    expect(ticketsApi.reply).not.toHaveBeenCalled();

    // 删掉一个字：提示跟着没了（字数也对了）
    await user.type(box, "{Backspace}");
    expect(
      within(thread).queryByText("回复最多 5000 字"),
    ).not.toBeInTheDocument();

    // 发送失败的提示也一样：改了回复就不再显示
    ticketsApi.reply.mockRejectedValue(
      relayError("SUPPORT_TICKET_TOO_FAST", "rateLimited", 429),
    );
    await user.click(within(thread).getByRole("button", { name: "发送" }));
    expect(
      await within(thread).findByText("发得太快了，请稍等一分钟再发"),
    ).toBeInTheDocument();
    await user.type(box, "！");
    expect(
      within(thread).queryByText("发得太快了，请稍等一分钟再发"),
    ).not.toBeInTheDocument();
  });

  it("greys out closing and reopening while a reply is still sending", async () => {
    const user = userEvent.setup();
    const sending = deferred<TicketDetail>();
    ticketsApi.reply.mockReturnValue(sending.promise);
    const thread = await openThread(user);
    await user.type(within(thread).getByLabelText("回复客服"), "还在吗");
    await user.click(within(thread).getByRole("button", { name: "发送" }));
    await waitFor(() =>
      expect(ticketsApi.reply).toHaveBeenCalledWith(7, "还在吗"),
    );
    // 回复还在发：「关闭工单」点了也不会做，所以先灰着
    expect(
      within(thread).getByRole("button", { name: "关闭工单" }),
    ).toBeDisabled();

    // 这时刷新到客服把工单关了：「重新打开」也先灰着，且发送中的乐观气泡不被轮询/刷新冲掉
    ticketsApi.get.mockResolvedValue(
      detail({ ...BASE, status: "closed", closedBy: "admin" }, FIRST.messages),
    );
    await user.click(within(thread).getByRole("button", { name: "刷新" }));
    expect(
      await within(thread).findByText("客服已关闭这张工单。"),
    ).toBeInTheDocument();
    expect(
      within(within(thread).getByRole("log")).getByText("还在吗"),
    ).toBeInTheDocument();
    expect(
      within(within(thread).getByRole("log")).getByText("发送中…"),
    ).toBeInTheDocument();
    const reopen = within(thread).getByRole("button", { name: "重新打开" });
    expect(reopen).toBeDisabled();

    // 回复被拒（工单已关闭）：说出来，「重新打开」能点了
    sending.reject(relayError("SUPPORT_TICKET_CLOSED"));
    expect(
      await within(thread).findByText("这张工单已关闭，重新打开后才能回复"),
    ).toBeInTheDocument();
    await waitFor(() => expect(reopen).toBeEnabled());
    expect(ticketsApi.close).not.toHaveBeenCalled();
    expect(ticketsApi.reopen).not.toHaveBeenCalled();
  });

  it("does not send a reply while the ticket is being closed", async () => {
    const user = userEvent.setup();
    const closing = deferred<TicketDetail>();
    ticketsApi.close.mockReturnValue(closing.promise);
    const thread = await openThread(user);
    await user.click(within(thread).getByRole("button", { name: "关闭工单" }));
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "关闭这张工单？" }),
      ).getByRole("button", { name: "关闭工单" }),
    );
    await waitFor(() => expect(ticketsApi.close).toHaveBeenCalledWith(7));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "关闭这张工单？" }),
      ).not.toBeInTheDocument(),
    );

    // 正在关：「发送」灰着，Ctrl+Enter 也不发；写好的回复留在框里
    const box = within(thread).getByLabelText("回复客服");
    await user.type(box, "等等，还有一个问题");
    expect(within(thread).getByRole("button", { name: "发送" })).toBeDisabled();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(ticketsApi.reply).not.toHaveBeenCalled();
    expect(box).toHaveValue("等等，还有一个问题");

    closing.resolve(
      detail({ ...BASE, status: "closed", closedBy: "user" }, FIRST.messages),
    );
    expect(
      await within(thread).findByText("你已关闭这张工单。"),
    ).toBeInTheDocument();
    expect(ticketsApi.reply).not.toHaveBeenCalled();
  });

  it("persists unsent ticket reply in sessionStorage across close/reopen and clears once sent (P2-6)", async () => {
    window.sessionStorage.clear();
    const user = userEvent.setup();
    const replied = detail({ ...BASE, status: "pending", messageCount: 3 }, [
      ...FIRST.messages,
      message(3, "关窗后不丢的回复"),
    ]);
    ticketsApi.reply.mockResolvedValue(replied);

    const first = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <TicketsDialog
          open
          onOpenChange={vi.fn()}
          prefill={null}
          initialTicketId={7}
          userId={55}
        />
      </QueryClientProvider>,
    );
    const thread1 = await screen.findByRole("dialog", { name: "充值没到账" });
    const box1 = await within(thread1).findByLabelText("回复客服");
    await user.type(box1, "关窗后不丢的回复");
    first.unmount();

    // Reopen fresh TicketsDialog instance for same user -> draft restored!
    const second = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <TicketsDialog
          open
          onOpenChange={vi.fn()}
          prefill={null}
          initialTicketId={7}
          userId={55}
        />
      </QueryClientProvider>,
    );
    const thread2 = await screen.findByRole("dialog", { name: "充值没到账" });
    const box2 = await within(thread2).findByLabelText("回复客服");
    expect(box2).toHaveValue("关窗后不丢的回复");

    // Send clears stored draft
    await user.click(within(thread2).getByRole("button", { name: "发送" }));
    await waitFor(() =>
      expect(ticketsApi.reply).toHaveBeenCalledWith(7, "关窗后不丢的回复"),
    );
    expect(
      window.sessionStorage.getItem("luchikey:ticket-draft:u55:reply:7"),
    ).toBeNull();
    second.unmount();
    window.sessionStorage.clear();
  });

  it("renders attachment chips and opens the web console ticket page without leaking raw attachment URLs", async () => {
    const user = userEvent.setup();
    ticketsApi.get.mockResolvedValue(
      detail(BASE, [
        {
          ...message(1, "请看这张报错截图", true),
          attachments: [
            {
              id: 101,
              ticketId: 7,
              messageId: 1,
              fileName: "screenshot.png",
              contentType: "image/png",
              sizeBytes: 1536,
              url: "/api/v1/support-tickets/attachments/101",
              createdAt: "2026-11-24T10:01:00Z",
            },
          ],
        },
      ]),
    );
    const thread = await openThread(user);
    const attachments = within(thread).getByRole("list", { name: "附件" });
    expect(within(attachments).getByText("screenshot.png")).toBeInTheDocument();
    expect(within(attachments).getByText("1.5 KB")).toBeInTheDocument();

    await user.click(
      within(attachments).getByRole("button", {
        name: "在网页控制台查看附件 screenshot.png",
      }),
    );
    expect(openConsolePath).toHaveBeenCalledWith("/support-tickets/7");
    expect(settingsApi.openExternal).not.toHaveBeenCalled();
  });

  it("shows ban banner, disables reply/reopen when banned, and reflects summary.maxMessageChars", async () => {
    const user = userEvent.setup();
    ticketsApi.summary.mockResolvedValue(
      summary({ banned: true, maxMessageChars: 10000 }),
    );
    const thread = await openThread(user);
    expect(
      await within(thread).findByText(/你的工单提交权限已被停用/),
    ).toBeInTheDocument();
    expect(within(thread).getByLabelText("回复客服")).toBeDisabled();
    expect(within(thread).getByRole("button", { name: "发送" })).toBeDisabled();
    expect(within(thread).getByText("0/10000")).toBeInTheDocument();

    // Closed ticket while banned: reopen is disabled too
    ticketsApi.get.mockResolvedValue(
      detail({ ...BASE, status: "closed", closedBy: "admin" }, FIRST.messages),
    );
    await user.click(within(thread).getByRole("button", { name: "刷新" }));
    expect(
      await within(thread).findByRole("button", { name: "重新打开" }),
    ).toBeDisabled();
  });

  it("allows replying with >5000 chars when summary.maxMessageChars permits it", async () => {
    const user = userEvent.setup();
    const longReply = "长".repeat(6000);
    ticketsApi.summary.mockResolvedValue(summary({ maxMessageChars: 10000 }));
    ticketsApi.reply.mockResolvedValue(
      detail({ ...BASE, status: "pending", messageCount: 3 }, [
        ...FIRST.messages,
        message(3, longReply),
      ]),
    );
    const thread = await openThread(user);
    const box = within(thread).getByLabelText("回复客服");
    await user.click(box);
    await user.paste(longReply);
    expect(await within(thread).findByText("6000/10000")).toBeInTheDocument();
    expect(box).not.toHaveAttribute("aria-invalid");

    await user.click(within(thread).getByRole("button", { name: "发送" }));
    await waitFor(() =>
      expect(ticketsApi.reply).toHaveBeenCalledWith(7, longReply),
    );
  });
});
