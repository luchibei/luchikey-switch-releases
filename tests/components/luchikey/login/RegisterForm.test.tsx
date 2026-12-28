import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import {
  AGREEMENT,
  SIGNED_OUT,
  gatewaySettings,
  relayError,
  signedInAs,
} from "./authFixtures";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  loginAgreement: vi.fn(),
  captcha: vi.fn(),
  register: vi.fn(),
  setPreferredOrigin: vi.fn(),
}));
const authApi = vi.hoisted(() => ({
  sendVerifyCode: vi.fn(),
  forgotPassword: vi.fn(),
  validateInvitation: vi.fn(),
  validatePromo: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayAuthPublic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAuthPublic")>()),
  authApi,
}));

import {
  RegisterForm,
  type RegisterSettings,
} from "@/components/luchikey/login/RegisterForm";

type User = ReturnType<typeof userEvent.setup>;

function renderForm(settings: Partial<RegisterSettings> = {}) {
  const handlers = {
    onEmailChange: vi.fn(),
    onRegistered: vi.fn(),
    onSignIn: vi.fn(),
  };
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <RegisterForm
        settings={{ ...gatewaySettings(), ...settings }}
        initialEmail=""
        {...handlers}
      />
    </QueryClientProvider>,
  );
  return handlers;
}

async function fillBasics(user: User, email = "new@example.com") {
  await user.type(screen.getByLabelText("邮箱"), email);
  await user.type(screen.getByLabelText("密码"), "secret1");
  await user.type(screen.getByLabelText("确认密码"), "secret1");
}

/** 默认同意过这一版协议：等勾选框自动勾上了再开始填 */
async function renderReady(settings: Partial<RegisterSettings> = {}) {
  const handlers = renderForm(settings);
  await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
  return handlers;
}

async function fillCaptcha(user: User, answer = "ab12") {
  const input = await screen.findByLabelText("验证码");
  await waitFor(() => expect(relayAccountApi.captcha).toHaveBeenCalled());
  await user.type(input, answer);
  return input;
}

const submit = (user: User) =>
  user.click(screen.getByRole("button", { name: "注册并登录" }));

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("luchikey-login-agreement", "r1");
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_OUT);
  relayAccountApi.setPreferredOrigin.mockReset().mockResolvedValue({
    ...SIGNED_OUT,
    preferredOrigin: null,
    effectiveOrigin: "https://luchikeyai.com",
    availableOrigins: [
      "https://luchikeyai.com",
      "https://sub2api.luchikey.com",
    ],
  });
  relayAccountApi.loginAgreement.mockReset().mockResolvedValue(AGREEMENT);
  relayAccountApi.captcha.mockReset().mockResolvedValue({
    captchaId: "cap-1",
    imageDataUrl: "data:image/png;base64,AAAA",
    expiresIn: 300,
  });
  relayAccountApi.register.mockReset().mockResolvedValue({
    status: "signedIn",
    account: signedInAs("new@example.com"),
  });
  authApi.sendVerifyCode.mockReset().mockResolvedValue({ cooldownSeconds: 60 });
  authApi.validateInvitation
    .mockReset()
    .mockResolvedValue({ valid: true, errorCode: null });
  authApi.validatePromo.mockReset();
});

