/**
 * 工单的消息、提交须知都是纯文本：只把 http(s) 链接挑出来（点了用系统浏览器打开），其余原样
 * 显示，从不当 HTML 解析。网址只认 ASCII 的网址字符，碰到空白、中文、全角标点就断开；末尾的
 * 英文标点和多出来的右括号不算网址的一部分（「见 https://a.com/x。」「(https://a.com)」）。
 */

export type TextSegment =
  | { kind: "text"; text: string }
  | { kind: "link"; url: string };

const URL_PATTERN = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;
/** 网址后面常跟的英文标点 */
const TRAILING_PUNCTUATION = ".,;:!?'*";

const countOf = (text: string, char: string) => text.split(char).length - 1;

/** 去掉末尾的标点；右括号只在没有配对的左括号时去掉（维基百科那种网址里带括号） */
function trimUrl(raw: string): string {
  let end = raw.length;
  while (end > 0) {
    const head = raw.slice(0, end);
    const last = head[head.length - 1];
    const unbalanced =
      (last === ")" && countOf(head, "(") < countOf(head, ")")) ||
      (last === "]" && countOf(head, "[") < countOf(head, "]"));
    if (!TRAILING_PUNCTUATION.includes(last) && !unbalanced) break;
    end -= 1;
  }
  return raw.slice(0, end);
}

/** 能交给系统浏览器打开的网址：http / https，且有主机名 */
export function isOpenableUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.hostname !== "" &&
      parsed.username === "" &&
      parsed.password === ""
    );
  } catch {
    return false;
  }
}

/** 把一段纯文本切成「文字」和「链接」两种片段，按原来的顺序 */
export function splitLinks(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index ?? 0;
    const url = trimUrl(match[0]);
    // 认不出的（比如只有 `https://`）留在文字里
    if (!isOpenableUrl(url)) continue;
    if (start > cursor) {
      segments.push({ kind: "text", text: text.slice(cursor, start) });
    }
    segments.push({ kind: "link", url });
    cursor = start + url.length;
  }
  if (cursor < text.length) {
    segments.push({ kind: "text", text: text.slice(cursor) });
  }
  return segments;
}
