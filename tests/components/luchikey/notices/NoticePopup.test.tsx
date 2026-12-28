import { useState, type ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import {
  notice,
  pause,
  readNotice,
  relayError,
  signedIn,
} from "./noticeFixtures";

const noticesApi = vi.hoisted(() => ({ list: vi.fn(), markRead: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const profileApi = vi.hoisted(() => ({ get: vi.fn() }));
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
vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  profileApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));
// 不等真实的 1.5 秒：马上弹，别的对话框开着时每 20 毫秒再看一次
vi.mock("@/components/luchikey/notices/popupTiming", () => ({
  FIRST_POPUP_DELAY_MS: 0,
  NEXT_POPUP_DELAY_MS: 0,
  POPUP_IDLE_MS: 0,
  POPUP_RECHECK_MS: 20,
}));

import { NoticePopup } from "@/components/luchikey/notices/NoticePopup";
import {
  deferPopupsThisSession,
  resetPopupDeferForTest,
} from "@/components/luchikey/notices/noticeSession";

/** 「这次运行里弹过的」记在内存里、按账号分：每个用例用自己的账号，互不影响 */
function signInAs(userId: number) {
  account.signedIn = true;
  account.status = signedIn(userId);
  relayAccountApi.status.mockResolvedValue(signedIn(userId));
}

function renderPopup(extra?: ReactNode) {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <NoticePopup />
      {extra}
    </QueryClientProvider>,
  );
}

/** 正在打字的地方：输入框、文本框、下拉框、可编辑的区域（种类、账号、元素） */
const TYPING_FIELDS: Array<[string, number, ReactNode]> = [
  ["input", 105, <input data-testid="field" aria-label="名称" />],
  ["textarea", 106, <textarea data-testid="field" aria-label="备注" />],
  [
    "select",
    107,
    <select data-testid="field" aria-label="分组">
      <option>默认</option>
    </select>,
  ],
  [
    "contenteditable",
    108,
    <div
      data-testid="field"
      tabIndex={0}
      contentEditable
      suppressContentEditableWarning
    />,
  ],
];

/** 开着的另一个对话框（比如充值）：点「关掉」才关 */
function OtherDialog() {
  const [open, setOpen] = useState(true);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogTitle>充值</DialogTitle>
        <DialogDescription>正在充值</DialogDescription>
        <button type="button" onClick={() => setOpen(false)}>
          关掉
        </button>
      </DialogContent>
    </Dialog>
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  account.reportError.mockReset();
  relayAccountApi.status.mockReset();
  profileApi.get.mockReset().mockResolvedValue({
    id: 1,
    email: "user@example.com",
    username: "",
    role: "user",
    status: "active",
    balance: 0,
    concurrency: 1,
    createdAt: "2026-01-01T00:00:00Z",
    avatarUrl: null,
    balanceNotify: {
      enabled: true,
      thresholdType: "fixed",
      threshold: null,
      extraEmails: [],
    },
    totalRecharged: 0,
    emailBound: true,
    thirdParty: { linuxdo: false, oidc: false, wechat: false, dingtalk: false },
  });
  noticesApi.list.mockReset().mockResolvedValue([]);
  noticesApi.markRead.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("NoticePopup", () => {
  it("caps auto-popups at 1 per session; later just closes without chaining the next notice", async () => {
    const user = userEvent.setup();
    signInAs(101);
    noticesApi.list.mockResolvedValue([
      notice(1, { title: "第一条弹窗", popup: true, content: "**请注意**" }),
      notice(2, { title: "第二条弹窗", popup: true }),
      notice(3, { title: "不弹的公告" }),
      readNotice(4, { title: "读过的弹窗", popup: true }),
    ]);
    renderPopup();

    const first = await screen.findByRole("dialog", { name: "第一条弹窗" });
    expect(within(first).getByText("请注意").tagName).toBe("STRONG");
    expect(
      within(first).getByText(/另有 1 条未读公告，可在右上角铃铛查看/),
    ).toBeInTheDocument();
    // 焦点在「稍后再看」上：它只是关掉（不落在「我知道了」和正文的链接上）
    await waitFor(() =>
      expect(
        within(first).getByRole("button", { name: "稍后再看" }),
      ).toHaveFocus(),
    );
    // 一次只弹一条
    await pause(40);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);

    await user.click(within(first).getByRole("button", { name: "稍后再看" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(noticesApi.markRead).not.toHaveBeenCalled();
    // 同一会话内最多自动弹 1 条：第二条留在铃铛红点，不再连环弹出
    await pause(60);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("marks a notice read on got it and stops auto-popups for the rest of the session", async () => {
    const user = userEvent.setup();
    signInAs(102);
    noticesApi.list.mockResolvedValue([
      notice(11, { title: "需要确认的弹窗", popup: true }),
      notice(12, { title: "第二条留到铃铛", popup: true }),
    ]);
    const { unmount } = renderPopup();
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "需要确认的弹窗" }),
      ).getByRole("button", { name: "我知道了" }),
    );
    await waitFor(() => expect(noticesApi.markRead).toHaveBeenCalledWith(11));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    unmount();

    // 同一个账号在同一运行会话内已达到 1 次自动弹窗上限，不再弹新的自动弹窗
    noticesApi.list.mockResolvedValue([
      notice(12, { title: "第二条留到铃铛", popup: true }),
      notice(13, { title: "新来的弹窗", popup: true }),
    ]);
    renderPopup();
    await waitFor(() => expect(noticesApi.list).toHaveBeenCalledTimes(2));
    await pause(60);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not mount or pop with fallback userId=0 before status.user.id hydrates", async () => {
    account.signedIn = true;
    account.status = {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: null,
    };
    relayAccountApi.status.mockResolvedValue(account.status);
    noticesApi.list.mockResolvedValue([
      notice(51, { title: "未就绪时不弹", popup: true }),
    ]);
    renderPopup();
    await pause(60);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(noticesApi.list).not.toHaveBeenCalled();
  });

  it("does not pop historical announcements when profile fetch fails (P2-1)", async () => {
    signInAs(119);
    profileApi.get.mockRejectedValueOnce({
      kind: "unexpectedResponse",
      status: 200,
      message: "bad profile",
    });
    noticesApi.list.mockResolvedValue([
      notice(52, {
        title: "注册前旧公告",
        popup: true,
        createdAt: "2025-01-01T00:00:00Z",
      }),
    ]);
    renderPopup();
    await waitFor(() => expect(profileApi.get).toHaveBeenCalledTimes(1));
    await pause(60);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("skips historical popups created at or before user.createdAt and pops newer/updated ones", async () => {
    signInAs(111);
    profileApi.get.mockResolvedValue({
      id: 111,
      email: "newuser@example.com",
      username: "",
      role: "user",
      status: "active",
      balance: 0,
      concurrency: 1,
      createdAt: "2026-11-20T00:00:00Z",
      avatarUrl: null,
      balanceNotify: {
        enabled: true,
        thresholdType: "fixed",
        threshold: null,
        extraEmails: [],
      },
      totalRecharged: 0,
      emailBound: true,
      thirdParty: {
        linuxdo: false,
        oidc: false,
        wechat: false,
        dingtalk: false,
      },
    });
    noticesApi.list.mockResolvedValue([
      notice(61, {
        title: "注册前旧公告",
        popup: true,
        createdAt: "2026-11-10T00:00:00Z",
      }),
      notice(62, {
        title: "注册后定时生效公告",
        popup: true,
        createdAt: "2026-11-10T00:00:00Z",
        startsAt: "2026-11-25T00:00:00Z",
      }),
    ]);
    renderPopup();
    expect(
      await screen.findByRole("dialog", { name: "注册后定时生效公告" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "注册前旧公告" }),
    ).not.toBeInTheDocument();
  });

  it("does not pop a notice again when marking it read failed", async () => {
    const user = userEvent.setup();
    signInAs(103);
    noticesApi.list.mockResolvedValue([
      notice(21, { title: "标不上的弹窗", popup: true }),
    ]);
    noticesApi.markRead.mockRejectedValue(relayError("network"));
    renderPopup();
    await user.click(
      within(
        await screen.findByRole("dialog", { name: "标不上的弹窗" }),
      ).getByRole("button", { name: "我知道了" }),
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "没标上已读：连不上 LuchiKey，请检查网络或代理设置",
      ),
    );
    await pause(40);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("never pops while signed out", async () => {
    account.signedIn = false;
    account.status = undefined;
    noticesApi.list.mockResolvedValue([
      notice(31, { title: "登录后才弹", popup: true }),
    ]);
    renderPopup();
    await pause(40);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(noticesApi.list).not.toHaveBeenCalled();
  });

  it("does not pop historical announcements when profile fetch fails (P2-1)", async () => {
    signInAs(119);
    profileApi.get.mockRejectedValueOnce({
      kind: "unexpectedResponse",
      status: 200,
      message: "bad profile",
    });
    noticesApi.list.mockResolvedValue([
      notice(52, {
        title: "注册前旧公告",
        popup: true,
        createdAt: "2025-01-01T00:00:00Z",
      }),
    ]);
    renderPopup();
    await waitFor(() => expect(profileApi.get).toHaveBeenCalledTimes(1));
    await pause(60);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("waits until another dialog has closed", async () => {
    const user = userEvent.setup();
    signInAs(104);
    noticesApi.list.mockResolvedValue([
      notice(41, { title: "等一会儿再弹", popup: true }),
    ]);
    renderPopup(<OtherDialog />);
    const other = await screen.findByRole("dialog", { name: "充值" });
    await waitFor(() => expect(noticesApi.list).toHaveBeenCalled());
    await pause(60);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(
      screen.queryByRole("dialog", { name: "等一会儿再弹" }),
    ).not.toBeInTheDocument();

    await user.click(within(other).getByRole("button", { name: "关掉" }));
    expect(
      await screen.findByRole("dialog", { name: "等一会儿再弹" }),
    ).toBeInTheDocument();
  });

  it.each(TYPING_FIELDS)(
    "waits while focus is in a %s",
    async (kind, userId, field) => {
      signInAs(userId);
      noticesApi.list.mockResolvedValue([
        notice(userId * 10, { title: `打字时不弹 ${kind}`, popup: true }),
      ]);
      renderPopup(field);
      const element = screen.getByTestId("field");
      if (kind === "contenteditable") {
        // jsdom 没实现 isContentEditable（浏览器里可编辑的区域是 true）
        Object.defineProperty(element, "isContentEditable", { value: true });
      }
      element.focus();
      await waitFor(() => expect(noticesApi.list).toHaveBeenCalled());
      await pause(60);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

      // 焦点离开了：再看的时候就弹
      element.blur();
      expect(
        await screen.findByRole("dialog", { name: `打字时不弹 ${kind}` }),
      ).toBeInTheDocument();
    },
  );

  it("lets a stray Enter only close the popup and gives focus back", async () => {
    const user = userEvent.setup();
    signInAs(109);
    noticesApi.list.mockResolvedValue([
      notice(91, { title: "回车只是关掉", popup: true }),
    ]);
    renderPopup(<button type="button">刚才在用的按钮</button>);
    const before = screen.getByRole("button", { name: "刚才在用的按钮" });
    before.focus();
    const popup = await screen.findByRole("dialog", { name: "回车只是关掉" });
    await waitFor(() =>
      expect(
        within(popup).getByRole("button", { name: "稍后再看" }),
      ).toHaveFocus(),
    );

    // 弹出来时手上正按着的回车落在「稍后再看」上：只是关掉，不标已读
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(noticesApi.markRead).not.toHaveBeenCalled();
    // 焦点回到弹出前的按钮上
    await waitFor(() => expect(before).toHaveFocus());
  });

  it("defers announcement popups for the session when first-run notice is active", async () => {
    signInAs(110);
    noticesApi.list.mockResolvedValue([
      notice(101, { title: "首启时不抢焦点的公告", popup: true }),
    ]);
    deferPopupsThisSession();
    try {
      renderPopup();
      await waitFor(() => expect(noticesApi.list).toHaveBeenCalled());
      await pause(60);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    } finally {
      resetPopupDeferForTest();
    }
  });
});
