import { isRelayError } from "@/lib/api/relayAccount";

/*
 * 改密码、绑定 / 更换登录邮箱时网关的错误：说的是哪一个框（提示写在那个框下面、光标放过去），
 * 验证码是不是已经作废。提示文字本身由 `relayErrorMessage` 按原因码给。
 */

function reasonOf(error: unknown): string | undefined {
  return isRelayError(error) ? error.reason : undefined;
}

/** 当前密码不对（改密码、换邮箱时网关都回 400 `PASSWORD_INCORRECT`，登录还在） */
export function isPasswordIncorrect(error: unknown): boolean {
  return reasonOf(error) === "PASSWORD_INCORRECT";
}

export type BindEmailField = "email" | "code" | "password" | "form";

const EMAIL_REASONS: ReadonlySet<string> = new Set([
  "EMAIL_EXISTS",
  "EMAIL_RESERVED",
  "EMAIL_BLOCKED",
  "EMAIL_SUFFIX_NOT_ALLOWED",
  "INVALID_EMAIL",
]);

const CODE_REASONS: ReadonlySet<string> = new Set([
  "INVALID_VERIFY_CODE",
  "VERIFY_CODE_MAX_ATTEMPTS",
  "VERIFY_CODE_REQUIRED",
  "VERIFY_CODE_TOO_FREQUENT",
  "EMAIL_VERIFY_REQUIRED",
]);

const PASSWORD_REASONS: ReadonlySet<string> = new Set([
  "PASSWORD_INCORRECT",
  "PASSWORD_REQUIRED",
  "PASSWORD_TOO_SHORT",
]);

/**
 * 网关先核对并用掉验证码，再查黑白名单、密码、邮箱有没有被占用：这几种错回来时验证码已经作废了
 * （输错 5 次也是），要重新发一个。
 */
const CODE_BURNING_REASONS: ReadonlySet<string> = new Set([
  "PASSWORD_INCORRECT",
  "PASSWORD_TOO_SHORT",
  "EMAIL_EXISTS",
  "EMAIL_BLOCKED",
  "EMAIL_SUFFIX_NOT_ALLOWED",
  "VERIFY_CODE_MAX_ATTEMPTS",
]);

/** 绑定邮箱（或给新邮箱发验证码）出错时，提示写在哪个框下面；断网这类写在表单底下 */
export function bindEmailErrorField(error: unknown): BindEmailField {
  const reason = reasonOf(error);
  if (reason === undefined) return "form";
  if (EMAIL_REASONS.has(reason)) return "email";
  if (CODE_REASONS.has(reason)) return "code";
  if (PASSWORD_REASONS.has(reason)) return "password";
  return "form";
}

/** 绑定失败后这个验证码还能不能再用（不能时清掉验证码框，提示重新发送） */
export function bindEmailBurnsCode(error: unknown): boolean {
  const reason = reasonOf(error);
  return reason !== undefined && CODE_BURNING_REASONS.has(reason);
}
