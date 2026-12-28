import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { deferred, gatewayError } from "./accountBasicsFixtures";

const relayAccountApi = vi.hoisted(() => ({ revokeAllSessions: vi.fn() }));
const account = vi.hoisted(() => ({
  reportError: vi.fn(),
  endSession: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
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

import { SessionsSection } from "@/components/luchikey/accountPage/SessionsSection";

type User = ReturnType<typeof userEvent.setup>;

const EMAIL = "user@example.com";

async function openConfirm(user: User): Promise<HTMLElement> {
  await user.click(screen.getByRole("button", { name: "退出所有设备" }));
  return screen.findByRole("dialog", { name: "退出所有设备？" });
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.revokeAllSessions
    .mockReset()
    .mockResolvedValue({ signedOut: true });
  account.reportError.mockReset();
  account.endSession.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("SessionsSection", () => {
  it("says what signing out everywhere does", () => {
    render(<SessionsSection email={EMAIL} />);

    expect(
      screen.getByRole("heading", { name: "退出所有设备" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/本应用马上退出；网页控制台和其他电脑不能再续期/),
    ).toBeInTheDocument();
    expect(screen.getByText(/MCP \/ IDE 的授权会收回/)).toBeInTheDocument();
    expect(screen.getByText(/API Key 不受影响/)).toBeInTheDocument();
  });

  it("signs out everywhere after a confirmation and goes back to the login screen", async () => {
    const user = userEvent.setup();
    render(<SessionsSection email={EMAIL} />);

    const confirm = await openConfirm(user);
    expect(confirm).toHaveTextContent("MCP / IDE 的授权也会收回");
    expect(confirm).toHaveTextContent("API Key 不受影响");
    expect(relayAccountApi.revokeAllSessions).not.toHaveBeenCalled();

    await user.click(within(confirm).getByRole("button", { name: "全部退出" }));

    await waitFor(() =>
      expect(account.endSession).toHaveBeenCalledWith({
        kind: "signedOutEverywhere",
        email: EMAIL,
      }),
    );
    expect(relayAccountApi.revokeAllSessions).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("does nothing when the confirmation is declined", async () => {
    const user = userEvent.setup();
    render(<SessionsSection email={EMAIL} />);

    const confirm = await openConfirm(user);
    await user.click(within(confirm).getByRole("button", { name: "先不退" }));

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "退出所有设备？" }),
      ).toBeNull(),
    );
    expect(relayAccountApi.revokeAllSessions).not.toHaveBeenCalled();
    expect(account.endSession).not.toHaveBeenCalled();
  });

  it("cannot be confirmed twice while the request is in flight", async () => {
    const user = userEvent.setup();
    const pending = deferred<{ signedOut: boolean }>();
    relayAccountApi.revokeAllSessions.mockReturnValue(pending.promise);
    render(<SessionsSection email={EMAIL} />);

    const confirm = await openConfirm(user);
    const yes = within(confirm).getByRole("button", { name: "全部退出" });
    await user.click(yes);

    await waitFor(() => expect(yes).toBeDisabled());
    expect(
      within(confirm).getByRole("button", { name: "先不退" }),
    ).toBeDisabled();
    expect(relayAccountApi.revokeAllSessions).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ signedOut: true });
    });
    await waitFor(() => expect(account.endSession).toHaveBeenCalledTimes(1));
  });

  it("explains a failure and stays signed in", async () => {
    const user = userEvent.setup();
    const offline = gatewayError("network");
    relayAccountApi.revokeAllSessions.mockRejectedValue(offline);
    render(<SessionsSection email={EMAIL} />);

    const confirm = await openConfirm(user);
    await user.click(within(confirm).getByRole("button", { name: "全部退出" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "没能退出所有设备：连不上 LuchiKey，请检查网络或代理设置",
      ),
    );
    expect(account.reportError).toHaveBeenCalledWith(offline);
    expect(account.endSession).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "退出所有设备？" }),
      ).toBeNull(),
    );
  });

  it("hands an expired session to the account instead of complaining", async () => {
    const user = userEvent.setup();
    const expired = gatewayError("sessionExpired", undefined, 401);
    relayAccountApi.revokeAllSessions.mockRejectedValue(expired);
    render(<SessionsSection email={EMAIL} />);

    const confirm = await openConfirm(user);
    await user.click(within(confirm).getByRole("button", { name: "全部退出" }));

    await waitFor(() =>
      expect(account.reportError).toHaveBeenCalledWith(expired),
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(account.endSession).not.toHaveBeenCalled();
  });

  it("warns about partial effects when the server fails mid-revocation", async () => {
    const user = userEvent.setup();
    const boom = gatewayError("server", undefined, 500);
    relayAccountApi.revokeAllSessions.mockRejectedValue(boom);
    render(<SessionsSection email={EMAIL} />);

    const confirm = await openConfirm(user);
    await user.click(within(confirm).getByRole("button", { name: "全部退出" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining("操作可能只生效了一部分"),
      ),
    );
    expect(account.reportError).toHaveBeenCalledWith(boom);
    expect(account.endSession).not.toHaveBeenCalled();
  });

  it("ignores completion after the section unmounts while revoking", async () => {
    const user = userEvent.setup();
    const pending = deferred<{ signedOut: boolean }>();
    relayAccountApi.revokeAllSessions.mockReturnValue(pending.promise);
    const view = render(<SessionsSection email={EMAIL} />);

    const confirm = await openConfirm(user);
    await user.click(within(confirm).getByRole("button", { name: "全部退出" }));
    expect(relayAccountApi.revokeAllSessions).toHaveBeenCalledTimes(1);

    view.unmount();
    await act(async () => {
      pending.resolve({ signedOut: true });
    });
    expect(account.endSession).not.toHaveBeenCalled();
    expect(account.reportError).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });
});
