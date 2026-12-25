import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import { OFFICIAL_SITE_DOMAINS } from "@/config/edition";
import type { RelayAccountStatus } from "./relayAccount";
import { bool, num, optionalStr, relayCall, str } from "./relayGateway";

/**
 * LuchiKey 版（第 4 批）：登录页上不用登录的几件事——注册用的邮箱验证码、检查邀请码和优惠码、
 * 忘记密码（发重设邮件），以及从用户贴进来的重设链接里取出邮箱和令牌。
 *
 * 注册、重设密码本身带密码，走 `relayAccountApi.register` / `resetPassword`。
 */

const SendCodeSchema = z.object({ countdown: num(60) }).transform((value) => ({
  /** 多少秒后能再发（网关给的，一般 60） */
  cooldownSeconds: value.countdown > 0 ? value.countdown : 60,
}));

const InvitationSchema = z
  .object({ valid: bool(), error_code: optionalStr() })
  .transform((value) => ({ valid: value.valid, errorCode: value.error_code }));

const PromoSchema = z
  .object({
    valid: bool(),
    bonus_amount: num(),
    error_code: optionalStr(),
    message: str(),
  })
  .transform((value) => ({
    valid: value.valid,
    /** 注册后送多少美元 */
    bonusAmount: value.bonus_amount,
    errorCode: value.error_code,
  }));

export type BrowserAuthMode = "oauth" | "passkey" | "captcha";

/** 浏览器回调登录（OAuth / Passkey / 外部人机验证）：后端启动一次性回环监听并打开系统浏览器 */
export const browserAuthApi = {
  start: (
    mode: BrowserAuthMode,
    provider?: string | null,
  ): Promise<RelayAccountStatus> =>
    invoke("relay_browser_auth_start", {
      mode,
      provider: provider ?? null,
    }),

  cancel: (): Promise<void> => invoke("relay_browser_auth_cancel"),
};

export interface CaptchaPayload {
  captchaId?: string;
  captchaAnswer?: string;
}

function withCaptcha(
  base: Record<string, string>,
  captcha?: CaptchaPayload,
): Record<string, string> {
  const body = { ...base };
  const id = captcha?.captchaId?.trim();
  const answer = captcha?.captchaAnswer?.trim();
  if (id) body.captcha_id = id;
  if (answer) body.captcha_answer = answer;
  return body;
}

export const authApi = {
  /** 给邮箱发 6 位验证码（15 分钟有效；同一个邮箱 60 秒内只能发一次；登录时传 `purpose = "login"`） */
  sendVerifyCode: (email: string, purpose?: string, captcha?: CaptchaPayload) =>
    relayCall("auth.sendVerifyCode", SendCodeSchema, {
      body: withCaptcha(purpose ? { email, purpose } : { email }, captcha),
    }),

  /**
   * 发重设密码的邮件。网关不管邮箱有没有注册都回成功（不泄露注册过没有）；
   * 链接 30 分钟有效，只有最新的一封能用；同一个邮箱 30 秒内重发不会真的发。
   */
  forgotPassword: (email: string, captcha?: CaptchaPayload): Promise<void> =>
    relayCall("auth.forgotPassword", z.unknown(), {
      body: withCaptcha({ email }, captcha),
    }).then(() => undefined),

  validateInvitation: (code: string) =>
    relayCall("auth.validateInvitation", InvitationSchema, { body: { code } }),

  validatePromo: (code: string) =>
    relayCall("auth.validatePromo", PromoSchema, { body: { code } }),
};

/** 重设链接里的令牌：64 位小写十六进制 */
const RESET_TOKEN = /^[0-9a-f]{64}$/;
const RESET_PATH = "/reset-password";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export interface ResetLink {
  email: string;
  token: string;
}

export function isSiteLinkHost(
  url: URL,
  relayHost: string | undefined,
): boolean {
  const host = url.hostname.toLowerCase();
  const siteHost = OFFICIAL_SITE_DOMAINS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
  const isRelay = relayHost !== undefined && host === relayHost.toLowerCase();
  if (url.protocol === "https:") return siteHost || isRelay;
  // 本机的测试网关（开发时）：只认应用正连着的那个地址
  return url.protocol === "http:" && isRelay && LOOPBACK_HOSTS.has(host);
}

/**
 * 从用户贴进来的重设密码链接里取出邮箱和令牌。不是站点自己的链接（域名不对、不是 https、
 * 路径不是 `/reset-password`、令牌格式不对）时回 null。
 *
 * @param relayHost 应用正连着的网关的主机名（`RelayAccountStatus.host`，不含端口）
 */
const EMBEDDED_HTTP_URL_RE =
  /\bhttps?:\/\/[^\s<>"'`\u201c\u201d\u2018\u2019，。；！？）】\]}]+/i;
const URL_TRAILING_PUNCT_RE = /[.,;:!?，。；！？、'"”’>`）】\]}]+$/;

function extractCandidateUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed);
  } catch {
    const matched = EMBEDDED_HTTP_URL_RE.exec(trimmed);
    if (!matched?.[0]) return null;
    const cleaned = matched[0].replace(URL_TRAILING_PUNCT_RE, "");
    try {
      return new URL(cleaned);
    } catch {
      return null;
    }
  }
}

export function parseResetLink(
  text: string,
  relayHost?: string,
): ResetLink | null {
  const url = extractCandidateUrl(text);
  if (!url) return null;
  if (!isSiteLinkHost(url, relayHost)) return null;
  if (!url.pathname.replace(/\/+$/, "").endsWith(RESET_PATH)) return null;
  const email = (url.searchParams.get("email") ?? "").trim();
  const token = (url.searchParams.get("token") ?? "").trim();
  if (!email.includes("@") || !RESET_TOKEN.test(token)) return null;
  return { email, token };
}
