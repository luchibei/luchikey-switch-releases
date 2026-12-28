import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { TicketPrefill } from "@/components/luchikey/support/ticketDraft";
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
vi.mock("@/lib/toast", () => ({ toast }));

import { TicketsDialog } from "@/components/luchikey/support/TicketsDialog";

const PASTED_KEY = "sk-abcdefghijklmnopqrstuvwx";
const ORDER_PREFILL: TicketPrefill = {
  title: "订单 #12 问题反馈",
  body: "订单 ID: #12",
};

function renderDialog(prefill: TicketPrefill | null = null) {
  const onOpenChange = vi.fn();
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <TicketsDialog open onOpenChange={onOpenChange} prefill={prefill} />
    </QueryClientProvider>,
  );
  return { onOpenChange };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  ticketsApi.summary.mockReset().mockResolvedValue(summary());
  ticketsApi.list.mockReset().mockResolvedValue(page([]));
  ticketsApi.create.mockReset();
  ticketsApi.get.mockReset();
  account.reportError.mockReset();
  toast.success.mockReset();
});

describe("TicketsDialog create", () => {
  it("checks the form, warns about a pasted key and opens the new ticket", async () => {
    const user = userEvent.setup();
    ticketsApi.summary.mockResolvedValue(
      summary({ notice: "提交前先看常见问题 https://docs.example.com/faq" }),
    );
    const created = detail(
      ticket(42, { title: "Key 突然 401", category: "API 使用问题" }),
      [message(1, `用 ${PASTED_KEY} 调用报 401`)],
    );
    ticketsApi.create.mockResolvedValue(created);
    ticketsApi.get.mockResolvedValue(created);
    renderDialog();

    const list = await screen.findByRole("dialog", { name: "我的工单" });
    await user.click(within(list).getByRole("button", { name: "提交工单" }));
    const form = await screen.findByRole("dialog", { name: "提交工单" });
    // 管理员的提交须知在最前面，里面的链接能点
    expect(
      await within(form).findByText(/提交前先看常见问题/),
    ).toBeInTheDocument();
    expect(
      within(form).getByRole("button", {
        name: "在浏览器中打开 https://docs.example.com/faq",
      }),
    ).toBeInTheDocument();
    expect(
      within(form).getByText("不要在工单里填写 API Key 原文、密码或验证码"),
    ).toBeInTheDocument();

    // 什么都没填：分类（网关配了分类）、标题、正文都要
    await user.click(within(form).getByRole("button", { name: "提交" }));
    expect(within(form).getByText("请选择分类")).toBeInTheDocument();
    expect(within(form).getByText("请填写标题")).toBeInTheDocument();
    expect(within(form).getByText("请填写详细描述")).toBeInTheDocument();
    expect(ticketsApi.create).not.toHaveBeenCalled();

    await user.click(
      within(form).getByRole("button", { name: "API 使用问题" }),
    );
    await user.type(within(form).getByLabelText("标题"), "Key 突然 401");
    await user.type(
      within(form).getByLabelText("详细描述"),
      `用 ${PASTED_KEY} 调用报 401`,
    );
    expect(within(form).queryByText("请选择分类")).not.toBeInTheDocument();
    // 像是贴了 Key：提醒，但不拦
    expect(
      within(form).getByText(/内容里好像有 API Key 或登录令牌/),
    ).toBeInTheDocument();

    await user.click(within(form).getByRole("button", { name: "提交" }));
    await waitFor(() =>
      expect(ticketsApi.create).toHaveBeenCalledWith({
        category: "API 使用问题",
        title: "Key 突然 401",
        body: `用 ${PASTED_KEY} 调用报 401`,
      }),
    );
    expect(toast.success).toHaveBeenCalledWith("工单已提交");
    // 直接进新工单的对话（用提交的回应，不用等再取一次）
    const thread = await screen.findByRole("dialog", { name: "Key 突然 401" });
    expect(
      within(thread).getByText(/工单 #42 · API 使用问题/),
    ).toBeInTheDocument();
    expect(within(thread).getByLabelText("回复客服")).toBeInTheDocument();
  });

  it("opens straight to a prefilled form with the matching category chosen", async () => {
    const prefill: TicketPrefill = {
      title: "请求异常排查：gpt-5（502）",
      body: "模型: gpt-5\n状态码: 502\n\n请补充：你在做什么、期望的结果是什么",
      // 不分大小写对上网关的「API 使用问题」
      category: "api 使用问题",
    };
    renderDialog(prefill);
    const form = await screen.findByRole("dialog", { name: "提交工单" });
    expect(within(form).getByLabelText("标题")).toHaveValue(prefill.title);
    expect(within(form).getByLabelText("详细描述")).toHaveValue(prefill.body);
    expect(
      await within(form).findByRole("button", { name: "API 使用问题" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(form).getByRole("button", { name: "账户与充值" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(ticketsApi.list).not.toHaveBeenCalled();
  });

  it("does not submit while the open-ticket limit is reached", async () => {
    ticketsApi.summary.mockResolvedValue(summary({ openCount: 5, maxOpen: 5 }));
    renderDialog({ title: "订单 #12 问题反馈", body: "订单 ID: #12" });
    const form = await screen.findByRole("dialog", { name: "提交工单" });
    expect(
      await within(form).findByText(
        "你已有 5 张未关闭的工单（最多 5 张）。先关闭已经解决的，再提交新的。",
      ),
    ).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "提交" })).toBeDisabled();
    expect(ticketsApi.create).not.toHaveBeenCalled();
  });

  it("explains a gateway refusal in plain words", async () => {
    const user = userEvent.setup();
    // 网关没配分类：不显示分类，也不要求选
    ticketsApi.summary.mockResolvedValue(summary({ categories: [] }));
    const refusal = relayError("SUPPORT_TICKET_TOO_MANY_OPEN");
    ticketsApi.create.mockRejectedValue(refusal);
    renderDialog({ title: "订单 #12 问题反馈", body: "订单 ID: #12" });
    const form = await screen.findByRole("dialog", { name: "提交工单" });
    const submit = within(form).getByRole("button", { name: "提交" });
    await waitFor(() => expect(submit).toBeEnabled());
    expect(
      within(form).queryByRole("group", { name: "分类" }),
    ).not.toBeInTheDocument();

    await user.click(submit);
    expect(
      await within(form).findByText(
        "未关闭的工单已达上限（最多 5 张），请先关闭已经解决的工单",
      ),
    ).toBeInTheDocument();
    expect(ticketsApi.create).toHaveBeenCalledWith({
      category: "",
      title: "订单 #12 问题反馈",
      body: "订单 ID: #12",
    });
    expect(account.reportError).toHaveBeenCalledWith(refusal);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("does not submit before the categories have loaded", async () => {
    const user = userEvent.setup();
    // 概况被限流（不重试）：不知道要不要选分类，发出去会被网关当成「分类有变动」拒掉
    ticketsApi.summary.mockRejectedValue(
      relayError("RATE_LIMITED", "rateLimited", 429),
    );
    renderDialog(ORDER_PREFILL);
    const form = await screen.findByRole("dialog", { name: "提交工单" });
    expect(
      await within(form).findByText(/提交须知和分类没加载出来/),
    ).toBeInTheDocument();
    const submit = within(form).getByRole("button", { name: "提交" });
    expect(submit).toBeDisabled();
    // Ctrl+Enter 也不发
    await user.click(within(form).getByLabelText("详细描述"));
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(ticketsApi.create).not.toHaveBeenCalled();

    // 「重试」取到了：分类出来，能提交了
    ticketsApi.summary.mockResolvedValue(summary());
    await user.click(within(form).getByRole("button", { name: "重试" }));
    expect(
      await within(form).findByRole("group", { name: "分类" }),
    ).toBeInTheDocument();
    expect(submit).toBeEnabled();
    expect(
      within(form).queryByText(/提交须知和分类没加载出来/),
    ).not.toBeInTheDocument();
  });

  it("stays on the form while a slow submit runs, so the ticket is sent once", async () => {
    const user = userEvent.setup();
    ticketsApi.summary.mockResolvedValue(summary({ categories: [] }));
    const created = detail(ticket(43, { title: ORDER_PREFILL.title }), [
      message(1, ORDER_PREFILL.body),
    ]);
    let finish: (value: TicketDetail) => void = () => undefined;
    ticketsApi.create.mockReturnValue(
      new Promise<TicketDetail>((resolve) => {
        finish = resolve;
      }),
    );
    ticketsApi.get.mockResolvedValue(created);
    const { onOpenChange } = renderDialog(ORDER_PREFILL);
    const form = await screen.findByRole("dialog", { name: "提交工单" });
    const submit = within(form).getByRole("button", { name: "提交" });
    await waitFor(() => expect(submit).toBeEnabled());

    await user.click(submit);
    expect(ticketsApi.create).toHaveBeenCalledTimes(1);
    // 提交中：回不到列表（回去再点「提交工单」会再发一次），Esc 也留在这一页
    expect(submit).toBeDisabled();
    expect(
      within(form).getByRole("button", { name: "返回工单列表" }),
    ).toBeDisabled();
    await user.click(within(form).getByLabelText("详细描述"));
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("dialog", { name: "提交工单" }),
    ).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(ticketsApi.create).toHaveBeenCalledTimes(1);

    // 提交成功：进新工单的对话
    finish(created);
    expect(
      await screen.findByRole("dialog", { name: ORDER_PREFILL.title }),
    ).toBeInTheDocument();
    expect(ticketsApi.create).toHaveBeenCalledTimes(1);
  });

  it("goes back to the list on Esc and keeps what was typed", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();
    const list = await screen.findByRole("dialog", { name: "我的工单" });
    await user.click(within(list).getByRole("button", { name: "提交工单" }));
    const form = await screen.findByRole("dialog", { name: "提交工单" });
    await user.type(within(form).getByLabelText("标题"), "还没写完");

    // Esc：先回到列表，对话框不关
    await user.keyboard("{Escape}");
    const back = await screen.findByRole("dialog", { name: "我的工单" });
    expect(onOpenChange).not.toHaveBeenCalled();
    await user.click(within(back).getByRole("button", { name: "提交工单" }));
    const again = await screen.findByRole("dialog", { name: "提交工单" });
    expect(within(again).getByLabelText("标题")).toHaveValue("还没写完");

    // 列表里再按 Esc 才关掉
    await user.keyboard("{Escape}");
    await screen.findByRole("dialog", { name: "我的工单" });
    expect(onOpenChange).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("ignores Escape while IME composition is active", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();
    const list = await screen.findByRole("dialog", { name: "我的工单" });
    await user.click(within(list).getByRole("button", { name: "提交工单" }));
    const form = await screen.findByRole("dialog", { name: "提交工单" });
    const titleInput = within(form).getByLabelText("标题");

    fireEvent.keyDown(titleInput, {
      key: "Escape",
      keyCode: 229,
      isComposing: true,
    });
    expect(
      screen.getByRole("dialog", { name: "提交工单" }),
    ).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("persists unsent create draft in sessionStorage per userId across dialog close/reopen and clears on submit (P2-6)", async () => {
    window.sessionStorage.clear();
    const user = userEvent.setup();
    ticketsApi.summary.mockResolvedValue(summary({ categories: [] }));
    const created = detail(ticket(88, { title: "持久化标题" }), [
      message(1, "持久化正文"),
    ]);
    ticketsApi.create.mockResolvedValue(created);
    ticketsApi.get.mockResolvedValue(created);

    const first = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <TicketsDialog open onOpenChange={vi.fn()} prefill={null} userId={99} />
      </QueryClientProvider>,
    );
    const list1 = await screen.findByRole("dialog", { name: "我的工单" });
    await user.click(within(list1).getByRole("button", { name: "提交工单" }));
    const form1 = await screen.findByRole("dialog", { name: "提交工单" });
    await user.type(within(form1).getByLabelText("标题"), "持久化标题");
    await user.type(within(form1).getByLabelText("详细描述"), "持久化正文");
    first.unmount();

    // Reopen fresh dialog instance (simulates SupportCenter incrementing session key)
    const second = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <TicketsDialog open onOpenChange={vi.fn()} prefill={null} userId={99} />
      </QueryClientProvider>,
    );
    const list2 = await screen.findByRole("dialog", { name: "我的工单" });
    await user.click(within(list2).getByRole("button", { name: "提交工单" }));
    const form2 = await screen.findByRole("dialog", { name: "提交工单" });
    expect(within(form2).getByLabelText("标题")).toHaveValue("持久化标题");
    expect(within(form2).getByLabelText("详细描述")).toHaveValue("持久化正文");

    // Different userId is isolated and does NOT see user 99's draft
    second.unmount();
    const otherUser = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <TicketsDialog
          open
          onOpenChange={vi.fn()}
          prefill={null}
          userId={100}
        />
      </QueryClientProvider>,
    );
    const listOther = await screen.findByRole("dialog", { name: "我的工单" });
    await user.click(
      within(listOther).getByRole("button", { name: "提交工单" }),
    );
    const formOther = await screen.findByRole("dialog", { name: "提交工单" });
    expect(within(formOther).getByLabelText("标题")).toHaveValue("");
    otherUser.unmount();

    // Submitting clears user 99's saved draft
    const third = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <TicketsDialog open onOpenChange={vi.fn()} prefill={null} userId={99} />
      </QueryClientProvider>,
    );
    const list3 = await screen.findByRole("dialog", { name: "我的工单" });
    await user.click(within(list3).getByRole("button", { name: "提交工单" }));
    const form3 = await screen.findByRole("dialog", { name: "提交工单" });
    await waitFor(() =>
      expect(within(form3).getByRole("button", { name: "提交" })).toBeEnabled(),
    );
    await user.click(within(form3).getByRole("button", { name: "提交" }));
    await screen.findByRole("dialog", { name: "持久化标题" });
    third.unmount();

    expect(
      window.sessionStorage.getItem("luchikey:ticket-draft:u99:create"),
    ).toBeNull();
    window.sessionStorage.clear();
  });

  it("shows ban banner and blocks submit when permanently or temporarily banned", async () => {
    const user = userEvent.setup();
    ticketsApi.summary.mockResolvedValue(summary({ banned: true }));
    const first = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <TicketsDialog open onOpenChange={vi.fn()} prefill={ORDER_PREFILL} />
      </QueryClientProvider>,
    );
    const form = await screen.findByRole("dialog", { name: "提交工单" });
    expect(
      await within(form).findByText(/你的工单提交权限已被停用/),
    ).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "提交" })).toBeDisabled();
    await user.click(within(form).getByLabelText("详细描述"));
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(ticketsApi.create).not.toHaveBeenCalled();
    first.unmount();

    const future = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
    ticketsApi.summary.mockResolvedValue(
      summary({ banned: false, tempBannedUntil: future }),
    );
    const second = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <TicketsDialog open onOpenChange={vi.fn()} prefill={ORDER_PREFILL} />
      </QueryClientProvider>,
    );
    const tempForm = await screen.findByRole("dialog", { name: "提交工单" });
    expect(
      await within(tempForm).findByText(/你已被临时禁止提交工单/),
    ).toBeInTheDocument();
    expect(
      within(tempForm).getByRole("button", { name: "提交" }),
    ).toBeDisabled();
    second.unmount();

    // Expired temp ban lets the user submit normally
    const past = new Date(Date.now() - 60_000).toISOString();
    ticketsApi.summary.mockResolvedValue(
      summary({ categories: [], banned: false, tempBannedUntil: past }),
    );
    renderDialog(ORDER_PREFILL);
    const okForm = await screen.findByRole("dialog", { name: "提交工单" });
    await waitFor(() =>
      expect(
        within(okForm).getByRole("button", { name: "提交" }),
      ).toBeEnabled(),
    );
    expect(
      within(okForm).queryByText(/你已被临时禁止提交工单/),
    ).not.toBeInTheDocument();
  });

  it("uses summary.maxMessageChars for counter and allows bodies over 5000 chars", async () => {
    const user = userEvent.setup();
    const longBody = "长".repeat(6000);
    ticketsApi.summary.mockResolvedValue(
      summary({ categories: [], maxMessageChars: 10000 }),
    );
    const created = detail(ticket(91, { title: "超长工单" }), [
      message(1, longBody),
    ]);
    ticketsApi.create.mockResolvedValue(created);
    ticketsApi.get.mockResolvedValue(created);

    renderDialog({ title: "超长工单", body: longBody });
    const form = await screen.findByRole("dialog", { name: "提交工单" });
    expect(await within(form).findByText("6000/10000")).toBeInTheDocument();
    const submit = within(form).getByRole("button", { name: "提交" });
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);

    await waitFor(() =>
      expect(ticketsApi.create).toHaveBeenCalledWith({
        category: "",
        title: "超长工单",
        body: longBody,
      }),
    );
  });
});
