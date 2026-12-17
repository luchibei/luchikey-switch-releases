/**
 * LuchiKey 版：把后端的 `RelayError` 换成给用户看的提示。不直接显示网关原文（多是英文、
 * 带内部细节）；只有本机错误带上原文，方便排查。
 */
import type { TFunction } from "i18next";
import { isRelayError, type RelayError } from "@/lib/api/relayAccount";
import { extractErrorMessage } from "@/utils/errorUtils";

/** 有专门提示的网关原因码 */
const REASON_KEYS: Record<string, string> = {
  // 回话的不是网关，是一张网页（后端判断，见 relay_account/client.rs 的 decode）
  ANSWERED_BY_WEB_PAGE: "luchikey.errors.webPage",
  REDEEM_CODE_USED: "luchikey.errors.redeemUsed",
  REDEEM_BATCH_USER_USED: "luchikey.errors.redeemUsed",
  REDEEM_CODE_ALREADY_REDEEMED_BY_SELF:
    "luchikey.errors.redeemAlreadyRedeemedBySelf",
  REDEEM_CODE_EXPIRED: "luchikey.errors.redeemExpired",
  REDEEM_CODE_NOT_FOUND: "luchikey.errors.redeemNotFound",
  REDEEM_CODE_INVALID: "luchikey.errors.redeemNotFound",
  REDEEM_CODE_LOCKED: "luchikey.errors.redeemLocked",
  API_KEY_CREATE_RATE_LIMITED: "luchikey.errors.keyCreateLimited",
  // 新建 Key：自定义 Key 重复、太短、有不认的字符，Key 数量到上限。API_KEY_RATE_LIMITED 是
  // 自定义 Key 和已有的 Key 重复满 20 次（只数重复，填错格式不算；24 小时窗口，每重复一次
  // 从头算），之后要等窗口过去才能再自定义
  API_KEY_EXISTS: "luchikey.errors.keyExists",
  API_KEY_TOO_SHORT: "luchikey.errors.keyTooShort",
  API_KEY_INVALID_CHARS: "luchikey.errors.keyInvalidChars",
  API_KEY_RATE_LIMITED: "luchikey.errors.keyRetryLimited",
  API_KEY_COUNT_EXCEEDED: "luchikey.errors.keyCountExceeded",
  // 启用一把额度用完、已过期的 Key（网关回 400，要先改额度或到期时间）
  API_KEY_QUOTA_EXHAUSTED: "luchikey.errors.keyQuotaExhausted",
  API_KEY_EXPIRED: "luchikey.errors.keyExpired",
  // 新建 Key 的限额和 IP 名单：后端在本机按网关的规则先拦下。INVALID_IP_PATTERN 网关的接口也会回
  // （新建、编辑都会）；限额的两个码只有应用在用，网关的接口对同样的输入回不带原因码的 400
  INVALID_IP_PATTERN: "luchikey.errors.keyIpInvalid",
  API_KEY_NAME_REQUIRED: "luchikey.errors.keyNameRequired",
  API_KEY_NAME_TOO_LONG: "luchikey.errors.keyNameTooLong",
  API_KEY_EXPIRY_INVALID: "luchikey.errors.keyExpiryInvalid",
  API_KEY_UNAVAILABLE: "luchikey.errors.keyUnavailable",
  INVALID_ALLOWED_MODELS: "luchikey.errors.keyModelsInvalid",
  INVALID_CONCURRENCY_LIMIT: "luchikey.errors.keyConcurrencyInvalid",
  API_KEY_LIMIT_INVALID: "luchikey.errors.keyLimitInvalid",
  // Key 的分组（新建、编辑）：停用或没权限的分组、分组列表不合规、站点关了一把 Key 用多个分组
  GROUP_NOT_ALLOWED: "luchikey.extraGroups.notAllowed",
  INVALID_API_KEY_GROUPS: "luchikey.extraGroups.invalid",
  API_KEY_MULTI_GROUP_DISABLED: "luchikey.errors.keyMultiGroupDisabled",
  API_KEY_PRIMARY_GROUP_REQUIRED: "luchikey.errors.keyPrimaryGroupRequired",
  // 保存的同时分组在变、分组规则一时读不到、验证 Key 太忙：都是等一下再试就好
  API_KEY_GROUP_CHANGED: "luchikey.errors.keyTryAgain",
  API_KEY_GROUP_POLICY_UNAVAILABLE: "luchikey.errors.keyTryAgain",
  API_KEY_AUTH_OVERLOADED: "luchikey.errors.keyTryAgain",
  MODEL_NOT_ALLOWED_FOR_KEY: "luchikey.errors.modelNotAllowedForKey",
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
  // Cherry Studio 一键导入（命令 open_cherry_studio_import）：导入内容不合规、系统没打开
  CHERRY_IMPORT_INVALID: "luchikey.errors.cherryImportInvalid",
  CHERRY_IMPORT_OPEN_FAILED: "luchikey.errors.cherryImportOpenFailed",
  HTTP_CLIENT_INIT_FAILED: "luchikey.mcp.errors.httpInitFailed",
  // 本机出的错（后端 relay_account/error.rs、browser_auth.rs）：说清原因和下一步
  credential_store_transient: "luchikey.errors.credentialStoreBusy",
  GATEWAY_ADDRESS_INVALID: "luchikey.errors.gatewayAddressInvalid",
  LOGIN_CALLBACK_UNAVAILABLE: "luchikey.errors.loginCallbackUnavailable",
  BROWSER_OPEN_FAILED: "luchikey.errors.browserOpenFailed",
  BROWSER_AUTH_STATE_MISMATCH: "luchikey.errors.browserLoginMismatch",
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
    // 网关发布新版的几分钟里，个别按钮会回 503 并说明等多久
    case "server":
      return error.retryAfter
        ? t("luchikey.errors.serverBusy", {
            wait: formatWait(t, error.retryAfter),
          })
        : t("luchikey.errors.server");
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
