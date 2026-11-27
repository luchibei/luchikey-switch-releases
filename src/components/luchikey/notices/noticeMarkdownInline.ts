import { safeHttpUrl } from "./noticeLinks";
import {
  delimiterRun,
  resolveEmphasis,
  type Delimiter,
  type Token,
} from "./noticeMarkdownEmphasis";
import { matchEntity } from "./noticeMarkdownHtml";
import { readAngle } from "./noticeMarkdownInlineHtml";
import {
  asciiLower,
  findBackticks,
  lineBreak,
  runLength,
  textStep,
  type Scan,
  type Step,
} from "./noticeMarkdownScan";
import { inlinePlainText, linkChildrenOrUrl } from "./noticeMarkdownText";
import type { MdInline } from "./noticeMarkdownTypes";
import { findBareUrl, readDestination } from "./noticeMarkdownUrls";

/**
 * 公告正文的行内语法：粗体、斜体、删除线、行内代码、链接、图片、自动识别的网址、换行
 * （和网页版一样，段落里的单个换行就换行）。夹着的 HTML 标签去掉，见 noticeMarkdownInlineHtml.ts。
 * 链接、图片的地址只认 http(s)，别的（javascript:、data:……）只留文字。
 */

/** 能用 `\` 转义的 ASCII 标点 */
const ESCAPABLE = /^[!-/:-@[-`{-~]$/;
/** 链接文字最多看多长（防止异常内容来回扫） */
const MAX_LABEL_CHARS = 1000;
/** 嵌套解析（链接文字、`<a>` 里的内容）最多几层 */
const MAX_NESTING = 4;

export function parseInline(source: string, inLink = false): MdInline[] {
  return parseWith(source, inLink, 0);
}

/** 段落、标题、表格格子里的行内内容：首尾的换行不要（`<br>` 收尾的段落不多空一行） */
export function parseInlineContent(source: string): MdInline[] {
  const nodes = parseInline(source);
  let start = 0;
  let end = nodes.length;
  while (start < end && nodes[start].type === "break") start += 1;
  while (end > start && nodes[end - 1].type === "break") end -= 1;
  return start === 0 && end === nodes.length ? nodes : nodes.slice(start, end);
}

function parseWith(
  source: string,
  inLink: boolean,
  nesting: number,
): MdInline[] {
  const scan: Scan = {
    source,
    lower: asciiLower(source),
    inLink,
    misses: new Map(),
    lastBracket: source.lastIndexOf("]"),
    nested: (label) =>
      nesting >= MAX_NESTING
        ? [{ type: "text", text: label }]
        : parseWith(label, true, nesting + 1),
  };
  const tokens: Token[] = [];
  let text = "";
  let index = 0;
  while (index < source.length) {
    const step = readAt(scan, index);
    if (step === null) {
      text += source[index];
      index += 1;
      continue;
    }
    if (step.kind === "text") {
      text += step.text;
    } else {
      // 换行前的空格不要
      const pending = step.trimBefore ? text.replace(/[ \t]+$/, "") : text;
      if (pending) tokens.push({ type: "text", text: pending });
      text = "";
      tokens.push(...step.nodes);
    }
    index = step.end;
  }
  if (text) tokens.push({ type: "text", text });
  return resolveEmphasis(tokens);
}

function readAt(scan: Scan, index: number): Step | null {
  const char = scan.source[index];
  switch (char) {
    case "\\":
      return readEscape(scan.source, index);
    case "\n":
      return lineBreak(scan.source, index + 1);
    case "`":
      return readCode(scan, index);
    case "!":
      return scan.source[index + 1] === "[" ? readImage(scan, index) : null;
    case "[":
      return readLink(scan, index);
    case "<":
      return readAngle(scan, index);
    case "&": {
      const entity = matchEntity(scan.source, index);
      return entity ? textStep(entity.text, entity.end) : null;
    }
    case "*":
    case "_":
    case "~":
      return readDelimiter(scan.source, index, char);
    default:
      return readBareUrl(scan, index);
  }
}

