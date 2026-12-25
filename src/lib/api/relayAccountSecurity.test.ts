import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { relayAccountApi } from "./relayAccount";
import { authApi, parseResetLink } from "./relayAuthPublic";
import { passkeysApi } from "./relayPasskeys";
import { notifyEmailApi, profileApi } from "./relayProfile";
import { bindingCommand, qqBotApi } from "./relayQqBot";
import { securityRecordsApi } from "./relaySecurityRecords";
import { totpApi } from "./relayTotp";

beforeEach(() => invoke.mockReset());

const TOKEN = "0123456789abcdef".repeat(4);
const SECRET = "JBSWY3DPEHPK3PXP";

describe("account and security commands (batch 4)", () => {
  it("sends passwords and codes only through the typed commands", async () => {
    invoke.mockResolvedValue({ signedOut: true });
    await relayAccountApi.changePassword({
      oldPassword: "old",
      newPassword: "newpass1",
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_change_password", {
      input: { oldPassword: "old", newPassword: "newpass1" },
    });
    await relayAccountApi.revokeAllSessions();
    expect(invoke).toHaveBeenLastCalledWith("relay_revoke_all_sessions");
    await relayAccountApi.bindEmail({
      email: "a@b.co",
      verifyCode: "123456",
      password: "pw",
      firstBind: false,
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_bind_email", {
      input: {
        email: "a@b.co",
        verifyCode: "123456",
        password: "pw",
        firstBind: false,
      },
    });
    await relayAccountApi.deletePasskey(3, "pw");
    expect(invoke).toHaveBeenLastCalledWith("relay_delete_passkey", {
      id: 3,
      password: "pw",
    });
  });

  it("registers with the optional codes as null when not given", async () => {
    invoke.mockResolvedValueOnce({ status: "signedIn", account: {} });
    await relayAccountApi.register({ email: "a@b.co", password: "secret1" });
    expect(invoke).toHaveBeenLastCalledWith("relay_register", {
      input: {
        email: "a@b.co",
        password: "secret1",
        verifyCode: null,
        invitationCode: null,
        promoCode: null,
        affCode: null,
      },
    });
    invoke.mockResolvedValueOnce({ status: "signedIn", account: {} });
    await relayAccountApi.register({
      email: "a@b.co",
      password: "secret1",
      captchaId: "cap-1",
      captchaAnswer: "ab12",
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_register", {
      input: {
        email: "a@b.co",
        password: "secret1",
        verifyCode: null,
        invitationCode: null,
        promoCode: null,
        affCode: null,
        captchaId: "cap-1",
        captchaAnswer: "ab12",
      },
    });
    invoke.mockResolvedValueOnce({ signedOut: false });
    await relayAccountApi.resetPassword({
      email: "a@b.co",
      token: TOKEN,
      newPassword: "newpass1",
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_reset_password", {
      input: { email: "a@b.co", token: TOKEN, newPassword: "newpass1" },
    });
  });
});

describe("profileApi", () => {
  const profile = {
    id: 42,
    email: "user@example.com",
    username: "lk",
    role: "user",
    balance_notify_enabled: false,
    balance_notify_threshold_type: "percentage",
    balance_notify_threshold: 20,
    balance_notify_extra_emails: [
      { email: "x@y.z", disabled: true, verified: true },
    ],
    email_bound: false,
    wechat_bound: true,
  };

  it("reads the profile, its alert settings and bindings", async () => {
    invoke.mockResolvedValueOnce(profile);
    const read = await profileApi.get();
    expect(read.balanceNotify).toEqual({
      enabled: false,
      thresholdType: "percentage",
      threshold: 20,
      extraEmails: [{ email: "x@y.z", disabled: true, verified: true }],
    });
    expect(read.emailBound).toBe(false);
    expect(read.thirdParty).toEqual({
      google: false,
      github: false,
      linuxdo: false,
      oidc: false,
      wechat: true,
      qq: false,
      dingtalk: false,
    });
    // 老网关没有冻结金额字段：当 0
    expect(read.frozenBalance).toBe(0);
  });

  it("reads the frozen balance, also when the gateway sends it as text", async () => {
    invoke.mockResolvedValueOnce({ ...profile, frozen_balance: 3.5 });
    expect((await profileApi.get()).frozenBalance).toBe(3.5);
    invoke.mockResolvedValueOnce({ ...profile, frozen_balance: "1.25" });
    expect((await profileApi.get()).frozenBalance).toBe(1.25);
  });

  it("sends only the fields being changed, in the gateway's names", async () => {
    invoke.mockResolvedValueOnce(profile);
    await profileApi.update({ balanceNotifyThreshold: 0, username: "新名字" });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "profile.update",
      args: { body: { username: "新名字", balance_notify_threshold: 0 } },
    });
  });

  it("gives null instead of failing when an update answers something else", async () => {
    // 操作已经成功了：调用方重新查一次，不报错
    invoke.mockResolvedValueOnce({ message: "ok" });
    await expect(notifyEmailApi.remove("x@y.z")).resolves.toBeNull();
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "notifyEmail.remove",
      args: { body: { email: "x@y.z" } },
    });
  });
});

