/**
 * LuchiKey 版：把后端的 `RelayError` 换成给用户看的提示。不直接显示网关原文（多是英文、
 * 带内部细节）；只有本机错误带上原文，方便排查。
 */
import type { TFunction } from "i18next";
import { isRelayError, type RelayError } from "@/lib/api/relayAccount";
import { extractErrorMessage } from "@/utils/errorUtils";

/** 有专门提示的网关原因码 */
const REASON_KEYS: Record<string, string> = {
  REDEEM_CODE_USED: "luchikey.errors.redeemUsed",
  REDEEM_BATCH_USER_USED: "luchikey.errors.redeemUsed",
  REDEEM_CODE_EXPIRED: "luchikey.errors.redeemExpired",
  REDEEM_CODE_NOT_FOUND: "luchikey.errors.redeemNotFound",
  REDEEM_CODE_INVALID: "luchikey.errors.redeemNotFound",
  REDEEM_CODE_LOCKED: "luchikey.errors.redeemLocked",
  API_KEY_CREATE_RATE_LIMITED: "luchikey.errors.keyCreateLimited",
  // Key 的分组（新建、编辑）：停用或没权限的分组、分组列表不合规
  GROUP_NOT_ALLOWED: "luchikey.extraGroups.notAllowed",
  INVALID_API_KEY_GROUPS: "luchikey.extraGroups.invalid",
  TOTP_TOO_MANY_ATTEMPTS: "luchikey.errors.twoFactorTooMany",
  // 账号被停用：网关回的是 401 / 刷新被拒，后端按登录失效处理，提示要说真实原因
  USER_NOT_ACTIVE: "luchikey.errors.accountDisabled",
  USER_INACTIVE: "luchikey.errors.accountDisabled",
  // 第 4 批：账号与安全、注册、找回密码
  PASSWORD_INCORRECT: "luchikey.accountErrors.passwordIncorrect",
  PASSWORD_REQUIRED: "luchikey.accountErrors.passwordRequired",
  PASSWORD_TOO_SHORT: "luchikey.accountErrors.passwordTooShort",
  EMAIL_EXISTS: "luchikey.accountErrors.emailExists",
  EMAIL_RESERVED: "luchikey.accountErrors.emailReserved",
  EMAIL_BLOCKED: "luchikey.accountErrors.emailBlocked",
  EMAIL_SUFFIX_NOT_ALLOWED: "luchikey.accountErrors.emailSuffixNotAllowed",
  INVALID_EMAIL: "luchikey.accountErrors.invalidEmail",
  INVALID_VERIFY_CODE: "luchikey.accountErrors.invalidVerifyCode",
  VERIFY_CODE_MAX_ATTEMPTS: "luchikey.accountErrors.verifyCodeMaxAttempts",
  VERIFY_CODE_REQUIRED: "luchikey.accountErrors.verifyCodeRequired",
  VERIFY_CODE_TOO_FREQUENT: "luchikey.accountErrors.verifyCodeTooFrequent",
  NOTIFY_CODE_USER_RATE_LIMIT: "luchikey.accountErrors.notifyCodeUserLimit",
  TOO_MANY_NOTIFY_EMAILS: "luchikey.accountErrors.tooManyNotifyEmails",
  EMAIL_NOT_FOUND: "luchikey.accountErrors.emailNotFound",
  TOTP_INVALID_CODE: "luchikey.accountErrors.totpInvalidCode",
  TOTP_SETUP_EXPIRED: "luchikey.accountErrors.totpSetupExpired",
  TOTP_ALREADY_ENABLED: "luchikey.accountErrors.totpAlreadyEnabled",
  TOTP_NOT_ENABLED: "luchikey.accountErrors.totpNotEnabled",
  TOTP_NOT_SETUP: "luchikey.accountErrors.totpNotSetup",
  EMAIL_VERIFY_NOT_ENABLED: "luchikey.accountErrors.emailVerifyNotEnabled",
  PASSKEY_DISABLED: "luchikey.accountErrors.passkeyDisabled",
  PASSKEY_NOT_FOUND: "luchikey.accountErrors.passkeyNotFound",
  AVATAR_INVALID: "luchikey.accountErrors.avatarInvalid",
  AVATAR_TOO_LARGE: "luchikey.accountErrors.avatarTooLarge",
  AVATAR_NOT_IMAGE: "luchikey.accountErrors.avatarNotImage",
  REGISTRATION_DISABLED: "luchikey.accountErrors.registrationDisabled",
  EMAIL_ALIAS_NOT_ALLOWED: "luchikey.accountErrors.emailAliasNotAllowed",
  EMAIL_DOMAIN_REGISTRATION_LIMIT: "luchikey.accountErrors.emailDomainLimit",
  REGISTRATION_IP_LIMIT: "luchikey.accountErrors.registrationIpLimit",
  INVITATION_CODE_REQUIRED: "luchikey.accountErrors.invitationRequired",
  INVITATION_CODE_INVALID: "luchikey.accountErrors.invitationInvalid",
  INVITATION_CODE_NOT_FOUND: "luchikey.accountErrors.invitationInvalid",
  INVITATION_CODE_USED: "luchikey.accountErrors.invitationInvalid",
  INVITATION_CODE_DISABLED: "luchikey.accountErrors.invitationInvalid",
  EMAIL_VERIFY_REQUIRED: "luchikey.accountErrors.verifyCodeRequired",
  INVALID_RESET_TOKEN: "luchikey.accountErrors.invalidResetToken",
  PASSWORD_RESET_DISABLED: "luchikey.accountErrors.passwordResetDisabled",
  TURNSTILE_NOT_CONFIGURED: "luchikey.accountErrors.captchaNotConfigured",
  EMAIL_NOT_CONFIGURED: "luchikey.accountErrors.emailNotConfigured",
  // 第 5 批：价格、状态监控、订阅、支付余额、MCP 接入
  MODEL_PRICING_UNAVAILABLE: "luchikey.pricing.errors.unavailable",
  CHANNEL_MONITOR_DISABLED: "luchikey.status.errors.disabled",
  CHANNEL_MONITOR_MODE_MISMATCH: "luchikey.status.errors.modeMismatch",
  STUDIO_OPEN_FAILED: "luchikey.studio.errors.openFailed",
  HTTP_CLIENT_INIT_FAILED: "luchikey.mcp.errors.httpInitFailed",
  MCP_GRANT_LIMIT: "luchikey.mcp.errors.grantLimit",
  MCP_GRANT_NOT_FOUND: "luchikey.mcp.errors.grantNotFound",
  MCP_LINK_INVALID: "luchikey.mcp.errors.linkInvalid",
  MCP_REDIRECT_NOT_LOOPBACK: "luchikey.mcp.errors.redirectNotLoopback",
  MCP_CONSENT_EXPIRED: "luchikey.mcp.errors.consentExpired",
  SUBSCRIPTION_DISABLED: "luchikey.subscriptions.errors.disabled",
  SUBSCRIPTION_NOT_FOUND: "luchikey.subscriptions.errors.notFound",
  // 下单时网关才说关了：整个在线支付（403 PAYMENT_DISABLED）、只关余额直充
  // （403 BALANCE_PAYMENT_DISABLED）
  PAYMENT_DISABLED: "luchikey.pay.paymentDisabled",
  BALANCE_PAYMENT_DISABLED: "luchikey.subscriptions.errors.balanceDisabled",
  BACKEND_MODE_ADMIN_ONLY: "luchikey.pricing.errors.backendOnly",
};

