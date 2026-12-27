import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { PARITY_MESSAGES } from "@/i18n/luchikeyParity";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import {
  AGREEMENT,
  gatewaySettings,
  relayError,
  signedInAs,
} from "./authFixtures";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  loginAgreement: vi.fn(),
  captcha: vi.fn(),
  login: vi.fn(),
  loginWithEmailCode: vi.fn(),
  loginTwoFactor: vi.fn(),
}));
const authApi = vi.hoisted(() => ({
  sendVerifyCode: vi.fn(),
}));
const usageApi = vi.hoisted(() => ({
  publicSettings: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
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
vi.mock("@/lib/toast", () => ({ toast }));

import { LoginForm } from "@/components/luchikey/login/LoginForm";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle(
    "zh",
    "translation",
    { luchikey: PARITY_MESSAGES.zh },
    true,
    true,
  );
});

beforeEach(() => {
  localStorage.clear();
  relayAccountApi.loginAgreement.mockReset().mockResolvedValue({
    ...AGREEMENT,
    enabled: false,
  });
  relayAccountApi.captcha.mockReset().mockResolvedValue({
    captchaId: "cap-1",
    imageDataUrl: "data:image/png;base64,AAAA",
    expiresIn: 300,
  });
  relayAccountApi.loginWithEmailCode.mockReset();
  authApi.sendVerifyCode.mockReset().mockResolvedValue({ cooldownSeconds: 60 });
  usageApi.publicSettings
    .mockReset()
    .mockResolvedValue(gatewaySettings({ externalCaptcha: false }));
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
  toast.warning.mockReset();
});

describe("LoginForm email verification code login (#497 P1-2)", () => {
  it("sends login verify code, handles needsCreateConfirmation + suggestedEmail, and signs in on confirm", async () => {
    const user = userEvent.setup();
    const onSignedIn = vi.fn();
    const signedAccount = signedInAs("user@gmail.com");

    relayAccountApi.loginWithEmailCode
      .mockResolvedValueOnce({
        status: "needsCreateConfirmation",
        email: "user@gamil.com",
        suggestedEmail: "user@gmail.com",
      })
      .mockResolvedValueOnce({
        status: "signedIn",
        account: signedAccount,
        createdAccount: true,
      });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <LoginForm onSignedIn={onSignedIn} onForgot={vi.fn()} />
      </QueryClientProvider>,
    );

    const emailCodeTab = await screen.findByRole("button", {
      name: "邮箱验证码登录",
    });
    await user.click(emailCodeTab);

    await user.type(screen.getByLabelText("邮箱"), "user@gamil.com");
    const captchaInput = await screen.findByLabelText("验证码");
    const codeInput = screen.getByLabelText("邮箱验证码");
    expect(
      captchaInput.compareDocumentPosition(codeInput) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.type(captchaInput, "ab12");
    await user.click(screen.getByRole("button", { name: "发送验证码" }));
    await waitFor(() =>
      expect(authApi.sendVerifyCode).toHaveBeenCalledWith(
        "user@gamil.com",
        "login",
        { captchaId: "cap-1", captchaAnswer: "ab12" },
      ),
    );
    // 发送冷却期间隐藏图形验证码（对齐网页版 5b70a7133）
    expect(screen.queryByLabelText("验证码")).toBeNull();

    await user.type(screen.getByLabelText("邮箱验证码"), "123456");
    await user.click(screen.getByRole("button", { name: "验证码登录" }));

    const confirmBox = await screen.findByTestId(
      "lk-email-code-create-confirm",
    );
    expect(confirmBox).toHaveTextContent("user@gamil.com");
    expect(confirmBox).toHaveTextContent("user@gmail.com");
    // Competing bottom "验证码登录" submit button is hidden while create confirmation is shown (P2-7)
    expect(screen.queryByRole("button", { name: "验证码登录" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "确认创建并登录" }));
    await waitFor(() =>
      expect(relayAccountApi.loginWithEmailCode).toHaveBeenLastCalledWith({
        email: "user@gamil.com",
        code: "123456",
        confirmCreate: true,
        agreementAccepted: true,
      }),
    );
    expect(onSignedIn).toHaveBeenCalledWith(signedAccount);
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringContaining("已为你创建新账号"),
    );
  });

  it("P1-3: suggests email typo fix pre-send, enforces 6-digit code & agreement on Enter, and sends inviteCode/affCode on confirmCreate", async () => {
    const user = userEvent.setup();
    const onSignedIn = vi.fn();
    relayAccountApi.loginAgreement.mockResolvedValue({
      ...AGREEMENT,
      enabled: true,
    });
    usageApi.publicSettings.mockResolvedValue(
      gatewaySettings({
        externalCaptcha: false,
        invitationCodeEnabled: true,
        affiliateEnabled: true,
        lotteryAffiliateCompatEnabled: true,
      }),
    );
    relayAccountApi.loginWithEmailCode
      .mockResolvedValueOnce({
        status: "needsCreateConfirmation",
        email: "newuser@gmail.com",
      })
      .mockResolvedValueOnce({
        status: "signedIn",
        account: signedInAs("newuser@gmail.com"),
        createdAccount: true,
      });

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <LoginForm onSignedIn={onSignedIn} onForgot={vi.fn()} />
      </QueryClientProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "邮箱验证码登录" }),
    );
    const emailInput = screen.getByLabelText("邮箱");
    await user.type(emailInput, "newuser@gamil.com");

    // Pre-send typo suggestion appears BEFORE sending code
    const suggestion = screen.getByTestId("lk-email-typo-suggestion");
    expect(suggestion).toHaveTextContent("newuser@gmail.com");
    await user.click(
      screen.getByRole("button", { name: "改用 newuser@gmail.com" }),
    );
    expect(emailInput).toHaveValue("newuser@gmail.com");

    // Enter with unchecked agreement is blocked
    const codeInput = screen.getByLabelText("邮箱验证码");
    await user.type(codeInput, "123{Enter}");
    expect(relayAccountApi.loginWithEmailCode).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/协议/);

    // Check agreement, short non-6-digit code is rejected locally
    await user.click(screen.getByRole("checkbox"));
    await user.type(codeInput, "{Enter}");
    expect(relayAccountApi.loginWithEmailCode).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "请输入 6 位数字验证码",
    );

    // Valid 6-digit code proceeds to createConfirm with invitation + affiliate fields
    await user.clear(codeInput);
    await user.type(codeInput, "654321{Enter}");
    const confirmBox = await screen.findByTestId(
      "lk-email-code-create-confirm",
    );
    const inviteInput = screen.getByTestId("lk-email-code-invite-input");
    // Missing required invitation code blocks submit
    await user.click(screen.getByRole("button", { name: "确认创建并登录" }));
    expect(relayAccountApi.loginWithEmailCode).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent("请输入邀请码");

    await user.type(inviteInput, "INV-888");
    const affInput = screen.getByLabelText("推荐人的邀请码（可选）");
    await user.type(affInput, "AFF-999");
    await user.click(screen.getByRole("button", { name: "确认创建并登录" }));
    await waitFor(() =>
      expect(relayAccountApi.loginWithEmailCode).toHaveBeenLastCalledWith({
        email: "newuser@gmail.com",
        code: "654321",
        confirmCreate: true,
        inviteCode: "INV-888",
        affCode: "AFF-999",
        agreementAccepted: true,
      }),
    );
    expect(confirmBox).not.toBeInTheDocument();
  });

  it("P0-2: hides email-code & native password form and skips PNG captcha when externalCaptcha is enabled", async () => {
    usageApi.publicSettings.mockResolvedValue(
      gatewaySettings({ externalCaptcha: true }),
    );
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <LoginForm onSignedIn={vi.fn()} onForgot={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(usageApi.publicSettings).toHaveBeenCalled());
    expect(
      await screen.findByTestId("lk-external-captcha-notice"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "邮箱验证码登录" })).toBeNull();
    expect(screen.queryByLabelText("密码")).toBeNull();
    expect(screen.queryByLabelText("验证码")).toBeNull();
    expect(
      screen.getByRole("button", { name: "在浏览器中完成安全验证并登录" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "忘记密码" }),
    ).toBeInTheDocument();
  });

  it("refreshes local PNG captcha when sendVerifyCode fails in emailCode mode", async () => {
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
    authApi.sendVerifyCode.mockRejectedValueOnce(
      relayError("captchaInvalid", "CAPTCHA_MISMATCH", { status: 400 }),
    );

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <LoginForm onSignedIn={vi.fn()} onForgot={vi.fn()} />
      </QueryClientProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "邮箱验证码登录" }),
    );
    await user.type(screen.getByLabelText("邮箱"), "user@gmail.com");
    const captchaInput = await screen.findByLabelText("验证码");
    await user.type(captchaInput, "wrong");
    await user.click(screen.getByRole("button", { name: "发送验证码" }));

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await waitFor(() =>
      expect(relayAccountApi.captcha).toHaveBeenCalledTimes(2),
    );
    expect(captchaInput).toHaveValue("");
    await waitFor(() => expect(captchaInput).toHaveFocus());
  });
});
