import { useState, type ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { focusReturnTarget } from "@/components/luchikey/support/focusReturn";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import { SIGNED_IN, page, summary } from "./ticketFixtures";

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
const account = vi.hoisted(() => ({ signedIn: true, reportError: vi.fn() }));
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
  useOptionalRelayAccount: () => account,
}));
// 工单入口开没开要看公开设置；这里只看对话框和焦点
vi.mock(
  "@/components/luchikey/account/supportQueries",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/luchikey/account/supportQueries")
    >()),
    useTicketsEnabled: () => true,
  }),
);
vi.mock("@/lib/toast", () => ({ toast }));

import {
  SupportCenterProvider,
  useSupportCenter,
} from "@/components/luchikey/support/SupportCenter";

/** 钱包页那种入口：点了打开「我的工单」 */
function Opener() {
  const support = useSupportCenter();
  return (
    <button type="button" onClick={() => support.openTickets()}>
      打开工单
    </button>
  );
}

/** 像 Radix 的下拉菜单：菜单用 aria-labelledby 指着打开它的按钮，选了一项菜单就没了 */
function MenuOpener() {
  const support = useSupportCenter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        id="lk-test-account-menu"
        onClick={() => setOpen(true)}
      >
        账号
      </button>
      {open && (
        <div role="menu" aria-labelledby="lk-test-account-menu">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              support.openTickets();
            }}
          >
            我的工单
          </button>
        </div>
      )}
    </>
  );
}

/** 像报错详情里的「提交工单」：先关掉自己的对话框，再打开工单 */
function VanishingOpener() {
  const support = useSupportCenter();
  const [shown, setShown] = useState(true);
  return shown ? (
    <button
      type="button"
      onClick={() => {
        setShown(false);
        support.openTickets();
      }}
    >
      从报错详情提交工单
    </button>
  ) : null;
}

function renderCenter(children: ReactNode) {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <SupportCenterProvider>{children}</SupportCenterProvider>
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  account.signedIn = true;
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  ticketsApi.summary.mockReset().mockResolvedValue(summary());
  ticketsApi.list.mockReset().mockResolvedValue(page([]));
});