describe("totpApi", () => {
  it("accepts a setup whose QR address carries the same secret", async () => {
    invoke.mockResolvedValueOnce({
      secret: SECRET,
      qr_code_url: `otpauth://totp/Sub2API:a%40b.co?algorithm=SHA1&digits=6&issuer=Sub2API&period=30&secret=${SECRET}`,
      setup_token: "f".repeat(64),
      countdown: 300,
    });
    const setup = await totpApi.setup({ password: "pw" });
    expect(setup.secret).toBe(SECRET);
    expect(setup.expiresInSeconds).toBe(300);
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "totp.setup",
      args: { body: { password: "pw" } },
    });
  });

  it("refuses a QR address that does not carry the secret", async () => {
    invoke.mockResolvedValueOnce({
      secret: SECRET,
      qr_code_url: "https://example.com/?secret=" + SECRET,
      setup_token: "t",
      countdown: 300,
    });
    await expect(totpApi.setup({ emailCode: "123456" })).rejects.toMatchObject({
      kind: "unexpectedResponse",
    });
  });

  it("sends the email code without spaces and reads the recovery codes", async () => {
    invoke.mockResolvedValueOnce({
      recovery_codes: ["ABCD-EFGH", "JKLM-NPQR"],
    });
    await expect(
      totpApi.regenerate({ emailCode: " 123 456 " }),
    ).resolves.toEqual(["ABCD-EFGH", "JKLM-NPQR"]);
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "totp.regenerate",
      args: { body: { email_code: "123456" } },
    });
    invoke.mockResolvedValueOnce({ method: "email" });
    await expect(totpApi.method()).resolves.toBe("email");
    invoke.mockResolvedValueOnce({ method: "something-new" });
    await expect(totpApi.method()).resolves.toBe("password");
  });

  it("saves recovery codes through the app's own save dialog", async () => {
    invoke.mockResolvedValueOnce(null);
    await expect(totpApi.saveRecoveryCodes("A\nB")).resolves.toBeNull();
    expect(invoke).toHaveBeenLastCalledWith("relay_save_text", {
      defaultName: "luchikey-2fa-recovery-codes.txt",
      content: "A\nB",
    });
  });
});

describe("passkeys and sign-up helpers", () => {
  it("lists passkeys (the gateway may send null) and renames one by id", async () => {
    invoke.mockResolvedValueOnce(null);
    await expect(passkeysApi.list()).resolves.toEqual([]);
    invoke.mockResolvedValueOnce({});
    await passkeysApi.rename(5, "笔记本");
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "passkeys.rename",
      args: { path: { id: "5" }, body: { name: "笔记本" } },
    });
  });

  it("reads the sign-up code cooldown and promo bonus", async () => {
    invoke.mockResolvedValueOnce({ message: "sent", countdown: 45 });
    await expect(authApi.sendVerifyCode("a@b.co")).resolves.toEqual({
      cooldownSeconds: 45,
    });
    invoke.mockResolvedValueOnce({ message: "sent", countdown: 60 });
    await authApi.sendVerifyCode("a@b.co", "login", {
      captchaId: "cap-1",
      captchaAnswer: "ab12",
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "auth.sendVerifyCode",
      args: {
        body: {
          email: "a@b.co",
          purpose: "login",
          captcha_id: "cap-1",
          captcha_answer: "ab12",
        },
      },
    });
    invoke.mockResolvedValueOnce({});
    await authApi.forgotPassword("a@b.co", {
      captchaId: "cap-2",
      captchaAnswer: "cd34",
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "auth.forgotPassword",
      args: {
        body: {
          email: "a@b.co",
          captcha_id: "cap-2",
          captcha_answer: "cd34",
        },
      },
    });
    invoke.mockResolvedValueOnce({ valid: true, bonus_amount: 2 });
    await expect(authApi.validatePromo("WELCOME")).resolves.toEqual({
      valid: true,
      bonusAmount: 2,
      errorCode: null,
    });
  });
});

