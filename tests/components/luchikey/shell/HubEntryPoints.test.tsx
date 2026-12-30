import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

const account = vi.hoisted(() => ({
  signedIn: true,
  status: { user: { id: 42, email: "smoke@example.com" } } as
    | { user: { id?: number; email: string } | null }
    | undefined,
  openLogin: vi.fn(),
  signOut: vi.fn(),
}));
const badges = vi.hoisted(() => ({ draws: 0 }));
const openers = vi.hoisted(() => ({
  openOrders: vi.fn(),
  openTopUp: vi.fn(),
  openContact: vi.fn(),
  openInvoices: vi.fn(),
  openGuide: vi.fn(),
}));
const clipboard = vi.hoisted(() => ({ copyText: vi.fn(async () => {}) }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useOptionalRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => () => {},
}));
vi.mock("@/components/luchikey/account/queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/luchikey/account/queries")
  >()),
  useRelayKeys: () => ({ data: [] }),
}));
vi.mock("@/components/luchikey/lottery/lotteryBadge", () => ({
  useLotteryDrawsAvailable: () => badges.draws,
}));
vi.mock("@/contexts/UpdateContext", () => ({
  useUpdate: () => ({ hasUpdate: false, updateInfo: null }),
}));
vi.mock("@/components/luchikey/notices/NoticeBell", () => ({
  NoticeBell: () => null,
}));
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => ({ enabled: false, openTickets: vi.fn() }),
}));
vi.mock("@/components/luchikey/account/supportQueries", () => ({
  useTicketSummary: () => ({ data: undefined }),
}));
vi.mock("@/components/luchikey/account/statusQueries", () => ({
  useChannelStatusOverview: () => ({ data: undefined, monitorEnabled: false }),
}));
vi.mock("@/components/luchikey/support/contact/ContactCenter", () => ({
  useContactSupport: () => ({ open: openers.openContact, hasChannels: true }),
}));
vi.mock("@/components/luchikey/wallet/payment/PaymentCenter", () => ({
  usePaymentCenter: () => ({
    openTopUp: openers.openTopUp,
    openOrders: openers.openOrders,
  }),
}));
vi.mock("@/components/luchikey/invoices/invoiceIntent", () => ({
  openInvoicesPage: openers.openInvoices,
}));
vi.mock("@/components/luchikey/guide", () => ({
  openDesktopGuide: openers.openGuide,
}));
vi.mock("@/lib/clipboard", () => clipboard);
vi.mock("@/lib/toast", () => ({ toast }));

import { AccountMenu } from "@/components/luchikey/shell/AccountMenu";
import { NavPills } from "@/components/luchikey/shell/NavPills";
import { TitleStrip } from "@/components/luchikey/shell/TitleStrip";

async function openAccountMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    screen.getByRole("button", { name: "已登录：smoke@example.com" }),
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  account.signedIn = true;
  account.status = { user: { id: 42, email: "smoke@example.com" } };
  badges.draws = 0;
  Object.values(openers).forEach((fn) => fn.mockClear());
  clipboard.copyText.mockClear();
  toast.success.mockClear();
});

describe("NavPills", () => {
  it("adds the All features pill as the sixth page", async () => {
    const user = userEvent.setup();
    const onSelectPage = vi.fn();
    render(<NavPills view="lkAll" onSelectPage={onSelectPage} />);
    const pills = screen.getAllByRole("button");
    expect(pills).toHaveLength(6);
    const all = screen.getByRole("button", { name: "全部功能" });
    expect(pills[5]).toBe(all);
    expect(all).toHaveAttribute("aria-current", "page");
    expect(all).not.toHaveAccessibleDescription();

    await user.click(all);
    expect(onSelectPage).toHaveBeenCalledWith("lkAll");
  });

  it("marks the pill when lottery draws are waiting", () => {
    badges.draws = 2;
    render(<NavPills view="lkHome" onSelectPage={vi.fn()} />);
    expect(
      screen.getByRole("button", { name: "全部功能" }),
    ).toHaveAccessibleDescription("还能抽 2 次");
  });

  it("highlights All features as parent when viewing lkInvoices", () => {
    render(<NavPills view="lkInvoices" onSelectPage={vi.fn()} />);
    const all = screen.getByRole("button", { name: "全部功能" });
    expect(all).toHaveAttribute("aria-current", "true");
  });
});

describe("AccountMenu", () => {
  it("shows and copies the user id", async () => {
    const user = userEvent.setup();
    render(<AccountMenu />);
    await openAccountMenu(user);
    const idItem = await screen.findByRole("menuitem", {
      name: "复制用户 ID 42",
    });
    expect(idItem).toHaveTextContent("用户 ID：42");

    await user.click(idItem);
    expect(clipboard.copyText).toHaveBeenCalledWith("42");
    expect(toast.success).toHaveBeenCalledWith("已复制用户 ID");
  });

  it.each([
    ["我的订单", () => expect(openers.openOrders).toHaveBeenCalledTimes(1)],
    ["自助开票", () => expect(openers.openInvoices).toHaveBeenCalledTimes(1)],
    [
      "桌面端使用教程",
      () => expect(openers.openGuide).toHaveBeenCalledTimes(1),
    ],
    ["联系客服", () => expect(openers.openContact).toHaveBeenCalledTimes(1)],
  ] as const)("opens %s from the menu", async (name, check) => {
    const user = userEvent.setup();
    render(<AccountMenu />);
    await openAccountMenu(user);
    await user.click(await screen.findByRole("menuitem", { name }));
    check();
  });

  it("uses explicit onOpenInvoices callback when provided", async () => {
    const user = userEvent.setup();
    const onOpenInvoices = vi.fn();
    render(<AccountMenu onOpenInvoices={onOpenInvoices} />);
    await openAccountMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: "自助开票" }));
    expect(onOpenInvoices).toHaveBeenCalledTimes(1);
    expect(openers.openInvoices).not.toHaveBeenCalled();
  });

  it("leaves the id out when the account has none", async () => {
    const user = userEvent.setup();
    account.status = { user: { email: "smoke@example.com" } };
    render(<AccountMenu />);
    await openAccountMenu(user);
    await screen.findByRole("menuitem", { name: "我的订单" });
    expect(screen.queryByRole("menuitem", { name: /用户 ID/ })).toBeNull();
  });
});

describe("TitleStrip search button", () => {
  it("opens quick search and names the shortcut", async () => {
    const user = userEvent.setup();
    const onOpenSearch = vi.fn();
    render(
      <TitleStrip
        inSettings={false}
        onOpenSettings={vi.fn()}
        onOpenSearch={onOpenSearch}
      />,
    );
    const button = screen.getByRole("button", { name: /^搜索功能/ });
    expect(button).toHaveAttribute("aria-keyshortcuts");
    await user.click(button);
    expect(onOpenSearch).toHaveBeenCalledTimes(1);
  });

  it("has no search button without a handler", () => {
    render(<TitleStrip inSettings={false} onOpenSettings={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /^搜索功能/ })).toBeNull();
  });

  it("opens the desktop guide from the title strip button when wired", async () => {
    const user = userEvent.setup();
    const onOpenGuide = vi.fn();
    render(
      <TitleStrip
        inSettings={false}
        onOpenSettings={vi.fn()}
        onOpenGuide={onOpenGuide}
      />,
    );
    const guideBtn = screen.getByTestId("lk-title-guide-button");
    expect(guideBtn).toHaveAccessibleName("使用教程");
    await user.click(guideBtn);
    expect(onOpenGuide).toHaveBeenCalledTimes(1);
  });
});
