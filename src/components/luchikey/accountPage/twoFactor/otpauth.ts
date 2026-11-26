/**
 * 两步验证用到的纯函数：二维码里的 otpauth 地址、密钥分组显示、设置的倒计时、恢复码 TXT 的内容。
 * 这里只处理字符串，不存、不打日志（参数里有密钥）。
 */

/** 认证器里显示的发行方。网关的地址写的是上游产品名，界面上一律不露 */
export const OTPAUTH_ISSUER = "LuchiKey";

/** 从网关地址照抄的参数：动态码只由密钥和这几项决定 */
const COPIED_PARAMS = ["algorithm", "digits", "period"] as const;

/** `otpauth://totp/<标签>?<参数>`（不用 URL 解析：非标准协议的主机、路径各家 WebView 解析得不一样） */
const TOTP_URL = /^otpauth:\/\/totp\/([^?#]*)\?([^#]*)/i;

interface ParsedTotpUrl {
  label: string;
  params: URLSearchParams;
}

function parseTotpUrl(value: string): ParsedTotpUrl | null {
  const match = TOTP_URL.exec(value.trim());
  if (!match) return null;
  return { label: match[1], params: new URLSearchParams(match[2]) };
}

function decodeLabel(label: string): string {
  try {
    return decodeURIComponent(label);
  } catch {
    return label;
  }
}

/**
 * 标签里的一段：按 URI 编码（`+` 要编码，有的认证器把它当空格），`@` 留原样
 * （规范的例子就是这么写的，老一点的认证器不认 `%40`）。
 */
function encodeLabelPart(text: string): string {
  return encodeURIComponent(text).replace(/%40/g, "@");
}

/**
 * 认证器里显示的账户名：用户的邮箱；没给时取网关标签里冒号后面的部分（网关也是用邮箱）。
 */
export function otpauthAccount(gatewayUrl: string, email: string): string {
  const given = email.trim();
  if (given) return given;
  const parsed = parseTotpUrl(gatewayUrl);
  if (!parsed) return "";
  const label = decodeLabel(parsed.label);
  const colon = label.indexOf(":");
  return (colon >= 0 ? label.slice(colon + 1) : label).trim();
}

/**
 * 网关回的 `otpauth://totp/Sub2API:<邮箱>?…&issuer=Sub2API` 换成 LuchiKey 的：发行方和标签前缀
 * 改成 LuchiKey，账户是用户的邮箱，密钥、算法、位数、周期照抄。网关只按密钥和这几项算码，
 * 改名字不影响开启和以后的登录。认不出来（不是 TOTP 地址、没有密钥）就原样返回。
 */
export function brandedOtpauthUrl(gatewayUrl: string, email: string): string {
  const parsed = parseTotpUrl(gatewayUrl);
  const secret = parsed?.params.get("secret");
  if (!parsed || !secret) return gatewayUrl;
  const account = otpauthAccount(gatewayUrl, email);
  const label = account
    ? `${encodeLabelPart(OTPAUTH_ISSUER)}:${encodeLabelPart(account)}`
    : encodeLabelPart(OTPAUTH_ISSUER);
  const copied = COPIED_PARAMS.flatMap((name): [string, string][] => {
    const value = parsed.params.get(name);
    return value ? [[name, value]] : [];
  });
  const query = new URLSearchParams([
    ["secret", secret],
    ["issuer", OTPAUTH_ISSUER],
    ...copied,
  ]);
  return `otpauth://totp/${label}?${query.toString()}`;
}

/** 密钥四个字符一组（`JBSW Y3DP EHPK …`），对着手机输入时不容易看串行 */
export function groupSecret(secret: string): string {
  return (secret.replace(/\s+/g, "").match(/.{1,4}/g) ?? []).join(" ");
}

/** 倒计时 `m:ss`（不足一秒按一秒算，到了是 `0:00`） */
export function formatCountdown(totalSeconds: number): string {
  const seconds = Math.max(0, Math.ceil(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

/** 恢复码 TXT 开头的几行（调用方按界面语言写好） */
export interface RecoveryFileLines {
  /** 第一行：这是什么、每个码只能用一次 */
  header: string;
  /** 账户（邮箱） */
  account: string;
  /** 生成时间 */
  created: string;
}

/** 恢复码 TXT 的内容：说明、账户、时间各一行，空一行，然后每行一个码 */
export function recoveryCodesFileText(
  lines: RecoveryFileLines,
  codes: readonly string[],
): string {
  return [lines.header, lines.account, lines.created, "", ...codes, ""].join(
    "\n",
  );
}
