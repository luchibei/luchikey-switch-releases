import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { PARITY_MESSAGES } from "@/i18n/luchikeyParity";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import { AGREEMENT, gatewaySettings, signedInAs } from "./authFixtures";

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
    await user.click(screen.getByRole("button", { name: "发送验证码" }));
    await waitFor(() =>
      expect(authApi.sendVerifyCode).toHaveBeenCalledWith(
        "user@gamil.com",
        "login",
      ),
    );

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
  });

  it("hides email-code login tab when externalCaptcha is enabled", async () => {
    usageApi.publicSettings.mockResolvedValue(
      gatewaySettings({ externalCaptcha: true }),
    );
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <LoginForm onSignedIn={vi.fn()} onForgot={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(usageApi.publicSettings).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "邮箱验证码登录" }),
      ).toBeNull(),
    );
  });
});
