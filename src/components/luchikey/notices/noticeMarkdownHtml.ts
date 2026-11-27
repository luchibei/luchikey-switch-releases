import { asciiLower } from "./noticeMarkdownScan";

/**
 * 公告正文里夹着的 HTML（网关不清洗）：一律不当 HTML 显示，这里只认出标签的边界好把它们去掉。
 * 去掉时：`<br>` 换成换行；`<a href>`、`<img src>` 换成和 Markdown 写法一样的链接、图片按钮
 * （地址同样只认 http(s)，见 noticeMarkdownInlineHtml.ts）；`<script>`、`<style>` 这类连里面的
 * 内容一起丢掉（跨空行的整块在段落一级丢掉）。还有 HTML 实体（`&amp;`、`&#39;`……）的解码，
 * 不经过 innerHTML。
 */

/** 认得的命名实体（其余的原样显示） */
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  copy: "©",
  reg: "®",
  trade: "™",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  middot: "·",
  bull: "•",
  times: "×",
  divide: "÷",
  plusmn: "±",
  deg: "°",
  yen: "¥",
  euro: "€",
  pound: "£",
  cent: "¢",
  larr: "←",
  rarr: "→",
  uarr: "↑",
  darr: "↓",
  check: "✓",
  hearts: "♥",
  star: "☆",
};

const ENTITY =
  /^&(?:#[xX]([0-9a-fA-F]{1,6})|#([0-9]{1,7})|([a-zA-Z][a-zA-Z0-9]{1,31}));/;
const ENTITY_ANYWHERE =
  /&(?:#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/g;
/** 实体最长有多少个字（`&` 到 `;`） */
const MAX_ENTITY_CHARS = 40;

/** 码位不合法（0、代理区、超出范围）时换成 U+FFFD，和浏览器一致 */
function codePointText(code: number): string {
  const invalid =
    code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff);
  return String.fromCodePoint(invalid ? 0xfffd : code);
}

/** 从 `index` 开始的一个实体；认不出时是 null（`&` 照原样显示） */
export function matchEntity(
  source: string,
  index: number,
): { text: string; end: number } | null {
  const match = ENTITY.exec(source.slice(index, index + MAX_ENTITY_CHARS));
  if (!match) return null;
  const end = index + match[0].length;
  if (match[3] !== undefined) {
    const named = NAMED_ENTITIES[match[3]];
    return named === undefined ? null : { text: named, end };
  }
  const code =
    match[1] !== undefined
      ? Number.parseInt(match[1], 16)
      : Number.parseInt(match[2], 10);
  return { text: codePointText(code), end };
}

/** 一段文字里的实体全部解码（属性值用） */
export function decodeEntities(text: string): string {
  return text.replace(
    ENTITY_ANYWHERE,
    (entity) => matchEntity(entity, 0)?.text ?? entity,
  );
}

export interface HtmlTag {
  /** 小写的标签名 */
  name: string;
  closing: boolean;
  /** 标签名后面到 `>` 之前的原文（找 href、src、alt 用） */
  attributes: string;
  /** `>` 后面的位置 */
  end: number;
}

/** 一个标签最多看多长（防止异常内容来回扫） */
const MAX_TAG_CHARS = 2000;
const TAG = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]{0,63})((?:\s[^<>]*)?)\/?>/;

/** `index` 处的 `<…>` 是不是一个标签 */
export function matchTag(source: string, index: number): HtmlTag | null {
  const match = TAG.exec(source.slice(index, index + MAX_TAG_CHARS));
  if (!match) return null;
  return {
    name: match[2].toLowerCase(),
    closing: match[1] === "/",
    attributes: match[3],
    end: index + match[0].length,
  };
}

/** 连同里面的内容一起丢掉的标签（脚本、样式之类，里面的字不是给人看的） */
export const DROP_CONTENT_TAGS: ReadonlySet<string> = new Set([
  "script",
  "style",
  "template",
  "iframe",
  "noscript",
  "textarea",
  "title",
  "object",
  "svg",
  "math",
]);

/** 标签里某个属性的值（按词法扫引号，免得属性值里嵌着的 `alt=`/`src=` 误匹配）；没有时是 null */
export function attributeOf(attributes: string, name: string): string | null {
  const wanted = name.toLowerCase();
  let i = 0;
  const len = attributes.length;
  while (i < len) {
    while (i < len && /\s/.test(attributes[i])) i += 1;
    if (i >= len) break;
    if (attributes[i] === "/") {
      i += 1;
      continue;
    }
    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(attributes[i])) i += 1;
    const attrName = attributes.slice(nameStart, i).toLowerCase();
    while (i < len && /\s/.test(attributes[i])) i += 1;
    if (i >= len || attributes[i] !== "=") continue;
    i += 1;
    while (i < len && /\s/.test(attributes[i])) i += 1;
    if (i >= len) break;
    let rawValue = "";
    const quote = attributes[i];
    if (quote === '"' || quote === "'") {
      i += 1;
      const valStart = i;
      while (i < len && attributes[i] !== quote) i += 1;
      rawValue = attributes.slice(valStart, i);
      if (i < len && attributes[i] === quote) i += 1;
    } else {
      const valStart = i;
      while (i < len && !/[\s>]/.test(attributes[i])) i += 1;
      rawValue = attributes.slice(valStart, i);
    }
    if (attrName === wanted) return decodeEntities(rawValue);
  }
  return null;
}

