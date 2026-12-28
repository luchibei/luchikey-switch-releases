import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  PROFILE,
  THIRD_PARTY_PROFILE,
  deferred,
  gatewayError,
} from "./accountBasicsFixtures";

const relayAccountApi = vi.hoisted(() => ({
  changePassword: vi.fn(),
  captcha: vi.fn(),
}));
const authApi = vi.hoisted(() => ({ forgotPassword: vi.fn() }));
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
vi.mock("@/lib/api/relayAuthPublic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAuthPublic")>()),
  authApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
  useRelayAccountActions: () => account,
  useRelayErrorReporter: () => (() => account)().reportError ?? (() => {}),
}));
vi.mock("@/lib/toast", () => ({ toast }));

import { PasswordRow } from "@/components/luchikey/accountPage/PasswordRow";

type User = ReturnType<typeof userEvent.setup>;

const DIALOG_NAME = "修改登录密码";

async function openDialog(user: User): Promise<HTMLElement> {
  await user.click(screen.getByRole("button", { name: "修改密码" }));
  return screen.findByRole("dialog", { name: DIALOG_NAME });
}

function fields(dialog: HTMLElement) {
  return {
    current: within(dialog).getByLabelText("当前密码"),
    next: within(dialog).getByLabelText("新密码"),
    confirm: within(dialog).getByLabelText("确认新密码"),
    submit: within(dialog).getByRole("button", { name: "修改密码" }),
    cancel: within(dialog).getByRole("button", { name: "取消" }),
  };
}

async function fillValid(user: User, dialog: HTMLElement) {
  const { current, next, confirm } = fields(dialog);
  await user.type(current, "old-secret");
  await user.type(next, "new-secret-1");
  await user.type(confirm, "new-secret-1");
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.changePassword
    .mockReset()
    .mockResolvedValue({ signedOut: true });
  authApi.forgotPassword.mockReset().mockResolvedValue(undefined);
  account.reportError.mockReset();
  account.endSession.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("PasswordRow", () => {
  it("tells a third-party account to bind an email first and offers no button", () => {
    render(<PasswordRow profile={THIRD_PARTY_PROFILE} />);

    expect(
      screen.getByText(
        /还没有密码。先绑定登录邮箱，绑定时设的密码就是登录密码/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "修改密码" })).toBeNull();
  });
});

