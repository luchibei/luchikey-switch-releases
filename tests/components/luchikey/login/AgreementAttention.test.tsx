import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({
  loginAgreement: vi.fn(),
  captcha: vi.fn(),
  login: vi.fn(),
  register: vi.fn(),
}));
const authApi = vi.hoisted(() => ({
  getCaptcha: vi.fn(),
  sendVerifyCode: vi.fn(),
  validateInvitation: vi.fn(),
  validatePromo: vi.fn(),
}));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));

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
import { RegisterForm } from "@/components/luchikey/login/RegisterForm";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  localStorage.clear();
  relayAccountApi.login.mockReset();
  relayAccountApi.register.mockReset();
  relayAccountApi.captcha.mockReset().mockResolvedValue({
    captchaId: "cap-1",
    imageDataUrl: "data:image/png;base64,AA==",
  });
  relayAccountApi.loginAgreement.mockReset().mockResolvedValue({
    enabled: true,
    mode: "checkbox",
    revision: "v1",
    updatedAt: null,
    documents: [{ id: "terms", title: "服务条款", contentMd: "条款" }],
  });
  authApi.getCaptcha.mockReset().mockResolvedValue({
    captchaId: "cap-1",
    imageDataUrl: "data:image/png;base64,AA==",
  });
  usageApi.publicSettings.mockReset().mockResolvedValue({});
});

describe("AgreementAttention", () => {
  it("highlights and focuses agreement checkbox in LoginForm when unchecked", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <LoginForm
          onSignedIn={vi.fn()}
          onForgot={vi.fn()}
          forgotClosed={false}
        />
      </QueryClientProvider>,
    );

    await user.type(screen.getByLabelText("邮箱"), "user@example.com");
    await user.type(screen.getByLabelText("密码"), "secret1");
    await user.type(await screen.findByLabelText("验证码"), "1234");
    const checkbox = await screen.findByRole("checkbox");
    await user.click(screen.getByRole("button", { name: "登录" }));

    expect(relayAccountApi.login).not.toHaveBeenCalled();
    expect(checkbox).toHaveFocus();
    expect(checkbox.closest("[data-attention='true']")).not.toBeNull();
  });

  it("blocks RegisterForm submit and highlights checkbox when unchecked", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <RegisterForm
          settings={{
            emailVerifyEnabled: false,
            invitationCodeEnabled: false,
            promoCodeEnabled: false,
            affiliateEnabled: false,
            emailSuffixWhitelist: [],
          }}
          initialEmail=""
          onEmailChange={vi.fn()}
          onRegistered={vi.fn()}
          onSignIn={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.type(screen.getByLabelText("邮箱"), "new@example.com");
    await user.type(screen.getByLabelText("密码"), "secret1");
    await user.type(screen.getByLabelText("确认密码"), "secret1");
    await user.type(await screen.findByLabelText("验证码"), "1234");
    const checkbox = await screen.findByRole("checkbox");
    await user.click(screen.getByRole("button", { name: "注册并登录" }));

    expect(relayAccountApi.register).not.toHaveBeenCalled();
    expect(checkbox).toHaveFocus();
    expect(checkbox.closest("[data-attention='true']")).not.toBeNull();
  });
});
