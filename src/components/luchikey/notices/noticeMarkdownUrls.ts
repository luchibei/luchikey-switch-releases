import { safeHttpUrl } from "./noticeLinks";
import { skipSpaces } from "./noticeMarkdownScan";

/**
 * 公告正文里的地址：`[文字](地址 "标题")` 括号里的那一段，和文中直接写的网址（https://…、www.…）。
 * 打不打开、怎么显示由调用方决定；网址只认 http(s)（见 noticeLinks.ts）。
 */

/** 地址、网址最多看多长（防止异常内容来回扫） */
export const MAX_URL_CHARS = 2048;
/** 标题最多看多长 */
const MAX_TITLE_CHARS = 1000;

/** 空格、制表符和最多一个换行 */
function skipBlank(source: string, from: number): number {
  const index = skipSpaces(source, from);
  return source[index] === "\n" ? skipSpaces(source, index + 1) : index;
}

/** 没有尖括号的地址：到空白或多出来的 `)` 为止（括号要配对） */
function readBareDestination(
  source: string,
  begin: number,
): { destination: string; end: number } | null {
  const limit = Math.min(source.length, begin + MAX_URL_CHARS);
  let parens = 0;
  let index = begin;
  while (index < limit) {
    const char = source[index];
    if (char === "\\" && index + 1 < source.length) {
      index += 2;
      continue;
    }
    if (char <= " ") break;
    if (char === "(") parens += 1;
    if (char === ")") {
      if (parens === 0) break;
      parens -= 1;
    }
    index += 1;
  }
  if (parens !== 0) return null;
  return { destination: source.slice(begin, index), end: index };
}

/** `(` 后面的地址和可选的标题，到 `)` 为止；写法不对时是 null（整段按普通文字） */
export function readDestination(
  source: string,
  start: number,
): { destination: string; end: number } | null {
  let index = skipBlank(source, start);
  let destination: string;
  if (source[index] === "<") {
    const close = source.indexOf(">", index + 1);
    if (close < 0 || close - index > MAX_URL_CHARS) return null;
    destination = source.slice(index + 1, close);
    if (/[\n<]/.test(destination)) return null;
    index = close + 1;
  } else {
    const bare = readBareDestination(source, index);
    if (!bare) return null;
    destination = bare.destination;
    index = bare.end;
  }
  index = skipBlank(source, index);
  const quote = source[index];
  if (quote === '"' || quote === "'" || quote === "(") {
    const close = source.indexOf(quote === "(" ? ")" : quote, index + 1);
    if (close < 0 || close - index > MAX_TITLE_CHARS) return null;
    index = skipBlank(source, close + 1);
  }
  if (source[index] !== ")") return null;
  return {
    destination: destination.replace(/\\([!-/:-@[-`{-~])/g, "$1"),
    end: index + 1,
  };
}

// ── 文中直接写的网址 ──────────────────────────────────────────────────────────

const URL_START = /^(?:https?:\/\/|www\.)/i;
/** 主机名里至少有一个点（https://localhost 之类不认） */
const URL_SHAPE = /^(?:https?:\/\/|www\.)[^./?#\s]+\.[^./?#\s]/i;
const URL_TAIL_PUNCTUATION = new Set([
  "?",
  "!",
  ".",
  ",",
  ":",
  ";",
  "*",
  "_",
  "~",
  "'",
]);

/**
 * 网址到哪儿为止：空白、尖括号、引号，还有中日韩文字和全角标点（中文里网址后面常常直接跟着
 * 「，」或汉字，不空格）。
 */
function isUrlStop(code: number): boolean {
  return (
    code <= 0x20 ||
    code === 0x22 ||
    code === 0x3c ||
    code === 0x3e ||
    code === 0x60 ||
    code === 0x7f ||
    code === 0xa0 ||
    (code >= 0x2000 && code <= 0x206f) ||
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xd800 && code <= 0xdfff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

function count(text: string, char: string): number {
  return text.split(char).length - 1;
}

/** 去掉结尾的句号、逗号这类标点和多出来的右括号（括号只数一遍） */
function trimUrlTail(url: string): string {
  let end = url.length;
  let unmatched = count(url, ")") - count(url, "(");
  while (end > 0) {
    const last = url[end - 1];
    if (URL_TAIL_PUNCTUATION.has(last)) {
      end -= 1;
    } else if (last === ")" && unmatched > 0) {
      end -= 1;
      unmatched -= 1;
    } else {
      break;
    }
  }
  return url.slice(0, end);
}

/** `index` 处开始的网址：写出来的样子和要打开的地址；不是网址时是 null */
export function findBareUrl(
  source: string,
  index: number,
): { text: string; href: string } | null {
  const char = source[index];
  if (char !== "h" && char !== "H" && char !== "w" && char !== "W") return null;
  // 英文单词中间的不算（xhttps://… 不是网址）
  if (/[A-Za-z0-9]/.test(source[index - 1] ?? "")) return null;
  if (!URL_START.test(source.slice(index, index + 8))) return null;
  const limit = Math.min(source.length, index + MAX_URL_CHARS);
  let end = index;
  while (end < limit && !isUrlStop(source.charCodeAt(end))) end += 1;
  const text = trimUrlTail(source.slice(index, end));
  if (!URL_SHAPE.test(text)) return null;
  const href = safeHttpUrl(/^www\./i.test(text) ? `https://${text}` : text);
  return href ? { text, href } : null;
}
