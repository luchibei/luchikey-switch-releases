import type { TFunction } from "i18next";
import type { RelayRegisterInput } from "@/lib/api/relayAccount";
import { authApi } from "@/lib/api/relayAuthPublic";
import { formatUsd } from "@/lib/luchikey/format";
import type { FieldNoteContent } from "./FieldNotes";
import { affCodeFrom, emailProblem, passwordProblem } from "./authRules";
import { affCodeShaped } from "./inviteLink";
import { confirmMessage, emailMessage, passwordMessage } from "./authMessages";
import type { CodeCheck, CodeCheckResult } from "./useCodeCheck";

/** 注册表单填的东西（密码只在组件状态里，不进缓存、不落盘） */
export interface RegisterDraft {
  email: string;
  code: string;
  password: string;
  confirm: string;
  invitation: string;
  promo: string;
  aff: string;
}

export type RegisterField = keyof RegisterDraft;
export type RegisterErrors = Partial<Record<RegisterField, string>>;

/** 提交时按表单从上到下的顺序找第一格出错的，把焦点放过去 */
export const REGISTER_FIELD_ORDER: readonly RegisterField[] = [
  "email",
  "code",
  "password",
  "confirm",
  "invitation",
  "promo",
  "aff",
];

export interface RegisterRules {
  codeRequired: boolean;
  invitationRequired: boolean;
  /** 整理过的后缀白名单；空的是不限（或站点开了域名限量注册，交给网关判定） */
  suffixes: readonly string[];
  invitation: CodeCheck;
  promo: CodeCheck;
}

const EMAIL_CODE = /^\d{6}$/;

/** 网关说优惠码不对的原因（和网页版注册页一样分开说） */
const PROMO_REASON_KEYS: Record<string, string> = {
  PROMO_CODE_NOT_FOUND: "luchikey.auth.register.promoNotFound",
  PROMO_CODE_EXPIRED: "luchikey.auth.register.promoExpired",
  PROMO_CODE_DISABLED: "luchikey.auth.register.promoDisabled",
  PROMO_CODE_MAX_USED: "luchikey.auth.register.promoMaxUsed",
  PROMO_CODE_ALREADY_USED: "luchikey.auth.register.promoAlreadyUsed",
};

/** 结论只对查的那个码算数：改过的码要重新查 */
function invalidNow(check: CodeCheck, value: string): boolean {
  return check.state === "invalid" && check.code === value.trim();
}

function invitationProblem(
  t: TFunction,
  value: string,
  rules: RegisterRules,
): string | undefined {
  if (!rules.invitationRequired) return undefined;
  if (!value.trim()) return t("luchikey.auth.register.invitationRequired");
  return invalidNow(rules.invitation, value)
    ? t("luchikey.auth.register.invitationInvalid")
    : undefined;
}

/**
 * 提交前在本机查一遍。邀请码、优惠码只拦网关已经说了不对的：还在查、没查成的照样提交，
 * 注册时网关会再核对（优惠码不对网关不报错、只是不送钱，所以和网页版一样先拦下来）。
 */
export function registerProblems(
  t: TFunction,
  draft: RegisterDraft,
  rules: RegisterRules,
): RegisterErrors {
  const aff = affCodeFrom(draft.aff).trim();
  return {
    email: emailMessage(
      t,
      emailProblem(draft.email, rules.suffixes),
      rules.suffixes,
    ),
    code:
      rules.codeRequired && !EMAIL_CODE.test(draft.code)
        ? t("luchikey.auth.register.codeRequired")
        : undefined,
    password: passwordMessage(t, passwordProblem(draft.password)),
    confirm: confirmMessage(t, draft.password, draft.confirm),
    invitation: invitationProblem(t, draft.invitation, rules),
    promo: invalidNow(rules.promo, draft.promo)
      ? t("luchikey.auth.register.promoBlocking")
      : undefined,
    aff:
      aff && !affCodeShaped(aff)
        ? t("luchikey.auth.register.affInvalid")
        : undefined,
  };
}

/** 交给后端的注册内容：站点没开的项不带，空的选填项给 null */
export function registerInput(
  draft: RegisterDraft,
  options: {
    emailVerifyEnabled: boolean;
    invitationCodeEnabled: boolean;
    promoCodeEnabled: boolean;
  },
): RelayRegisterInput {
  const optional = (value: string) => value.trim() || null;
  return {
    email: draft.email.trim(),
    password: draft.password,
    verifyCode: options.emailVerifyEnabled ? draft.code : null,
    invitationCode: options.invitationCodeEnabled
      ? optional(draft.invitation)
      : null,
    promoCode: options.promoCodeEnabled ? optional(draft.promo) : null,
    affCode: optional(affCodeFrom(draft.aff)),
  };
}

export function invitationNote(
  t: TFunction,
  check: CodeCheck,
  value: string,
): FieldNoteContent | null {
  if (check.code !== value.trim()) return null;
  switch (check.state) {
    case "checking":
      return {
        tone: "busy",
        text: t("luchikey.auth.register.invitationChecking"),
      };
    case "valid":
      return { tone: "ok", text: t("luchikey.auth.register.invitationValid") };
    case "invalid":
      return {
        tone: "error",
        text: t("luchikey.auth.register.invitationInvalid"),
      };
    case "unknown":
      return { tone: "hint", text: t("luchikey.auth.checkFailed") };
    default:
      return null;
  }
}

function promoReasonKey(errorCode: string | null): string {
  return errorCode &&
    Object.prototype.hasOwnProperty.call(PROMO_REASON_KEYS, errorCode)
    ? PROMO_REASON_KEYS[errorCode]
    : "luchikey.auth.register.promoInvalid";
}

export function promoNote(
  t: TFunction,
  check: CodeCheck,
  value: string,
  locale: string,
): FieldNoteContent | null {
  if (check.code !== value.trim()) return null;
  switch (check.state) {
    case "checking":
      return { tone: "busy", text: t("luchikey.auth.register.promoChecking") };
    case "valid":
      return {
        tone: "ok",
        text:
          check.bonusAmount > 0
            ? t("luchikey.auth.register.promoBonus", {
                amount: formatUsd(check.bonusAmount, locale),
              })
            : t("luchikey.auth.register.promoValid"),
      };
    case "invalid":
      return { tone: "error", text: t(promoReasonKey(check.errorCode)) };
    case "unknown":
      return { tone: "hint", text: t("luchikey.auth.checkFailed") };
    default:
      return null;
  }
}

/** 给 useCodeCheck 用的查询（模块里的函数，引用不变） */
export const checkInvitationCode = (code: string): Promise<CodeCheckResult> =>
  authApi.validateInvitation(code);

export const checkPromoCode = (code: string): Promise<CodeCheckResult> =>
  authApi.validatePromo(code);
