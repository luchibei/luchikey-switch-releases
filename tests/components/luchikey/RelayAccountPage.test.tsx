import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

const consoleHelpers = vi.hoisted(() => ({
  openRelayConsole: vi.fn(),
  clearRelayConsoleLogin: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/luchikey/console", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/luchikey/console")>()),
  openRelayConsole: consoleHelpers.openRelayConsole,
  clearRelayConsoleLogin: consoleHelpers.clearRelayConsoleLogin,
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { RelayAccountPage } from "@/components/luchikey/RelayAccountPage";

const zh = EDITION_MESSAGES.zh as {
  luchikey: {
    account: Record<string, string> & { pages: Record<string, string> };
  };
};
const text = zh.luchikey.account;

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  consoleHelpers.openRelayConsole.mockResolvedValue("app");
  consoleHelpers.clearRelayConsoleLogin.mockResolvedValue(undefined);
});

describe("RelayAccountPage", () => {
  it("opens the console home page in the app", async () => {
    const user = userEvent.setup();
    render(<RelayAccountPage />);

    await user.click(screen.getByRole("button", { name: text.openConsole }));

    expect(consoleHelpers.openRelayConsole).toHaveBeenCalledWith(
      "dashboard",
      text.windowTitle,
    );
  });

  it("offers every console shortcut and opens the chosen page", async () => {
    const user = userEvent.setup();
    render(<RelayAccountPage />);

    const shortcuts = screen.getByRole("list", { name: text.shortcutsTitle });
    for (const label of Object.values(text.pages)) {
      expect(
        within(shortcuts).getByRole("button", { name: label }),
      ).toBeVisible();
    }

    await user.click(
      within(shortcuts).getByRole("button", { name: text.pages.keys }),
    );
    expect(consoleHelpers.openRelayConsole).toHaveBeenLastCalledWith(
      "keys",
      text.windowTitle,
    );

    await user.click(
      within(shortcuts).getByRole("button", { name: text.pages.purchase }),
    );
    expect(consoleHelpers.openRelayConsole).toHaveBeenLastCalledWith(
      "purchase",
      text.windowTitle,
    );
  });

  it("explains the browser fallback when the window could not open", async () => {
    consoleHelpers.openRelayConsole.mockResolvedValue("browser");
    const user = userEvent.setup();
    render(<RelayAccountPage />);

    await user.click(screen.getByRole("button", { name: text.openConsole }));

    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith(text.openedInBrowser),
    );
  });

  it("reports when the console cannot be opened at all", async () => {
    consoleHelpers.openRelayConsole.mockResolvedValue("failed");
    const user = userEvent.setup();
    render(<RelayAccountPage />);

    await user.click(screen.getByRole("button", { name: text.openConsole }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(text.openFailed),
    );
  });

  it("signs out of the console only after confirmation", async () => {
    const user = userEvent.setup();
    render(<RelayAccountPage />);

    await user.click(screen.getByRole("button", { name: text.signOut }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(text.signOutMessage)).toBeVisible();
    await user.click(
      within(dialog).getByRole("button", { name: text.signOutCancel }),
    );
    expect(consoleHelpers.clearRelayConsoleLogin).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: text.signOut }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: text.signOutConfirm,
      }),
    );

    await waitFor(() =>
      expect(consoleHelpers.clearRelayConsoleLogin).toHaveBeenCalledWith(
        text.windowTitle,
      ),
    );
    expect(toast.success).toHaveBeenCalledWith(text.signedOut);
  });

  it("shows the error when signing out fails", async () => {
    consoleHelpers.clearRelayConsoleLogin.mockRejectedValue(new Error("busy"));
    const user = userEvent.setup();
    render(<RelayAccountPage />);

    await user.click(screen.getByRole("button", { name: text.signOut }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: text.signOutConfirm,
      }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        text.signOutFailed.replace("{{error}}", "busy"),
      ),
    );
  });
});
