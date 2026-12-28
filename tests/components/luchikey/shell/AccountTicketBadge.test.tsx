import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

const account = vi.hoisted(() => ({
  signedIn: true,
  status: { user: { id: 42, email: "user@example.com" } },
  openLogin: vi.fn(),
  signOut: vi.fn(),
}));
const badges = vi.hoisted(() => ({ draws: 0, unread: 0 }));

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
vi.mock("@/components/luchikey/account/supportQueries", () => ({
  useTicketSummary: () => ({
    data: badges.unread > 0 ? { unreadCount: badges.unread } : undefined,
  }),
}));
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => ({ enabled: true, openTickets: vi.fn() }),
}));
vi.mock("@/components/luchikey/support/contact/ContactCenter", () => ({
  useContactSupport: () => ({ open: vi.fn(), hasChannels: true }),
}));
vi.mock("@/components/luchikey/wallet/payment/PaymentCenter", () => ({
  usePaymentCenter: () => ({ openTopUp: vi.fn(), openOrders: vi.fn() }),
}));

import { AccountMenu } from "@/components/luchikey/shell/AccountMenu";
import { NavPills } from "@/components/luchikey/shell/NavPills";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  badges.draws = 0;
  badges.unread = 0;
  account.signedIn = true;
});

describe("AccountTicketBadge", () => {
  it("shows unread count on account pill and 99+ over 99, hiding when 0", async () => {
    badges.unread = 3;
    const { rerender } = render(<AccountMenu />);
    expect(
      screen.getByRole("button", {
        name: "已登录：user@example.com，3 张工单有新回复",
      }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("lk-account-ticket-badge")).toHaveTextContent(
      "3",
    );

    badges.unread = 120;
    rerender(<AccountMenu />);
    expect(screen.getByTestId("lk-account-ticket-badge")).toHaveTextContent(
      "99+",
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /user@example\.com/ }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByText("99+")).toBeInTheDocument();
    await user.keyboard("{Escape}");

    badges.unread = 0;
    rerender(<AccountMenu />);
    expect(screen.queryByTestId("lk-account-ticket-badge")).toBeNull();
    expect(
      screen.getByRole("button", { name: "已登录：user@example.com" }),
    ).toBeInTheDocument();
  });

  it("includes ticket unread and draws in NavPills description for lkAll", () => {
    badges.unread = 2;
    const { rerender } = render(
      <NavPills view="lkHome" onSelectPage={vi.fn()} />,
    );
    const allBtn = screen.getByRole("button", { name: "全部功能" });
    expect(allBtn).toHaveAccessibleDescription("2 张工单有新回复");

    badges.draws = 1;
    rerender(<NavPills view="lkHome" onSelectPage={vi.fn()} />);
    expect(allBtn).toHaveAccessibleDescription(
      "2 张工单有新回复 · 还能抽 1 次",
    );
  });
});
