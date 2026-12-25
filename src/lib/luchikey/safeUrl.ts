import { EDITION, mapEditionUrlForHost } from "@/config/edition";

/**
 * 只打开、只加载 https 链接（站长填的、网关回的地址也不信任：javascript:、http:、data: 这些一律不认）。
 * 带用户名密码的地址也不认：`https://客服@钓鱼站` 这种看着像官网、其实去了别处。
 */
export function safeHttpsUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

const TRUSTED_PAY_HOSTS: ReadonlySet<string> = new Set([
  "pay.luchi.cc",
  "pay.luchikey.com",
  "pay.luchikey.cn",
  "pay.luchikey.org",
  "pay.luchikeyai.com",
  "go.luchikey.org",
]);

/**
 * 网关回的付款页地址：站内相对路径（如 `/payment/airwallex?order_id=1`）按当前控制台地址补全，
 * 其余和 `safeHttpsUrl` 一样只认 https（受信任的官方支付镜像域名支持自动升级 http -> https 并跟随镜像切换）。
 * 不合规时当作没有付款页（改用二维码或提示）。
 */
export function safePaymentUrl(
  raw: string | null | undefined,
  consoleOrigin?: string | null,
): string | null {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    const base =
      safeHttpsUrl(consoleOrigin) ??
      mapEditionUrlForHost(EDITION.consoleUrl, consoleOrigin);
    try {
      return safeHttpsUrl(new URL(trimmed, base).toString());
    } catch {
      return null;
    }
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    if (TRUSTED_PAY_HOSTS.has(host)) {
      if (parsed.username || parsed.password) return null;
      return safeHttpsUrl(mapEditionUrlForHost(trimmed, consoleOrigin));
    }
  } catch {
    return null;
  }
  return safeHttpsUrl(trimmed);
}
