import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { RESET_TOKEN, relayError, resetLink } from "./authFixtures";

const relayAccountApi = vi.hoisted(() => ({ resetPassword: vi.fn() }));
const account = vi.hoisted(() => ({
  status: { host: "sub2api.luchikey.com" } as { host: string } | undefined,
  showLoginNotice: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
}));

import { ResetPasswordForm } from "@/components/luchikey/login/ResetPasswordForm";

type User = ReturnType<typeof userEvent.setup>;

const LINK_LABEL = "粘贴邮件里的重设链接";
const NOT_OUR_LINK =
  "这不是本站的重设链接。请从最新那封邮件里，把链接整个复制过来";

function renderForm() {
  const handlers = { onDone: vi.fn(), onResend: vi.fn() };
  render(<ResetPasswordForm {...handlers} />);
  return handlers;
}

async function pasteLink(user: User, link: string) {
  const field = screen.getByLabelText(LINK_LABEL);
  await user.clear(field);
  await user.click(field);
  await user.paste(link);
  return field;
}

async function fillPasswords(user: User, password: string, confirm = password) {
  await user.type(await screen.findByLabelText("新密码"), password);
  await user.type(screen.getByLabelText("确认新密码"), confirm);
}

const submit = (user: User) =>
  user.click(screen.getByRole("button", { name: "重设密码" }));

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.resetPassword.mockReset().mockResolvedValue({
    signedOut: false,
  });
  account.status = { host: "sub2api.luchikey.com" };
  account.showLoginNotice.mockReset();
});

describe("ResetPasswordForm", () => {
  it("resets the password with the link from the paste button and shows the notice on the sign-in page", async () => {
    const user = userEvent.setup();
    const handlers = renderForm();
    expect(screen.getByLabelText(LINK_LABEL)).toHaveFocus();
    // 链接对了才出现新密码
    expect(screen.queryByLabelText("新密码")).toBeNull();

    await navigator.clipboard.writeText(`  ${resetLink()}\n`);
    await user.click(screen.getByRole("button", { name: "粘贴" }));
    const email = await screen.findByLabelText("账号邮箱");
    expect(email).toHaveValue("user@example.com");
    expect(email).toHaveAttribute("readonly");
    // 接着输新密码
    await waitFor(() => expect(screen.getByLabelText("新密码")).toHaveFocus());

    await user.keyboard("newpass1");
    await user.type(screen.getByLabelText("确认新密码"), "newpass1");
    await submit(user);

    await waitFor(() =>
      expect(relayAccountApi.resetPassword).toHaveBeenCalledWith({
        email: "user@example.com",
        token: RESET_TOKEN,
        newPassword: "newpass1",
      }),
    );
    expect(account.showLoginNotice).toHaveBeenCalledWith({
      kind: "passwordReset",
      email: "user@example.com",
    });
    expect(handlers.onDone).toHaveBeenCalledWith("user@example.com");
  });

  it("refuses links from other sites, plain http and broken tokens", async () => {
    const user = userEvent.setup();
    renderForm();

    for (const link of [
      resetLink("user@example.com", "https://evil.example.com"),
      resetLink("user@example.com", "https://luchikey.com.evil.example"),
      resetLink("user@example.com", "http://sub2api.luchikey.com"),
      resetLink("user@example.com", "https://sub2api.luchikey.com", "abc123"),
      "https://sub2api.luchikey.com/login?email=user%40example.com",
    ]) {
      const field = await pasteLink(user, link);
      expect(field).toHaveAttribute("aria-invalid", "true");
      expect(field).toHaveAccessibleDescription(NOT_OUR_LINK);
      expect(screen.queryByLabelText("新密码")).toBeNull();
    }
    expect(screen.queryByRole("button", { name: "重设密码" })).toBeNull();
    expect(relayAccountApi.resetPassword).not.toHaveBeenCalled();
  });

  it("accepts a plain-http link from the local test gateway the app is connected to", async () => {
    const user = userEvent.setup();
    account.status = { host: "127.0.0.1" };
    renderForm();

    await pasteLink(
      user,
      resetLink("dev@example.com", "http://127.0.0.1:8080"),
    );
    expect(await screen.findByLabelText("账号邮箱")).toHaveValue(
      "dev@example.com",
    );
  });

  it("checks the new password before sending it", async () => {
    const user = userEvent.setup();
    renderForm();
    await pasteLink(user, resetLink());
    await fillPasswords(user, "abc", "abd");
    await submit(user);

    const password = screen.getByLabelText("新密码");
    expect(password).toHaveAccessibleDescription("密码至少要 6 个字符");
    expect(password).toHaveFocus();
    expect(screen.getByLabelText("确认新密码")).toHaveAccessibleDescription(
      "两次输入的密码不一致",
    );
    expect(relayAccountApi.resetPassword).not.toHaveBeenCalled();
  });

  it("offers to send a new link when this one is no longer valid", async () => {
    const user = userEvent.setup();
    relayAccountApi.resetPassword.mockRejectedValue(
      relayError("invalidRequest", "INVALID_RESET_TOKEN", { status: 400 }),
    );
    const handlers = renderForm();
    await pasteLink(user, resetLink());
    await fillPasswords(user, "newpass1");
    await submit(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "重设链接无效或已过期",
    );
    await user.click(screen.getByRole("button", { name: "重新发送" }));
    expect(handlers.onResend).toHaveBeenCalledWith("user@example.com");
    expect(handlers.onDone).not.toHaveBeenCalled();
    expect(account.showLoginNotice).not.toHaveBeenCalled();
  });

  it("does not offer a new link for other errors", async () => {
    const user = userEvent.setup();
    relayAccountApi.resetPassword.mockRejectedValue(
      relayError("network", undefined),
    );
    renderForm();
    await pasteLink(user, resetLink());
    await fillPasswords(user, "newpass1");
    await submit(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "连不上 LuchiKey",
    );
    expect(screen.queryByRole("button", { name: "重新发送" })).toBeNull();
    // 按钮又能点了，可以重试
    expect(screen.getByRole("button", { name: "重设密码" })).toBeEnabled();
  });

  it("asks to paste by hand when the clipboard cannot be read", async () => {
    const user = userEvent.setup();
    renderForm();
    vi.spyOn(navigator.clipboard, "readText").mockRejectedValue(
      new Error("denied"),
    );

    await user.click(screen.getByRole("button", { name: "粘贴" }));
    const field = screen.getByLabelText(LINK_LABEL);
    await waitFor(() =>
      expect(field).toHaveAccessibleDescription(
        "没读到剪贴板，请直接在输入框里粘贴",
      ),
    );
    expect(field).toHaveFocus();
  });

  it("ignores late clipboard read resolution after unmount", async () => {
    const user = userEvent.setup();
    let resolveClip!: (text: string) => void;
    vi.spyOn(navigator.clipboard, "readText").mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveClip = resolve;
        }),
    );
    const { unmount } = render(
      <ResetPasswordForm onDone={vi.fn()} onResend={vi.fn()} />,
    );

    await user.click(screen.getByRole("button", { name: "粘贴" }));
    unmount();
    resolveClip(resetLink());
    await Promise.resolve();
    expect(relayAccountApi.resetPassword).not.toHaveBeenCalled();
  });
});
