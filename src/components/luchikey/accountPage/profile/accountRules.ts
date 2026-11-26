import { CODE_DIGITS } from "@/components/luchikey/kit/CodeInput";
import { MAX_USERNAME_BYTES as GATEWAY_USERNAME_BYTES } from "@/lib/api/relayProfile";

/*
 * 账号与安全页上的输入规则（用户名、改密码、绑定 / 更换登录邮箱），照网关的规则来：
 * 不合规的在本机就拦下，不发出去才被网关拒（或报 500）。
 */

/** 新设的密码至少几个字符：网关的 `min=6` 按码位数算（一个汉字、一个 emoji 都算 1 个） */
export const MIN_PASSWORD_CHARS = 6;
/** 新设的密码最多几个字节：网关用 bcrypt，超过 72 字节会报 500 */
export const MAX_PASSWORD_BYTES = 72;
/**
 * 用户名最多几个字节。网关写的是 `MaxLen(100)`，但 ent 的 MaxLen 用 Go 的 `len()`，算的是 UTF-8
 * 字节数：汉字 3 个字节，超过约 33 个汉字网关就报 500。按字节数拦，100 个字符的上限也一起管住了。
 */
export const MAX_USERNAME_BYTES = GATEWAY_USERNAME_BYTES;
/** 邮箱最长多少个字符（和后端的检查一样） */
const MAX_EMAIL_CHARS = 254;
/** 只看个大概：有 @、@ 后面有点、没有空白；细的交给网关 */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const encoder = new TextEncoder();

/** 按码位数（emoji 不拆成两半） */
export function codePointCount(text: string): number {
  return Array.from(text).length;
}

export function utf8ByteCount(text: string): number {
  return encoder.encode(text).length;
}

export type UsernameProblem = "empty" | "tooLong";

/** 用户名（存的是去掉两头空白后的）：不能为空，不能超过网关的字节上限 */
export function usernameProblem(name: string): UsernameProblem | null {
  const value = name.trim();
  if (value === "") return "empty";
  return utf8ByteCount(value) > MAX_USERNAME_BYTES ? "tooLong" : null;
}

export type NewPasswordProblem = "required" | "tooShort" | "tooLong";

/** 新设的密码：原样检查，不去空白（空格也是密码的一部分） */
export function newPasswordProblem(
  password: string,
): NewPasswordProblem | null {
  if (password === "") return "required";
  if (codePointCount(password) < MIN_PASSWORD_CHARS) return "tooShort";
  return utf8ByteCount(password) > MAX_PASSWORD_BYTES ? "tooLong" : null;
}

export type ConfirmProblem = "required" | "mismatch";

export function confirmProblem(
  password: string,
  confirm: string,
): ConfirmProblem | null {
  if (confirm === "") return "required";
  return confirm === password ? null : "mismatch";
}

export interface ChangePasswordValues {
  current: string;
  next: string;
  confirm: string;
}

export interface ChangePasswordProblems {
  current: "required" | null;
  next: NewPasswordProblem | "sameAsCurrent" | null;
  confirm: ConfirmProblem | null;
}

/** 改密码表单的三个框各有什么问题（都是 null 才能提交） */
export function changePasswordProblems(
  values: ChangePasswordValues,
): ChangePasswordProblems {
  const nextProblem = newPasswordProblem(values.next);
  return {
    current: values.current === "" ? "required" : null,
    next:
      nextProblem ?? (values.next === values.current ? "sameAsCurrent" : null),
    confirm: confirmProblem(values.next, values.confirm),
  };
}

/** 网关把邮箱转成小写再比：本机比较、预填登录页时也这样 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export type EmailProblem = "required" | "invalid" | "same";

/**
 * 要绑定的新邮箱。`currentEmail` 是现在的登录邮箱（换邮箱时不能填同一个）；第一次绑定时给
 * null（那时账号上记的是第三方登录生成的占位邮箱，不用比）。
 */
export function emailProblem(
  email: string,
  currentEmail: string | null,
): EmailProblem | null {
  const value = email.trim();
  if (value === "") return "required";
  if (codePointCount(value) > MAX_EMAIL_CHARS || !EMAIL_SHAPE.test(value)) {
    return "invalid";
  }
  if (
    currentEmail !== null &&
    normalizeEmail(value) === normalizeEmail(currentEmail)
  ) {
    return "same";
  }
  return null;
}

/** 邮件验证码：输满 6 位数字（CodeInput 只收数字） */
export function codeProblem(code: string): "required" | null {
  return code.length === CODE_DIGITS ? null : "required";
}
