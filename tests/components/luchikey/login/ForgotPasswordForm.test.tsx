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
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import { gatewaySettings, relayError } from "./authFixtures";

const relayAccountApi = vi.hoisted(() => ({
  captcha: vi.fn(),
}));
const authApi = vi.hoisted(() => ({
  sendVerifyCode: vi.fn(),
  forgotPassword: vi.fn(),
  validateInvitation: vi.fn(),
  validatePromo: vi.fn(),
}));
const usageApi = vi.hoisted(() => ({
  publicSettings: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayAuthPublic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAuthPublic")>()),
  authApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));

import { ForgotPasswordForm } from "@/components/luchikey/login/ForgotPasswordForm";

function renderForm(initialEmail = "user@example.com") {
  const handlers = {
    onEmailChange: vi.fn(),
    onSignIn: vi.fn(),
    onReset: vi.fn(),
    onOpenWeb: vi.fn(),
  };
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ForgotPasswordForm initialEmail={initialEmail} {...handlers} />
    </QueryClientProvider>,
  );
  return handlers;
}

async function fillCaptcha(
  user: ReturnType<typeof userEvent.setup>,
  answer = "ab12",
) {
  const input = await screen.findByLabelText("验证码");
  await waitFor(() => expect(relayAccountApi.captcha).toHaveBeenCalled());
  await user.type(input, answer);
  return input;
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
  relayAccountApi.captcha.mockReset().mockResolvedValue({
    captchaId: "cap-1",
    imageDataUrl: "data:image/png;base64,AAAA",
    expiresIn: 300,
  });
  authApi.forgotPassword.mockReset().mockResolvedValue(undefined);
  usageApi.publicSettings.mockReset().mockResolvedValue(gatewaySettings());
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

    await fillCaptcha(user);
    await user.click(screen.getByRole("button", { name: "发送重设邮件" }));
    await waitFor(() =>
      expect(authApi.forgotPassword).toHaveBeenCalledWith("user@example.com", {
        captchaId: "cap-1",
        captchaAnswer: "ab12",
      }),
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

    // 冷却期间隐藏图形验证码
    expect(screen.queryByLabelText("验证码")).toBeNull();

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
    await flush();

    fireEvent.change(screen.getByLabelText("验证码"), {
      target: { value: "ab12" },
    });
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
    await act(async () => {
      vi.advanceTimersByTime(0);
    });
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(0);
    });
    await flush();
    const again = screen.getByRole("button", { name: "重新发送" });
    expect(again).toBeEnabled();

    fireEvent.change(screen.getByLabelText("验证码"), {
      target: { value: "cd34" },
    });
    fireEvent.click(again);
    await flush();
    expect(authApi.forgotPassword).toHaveBeenCalledTimes(2);
  });

  it("checks the email before sending", async () => {
    const user = userEvent.setup();
    renderForm("");
    const email = screen.getByLabelText("邮箱");
    await waitFor(() => expect(relayAccountApi.captcha).toHaveBeenCalled());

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

    await fillCaptcha(user);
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

    await fillCaptcha(user);
    await user.click(screen.getByRole("button", { name: "发送重设邮件" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "站点没开放找回密码，请联系客服",
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "发送重设邮件" }),
      ).toBeEnabled(),
    );
  });

  it("refreshes captcha when forgotPassword fails with CAPTCHA_MISMATCH", async () => {
    const user = userEvent.setup();
    relayAccountApi.captcha
      .mockResolvedValueOnce({
        captchaId: "cap-1",
        imageDataUrl: "data:image/png;base64,AAAA",
        expiresIn: 300,
      })
      .mockResolvedValueOnce({
        captchaId: "cap-2",
        imageDataUrl: "data:image/png;base64,BBBB",
        expiresIn: 300,
      });
    authApi.forgotPassword.mockRejectedValueOnce(
      relayError("captchaInvalid", "CAPTCHA_MISMATCH", { status: 400 }),
    );
    renderForm();

    const captchaInput = await fillCaptcha(user, "bad3");
    await user.click(screen.getByRole("button", { name: "发送重设邮件" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await waitFor(() =>
      expect(relayAccountApi.captcha).toHaveBeenCalledTimes(2),
    );
    expect(captchaInput).toHaveValue("");
    await waitFor(() => expect(captchaInput).toHaveFocus());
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

    await fillCaptcha(user, "ab12");
    await user.click(screen.getByRole("button", { name: "发送重设邮件" }));
    expect(
      await screen.findByRole("button", { name: /秒后重发/ }),
    ).toBeDisabled();

    const email = screen.getByLabelText("邮箱");
    await user.clear(email);
    await user.type(email, "b@example.com");
    await fillCaptcha(user, "cd34");
    expect(
      screen.queryByRole("button", { name: "改好了，去登录" }),
    ).not.toBeInTheDocument();
    const send = screen.getByRole("button", { name: "发送重设邮件" });
    expect(send).toBeEnabled();
    await user.click(send);
    await waitFor(() =>
      expect(authApi.forgotPassword).toHaveBeenLastCalledWith("b@example.com", {
        captchaId: "cap-1",
        captchaAnswer: "cd34",
      }),
    );
  });
});