describe("parseResetLink", () => {
  const link = (host: string, extra = "") =>
    `${host}/reset-password?email=user%40example.com&token=${TOKEN}${extra}`;

  it("reads the email and token from the site's own reset link", () => {
    expect(
      parseResetLink(`  ${link("https://sub2api.luchikey.com")} `),
    ).toEqual({ email: "user@example.com", token: TOKEN });
    expect(parseResetLink(link("https://luchikey.com"))).not.toBeNull();
    // 应用连着的网关（本机测试网关可以是 http）
    expect(
      parseResetLink(link("http://127.0.0.1:18591"), "127.0.0.1"),
    ).not.toBeNull();
  });

  it("refuses links from other sites, plain http and malformed tokens", () => {
    expect(
      parseResetLink(link("https://luchikey.com.evil.example")),
    ).toBeNull();
    expect(parseResetLink(link("https://evil-luchikey.com"))).toBeNull();
    expect(parseResetLink(link("http://sub2api.luchikey.com"))).toBeNull();
    expect(parseResetLink(link("http://127.0.0.1:18591"))).toBeNull();
    expect(
      parseResetLink(
        `https://luchikey.com/reset-password?email=a%40b.co&token=${TOKEN.toUpperCase()}`,
      ),
    ).toBeNull();
    expect(
      parseResetLink(
        `https://luchikey.com/login?email=a%40b.co&token=${TOKEN}`,
      ),
    ).toBeNull();
    expect(parseResetLink("not a link")).toBeNull();
    expect(
      parseResetLink(`https://luchikey.com/reset-password?token=${TOKEN}`),
    ).toBeNull();
  });
});

describe("security records and QQ binding", () => {
  it("reads the restriction summary and the until time of a routed session", async () => {
    invoke.mockResolvedValueOnce({
      enabled: true,
      observe_only: false,
      policy: "session_route_then_block",
      threshold: 3,
      restricted: true,
      states: [
        {
          scope: "session",
          subject_key: "sess_abc",
          count: 2,
          blocked_until: null,
          route_until: "2026-11-25T12:00:00Z",
          action: "route",
          reason: "网络攻击",
        },
        {
          scope: "user",
          subject_key: "u-1",
          count: 1,
          blocked_until: "2026-11-25T13:00:00Z",
          route_until: "2026-11-25T12:00:00Z",
          action: "record",
          reason: "仅记录",
        },
      ],
    });
    const summary = await securityRecordsApi.summary();
    expect(summary.restricted).toBe(true);
    expect(summary.states[0]).toMatchObject({
      scope: "session",
      subjectKey: "sess_abc",
      until: "2026-11-25T12:00:00Z",
      action: "route",
    });
    expect(summary.states[1]).toMatchObject({
      scope: "user",
      action: "record",
      until: null,
    });
  });

  it("pages the events and fetches one with its prompt", async () => {
    invoke.mockResolvedValueOnce({
      items: [{ id: 3, reason: "x", model: "m", count: 1, scope: "session" }],
      total: 11,
      page: 2,
      page_size: 10,
    });
    const events = await securityRecordsApi.events(2);
    expect(events.items[0].fullPrompt).toBeNull();
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "security.events",
      args: { query: { page: "2", page_size: "10" } },
    });
    invoke.mockResolvedValueOnce({ id: 3, full_prompt: "原文" });
    await expect(securityRecordsApi.event(3)).resolves.toMatchObject({
      id: 3,
      fullPrompt: "原文",
    });
  });

  it("reads the QQ binding state and ignores an empty pending claim", async () => {
    invoke.mockResolvedValueOnce({
      enabled: true,
      binding: null,
      pending: { member_id: "", group_id: "", nickname: "", expires_at: "x" },
    });
    await expect(qqBotApi.binding()).resolves.toEqual({
      enabled: true,
      binding: null,
      pending: null,
    });
    invoke.mockResolvedValueOnce({
      code: "LK7Q2M9",
      expires_at: "2026-11-25T12:10:00Z",
    });
    const code = await qqBotApi.createCode();
    expect(bindingCommand(code.code)).toBe("绑定 LK7Q2M9");
    invoke.mockResolvedValueOnce({ bound: true });
    await qqBotApi.confirm("M1");
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "qqbot.confirm",
      args: { body: { member_id: "M1" } },
    });
  });
});
