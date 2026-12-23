const TOKEN_RE = /^[A-Za-z0-9_-]{4,128}$/;
const EMBEDDED_URL_RE = /https?:\/\/[^\s"'<>`]+/gi;
const LABELED_CODE_RE =
  /(?:兑换码|兌換碼|卡密|激活码|激活碼|redeem\s*code|gift\s*code|promo\s*code|\bcode)\s*(?:(?:[:：]|is|=)\s*#?|#)\s*[`"'\u201c\u2018【\[（(]*([A-Za-z0-9_-]{4,128})(?=$|[\s`"'\u201d\u2019】\]）),.;:!?，。；：！？])/i;
const WRAPPER_CHARS_RE =
  /^[`"'\u201c\u201d\u2018\u2019【】\[\]（）()]+|[`"'\u201c\u201d\u2018\u2019【】\[\]（）()]+$/g;
const URL_TRAILING_PUNCT_RE = /[.,;:!?)}\]>，。；：！？）】》]+$/;

function extractCodeFromUrl(rawUrl: string): string | null {
  const cleaned = rawUrl.replace(URL_TRAILING_PUNCT_RE, "");
  try {
    const code = new URL(cleaned).searchParams.get("code")?.trim() ?? "";
    return TOKEN_RE.test(code) ? code : null;
  } catch {
    return null;
  }
}

/**
 * 从剪贴板或粘贴文本中提取兑换码：
 * - 独立或内嵌在发货通知中的带 `?code=` 的 http(s) 兑换链接取 `code` 参数；
 * - 带常见前缀（如 `卡密：XXXX`、`兑换码: XXXX`、`Redeem Code: XXXX`）的发货文本提取 token；
 * - 单个符合 `[A-Za-z0-9_-]{4,128}`（含外层引号/括号包裹）的 token 返回净值；
 * - 普通句子或无效链接返回 null。
 */
export function extractRedeemCode(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const urlMatches = trimmed.match(EMBEDDED_URL_RE);
  if (urlMatches) {
    for (const candidate of urlMatches) {
      const fromUrl = extractCodeFromUrl(candidate);
      if (fromUrl) return fromUrl;
    }
    if (/^https?:\/\//i.test(trimmed)) {
      return null;
    }
  }

  if (TOKEN_RE.test(trimmed)) return trimmed;

  const unwrapped = trimmed.replace(WRAPPER_CHARS_RE, "").trim();
  if (unwrapped && !/\s/.test(unwrapped) && TOKEN_RE.test(unwrapped)) {
    return unwrapped;
  }

  const labeled = LABELED_CODE_RE.exec(trimmed);
  if (labeled?.[1] && TOKEN_RE.test(labeled[1])) {
    return labeled[1];
  }

  return null;
}
