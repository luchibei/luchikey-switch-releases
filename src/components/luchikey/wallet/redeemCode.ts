const TOKEN_RE = /^[A-Za-z0-9_-]{4,128}$/;

/**
 * 从剪贴板或粘贴文本中提取兑换码：
 * - 带 `?code=` 的 http(s) 兑换链接取 `code` 参数；
 * - 单个符合 `[A-Za-z0-9_-]{4,128}` 的 token 原样返回；
 * - 其余返回 null。
 */
export function extractRedeemCode(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const code = new URL(trimmed).searchParams.get("code")?.trim() ?? "";
      return TOKEN_RE.test(code) ? code : null;
    } catch {
      return null;
    }
  }
  return TOKEN_RE.test(trimmed) ? trimmed : null;
}
