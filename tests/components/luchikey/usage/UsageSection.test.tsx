import type { ReactNode } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  AppPageHeader,
  WindowChromeProvider,
} from "@/components/shell/AppPageHeader";

vi.mock("@/components/luchikey/usage/AccountUsagePage", () => ({
  AccountUsagePage: ({ switcher }: { switcher: ReactNode }) => (
    <div data-testid="account-usage">{switcher}</div>
  ),
}));

import { UsageSection } from "@/components/luchikey/usage/UsageSection";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("UsageSection", () => {
  it("puts the account / local switch into the local page's header", async () => {
    const user = userEvent.setup();
    const onTabChange = vi.fn();
    render(
      <WindowChromeProvider controls={null} placement="strip">
        <UsageSection
          tab="local"
          onTabChange={onTabChange}
          local={<AppPageHeader title="用量" />}
        />
      </WindowChromeProvider>,
    );
    const header = screen.getByRole("banner");
    const tabs = within(header).getByRole("group", { name: "看哪里的用量" });
    expect(
      within(tabs).getByRole("button", { name: "本机统计" }),
    ).toHaveAttribute("aria-pressed", "true");
    await user.click(within(tabs).getByRole("button", { name: "账户用量" }));
    expect(onTabChange).toHaveBeenCalledWith("account");
  });

  it("shows the account page by default with the same switch", () => {
    render(
      <UsageSection tab="account" onTabChange={vi.fn()} local={<p>local</p>} />,
    );
    const page = screen.getByTestId("account-usage");
    expect(
      within(page).getByRole("group", { name: "看哪里的用量" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("local")).not.toBeInTheDocument();
  });

  it("leaves upstream headers alone outside the shell", () => {
    render(
      <UsageSection
        tab="local"
        onTabChange={vi.fn()}
        local={<AppPageHeader title="用量" />}
      />,
    );
    expect(screen.queryByRole("group", { name: "看哪里的用量" })).toBeNull();
  });

  it("preserves the same SegmentedSwitch instance across account and local tab switches", () => {
    const onTabChange = vi.fn();
    const { rerender } = render(
      <WindowChromeProvider controls={null} placement="strip">
        <UsageSection
          tab="account"
          onTabChange={onTabChange}
          local={<AppPageHeader title="用量" />}
        />
      </WindowChromeProvider>,
    );
    const groupBefore = screen.getByRole("group", { name: "看哪里的用量" });
    expect(
      within(groupBefore).getByRole("button", { name: "账户用量" }),
    ).toHaveAttribute("aria-pressed", "true");

    rerender(
      <WindowChromeProvider controls={null} placement="strip">
        <UsageSection
          tab="local"
          onTabChange={onTabChange}
          local={<AppPageHeader title="用量" />}
        />
      </WindowChromeProvider>,
    );
    const groupAfterLocal = screen.getByRole("group", { name: "看哪里的用量" });
    expect(groupAfterLocal).toBe(groupBefore);
    expect(
      within(groupAfterLocal).getByRole("button", { name: "本机统计" }),
    ).toHaveAttribute("aria-pressed", "true");

    rerender(
      <WindowChromeProvider controls={null} placement="strip">
        <UsageSection
          tab="account"
          onTabChange={onTabChange}
          local={<AppPageHeader title="用量" />}
        />
      </WindowChromeProvider>,
    );
    expect(screen.getByRole("group", { name: "看哪里的用量" })).toBe(
      groupBefore,
    );
  });
});