// ── 段落一级：整块丢掉的脚本、样式、注释；只有标签的行 ─────────────────────────

/** 行首（最多缩进 3 格）的 `<!--` 或 `<标签名`（标签名后面是空白、`/`、`>` 或行尾） */
const BLOCK_START =
  /^ {0,3}<(?:(!--)|([a-zA-Z][a-zA-Z0-9-]{0,63})(?=[\s/>]|$))/;
/** 收尾最多往后找多少行（找不到就不当整块，免得异常内容来回扫） */
const MAX_HTML_BLOCK_LINES = 200;
/** 去掉后还看得见东西的标签（换行、图片按钮、链接、分隔线）：有它的行不算「只有标签」 */
const VISIBLE_TAGS: ReadonlySet<string> = new Set(["br", "img", "a", "hr"]);

/** 这一行开头是要整块丢掉的标签或注释：返回收尾的写法（标签名或 null = 注释） */
function droppedBlockOpener(
  line: string,
): { name: string | null; from: number } | null {
  const head = BLOCK_START.exec(line);
  if (!head) return null;
  if (head[1] !== undefined) return { name: null, from: head[0].length };
  const name = head[2].toLowerCase();
  return DROP_CONTENT_TAGS.has(name) ? { name, from: head[0].length } : null;
}

/** 行开头是要整块丢掉的 HTML（脚本、样式、注释……）：能打断段落 */
export function startsDroppedHtml(line: string): boolean {
  return droppedBlockOpener(line) !== null;
}

/** `from` 之后的收尾（`</name>` 或 `-->`）：返回它后面的位置；没有时是 -1 */
function closerEnd(line: string, name: string | null, from: number): number {
  if (name === null) {
    const at = line.indexOf("-->", from);
    return at < 0 ? -1 : at + 3;
  }
  const lower = asciiLower(line);
  const needle = `</${name}`;
  for (let at = lower.indexOf(needle, from); at >= 0; ) {
    const tag = matchTag(line, at);
    if (tag?.closing && tag.name === name) return tag.end;
    at = lower.indexOf(needle, at + needle.length);
  }
  return -1;
}

/**
 * 从 `start` 行开始、跨行的脚本 / 样式 / 注释块（中间可以有空行）：整块丢掉。返回收尾所在的行
 * 和收尾后面剩下的字。同一行里就收尾了、或者找不到收尾时是 null（交给行内处理：标签去掉，
 * 后面的字照常显示）。
 */
export function droppedHtmlBlock(
  lines: readonly string[],
  start: number,
): { end: number; rest: string } | null {
  const opener = droppedBlockOpener(lines[start]);
  if (!opener) return null;
  if (closerEnd(lines[start], opener.name, opener.from) >= 0) return null;
  const last = Math.min(lines.length, start + MAX_HTML_BLOCK_LINES);
  for (let index = start + 1; index < last; index += 1) {
    const end = closerEnd(lines[index], opener.name, 0);
    if (end >= 0) return { end: index, rest: lines[index].slice(end) };
  }
  return null;
}

/**
 * 这一行只有标签和注释、没有字（也没有 `<br>`、`<img>`、`<a>`）：当空行，段落在这里断开
 * （`<div align="center">` 单独一行时不多出一个空段落、也不多一个换行）。
 */
export function isMarkupOnlyLine(line: string): boolean {
  const text = line.trim();
  if (!text.startsWith("<") || !text.endsWith(">")) return false;
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === " " || char === "\t") {
      index += 1;
      continue;
    }
    if (char !== "<") return false;
    if (text.startsWith("<!--", index)) {
      const end = text.indexOf("-->", index + 4);
      if (end < 0) return false;
      index = end + 3;
      continue;
    }
    const tag = matchTag(text, index);
    if (!tag || (!tag.closing && VISIBLE_TAGS.has(tag.name))) return false;
    index = tag.end;
  }
  return true;
}

/** 单独一行的 `<hr>`：画成分隔线 */
export function isHtmlRuleLine(line: string): boolean {
  return /^ {0,3}<hr(?:\s[^<>]*)?\/?>[ \t]*$/i.test(line);
}
