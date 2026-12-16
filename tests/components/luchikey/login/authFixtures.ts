import type { RelayAccountStatus } from "@/lib/api/relayAccount";
import type { GatewaySettings } from "@/lib/api/relayUsage";

/** 登录页这一组测试共用的数据（登录、注册、找回密码、重设密码） */

/** 网关的公开设置：默认开放注册和找回密码，别的都没开 */
export function gatewaySettings(
  overrides: Partial<GatewaySettings> = {},
): GatewaySettings {
  return {
    errorRequestsVisible: false,
    supportTicketsEnabled: false,
    affiliateEnabled: false,
    registrationEnabled: true,
    emailVerifyEnabled: false,
    invitationCodeEnabled: false,
    promoCodeEnabled: false,
    passwordResetEnabled: true,
    emailSuffixWhitelist: [],
    totpEnabled: false,
    passkeyEnabled: false,
    externalCaptcha: false,
    balanceLowNotifyEnabled: false,
    balanceLowNotifyThreshold: 0,
    ...overrides,
  } as GatewaySettings;
}

export const AGREEMENT = {
  enabled: true,
  mode: "checkbox",
  revision: "r1",
  updatedAt: "2026-03-31",
  documents: [{ id: "terms", title: "服务条款", contentMd: "条款正文" }],
};

export const SIGNED_OUT: RelayAccountStatus = {
  signedIn: false,
  user: null,
  remembered: false,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
};

export function signedInAs(email: string): RelayAccountStatus {
  return {
    ...SIGNED_OUT,
    signedIn: true,
    remembered: true,
    user: { id: 42, email, username: "lk" },
  };
}

/** 网关重设邮件里的令牌：64 位小写十六进制 */
export const RESET_TOKEN = "0123456789abcdef".repeat(4);

export function resetLink(
  email = "user@example.com",
  origin = "https://sub2api.luchikey.com",
  token = RESET_TOKEN,
): string {
  return `${origin}/reset-password?email=${encodeURIComponent(email)}&token=${token}`;
}

/** 网关的出错（后端转过来的 RelayError） */
export function relayError(
  kind: string,
  reason?: string,
  extra: Record<string, unknown> = {},
) {
  return { kind, reason, message: reason ?? kind, ...extra };
}
