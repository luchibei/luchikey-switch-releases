import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { House } from "lucide-react";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { TooltipProvider } from "@/components/ui/tooltip";

const platformState = vi.hoisted(() => ({ mac: false }));
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform")>()),
  isMac: () => platformState.mac,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({ signedIn: true }),
}));
vi.mock("@/components/luchikey/account/queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/luchikey/account/queries")
  >()),
  useRelayKeys: () => ({ data: [{ id: 1 }, { id: 2 }] }),
}));
vi.mock("@/components/luchikey/lottery/lotteryBadge", () => ({
  useLotteryDrawsAvailable: () => 0,
}));
vi.mock("@/components/luchikey/account/supportQueries", () => ({
  useTicketSummary: () => ({ data: undefined }),
}));

import { NavPill } from "@/components/luchikey/shell/NavPill";
import {
  NavPills,
  SHELL_HOTKEY_PAGES,
} from "@/components/luchikey/shell/NavPills";
import { ShellRailContext } from "@/components/luchikey/shell/rail";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  platformState.mac = false;
});

describe("NavShortcuts", () => {
  it("locks SHELL_HOTKEY_PAGES order to lkHome..lkAll", () => {
    expect(SHELL_HOTKEY_PAGES).toEqual([
      "lkHome",
      "lkKeys",
      "lkWallet",
      "usage",
      "lkPrices",
      "lkAll",
    ]);
  });

  it("sets aria-keyshortcuts and HoverTip content on Ctrl and Mac", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <TooltipProvider delayDuration={0}>
        <NavPills view="lkHome" onSelectPage={vi.fn()} />
      </TooltipProvider>,
    );
    const wallet = screen.getByRole("button", { name: "钱包" });
    expect(wallet).toHaveAttribute("aria-keyshortcuts", "Control+3");
    await user.hover(wallet);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Ctrl 3");

    const keys = screen.getByRole("button", { name: "API Key" });
    await user.hover(keys);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "共 2 张 · Ctrl 2",
    );

    platformState.mac = true;
    rerender(
      <TooltipProvider delayDuration={0}>
        <NavPills view="lkHome" onSelectPage={vi.fn()} />
      </TooltipProvider>,
    );
    const home = screen.getByRole("button", { name: "首页" });
    expect(home).toHaveAttribute("aria-keyshortcuts", "Meta+1");
    await user.hover(home);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("⌘ 1");
  });

  it("shows label and shortcut in rail mode and omits aria-keyshortcuts without shortcut prop", async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider delayDuration={0}>
        <ShellRailContext.Provider value>
          <NavPills view="lkHome" onSelectPage={vi.fn()} />
        </ShellRailContext.Provider>
        <NavPill
          label="通用设置"
          icon={House}
          tone="slate"
          current={false}
          onClick={vi.fn()}
        />
      </TooltipProvider>,
    );
    const home = screen.getByRole("button", { name: "首页" });
    await user.hover(home);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "首页 · Ctrl 1",
    );

    const setting = screen.getByRole("button", { name: "通用设置" });
    expect(setting).not.toHaveAttribute("aria-keyshortcuts");
  });
});
