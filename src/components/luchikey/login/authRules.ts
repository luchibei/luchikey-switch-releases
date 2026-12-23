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

/** 常见邮箱域名拼写纠错表（与后端 `auth_email_code_login.go` 及网页登录页保持一致） */
const COMMON_EMAIL_DOMAIN_TYPOS: Readonly<Record<string, string>> = {
  "gamil.com": "gmail.com",
  "gmial.com": "gmail.com",
  "gmaill.com": "gmail.com",
  "gnail.com": "gmail.com",
  "gmail.con": "gmail.com",
  "gmail.cm": "gmail.com",
  "gmail.co": "gmail.com",
  "gmail.cmo": "gmail.com",
  "qq.con": "qq.com",
  "qq.cm": "qq.com",
  "qq.co": "qq.com",
  "qq.cmo": "qq.com",
  "q.com": "qq.com",
  "163.con": "163.com",
  "163.cm": "163.com",
  "163.co": "163.com",
  "163.cmo": "163.com",
  "16.com": "163.com",
  "126.con": "126.com",
  "126.cm": "126.com",
  "126.co": "126.com",
  "outlok.com": "outlook.com",
  "oulook.com": "outlook.com",
  "outlook.con": "outlook.com",
  "outlook.cm": "outlook.com",
  "hotmial.com": "hotmail.com",
  "hotmal.com": "hotmail.com",
  "hotmail.con": "hotmail.com",
  "hotmail.cm": "hotmail.com",
  "icloud.con": "icloud.com",
  "icloud.cm": "icloud.com",
  "iclould.com": "icloud.com",
  "yaho.com": "yahoo.com",
  "yahoo.con": "yahoo.com",
  "yahoo.cm": "yahoo.com",
  "foxmial.com": "foxmail.com",
  "foxmail.con": "foxmail.com",
  "foxmail.cm": "foxmail.com",
  "sina.con": "sina.com",
  "sina.cm": "sina.com",
  "sohu.con": "sohu.com",
  "sohu.cm": "sohu.com",
};

/** 命中常见邮箱域名拼写错误时返回建议修正的完整邮箱，否则返回 null */
export function suggestEmailTypo(email: string): string | null {
  const normalized = email.trim().toLowerCase();
  const at = normalized.lastIndexOf("@");
  if (at <= 0 || at >= normalized.length - 1) return null;
  if (normalized.indexOf("@") !== at) return null;
  const local = normalized.slice(0, at);
  const domain = normalized.slice(at + 1);
  if (!local || /\s/.test(local)) return null;
  const fixed = COMMON_EMAIL_DOMAIN_TYPOS[domain];
  return fixed ? `${local}@${fixed}` : null;
}

import { extractLabeledAffCode, parseInviteLink } from "./inviteLink";

/**
 * 推荐人的邀请码也可以整条粘贴邀请链接（`…/register?aff=XXXX`）或“邀请码：【XXXX】”：只从本站链接或明确标签取出里面的码。
 * 链接里没有码或非本站链接时原样留着，让用户看见自己贴了什么（提交前再拦）。
 */
export function affCodeFrom(text: string, relayHost?: string): string {
  const parsed = parseInviteLink(text, relayHost);
  if (parsed?.kind === "ok") return parsed.aff;
  if (!parsed || parsed.kind === "notLink") {
    const labeled = extractLabeledAffCode(text);
    if (labeled) return labeled;
  }
  return text;
}