describe("RegisterForm", () => {
  it("signs up with an email and a password and remembers the agreement", async () => {
    const user = userEvent.setup();
    localStorage.clear();
    const handlers = renderForm();
    expect(screen.getByLabelText("邮箱")).toHaveFocus();

    await fillBasics(user);
    await fillCaptcha(user);
    await user.click(await screen.findByRole("checkbox"));
    await submit(user);

    await waitFor(() =>
      expect(relayAccountApi.register).toHaveBeenCalledWith({
        email: "new@example.com",
        password: "secret1",
        verifyCode: null,
        invitationCode: null,
        promoCode: null,
        affCode: null,
        captchaId: "cap-1",
        captchaAnswer: "ab12",
      }),
    );
    expect(handlers.onRegistered).toHaveBeenCalledWith(
      signedInAs("new@example.com"),
    );
    expect(handlers.onEmailChange).toHaveBeenLastCalledWith("new@example.com");
    expect(localStorage.getItem("luchikey-login-agreement")).toBe("r1");
    // 站点没开的项不出现
    expect(screen.queryByLabelText("邮箱验证码")).toBeNull();
    expect(screen.queryByLabelText("邀请码")).toBeNull();
    expect(screen.queryByLabelText("优惠码（可选）")).toBeNull();
  });

  it("needs the agreement before signing up", async () => {
    const user = userEvent.setup();
    localStorage.clear();
    renderForm();
    await fillBasics(user);
    await fillCaptcha(user);
    await screen.findByRole("checkbox");
    await submit(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "请先阅读并勾选同意协议",
    );
    expect(relayAccountApi.register).not.toHaveBeenCalled();
    // 勾上就清掉这条提示
    await user.click(screen.getByRole("checkbox"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("checks every field on this computer before sending anything", async () => {
    const user = userEvent.setup();
    await renderReady();

    await submit(user);
    const email = screen.getByLabelText("邮箱");
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(email).toHaveAccessibleDescription("请输入邮箱");
    expect(email).toHaveFocus();

    await user.type(email, "not-an-email");
    await user.type(screen.getByLabelText("密码"), "abc");
    await user.type(screen.getByLabelText("确认密码"), "abd");
    await submit(user);
    expect(email).toHaveAccessibleDescription("邮箱格式不对，请检查一下");
    expect(screen.getByLabelText("密码")).toHaveAccessibleDescription(
      "密码至少要 6 个字符",
    );
    expect(screen.getByLabelText("确认密码")).toHaveAccessibleDescription(
      "两次输入的密码不一致",
    );

    // 72 字节是网关的上限：25 个汉字是 75 个字节
    await user.clear(email);
    await user.type(email, "new@example.com");
    await user.clear(screen.getByLabelText("密码"));
    await user.type(screen.getByLabelText("密码"), "密".repeat(25));
    await submit(user);
    expect(screen.getByLabelText("密码")).toHaveAccessibleDescription(
      "密码太长了：最多 72 个字节（一个汉字算 3 个字节）",
    );
    expect(screen.getByLabelText("密码")).toHaveFocus();
    expect(relayAccountApi.register).not.toHaveBeenCalled();
  });

  it("sends the email code and signs up with it and the invitation code", async () => {
    const user = userEvent.setup();
    await renderReady({
      emailVerifyEnabled: true,
      invitationCodeEnabled: true,
      affiliateEnabled: true,
    });

    // 邮箱填好之前发不了验证码
    const send = screen.getByRole("button", { name: "发送验证码" });
    expect(send).toBeDisabled();
    await fillBasics(user);
    await fillCaptcha(user);
    await user.click(send);

    expect(
      await screen.findByRole("button", { name: "60 秒后重发" }),
    ).toBeDisabled();
    expect(authApi.sendVerifyCode).toHaveBeenCalledWith(
      "new@example.com",
      undefined,
      { captchaId: "cap-1", captchaAnswer: "ab12" },
    );
    // 发送冷却期间隐藏图形验证码
    expect(screen.queryByLabelText("验证码")).toBeNull();
    const code = screen.getByLabelText("邮箱验证码");
    expect(code).toHaveAccessibleDescription(
      "验证码已发到 new@example.com，15 分钟内有效",
    );
    // 发送按钮倒计时中是禁用的：焦点放到验证码框
    expect(code).toHaveFocus();
    await user.type(code, "123456");

    const invitation = screen.getByLabelText("邀请码");
    await user.type(invitation, "INVITE1");
    await user.tab();
    await waitFor(() =>
      expect(authApi.validateInvitation).toHaveBeenCalledWith("INVITE1"),
    );
    expect(await screen.findByText("邀请码有效")).toBeInTheDocument();
    // 推荐人的邀请码和站点的邀请码不同时出现（和网页版一样）
    expect(screen.queryByLabelText("推荐人的邀请码（可选）")).toBeNull();

    await submit(user);
    await waitFor(() =>
      expect(relayAccountApi.register).toHaveBeenCalledWith({
        email: "new@example.com",
        password: "secret1",
        verifyCode: "123456",
        invitationCode: "INVITE1",
        promoCode: null,
        affCode: null,
      }),
    );
  });

  it("stops on an invitation code the site says is wrong, and needs one", async () => {
    const user = userEvent.setup();
    authApi.validateInvitation.mockResolvedValue({
      valid: false,
      errorCode: "INVITATION_CODE_USED",
    });
    await renderReady({ invitationCodeEnabled: true });
    await fillBasics(user);

    const invitation = screen.getByLabelText("邀请码");
    await submit(user);
    expect(invitation).toHaveAccessibleDescription("请输入邀请码");
    expect(invitation).toHaveFocus();

    await user.type(invitation, "USED1");
    await user.tab();
    await waitFor(() =>
      expect(invitation).toHaveAccessibleDescription("邀请码无效或已被使用"),
    );
    expect(invitation).toHaveAttribute("aria-invalid", "true");
    await submit(user);
    expect(invitation).toHaveFocus();
    expect(relayAccountApi.register).not.toHaveBeenCalled();
  });

  it("shows the promo bonus and stops on a promo code the site rejects", async () => {
    const user = userEvent.setup();
    authApi.validatePromo.mockImplementation(async (code: string) =>
      code === "BONUS5"
        ? { valid: true, bonusAmount: 5, errorCode: null }
        : { valid: false, bonusAmount: 0, errorCode: "PROMO_CODE_EXPIRED" },
    );
    await renderReady({ promoCodeEnabled: true });
    await fillBasics(user);

    const promo = screen.getByLabelText("优惠码（可选）");
    await user.type(promo, "BONUS5");
    await user.tab();
    expect(await screen.findByText("注册后送 $5.00")).toBeInTheDocument();

    await user.clear(promo);
    await user.type(promo, "OLD");
    await user.tab();
    await waitFor(() =>
      expect(promo).toHaveAccessibleDescription("这个优惠码已过期"),
    );
    await submit(user);
    expect(promo).toHaveAccessibleDescription(
      "优惠码无效：请改一下，或者清空后再注册",
    );
    expect(relayAccountApi.register).not.toHaveBeenCalled();

    // 清空了就照常注册（优惠码是选填的）
    await user.clear(promo);
    await fillCaptcha(user);
    await submit(user);
    await waitFor(() =>
      expect(relayAccountApi.register).toHaveBeenCalledWith(
        expect.objectContaining({ promoCode: null }),
      ),
    );
  });

  // 发验证码的接口也会说邮箱注册过了
  it.each([
    ["signing up", false],
    ["sending the email code", true],
  ] as const)(
    "offers to sign in when %s finds the email registered",
    async (_step, viaCode) => {
      const user = userEvent.setup();
      const taken = relayError("conflict", "EMAIL_EXISTS", { status: 409 });
      if (viaCode) authApi.sendVerifyCode.mockRejectedValue(taken);
      else relayAccountApi.register.mockRejectedValue(taken);
      const handlers = await renderReady({ emailVerifyEnabled: viaCode });
      await fillBasics(user, " taken@example.com ");
      await fillCaptcha(user);
      await user.click(
        screen.getByRole("button", {
          name: viaCode ? "发送验证码" : "注册并登录",
        }),
      );

      const email = screen.getByLabelText("邮箱");
      await waitFor(() =>
        expect(email).toHaveAccessibleDescription(
          "这个邮箱已经注册过了，直接登录就行；忘了密码可以找回",
        ),
      );
      expect(email).toHaveAttribute("aria-invalid", "true");
      expect(email).toHaveFocus();
      expect(screen.queryByRole("alert")).toBeNull();
      await user.click(screen.getByRole("button", { name: "去登录" }));
      expect(handlers.onSignIn).toHaveBeenCalledWith("taken@example.com");
      expect(handlers.onRegistered).not.toHaveBeenCalled();
    },
  );

  it("clears a wrong email code so a new one can be typed", async () => {
    const user = userEvent.setup();
    relayAccountApi.register.mockRejectedValue(
      relayError("invalidRequest", "INVALID_VERIFY_CODE", { status: 400 }),
    );
    await renderReady({ emailVerifyEnabled: true });
    await fillBasics(user);
    await user.type(screen.getByLabelText("邮箱验证码"), "654321");
    await submit(user);

    const code = screen.getByLabelText("邮箱验证码");
    await waitFor(() =>
      expect(code).toHaveAccessibleDescription("验证码不对或已过期"),
    );
    expect(code).toHaveAttribute("aria-invalid", "true");
    expect(code).toHaveValue("");
    expect(code).toHaveFocus();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("takes the referrer's code out of a pasted invite link", async () => {
    const user = userEvent.setup();
    await renderReady({ affiliateEnabled: true });
    await fillBasics(user);
    await fillCaptcha(user);

    const aff = screen.getByLabelText("推荐人的邀请码（可选）");
    expect(aff).not.toHaveFocus();
    await user.click(aff);
    await user.paste("https://sub2api.luchikey.com/register?aff=FRIEND42");
    expect(aff).toHaveValue("FRIEND42");

    await submit(user);
    await waitFor(() =>
      expect(relayAccountApi.register).toHaveBeenCalledWith(
        expect.objectContaining({ affCode: "FRIEND42" }),
      ),
    );
  });

  it("fills and validates promo code from invite link without overwriting existing input", async () => {
    const user = userEvent.setup();
    authApi.validatePromo.mockResolvedValue({ valid: true, bonusAmount: 2 });
    await renderReady({ affiliateEnabled: true, promoCodeEnabled: true });

    const aff = screen.getByLabelText("推荐人的邀请码（可选）");
    await user.click(aff);
    await user.paste(
      "https://sub2api.luchikey.com/register?aff=FRIEND42&promo=WELCOME",
    );
    expect(screen.getByLabelText("优惠码（可选）")).toHaveValue("WELCOME");
    await waitFor(() =>
      expect(authApi.validatePromo).toHaveBeenCalledWith("WELCOME"),
    );
  });

  it("blocks invalid referrer code format before submitting", async () => {
    const user = userEvent.setup();
    await renderReady({ affiliateEnabled: true });
    await fillBasics(user);

    await user.type(screen.getByLabelText("推荐人的邀请码（可选）"), "AB!");
    await submit(user);
    expect(await screen.findByText(/这不像推荐人的邀请码/)).toBeInTheDocument();
    expect(relayAccountApi.register).not.toHaveBeenCalled();
  });

  it("lists the allowed email suffixes and checks them before sending", async () => {
    const user = userEvent.setup();
    await renderReady({
      emailSuffixWhitelist: ["qq.com", "@163.com", "*.edu.cn", "QQ.com"],
    });

    const email = screen.getByLabelText("邮箱");
    expect(email).toHaveAccessibleDescription(
      "只能用这些邮箱注册：@qq.com、@163.com、*.edu.cn",
    );
    await fillBasics(user, "someone@gmail.com");
    await submit(user);
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(
      screen.getByText("这个邮箱不能注册，请换成：@qq.com、@163.com、*.edu.cn"),
    ).toBeInTheDocument();
    expect(relayAccountApi.register).not.toHaveBeenCalled();

    // 子域名也算
    await user.clear(email);
    await user.type(email, "me@cs.pku.edu.cn");
    await fillCaptcha(user);
    await submit(user);
    await waitFor(() =>
      expect(relayAccountApi.register).toHaveBeenCalledWith(
        expect.objectContaining({ email: "me@cs.pku.edu.cn" }),
      ),
    );
  });

  it("leaves the suffix check to the site when it allows one account per other domain", async () => {
    const user = userEvent.setup();
    await renderReady({
      emailSuffixWhitelist: ["qq.com"],
      emailDomainQuotaEnabled: true,
    });
    expect(screen.queryByText(/只能用这些邮箱注册/)).toBeNull();

    await fillBasics(user, "someone@gmail.com");
    await fillCaptcha(user);
    await submit(user);
    await waitFor(() => expect(relayAccountApi.register).toHaveBeenCalled());
  });

  it("requires captcha for direct register and refreshes captcha on error", async () => {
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
    relayAccountApi.register.mockRejectedValueOnce(
      relayError("captchaInvalid", "CAPTCHA_MISMATCH", { status: 400 }),
    );
    await renderReady({ emailVerifyEnabled: false });
    await fillBasics(user);

    // 没填图形验证码时阻止直接注册并聚焦验证码框
    await waitFor(() => expect(relayAccountApi.captcha).toHaveBeenCalled());
    await submit(user);
    expect(relayAccountApi.register).not.toHaveBeenCalled();
    expect(await screen.findByRole("alert")).toHaveTextContent("请输入验证码");
    const captchaInput = screen.getByLabelText("验证码");
    expect(captchaInput).toHaveFocus();

    await user.type(captchaInput, "bad1");
    await submit(user);
    await waitFor(() =>
      expect(relayAccountApi.register).toHaveBeenCalledWith(
        expect.objectContaining({
          captchaId: "cap-1",
          captchaAnswer: "bad1",
        }),
      ),
    );
    await waitFor(() =>
      expect(relayAccountApi.captcha).toHaveBeenCalledTimes(2),
    );
    expect(captchaInput).toHaveValue("");
    await waitFor(() => expect(captchaInput).toHaveFocus());
  });

  it("refreshes captcha when sendVerifyCode fails with CAPTCHA_MISMATCH", async () => {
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
    await renderReady({ emailVerifyEnabled: true });
    await fillBasics(user);
    const captchaInput = await fillCaptcha(user, "bad2");
    await user.click(screen.getByRole("button", { name: "发送验证码" }));

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await waitFor(() =>
      expect(relayAccountApi.captcha).toHaveBeenCalledTimes(2),
    );
    expect(captchaInput).toHaveValue("");
    await waitFor(() => expect(captchaInput).toHaveFocus());
  });

  it("anchors EMAIL_DISPOSABLE_NOT_ALLOWED under the email field and focuses it", async () => {
    const user = userEvent.setup();
    relayAccountApi.register.mockRejectedValueOnce(
      relayError("invalidRequest", "EMAIL_DISPOSABLE_NOT_ALLOWED", {
        status: 400,
      }),
    );
    await renderReady({ emailVerifyEnabled: false });
    await fillBasics(user, "temp@mailinator.com");
    await fillCaptcha(user);
    await submit(user);

    const emailInput = screen.getByLabelText("邮箱");
    await waitFor(() => expect(emailInput).toHaveFocus());
    expect(emailInput).toHaveAttribute("aria-invalid", "true");
    expect(
      screen.getByText("不支持使用临时或一次性邮箱，请换用常用邮箱"),
    ).toBeInTheDocument();
  });

  it("shows auto-mirror and proxy recovery actions when agreement fails to load", async () => {
    const user = userEvent.setup();
    const onOpenProxy = vi.fn();
    relayAccountApi.loginAgreement.mockRejectedValueOnce(
      relayError("timeout", "TIMEOUT"),
    );

    const qc = createTestQueryClient();
    qc.setQueryData(relayQueryKeys.status, {
      ...SIGNED_OUT,
      preferredOrigin: "https://sub2api.luchikey.com",
      effectiveOrigin: "https://sub2api.luchikey.com",
      availableOrigins: [
        "https://luchikeyai.com",
        "https://sub2api.luchikey.com",
      ],
    });

    render(
      <QueryClientProvider client={qc}>
        <RegisterForm
          settings={gatewaySettings()}
          initialEmail=""
          onEmailChange={vi.fn()}
          onRegistered={vi.fn()}
          onSignIn={vi.fn()}
          onOpenProxy={onOpenProxy}
        />
      </QueryClientProvider>,
    );

    const autoBtn = await screen.findByTestId("lk-agreement-auto-mirror");
    expect(autoBtn).toHaveTextContent("切回自动选线");
    await user.click(screen.getByTestId("lk-agreement-open-proxy"));
    expect(onOpenProxy).toHaveBeenCalledTimes(1);

    await user.click(autoBtn);
    await waitFor(() =>
      expect(relayAccountApi.setPreferredOrigin).toHaveBeenCalledWith(null),
    );
  });
});