describe("SupportCenterProvider focus", () => {
  it("gives focus back to the button that opened the tickets", async () => {
    const user = userEvent.setup();
    renderCenter(<Opener />);
    const opener = screen.getByRole("button", { name: "打开工单" });
    await user.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "我的工单" });

    await user.click(within(dialog).getByRole("button", { name: "关闭" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("gives focus to the menu button when the tickets were opened from a menu", async () => {
    const user = userEvent.setup();
    renderCenter(<MenuOpener />);
    const menuButton = screen.getByRole("button", { name: "账号" });
    await user.click(menuButton);
    await user.click(screen.getByRole("menuitem", { name: "我的工单" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await screen.findByRole("dialog", { name: "我的工单" });

    // 列表里按 Esc 关掉：菜单项已经没了，回到打开菜单的按钮
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(menuButton).toHaveFocus());
  });

  it("does not focus an opener that is no longer on the page", async () => {
    const user = userEvent.setup();
    renderCenter(<VanishingOpener />);
    const source = screen.getByRole("button", { name: "从报错详情提交工单" });
    await user.click(source);
    const dialog = await screen.findByRole("dialog", { name: "我的工单" });
    expect(source).not.toBeInTheDocument();
    const focused = vi.fn();
    source.addEventListener("focus", focused);

    await user.click(within(dialog).getByRole("button", { name: "关闭" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    // Radix 关掉后在 setTimeout(0) 里交还焦点：等它跑完再看
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(focused).not.toHaveBeenCalled();
  });
});

describe("focusReturnTarget", () => {
  it("uses the focused element, the menu's button for a menu item, nothing for body", () => {
    render(
      <>
        <button type="button">钱包页的入口</button>
        <button type="button" id="lk-test-menu-button">
          账号
        </button>
        <div role="menu" aria-labelledby="lk-test-menu-button">
          <button type="button" role="menuitem">
            我的工单
          </button>
        </div>
        <div role="menu" aria-labelledby="lk-test-missing-button">
          <button type="button" role="menuitem">
            按钮不在了
          </button>
        </div>
      </>,
    );
    const plain = screen.getByRole("button", { name: "钱包页的入口" });
    expect(focusReturnTarget(plain)).toBe(plain);
    expect(
      focusReturnTarget(screen.getByRole("menuitem", { name: "我的工单" })),
    ).toBe(screen.getByRole("button", { name: "账号" }));
    // 菜单指着的按钮找不到：还是记菜单项本身（关掉时它不在了就照默认）
    const orphan = screen.getByRole("menuitem", { name: "按钮不在了" });
    expect(focusReturnTarget(orphan)).toBe(orphan);
    expect(focusReturnTarget(document.body)).toBeNull();
    expect(focusReturnTarget(null)).toBeNull();
  });
});

describe("SupportCenterProvider hidden reply notifications", () => {
  it("sends native window.Notification when polling detects a new staff reply while hidden", async () => {
    vi.useFakeTimers();
    const originalHidden = Object.getOwnPropertyDescriptor(document, "hidden");
    const originalNotification = window.Notification;
    const notifInstances: Array<{
      title: string;
      options?: NotificationOptions;
      onclick: (() => void) | null;
      close: ReturnType<typeof vi.fn>;
    }> = [];
    const notifSpy = vi.fn();
    class MockNotification {
      static permission = "granted";
      onclick: (() => void) | null = null;
      close = vi.fn();
      constructor(title: string, options?: NotificationOptions) {
        notifSpy(title, options);
        notifInstances.push({
          title,
          options,
          onclick: this.onclick,
          close: this.close,
        });
      }
    }
    Object.defineProperty(window, "Notification", {
      value: MockNotification,
      configurable: true,
    });
    Object.defineProperty(document, "hidden", {
      value: true,
      configurable: true,
    });

    try {
      ticketsApi.summary
        .mockResolvedValueOnce(summary({ unreadCount: 0 }))
        .mockResolvedValueOnce(summary({ unreadCount: 1 }));
      ticketsApi.list.mockResolvedValue(
        page([
          {
            id: 42,
            category: "billing",
            title: "充值未到账",
            status: "replied",
            messageCount: 2,
            lastMessageAt: "2026-12-06T00:00:00Z",
            lastFromStaff: true,
            unread: true,
            createdAt: "2026-12-05T00:00:00Z",
            closedAt: null,
            closedBy: null,
          },
        ]),
      );

      renderCenter(<Opener />);
      // 第一次 30s 轮询建立基线 (unreadCount=0)，第二次检测到新回复 (unreadCount=1) 触发系统通知
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(30_000);

      expect(notifSpy).toHaveBeenCalledTimes(1);
      expect(notifInstances[0]?.options?.body).toBe("充值未到账");
      expect(ticketsApi.list).toHaveBeenCalledWith("all", 1, 5);
    } finally {
      vi.useRealTimers();
      if (originalHidden) {
        Object.defineProperty(document, "hidden", originalHidden);
      } else {
        Object.defineProperty(document, "hidden", {
          value: false,
          configurable: true,
        });
      }
      Object.defineProperty(window, "Notification", {
        value: originalNotification,
        configurable: true,
      });
    }
  });

  it("defers in-app toast while hidden with default Notification permission and shows direct open-ticket action on visibility", async () => {
    vi.useFakeTimers();
    toast.info.mockClear();
    const originalHidden = Object.getOwnPropertyDescriptor(document, "hidden");
    const originalNotification = window.Notification;
    class DefaultNotification {
      static permission = "default";
      static requestPermission = vi.fn(async () => "default");
    }
    Object.defineProperty(window, "Notification", {
      value: DefaultNotification,
      configurable: true,
    });
    let hidden = true;
    Object.defineProperty(document, "hidden", {
      get: () => hidden,
      configurable: true,
    });

    try {
      ticketsApi.summary
        .mockResolvedValueOnce(summary({ unreadCount: 0, openCount: 1 }))
        // 客服回复并关闭工单：openCount 降为 0，仍必须暂存并在回前台时提醒
        .mockResolvedValueOnce(summary({ unreadCount: 1, openCount: 0 }));
      ticketsApi.list.mockResolvedValue(
        page([
          {
            id: 99,
            category: "billing",
            title: "处理中后关闭的工单",
            status: "closed",
            messageCount: 3,
            lastMessageAt: "2026-12-06T00:00:00Z",
            lastFromStaff: true,
            unread: true,
            createdAt: "2026-12-05T00:00:00Z",
            closedAt: "2026-12-06T00:00:00Z",
            closedBy: "admin",
          },
        ]),
      );

      renderCenter(<Opener />);
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(30_000);

      expect(ticketsApi.list).toHaveBeenCalledWith("all", 1, 5);
      // 窗口隐藏期间不直接弹出应用内 toast（避免用户未见即自动消失）
      expect(toast.info).not.toHaveBeenCalled();

      // 窗口恢复可见后弹出带「查看工单」直接入口的 toast
      hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
      expect(toast.info).toHaveBeenCalledTimes(1);
      expect(toast.info).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          description: "处理中后关闭的工单",
          action: expect.objectContaining({
            label: "查看工单",
            onClick: expect.any(Function),
          }),
        }),
      );
    } finally {
      vi.useRealTimers();
      if (originalHidden) {
        Object.defineProperty(document, "hidden", originalHidden);
      } else {
        Object.defineProperty(document, "hidden", {
          value: false,
          configurable: true,
        });
      }
      Object.defineProperty(window, "Notification", {
        value: originalNotification,
        configurable: true,
      });
    }
  });

  it("stops hidden polling permanently after ticketsDisabled or permanent relay errors even across visibilitychange", async () => {
    vi.useFakeTimers();
    const originalHidden = Object.getOwnPropertyDescriptor(document, "hidden");
    let hidden = true;
    Object.defineProperty(document, "hidden", {
      get: () => hidden,
      configurable: true,
    });

    try {
      ticketsApi.summary.mockRejectedValueOnce({
        kind: "forbidden",
        status: 403,
        message: "tickets disabled",
      });

      renderCenter(<Opener />);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(ticketsApi.summary).toHaveBeenCalledTimes(1);

      // Toggle visible -> hidden again: must NOT restart polling
      hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
      hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(ticketsApi.summary).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      if (originalHidden) {
        Object.defineProperty(document, "hidden", originalHidden);
      } else {
        Object.defineProperty(document, "hidden", {
          value: false,
          configurable: true,
        });
      }
    }
  });
});
