import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import { notice, readNotice, signedIn } from "./noticeFixtures";

const noticesApi = vi.hoisted(() => ({ list: vi.fn(), markRead: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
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
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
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