/** 要等多久：一分半以内按秒，再长按分钟（向上取整）。 */
export function formatWait(t: TFunction, seconds: number): string {
  return seconds < 90
    ? t("luchikey.errors.waitSeconds", { count: seconds })
    : t("luchikey.errors.waitMinutes", { count: Math.ceil(seconds / 60) });
}

export function relayErrorMessage(t: TFunction, error: unknown): string {
  if (!isRelayError(error)) {
    return t("luchikey.errors.unknown", {
      message: extractErrorMessage(error) || String(error),
    });
  }
  // 只认表里自己的键：原因码碰巧是 `constructor` 这类原型上的名字时不能取到函数
  const byReason =
    error.reason &&
    Object.prototype.hasOwnProperty.call(REASON_KEYS, error.reason)
      ? REASON_KEYS[error.reason]
      : undefined;
  if (byReason) return t(byReason);
  switch (error.kind) {
    case "rateLimited":
      return error.retryAfter
        ? t("luchikey.errors.rateLimited", {
            wait: formatWait(t, error.retryAfter),
          })
        : t("luchikey.errors.rateLimitedSoon");
    case "local":
      return t("luchikey.errors.local", { message: error.message });
    default:
      return t(`luchikey.errors.${error.kind}`);
  }
}

/** 登录没了（过期或根本没登录）：界面回到未登录状态，不当普通错误提示。 */
export function isSignedOutError(error: unknown): error is RelayError {
  return (
    isRelayError(error) &&
    (error.kind === "sessionExpired" || error.kind === "notSignedIn")
  );
}

/** 连不上网关这类暂时的错误：保留上次的数据，变灰显示。 */
export function isTransientError(error: unknown): boolean {
  return (
    isRelayError(error) &&
    (error.kind === "network" ||
      error.kind === "timeout" ||
      error.kind === "server" ||
      error.kind === "rateLimited")
  );
}
