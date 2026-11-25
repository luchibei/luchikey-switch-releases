import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { TicketFilter } from "@/lib/api/relayTickets";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import { SIGNED_IN, page, relayError, summary, ticket } from "./ticketFixtures";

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
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { TicketsDialog } from "@/components/luchikey/support/TicketsDialog";

function renderDialog() {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <TicketsDialog open onOpenChange={vi.fn()} prefill={null} />
    </QueryClientProvider>,
  );
}

function rowOf(title: string): HTMLElement {
  const item = screen.getByText(title).closest("li");
  if (!item) throw new Error(`no row for ${title}`);
  return item;
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  ticketsApi.summary.mockReset().mockResolvedValue(summary());
  ticketsApi.list.mockReset().mockResolvedValue(page([]));
  account.reportError.mockReset();
});

describe("TicketsDialog list", () => {
  it("shows unread tickets, loads more and filters by status", async () => {
    const user = userEvent.setup();
    ticketsApi.list.mockImplementation(
      (filter: TicketFilter, pageNo: number) => {
        if (filter === "closed") {
          return Promise.resolve(
            page([ticket(9, { title: "旧的问题", status: "closed" })]),
          );
        }
        return Promise.resolve(
          pageNo === 1
            ? page(
                [
                  ticket(1, {
                    title: "充值没到账",
                    status: "replied",
                    unread: true,
                    messageCount: 3,
                  }),
                  ticket(2, { title: "Key 报 401" }),
                ],
                21,
                1,
              )
            : page([ticket(3, { title: "发票怎么开" })], 21, 2),
        );
      },
    );
    renderDialog();

    const dialog = await screen.findByRole("dialog", { name: "我的工单" });
    await within(dialog).findByText("充值没到账");
    const unread = rowOf("充值没到账");
    expect(within(unread).getByText("有新回复")).toBeInTheDocument();
    expect(within(unread).getByText("已回复")).toBeInTheDocument();
    expect(within(unread).getByText("#1")).toBeInTheDocument();
    expect(within(unread).getByText("API 使用问题")).toBeInTheDocument();
    expect(within(unread).getByText("3 条消息")).toBeInTheDocument();
    const read = rowOf("Key 报 401");
    expect(within(read).queryByText("有新回复")).not.toBeInTheDocument();
    expect(within(read).getByText("待处理")).toBeInTheDocument();
    expect(
      await within(dialog).findByText("未关闭 1 / 最多 5 张"),
    ).toBeInTheDocument();

    // 第一页 20 张、一共 21 张：还有下一页
    await user.click(within(dialog).getByRole("button", { name: "加载更多" }));
    expect(await within(dialog).findByText("发票怎么开")).toBeInTheDocument();
    expect(ticketsApi.list).toHaveBeenCalledWith("all", 2);
    await waitFor(() =>
      expect(
        within(dialog).queryByRole("button", { name: "加载更多" }),
      ).not.toBeInTheDocument(),
    );

    const filters = within(dialog).getByRole("group", {
      name: "按状态筛选工单",
    });
    await user.click(within(filters).getByRole("button", { name: "已关闭" }));
    expect(await within(dialog).findByText("旧的问题")).toBeInTheDocument();
    expect(ticketsApi.list).toHaveBeenCalledWith("closed", 1);
    expect(within(dialog).queryByText("充值没到账")).not.toBeInTheDocument();
    expect(
      within(filters).getByRole("button", { name: "已关闭" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("explains an empty list and an empty filter", async () => {
    const user = userEvent.setup();
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "我的工单" });
    expect(await within(dialog).findByText("还没有工单")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "已回复" }));
    expect(
      await within(dialog).findByText("没有符合这个筛选的工单"),
    ).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "查看全部工单" }),
    );
    expect(await within(dialog).findByText("还没有工单")).toBeInTheDocument();
  });

  it("offers a retry when the list does not load", async () => {
    const user = userEvent.setup();
    ticketsApi.list
      .mockRejectedValueOnce({ kind: "notFound", status: 404, message: "x" })
      .mockResolvedValue(page([ticket(5, { title: "重试后出来了" })]));
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "我的工单" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "工单没加载出来",
    );
    await user.click(within(dialog).getByRole("button", { name: "重试" }));
    expect(await within(dialog).findByText("重试后出来了")).toBeInTheDocument();
  });

  it("says tickets are not open when the gateway turned them off", async () => {
    const disabled = relayError("SUPPORT_TICKET_DISABLED", "forbidden", 403);
    ticketsApi.list.mockRejectedValue(disabled);
    ticketsApi.summary.mockRejectedValue(disabled);
    renderDialog();
    const dialog = await screen.findByRole("dialog", { name: "我的工单" });
    expect(await within(dialog).findByText("工单暂未开放")).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "提交工单" }),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole("group", { name: "按状态筛选工单" }),
    ).not.toBeInTheDocument();
  });
});
