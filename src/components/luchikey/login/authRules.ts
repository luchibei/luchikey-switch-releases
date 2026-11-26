/**
 * 注册、找回密码、重设密码表单在本机先做的检查。规则和网关、后端（`relay_account/security.rs`）
 * 一致，网关还会再查一遍；在这里先查，是为了早一步指出哪一格不对，不用等请求回来。
 */

/** 新密码至少 6 个字；bcrypt 只收 72 字节，再长网关会出错（后端也这样挡） */
export const PASSWORD_MIN_CHARS = 6;
export const PASSWORD_MAX_BYTES = 72;
/** 邀请码、优惠码、推荐人的邀请码：后端最多收 64 个字 */
export const EXTRA_CODE_MAX_CHARS = 64;
/** 后缀白名单太长时只列前几个，其余说「等 N 种」（和网页版一样） */
export const SUFFIXES_SHOWN = 5;

const EMAIL_MAX_CHARS = 254;
/** 和网页版注册页同一条：有 @、@ 后面带点、没有空白 */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SUFFIX_DOMAIN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const WILDCARD = "*.";
const NOT_DOMAIN_CHARS = /[^a-z0-9.-]/g;

export type EmailProblem = "required" | "invalid" | "suffix";
export type PasswordProblem = "tooShort" | "tooLong";

/** 按字数（不是 UTF-16 码元）：表情、生僻字算一个，和后端数法一样 */
function charCount(text: string): number {
  return Array.from(text).length;
}

/** UTF-8 字节数：后端按字节限长（汉字 3 个字节、表情 4 个） */
export function utf8Bytes(text: string): number {
  return Array.from(text).reduce((total, char) => {
    const point = char.codePointAt(0) ?? 0;
    const bytes =
      point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    return total + bytes;
  }, 0);
}

export function looksLikeEmail(email: string): boolean {
  const value = email.trim();
  return charCount(value) <= EMAIL_MAX_CHARS && EMAIL_SHAPE.test(value);
}

export function passwordProblem(password: string): PasswordProblem | null {
  if (charCount(password) < PASSWORD_MIN_CHARS) return "tooShort";
  if (utf8Bytes(password) > PASSWORD_MAX_BYTES) return "tooLong";
  return null;
}

/**
 * 网关的邮箱后缀白名单整理成显示和比对用的样子：`@qq.com`，或 `*.edu.cn`（这个域名和它的
 * 子域名）。和网页版一样不分大小写、去掉开头的 @，认不出的项跳过，重复的只留一个。
 */
export function normalizeSuffixes(items: readonly string[]): string[] {
  const tokens = items.map((raw) => {
    const value = raw.trim().toLowerCase().replace(/^@+/, "");
    const wildcard = value.startsWith(WILDCARD);
    const domain = (wildcard ? value.slice(WILDCARD.length) : value).replace(
      NOT_DOMAIN_CHARS,
      "",
    );
    if (!SUFFIX_DOMAIN.test(domain)) return "";
    return wildcard ? `${WILDCARD}${domain}` : `@${domain}`;
  });
  return tokens.filter(
    (token, index) => token !== "" && tokens.indexOf(token) === index,
  );
}

/** 邮箱的域名：恰好一个 @、@ 两边都有字时才算 */
function emailDomain(email: string): string {
  const value = email.trim().toLowerCase();
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@") || at === value.length - 1) {
    return "";
  }
  return value.slice(at + 1);
}

/** `suffixes` 是 {@link normalizeSuffixes} 整理过的；空的表示不限 */
export function emailSuffixAllowed(
  email: string,
  suffixes: readonly string[],
): boolean {
  if (suffixes.length === 0) return true;
  const domain = emailDomain(email);
  if (!domain) return false;
  return suffixes.some((suffix) => {
    if (!suffix.startsWith(WILDCARD)) return suffix === `@${domain}`;
    const base = suffix.slice(WILDCARD.length);
    return domain === base || domain.endsWith(`.${base}`);
  });
}

export function emailProblem(
  email: string,
  suffixes: readonly string[] = [],
): EmailProblem | null {
  if (!email.trim()) return "required";
  if (!looksLikeEmail(email)) return "invalid";
  return emailSuffixAllowed(email, suffixes) ? null : "suffix";
}

/**
 * 推荐人的邀请码也可以整条粘贴邀请链接（`…/register?aff=XXXX`）：取出里面的码。
 * 链接里没有码时原样留着，让用户看见自己贴了什么（提交前再拦）。
 */
export function affCodeFrom(text: string): string {
  const value = text.trim();
  if (!/^https?:\/\//i.test(value)) return text;
  try {
    const params = new URL(value).searchParams;
    const code = (params.get("aff") ?? params.get("aff_code") ?? "").trim();
    return code || text;
  } catch {
    return text;
  }
}

/** 选填的码能不能交给后端：不长于 64 个字、不是链接、没有空白 */
export function extraCodeShaped(code: string): boolean {
  const value = code.trim();
  return (
    charCount(value) <= EXTRA_CODE_MAX_CHARS &&
    !/\s/.test(value) &&
    !value.includes("/")
  );
}
