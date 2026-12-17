import { safeHttpsUrl } from "./safeUrl";

export type HelpImage =
  | { kind: "inline"; src: string }
  | { kind: "external"; url: string };

const MAX_DATA_URL_LENGTH = 600_000;
const DATA_IMAGE_RE =
  /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/i;

/**
 * 解析充值说明图片：
 * - 允许不超过 600,000 字符的 png/jpeg/gif/webp base64 data URL（inline）；
 * - 允许 luchikey.com 及其子域名的 https 图片（inline）；
 * - 其它合法 https 地址只作外链按钮（external），不自动加载第三方图片；
 * - 其余（svg+xml、http、javascript:、过长或空串）返回 null。
 */
export function parseHelpImage(
  raw: string | null | undefined,
): HelpImage | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("data:")) {
    if (trimmed.length <= MAX_DATA_URL_LENGTH && DATA_IMAGE_RE.test(trimmed)) {
      return { kind: "inline", src: trimmed };
    }
    return null;
  }
  const url = safeHttpsUrl(trimmed);
  if (!url) return null;
  const host = new URL(url).hostname.toLowerCase();
  if (
    host === "luchi.cc" ||
    host.endsWith(".luchi.cc") ||
    host === "luchikeyai.com" ||
    host.endsWith(".luchikeyai.com") ||
    host === "luchikey.org" ||
    host.endsWith(".luchikey.org") ||
    host === "luchikey.com" ||
    host.endsWith(".luchikey.com") ||
    host === "luchikey.cn" ||
    host.endsWith(".luchikey.cn")
  ) {
    return { kind: "inline", src: url };
  }
  return { kind: "external", url };
}
