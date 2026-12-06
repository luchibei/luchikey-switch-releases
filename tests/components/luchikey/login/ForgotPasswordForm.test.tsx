import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayError } from "./authFixtures";

const authApi = vi.hoisted(() => ({
  sendVerifyCode: vi.fn(),
  forgotPassword: vi.fn(),
  validateInvitation: vi.fn(),
  validatePromo: vi.fn(),
}));

vi.mock("@/lib/api/relayAuthPublic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAuthPublic")>()),
  authApi,
}));

import { ForgotPasswordForm } from "@/components/luchikey/login/ForgotPasswordForm";

function renderForm(initialEmail = "user@example.com") {
  const handlers = {
    onEmailChange: vi.fn(),
    onSignIn: vi.fn(),
    onReset: vi.fn(),
    onOpenWeb: vi.fn(),
  };
  render(<ForgotPasswordForm initialEmail={initialEmail} {...handlers} />);
  return handlers;
}

/** 假时钟下让挂起的 Promise 走完 */
async function flush() {
  await act(async () => {
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
  });
}

/**
 * 倒计时每秒走一格，下一格的定时器要等这一格渲染完才排上：一秒一秒地拨，
 * 每拨一次都让 React 渲染一遍
 */
async function passSeconds(seconds: number) {
  for (let second = 0; second < seconds; second += 1) {
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
  }
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  authApi.forgotPassword.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ForgotPasswordForm", () => {
  it("sends the reset email to the address from the sign-in form and says the same thing either way", async () => {
    const user = userEvent.setup();
    const handlers = renderForm();
    const email = screen.getByLabelText("邮箱");
    expect(email).toHaveValue("user@example.com");
    expect(email).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "发送重设邮件" }));
    await waitFor(() =>
      expect(authApi.forgotPassword).toHaveBeenCalledWith("user@example.com"),
    );
    // 网关不说这个邮箱注册过没有：一律说「如果注册过」
    const note = await screen.findByRole("status");
    expect(note).toHaveTextContent(
      "如果 user@example.com 注册过账号，重设密码的邮件已经发出",
    );
    expect(note).toHaveTextContent("30 分钟内有效，只有最新的一封能用");
    expect(note).toHaveTextContent(
      "直接点邮件里的链接，在打开的网页上设好新密码",
    );

    // 主按钮变成「改好了，去登录」，焦点也到了那里；重发要等 30 秒
    const next = screen.getByRole("button", { name: "改好了，去登录" });
    await waitFor(() => expect(next).toHaveFocus());
    expect(screen.getByRole("button", { name: "30 秒后重发" })).toBeDisabled();
    await user.click(next);
    expect(handlers.onSignIn).toHaveBeenCalledWith("user@example.com");

    await user.click(
      screen.getByRole("button", { name: "链接点不开？把它粘贴到应用里重设" }),
    );
    expect(handlers.onReset).toHaveBeenCalledTimes(1);
  });

  it("can be sent again only after 30 seconds", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-25T08:00:00.000Z"));
    renderForm();

    fireEvent.click(screen.getByRole("button", { name: "发送重设邮件" }));
    await flush();
    expect(authApi.forgotPassword).toHaveBeenCalledTimes(1);
    const waiting = screen.getByRole("button", { name: "30 秒后重发" });
    expect(waiting).toBeDisabled();
    fireEvent.click(waiting);
    await flush();
    expect(authApi.forgotPassword).toHaveBeenCalledTimes(1);

    await passSeconds(10);
    expect(screen.getByRole("button", { name: "20 秒后重发" })).toBeDisabled();
    await passSeconds(20);
    const again = screen.getByRole("button", { name: "重新发送" });
    expect(again).toBeEnabled();

    fireEvent.click(again);
    await flush();
    expect(authApi.forgotPassword).toHaveBeenCalledTimes(2);
  });

  it("checks the email before sending", async () => {
    const user = userEvent.setup();
    renderForm("");
    const email = screen.getByLabelText("邮箱");

    await user.click(screen.getByRole("button", { name: "发送重设邮件" }));
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(email).toHaveAccessibleDescription("请输入邮箱");
    expect(email).toHaveFocus();

    await user.type(email, "nope");
    expect(email).not.toHaveAttribute("aria-invalid");
    await user.keyboard("{Enter}");
    expect(email).toHaveAccessibleDescription("邮箱格式不对，请检查一下");
    expect(authApi.forgotPassword).not.toHaveBeenCalled();
  });

  it("waits as long as the gateway says when emails were sent too often", async () => {
    const user = userEvent.setup();
    authApi.forgotPassword.mockRejectedValue(
      relayError("rateLimited", undefined, { status: 429, retryAfter: 42 }),
    );
    renderForm();

    await user.click(screen.getByRole("button", { name: "发送重设邮件" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("操作太频繁");
    expect(screen.getByRole("button", { name: "42 秒后重发" })).toBeDisabled();
    // 没发出去：不说「邮件已经发出」
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says when the site has switched password reset off", async () => {
    const user = userEvent.setup();
    authApi.forgotPassword.mockRejectedValue(
      relayError("forbidden", "PASSWORD_RESET_DISABLED", { status: 403 }),
    );
    renderForm();

    await user.click(screen.getByRole("button", { name: "发送重设邮件" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "站点没开放找回密码，请联系客服",
    );
    expect(screen.getByRole("button", { name: "发送重设邮件" })).toBeEnabled();
  });

  it("goes on to the reset view or to the web page, and reports the email", async () => {
    const user = userEvent.setup();
    const handlers = renderForm("");

    await user.type(screen.getByLabelText("邮箱"), "a@b.co");
    expect(handlers.onEmailChange).toHaveBeenLastCalledWith("a@b.co");
    await user.click(
      screen.getByRole("button", { name: "已经收到重设邮件了？" }),
    );
    expect(handlers.onReset).toHaveBeenCalledTimes(1);
    await user.click(
      screen.getByRole("button", { name: "在网页控制台里找回密码" }),
    );
    expect(handlers.onOpenWeb).toHaveBeenCalledTimes(1);
    expect(authApi.forgotPassword).not.toHaveBeenCalled();
  });

  it("does not apply one email's resend cooldown to a different email", async () => {
    const user = userEvent.setup();
    renderForm("a@example.com");

    await user.click(screen.getByRole("button", { name: "发送重设邮件" }));
    expect(
      await screen.findByRole("button", { name: /秒后重发/ }),
    ).toBeDisabled();

    const email = screen.getByLabelText("邮箱");
    await user.clear(email);
    await user.type(email, "b@example.com");
    const send = screen.getByRole("button", { name: "重新发送" });
    expect(send).toBeEnabled();
    await user.click(send);
    await waitFor(() =>
      expect(authApi.forgotPassword).toHaveBeenLastCalledWith("b@example.com"),
    );
  });
});