describe("ChangePasswordDialog", () => {
  it("changes the password, then goes back to the login screen with the email filled in", async () => {
    const user = userEvent.setup();
    render(<PasswordRow profile={PROFILE} />);
    const dialog = await openDialog(user);

    // 提交之前就说清楚：所有设备都要重新登录，API Key 照常能用
    expect(dialog).toHaveTextContent(
      "网页控制台、其他电脑和这个应用都会退出登录，要用新密码重新登录",
    );
    expect(dialog).toHaveTextContent("API Key 不受影响");
    // 打开时光标在第一格
    expect(fields(dialog).current).toHaveFocus();
    expect(fields(dialog).current).toHaveAttribute(
      "autocomplete",
      "current-password",
    );
    expect(fields(dialog).next).toHaveAttribute("autocomplete", "new-password");

    await fillValid(user, dialog);
    await user.click(fields(dialog).submit);

    await waitFor(() =>
      expect(account.endSession).toHaveBeenCalledWith({
        kind: "passwordChanged",
        email: "user@example.com",
      }),
    );
    expect(relayAccountApi.changePassword).toHaveBeenCalledTimes(1);
    expect(relayAccountApi.changePassword).toHaveBeenCalledWith({
      oldPassword: "old-secret",
      newPassword: "new-secret-1",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    // 密码不进提示
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("checks the gateway's rules before sending anything", async () => {
    const user = userEvent.setup();
    render(<PasswordRow profile={PROFILE} />);
    const dialog = await openDialog(user);
    const { current, next, confirm, submit } = fields(dialog);

    await user.click(submit);
    expect(current).toHaveAttribute("aria-invalid", "true");
    expect(current).toHaveAccessibleDescription("请输入当前密码");
    expect(current).toHaveFocus();

    await user.type(current, "secret-1");
    await user.type(next, "abc");
    await user.type(confirm, "abd");
    // 第一次提交以后边改边提示
    expect(current).not.toHaveAttribute("aria-invalid");
    expect(next).toHaveAccessibleDescription(/密码至少要 6 个字符/);
    expect(confirm).toHaveAccessibleDescription("两次输入的密码不一样");
    await user.click(submit);
    expect(next).toHaveFocus();

    await user.clear(next);
    await user.type(next, "secret-1");
    await user.clear(confirm);
    await user.type(confirm, "secret-1");
    expect(next).toHaveAccessibleDescription(/新密码不能和当前密码一样/);
    expect(confirm).not.toHaveAttribute("aria-invalid");

    // 25 个汉字是 75 个字节：bcrypt 只收 72 个
    await user.clear(next);
    await user.type(next, "密".repeat(25));
    expect(next).toHaveAccessibleDescription(/密码太长了/);

    await user.click(submit);
    expect(relayAccountApi.changePassword).not.toHaveBeenCalled();
  });

  it("points at the current password when it is wrong and keeps the dialog open", async () => {
    const user = userEvent.setup();
    const wrong = gatewayError("invalidRequest", "PASSWORD_INCORRECT", 400);
    relayAccountApi.changePassword.mockRejectedValue(wrong);
    render(<PasswordRow profile={PROFILE} />);
    const dialog = await openDialog(user);

    await fillValid(user, dialog);
    await user.click(fields(dialog).submit);

    const { current } = fields(dialog);
    await waitFor(() =>
      expect(current).toHaveAttribute("aria-invalid", "true"),
    );
    expect(current).toHaveAccessibleDescription("密码不对");
    expect(current).toHaveFocus();
    expect(account.reportError).toHaveBeenCalledWith(wrong);
    expect(account.endSession).not.toHaveBeenCalled();
    expect(
      screen.getByRole("dialog", { name: DIALOG_NAME }),
    ).toBeInTheDocument();
    // 填好的都还在，改一下当前密码，红框就去掉
    expect(fields(dialog).next).toHaveValue("new-secret-1");
    await user.type(current, "2");
    expect(current).not.toHaveAttribute("aria-invalid");
  });

  it("explains other failures under the form", async () => {
    const user = userEvent.setup();
    const offline = gatewayError("network");
    relayAccountApi.changePassword.mockRejectedValue(offline);
    render(<PasswordRow profile={PROFILE} />);
    const dialog = await openDialog(user);

    await fillValid(user, dialog);
    await user.click(fields(dialog).submit);

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "连不上 LuchiKey，请检查网络或代理设置",
    );
    expect(fields(dialog).current).not.toHaveAttribute("aria-invalid");
    expect(account.reportError).toHaveBeenCalledWith(offline);
    expect(account.endSession).not.toHaveBeenCalled();
  });

  it("hands an expired session to the account", async () => {
    const user = userEvent.setup();
    const expired = gatewayError("sessionExpired", undefined, 401);
    relayAccountApi.changePassword.mockRejectedValue(expired);
    render(<PasswordRow profile={PROFILE} />);
    const dialog = await openDialog(user);

    await fillValid(user, dialog);
    await user.click(fields(dialog).submit);

    await waitFor(() =>
      expect(account.reportError).toHaveBeenCalledWith(expired),
    );
    expect(account.endSession).not.toHaveBeenCalled();
  });

  it("cannot be sent twice or closed while the request is in flight", async () => {
    const user = userEvent.setup();
    const pending = deferred<{ signedOut: boolean }>();
    relayAccountApi.changePassword.mockReturnValue(pending.promise);
    render(<PasswordRow profile={PROFILE} />);
    const dialog = await openDialog(user);

    await fillValid(user, dialog);
    await user.click(fields(dialog).submit);

    const { submit, cancel, confirm } = fields(dialog);
    await waitFor(() => expect(submit).toBeDisabled());
    expect(submit).toHaveAttribute("aria-busy", "true");
    expect(cancel).toBeDisabled();
    await user.type(confirm, "{Enter}");
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("dialog", { name: DIALOG_NAME }),
    ).toBeInTheDocument();
    expect(relayAccountApi.changePassword).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ signedOut: true });
    });
    await waitFor(() => expect(account.endSession).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("starts empty again after it is closed and reopened, and gives focus back to the button", async () => {
    const user = userEvent.setup();
    render(<PasswordRow profile={PROFILE} />);
    const first = await openDialog(user);

    await fillValid(user, first);
    await user.click(fields(first).cancel);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "修改密码" })).toHaveFocus(),
    );

    const again = await openDialog(user);
    const { current, next, confirm } = fields(again);
    expect(current).toHaveValue("");
    expect(next).toHaveValue("");
    expect(confirm).toHaveValue("");
    expect(relayAccountApi.changePassword).not.toHaveBeenCalled();
  });

  it("offers a forgot/reset password escape hatch with inline captcha for email-code-registered users (P1-5)", async () => {
    const user = userEvent.setup();
    relayAccountApi.captcha.mockResolvedValue({
      captchaId: "cap-pwd",
      imageDataUrl: "data:image/png;base64,AAAA",
      expiresIn: 120,
    });
    render(<PasswordRow profile={PROFILE} />);
    const dialog = await openDialog(user);

    const hatch = within(dialog).getByTestId("lk-forgot-password-hatch");
    expect(hatch).toHaveTextContent(/从未设过密码/);
    await user.click(
      within(hatch).getByRole("button", { name: "发送重设密码邮件" }),
    );
    const captchaBlock = await within(hatch).findByTestId(
      "lk-forgot-password-captcha",
    );
    const submitBtn = within(captchaBlock).getByRole("button", {
      name: "发送重设密码邮件",
    });
    await waitFor(() => expect(submitBtn).not.toBeDisabled());
    await user.type(within(captchaBlock).getByLabelText("验证码"), "Ab12");
    await user.click(submitBtn);
    await waitFor(() =>
      expect(authApi.forgotPassword).toHaveBeenCalledWith("user@example.com", {
        captchaId: "cap-pwd",
        captchaAnswer: "Ab12",
      }),
    );
    expect(hatch).toHaveTextContent("重设密码邮件已发往 user@example.com");
  });
});
