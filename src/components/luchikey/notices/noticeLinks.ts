/**
 * 公告里的链接和图片地址：只认 http(s)，并且不带用户名密码（`https://官网@别的站/` 这种
 * 写法会让人误以为是官网）。返回规范化后的地址（打开的和显示的主机名一致），不合格时是 null。
 */
export function safeHttpUrl(raw: string): string | null {
  const text = stripAngleBrackets(raw.trim());
  if (!/^https?:\/\//i.test(text)) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** 地址的主机名（悬停提示里给用户看会打开哪个网站）；认不出时是原文 */
export function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** `[文字](<https://…>)` 的尖括号写法 */
function stripAngleBrackets(value: string): string {
  return value.length > 1 && value.startsWith("<") && value.endsWith(">")
    ? value.slice(1, -1).trim()
    : value;
}