function readEscape(source: string, index: number): Step | null {
  const next = source[index + 1];
  if (next === "\n") return lineBreak(source, index + 2);
  return next !== undefined && ESCAPABLE.test(next)
    ? textStep(next, index + 2)
    : null;
}

function readCode(scan: Scan, index: number): Step {
  const run = runLength(scan.source, index, "`");
  const close = findBackticks(scan, index + run, run);
  if (close < 0) return textStep("`".repeat(run), index + run);
  const raw = scan.source.slice(index + run, close).replace(/\n/g, " ");
  // 两头各有一个空格（为了写 `` ` ``）时去掉
  const text =
    raw.length >= 2 && raw.startsWith(" ") && raw.endsWith(" ") && raw.trim()
      ? raw.slice(1, -1)
      : raw;
  return {
    kind: "nodes",
    nodes: [{ type: "code", text }],
    end: close + run,
  };
}

function readDelimiter(
  source: string,
  index: number,
  char: Delimiter["char"],
): Step {
  const count = runLength(source, index, char);
  const delimiter = delimiterRun(
    char,
    count,
    source[index - 1] ?? "",
    source[index + count] ?? "",
  );
  return delimiter
    ? { kind: "nodes", nodes: [delimiter], end: index + count }
    : textStep(char.repeat(count), index + count);
}

// ── 链接和图片：[文字](地址 "标题")、![说明](地址) ─────────────────────────────

interface LinkParts {
  label: string;
  destination: string;
  end: number;
}

/** `[` 对应的 `]`（跳过转义和行内代码里的方括号）；找不到时是 -1 */
function findLabelEnd(scan: Scan, open: number): number {
  const { source } = scan;
  const limit = Math.min(source.length, open + MAX_LABEL_CHARS);
  let depth = 0;
  let index = open;
  while (index < limit) {
    const char = source[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "`") {
      const run = runLength(source, index, "`");
      const close = findBackticks(scan, index + run, run);
      index = close >= 0 && close < limit ? close + run : index + run;
      continue;
    }
    if (char === "[") depth += 1;
    if (char === "]") {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  return -1;
}

function readLinkParts(scan: Scan, open: number): LinkParts | null {
  if (open > scan.lastBracket) return null;
  const close = findLabelEnd(scan, open);
  if (close < 0 || scan.source[close + 1] !== "(") return null;
  const target = readDestination(scan.source, close + 2);
  if (!target) return null;
  return {
    label: scan.source.slice(open + 1, close),
    destination: target.destination,
    end: target.end,
  };
}

function readLink(scan: Scan, index: number): Step | null {
  const parts = readLinkParts(scan, index);
  if (!parts) return null;
  const children = scan.nested(parts.label);
  const href = scan.inLink ? null : safeHttpUrl(parts.destination);
  // 地址不是 http(s)（javascript:、相对路径……）：只留文字，不做成链接
  return {
    kind: "nodes",
    nodes: href
      ? [{ type: "link", href, children: linkChildrenOrUrl(children, href) }]
      : children,
    end: parts.end,
  };
}

function readImage(scan: Scan, index: number): Step | null {
  const parts = readLinkParts(scan, index + 1);
  if (!parts) return null;
  return {
    kind: "nodes",
    nodes: [
      {
        type: "image",
        src: safeHttpUrl(parts.destination),
        alt: inlinePlainText(scan.nested(parts.label)).trim(),
      },
    ],
    end: parts.end,
  };
}

/** 文中直接写的网址（链接文字里的不再做成链接） */
function readBareUrl(scan: Scan, index: number): Step | null {
  if (scan.inLink) return null;
  const url = findBareUrl(scan.source, index);
  if (!url) return null;
  return {
    kind: "nodes",
    nodes: [
      {
        type: "link",
        href: url.href,
        children: [{ type: "text", text: url.text }],
      },
    ],
    end: index + url.text.length,
  };
}
