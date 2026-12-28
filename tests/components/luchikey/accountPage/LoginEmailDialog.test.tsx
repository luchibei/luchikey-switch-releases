import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  PROFILE,
  THIRD_PARTY_PROFILE,
  gatewayError,
} from "./accountBasicsFixtures";

const relayAccountApi = vi.hoisted(() => ({
  bindEmail: vi.fn(),
  captcha: vi.fn(),
}));
const emailBindingApi = vi.hoisted(() => ({ sendCode: vi.fn() }));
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
vi.mock("@/lib/api/relayProfile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayProfile")>()),
  emailBindingApi,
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

import { LoginEmailRow } from "@/components/luchikey/accountPage/LoginEmailRow";

type User = ReturnType<typeof userEvent.setup>;

async function openChange(user: User): Promise<HTMLElement> {
  await user.click(screen.getByRole("button", { name: "更换登录邮箱" }));
  return screen.findByRole("dialog", { name: "更换登录邮箱" });
}

/** 发送按钮跟着邮箱换 key（改邮箱时倒计时从头来）：每次都重新找 */
function sendButton(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", { name: "发送验证码" });
}

/** 填新邮箱、发验证码、等它发出去 */
async function sendCodeTo(user: User, dialog: HTMLElement, email: string) {
  await user.type(within(dialog).getByLabelText("新邮箱"), email);
  await user.click(sendButton(dialog));
  await waitFor(() =>
    expect(emailBindingApi.sendCode).toHaveBeenCalledWith(email),
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.bindEmail.mockReset().mockResolvedValue({ signedOut: true });
  emailBindingApi.sendCode.mockReset().mockResolvedValue(undefined);
  authApi.forgotPassword.mockReset().mockResolvedValue(undefined);
  account.reportError.mockReset();
  account.endSession.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("LoginEmailRow", () => {
  it("shows the sign-in email with a change button", () => {
    render(<LoginEmailRow profile={PROFILE} />);

    expect(screen.getByText("登录邮箱")).toBeInTheDocument();
    expect(screen.getByText("user@example.com")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "更换登录邮箱" }),
    ).toHaveTextContent("更换");
  });

  it("says a third-party account has no sign-in email yet, without showing the placeholder address", () => {
    render(<LoginEmailRow profile={THIRD_PARTY_PROFILE} />);

    expect(screen.getByText("还没有登录邮箱")).toBeInTheDocument();
    expect(screen.getByText(/绑定后就能用邮箱和密码登录/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "绑定邮箱" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(THIRD_PARTY_PROFILE.email)).toBeNull();
  });
});

describe("LoginEmailDialog", () => {
  it("sends a code to the new address and changes the sign-in email", async () => {
    const user = userEvent.setup();
    render(<LoginEmailRow profile={PROFILE} />);
    const dialog = await openChange(user);

    expect(dialog).toHaveTextContent("现在是 user@example.com");
    expect(dialog).toHaveTextContent("验证码 15 分钟内有效，最多能试 5 次");
    expect(dialog).toHaveTextContent("密码输错也会用掉这个验证码");
    expect(dialog).toHaveTextContent("要用新邮箱重新登录");
    expect(within(dialog).getByLabelText("新邮箱")).toHaveFocus();
    expect(sendButton(dialog)).toBeDisabled();

    await sendCodeTo(user, dialog, "New@Example.com");
    expect(
      await within(dialog).findByText("验证码已发到 New@Example.com，请查收"),
    ).toBeInTheDocument();
    const code = within(dialog).getByLabelText("邮箱验证码");
    await waitFor(() => expect(code).toHaveFocus());
    expect(
      within(dialog).getByRole("button", { name: /秒后重发/ }),
    ).toBeDisabled();

    // 输满 6 位，光标自己到密码框
    await user.type(code, "123456");
    const password = within(dialog).getByLabelText("当前密码");
    expect(password).toHaveFocus();
    await user.type(password, "old-secret");
    await user.click(within(dialog).getByRole("button", { name: "更换邮箱" }));

    // 网关存的是小写：登录页上填小写的新邮箱
    await waitFor(() =>
      expect(account.endSession).toHaveBeenCalledWith({
        kind: "emailChanged",
        email: "new@example.com",
      }),
    );
    expect(relayAccountApi.bindEmail).toHaveBeenCalledWith({
      email: "New@Example.com",
      verifyCode: "123456",
      password: "old-secret",
      firstBind: false,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("refuses the current address and anything that is not an email", async () => {
    const user = userEvent.setup();
    render(<LoginEmailRow profile={PROFILE} />);
    const dialog = await openChange(user);
    const email = within(dialog).getByLabelText("新邮箱");

    // 大小写不同也是同一个邮箱：马上说，发送按钮是灰的
    await user.type(email, "USER@example.com");
    expect(email).toHaveAccessibleDescription(
      "这就是现在的登录邮箱，请填一个新的",
    );
    expect(sendButton(dialog)).toBeDisabled();

    await user.clear(email);
    await user.type(email, "not-an-email");
    expect(sendButton(dialog)).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "更换邮箱" }));

    expect(email).toHaveAccessibleDescription("邮箱格式不对");
    expect(email).toHaveFocus();
    expect(
      within(dialog).getByLabelText("邮箱验证码"),
    ).toHaveAccessibleDescription("请输入邮件里的 6 位验证码");
    expect(
      within(dialog).getByLabelText("当前密码"),
    ).toHaveAccessibleDescription("请输入当前密码");
    expect(emailBindingApi.sendCode).not.toHaveBeenCalled();
    expect(relayAccountApi.bindEmail).not.toHaveBeenCalled();
  });

  it("says under the email why no code could be sent to it", async () => {
    const user = userEvent.setup();
    const taken = gatewayError("conflict", "EMAIL_EXISTS", 409);
    emailBindingApi.sendCode.mockRejectedValue(taken);
    render(<LoginEmailRow profile={PROFILE} />);
    const dialog = await openChange(user);

    await sendCodeTo(user, dialog, "taken@example.com");

    const email = within(dialog).getByLabelText("新邮箱");
    await waitFor(() => expect(email).toHaveAttribute("aria-invalid", "true"));
    expect(email).toHaveAccessibleDescription(/已经被别的账号用了/);
    expect(email).toHaveFocus();
    expect(account.reportError).toHaveBeenCalledWith(taken);
    expect(within(dialog).queryByText(/验证码已发到/)).toBeNull();
    // 换一个邮箱，提示就去掉，也能马上发
    await user.type(email, "x");
    expect(email).not.toHaveAttribute("aria-invalid");
    expect(sendButton(dialog)).toBeEnabled();
  });

  it("waits as long as the gateway says when codes are sent too often", async () => {
    const user = userEvent.setup();
    emailBindingApi.sendCode.mockRejectedValue({
      ...gatewayError("rateLimited", "VERIFY_CODE_TOO_FREQUENT", 429),
      retryAfter: 42,
    });
    render(<LoginEmailRow profile={PROFILE} />);
    const dialog = await openChange(user);

    await sendCodeTo(user, dialog, "new@example.com");

    const code = within(dialog).getByLabelText("邮箱验证码");
    await waitFor(() =>
      expect(code).toHaveAccessibleDescription(
        "验证码发得太频繁，请过 60 秒再试",
      ),
    );
    expect(
      within(dialog).getByRole("button", { name: /秒后重发/ }),
    ).toHaveTextContent("42 秒后重发");
  });

  it("asks for a new code after a wrong password used it up", async () => {
    const user = userEvent.setup();
    const wrong = gatewayError("invalidRequest", "PASSWORD_INCORRECT", 400);
    relayAccountApi.bindEmail.mockRejectedValue(wrong);
    render(<LoginEmailRow profile={PROFILE} />);
    const dialog = await openChange(user);

    await sendCodeTo(user, dialog, "new@example.com");
    await user.type(within(dialog).getByLabelText("邮箱验证码"), "123456");
    await user.type(within(dialog).getByLabelText("当前密码"), "wrong-one");
    await user.click(within(dialog).getByRole("button", { name: "更换邮箱" }));

    const password = within(dialog).getByLabelText("当前密码");
    await waitFor(() =>
      expect(password).toHaveAccessibleDescription("密码不对"),
    );
    expect(password).toHaveFocus();
    // 网关先用掉了验证码：清掉，提示重新发送
    const code = within(dialog).getByLabelText("邮箱验证码");
    expect(code).toHaveValue("");
    expect(code).toHaveAccessibleDescription(
      "这个验证码已经用掉了，请重新发送一个",
    );
    expect(within(dialog).queryByText(/验证码已发到/)).toBeNull();
    expect(account.reportError).toHaveBeenCalledWith(wrong);
    expect(account.endSession).not.toHaveBeenCalled();
    expect(
      screen.getByRole("dialog", { name: "更换登录邮箱" }),
    ).toBeInTheDocument();
  });

  it("keeps the code and points at it when it is wrong", async () => {
    const user = userEvent.setup();
    relayAccountApi.bindEmail.mockRejectedValue(
      gatewayError("invalidRequest", "INVALID_VERIFY_CODE", 400),
    );
    render(<LoginEmailRow profile={PROFILE} />);
    const dialog = await openChange(user);

    await sendCodeTo(user, dialog, "new@example.com");
    await user.type(within(dialog).getByLabelText("邮箱验证码"), "111111");
    await user.type(within(dialog).getByLabelText("当前密码"), "old-secret");
    await user.click(within(dialog).getByRole("button", { name: "更换邮箱" }));

    const code = within(dialog).getByLabelText("邮箱验证码");
    await waitFor(() =>
      expect(code).toHaveAccessibleDescription("验证码不对或已过期"),
    );
    expect(code).toHaveFocus();
    expect(code).toHaveValue("111111");
    expect(within(dialog).getByLabelText("当前密码")).not.toHaveAttribute(
      "aria-invalid",
    );
  });

  it("lets a third-party account bind an email and set its sign-in password", async () => {
    const user = userEvent.setup();
    render(<LoginEmailRow profile={THIRD_PARTY_PROFILE} />);
    await user.click(screen.getByRole("button", { name: "绑定邮箱" }));
    const dialog = await screen.findByRole("dialog", { name: "绑定登录邮箱" });

    expect(within(dialog).queryByLabelText("当前密码")).toBeNull();
    // 第一次绑定不核对密码，不会因为密码用掉验证码
    expect(dialog).not.toHaveTextContent("密码输错也会用掉");
    await user.type(within(dialog).getByLabelText("邮箱"), "me@example.com");
    await user.click(sendButton(dialog));
    await waitFor(() =>
      expect(emailBindingApi.sendCode).toHaveBeenCalledWith("me@example.com"),
    );
    await user.type(within(dialog).getByLabelText("邮箱验证码"), "654321");

    const setPassword = within(dialog).getByLabelText("设置登录密码");
    const confirm = within(dialog).getByLabelText("确认密码");
    expect(setPassword).toHaveAttribute("autocomplete", "new-password");
    await user.type(setPassword, "abc");
    await user.type(confirm, "abc");
    const submit = within(dialog).getByRole("button", { name: "绑定邮箱" });
    await user.click(submit);
    expect(setPassword).toHaveAccessibleDescription(/密码至少要 6 个字符/);
    expect(setPassword).toHaveFocus();
    expect(relayAccountApi.bindEmail).not.toHaveBeenCalled();

    await user.clear(setPassword);
    await user.type(setPassword, "brand-new-1");
    await user.clear(confirm);
    await user.type(confirm, "brand-new-2");
    expect(confirm).toHaveAccessibleDescription("两次输入的密码不一样");
    await user.clear(confirm);
    await user.type(confirm, "brand-new-1");
    await user.click(submit);

    await waitFor(() =>
      expect(account.endSession).toHaveBeenCalledWith({
        kind: "emailBound",
        email: "me@example.com",
      }),
    );
    expect(relayAccountApi.bindEmail).toHaveBeenCalledWith({
      email: "me@example.com",
      verifyCode: "654321",
      password: "brand-new-1",
      firstBind: true,
    });
  });

  it("starts empty again after it is closed and reopened", async () => {
    const user = userEvent.setup();
    render(<LoginEmailRow profile={PROFILE} />);
    const first = await openChange(user);

    await user.type(within(first).getByLabelText("新邮箱"), "new@example.com");
    await user.type(within(first).getByLabelText("邮箱验证码"), "12");
    await user.type(within(first).getByLabelText("当前密码"), "old-secret");
    await user.click(within(first).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const again = await openChange(user);
    expect(within(again).getByLabelText("新邮箱")).toHaveValue("");
    expect(within(again).getByLabelText("邮箱验证码")).toHaveValue("");
    expect(within(again).getByLabelText("当前密码")).toHaveValue("");
    expect(relayAccountApi.bindEmail).not.toHaveBeenCalled();
  });

  it("shows forgot/reset password hatch with inline captcha on change-email flow and hides it on first-bind flow (P1-5)", async () => {
    const user = userEvent.setup();
    relayAccountApi.captcha.mockResolvedValue({
      captchaId: "cap-email",
      imageDataUrl: "data:image/png;base64,AAAA",
      expiresIn: 120,
    });
    const { unmount } = render(<LoginEmailRow profile={PROFILE} />);
    const changeDialog = await openChange(user);
    const hatch = within(changeDialog).getByTestId("lk-forgot-password-hatch");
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
    await user.type(within(captchaBlock).getByLabelText("验证码"), "Cd34");
    await user.click(submitBtn);
    await waitFor(() =>
      expect(authApi.forgotPassword).toHaveBeenCalledWith("user@example.com", {
        captchaId: "cap-email",
        captchaAnswer: "Cd34",
      }),
    );
    unmount();

    render(<LoginEmailRow profile={THIRD_PARTY_PROFILE} />);
    await user.click(screen.getByRole("button", { name: "绑定邮箱" }));
    const bindDialog = await screen.findByRole("dialog", {
      name: "绑定登录邮箱",
    });
    expect(
      within(bindDialog).queryByTestId("lk-forgot-password-hatch"),
    ).toBeNull();
  });
});
