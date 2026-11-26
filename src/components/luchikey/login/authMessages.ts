import type { TFunction } from "i18next";
import {
  SUFFIXES_SHOWN,
  type EmailProblem,
  type PasswordProblem,
} from "./authRules";

/**
 * 本机检查出的问题换成给用户看的话（注册、找回密码、重设密码共用）。没有问题时回 undefined，
 * 可以直接放进各格的出错状态里。
 */

/** 后缀白名单：最多列 5 个，再多的说「等 N 种」，免得一句话占满半屏 */
export function suffixListText(
  t: TFunction,
  suffixes: readonly string[],
): string {
  const list = suffixes
    .slice(0, SUFFIXES_SHOWN)
    .join(t("luchikey.auth.listSeparator"));
  const hidden = suffixes.length - SUFFIXES_SHOWN;
  return hidden > 0
    ? t("luchikey.auth.register.suffixMore", { list, n: hidden })
    : list;
}

export function emailMessage(
  t: TFunction,
  problem: EmailProblem | null,
  suffixes: readonly string[] = [],
): string | undefined {
  switch (problem) {
    case "required":
      return t("luchikey.auth.emailRequired");
    case "invalid":
      return t("luchikey.auth.emailInvalid");
    case "suffix":
      return t("luchikey.auth.register.suffixNotAllowed", {
        suffixes: suffixListText(t, suffixes),
      });
    default:
      return undefined;
  }
}

export function passwordMessage(
  t: TFunction,
  problem: PasswordProblem | null,
): string | undefined {
  if (problem === "tooShort")
    return t("luchikey.accountErrors.passwordTooShort");
  if (problem === "tooLong") return t("luchikey.auth.passwordTooLong");
  return undefined;
}

export function confirmMessage(
  t: TFunction,
  password: string,
  confirm: string,
): string | undefined {
  if (!confirm) return t("luchikey.auth.confirmRequired");
  return confirm === password ? undefined : t("luchikey.auth.passwordMismatch");
}
