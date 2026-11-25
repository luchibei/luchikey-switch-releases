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
