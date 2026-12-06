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

/**
 * 网关回的付款页地址：站内相对路径（如 `/payment/airwallex?order_id=1`）按活跃镜像地址补全，
 * 受信任的 `http(s)://pay.luchikey.{com,cn}` 强制升为 https 并随活跃镜像域切换。
 * 其余和 `safeHttpsUrl` 一样只认 https。不合规时当作没有付款页（改用二维码或提示）。
 */
export function safePaymentUrl(
  raw: string | null | undefined,
  relayOrigin?: string | null,
): string | null {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    try {
      const base = mapEditionUrlForHost(EDITION.consoleUrl, relayOrigin);
      return safeHttpsUrl(new URL(trimmed, base).toString());
    } catch {
      return null;
    }
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host === "pay.luchikey.com" || host === "pay.luchikey.cn") {
      if (parsed.username || parsed.password) return null;
      return safeHttpsUrl(mapEditionUrlForHost(trimmed, relayOrigin));
    }
  } catch {
    return null;
  }
  return safeHttpsUrl(trimmed);
}
