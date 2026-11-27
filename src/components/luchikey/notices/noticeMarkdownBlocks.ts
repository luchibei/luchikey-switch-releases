import { droppedHtmlBlock, isHtmlRuleLine } from "./noticeMarkdownHtml";
import { parseInlineContent } from "./noticeMarkdownInline";
import {
  ATX,
  BLANK,
  expandTabs,
  HR,
  indentOf,
  isSeparatorLine,
  LIST_ITEM,
  nextNonBlank,
  openingFence,
  QUOTE,
  SETEXT,
  startsBlock,
  stripIndent,
  type Fence,
  type Read,
} from "./noticeMarkdownLines";
import {
  createTableBudget,
  isTableStart,
  readTable,
  type TableBudget,
} from "./noticeMarkdownTable";
import type { MdBlock } from "./noticeMarkdownTypes";

/**
 * 公告正文的段落一级：标题（# 和下划线两种写法）、段落、围栏和缩进代码、引用、有序 / 无序列表
 * （可以嵌套）、表格（noticeMarkdownTable.ts）、分隔线。不认 HTML 块：跨行的脚本、样式、注释
 * 整块丢掉，只有标签的行当空行，其余夹着的标签在行内去掉（见 noticeMarkdownHtml.ts）。
 * 表格的格数整篇一起限（`TableBudget`，引用、列表里的表格也算在内）。
 */

/** 再长就不解析了，按纯文本显示（公告不会这么长；防止异常内容卡住界面） */
export const MARKDOWN_PARSE_LIMIT = 60_000;
/** 引用、列表最多套几层（再深的按普通文字） */
const MAX_DEPTH = 6;

const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

export function parseMarkdown(source: string): MdBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n").map(expandTabs);
  return parseBlocks(lines, 0, createTableBudget());
}

function parseBlocks(
  lines: readonly string[],
  depth: number,
  tables: TableBudget,
): MdBlock[] {
  const blocks: MdBlock[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (BLANK.test(line)) {
      index += 1;
      continue;
    }
    // 跨行的脚本、样式、注释：整块丢掉，收尾后面还有字的话当一段
    const dropped = droppedHtmlBlock(lines, index);
    if (dropped) {
      const rest = parseInlineContent(dropped.rest.trim());
      if (rest.length > 0) blocks.push({ type: "paragraph", children: rest });
      index = dropped.end + 1;
      continue;
    }
    if (isHtmlRuleLine(line)) {
      blocks.push({ type: "hr" });
      index += 1;
      continue;
    }
    if (isSeparatorLine(line)) {
      index += 1;
      continue;
    }
    const { block, next } = readBlock(lines, index, depth, tables);
    if (block) blocks.push(block);
    index = next;
  }
  return blocks;
}

function readBlock(
  lines: readonly string[],
  index: number,
  depth: number,
  tables: TableBudget,
): Read {
  const line = lines[index];
  if (indentOf(line) >= 4) return readIndentedCode(lines, index);
  const fence = openingFence(line);
  if (fence) return readFence(lines, index, fence);
  const heading = ATX.exec(line);
  if (heading) {
    const text = (heading[2] ?? "").replace(/(?:^|[ \t]+)#+[ \t]*$/, "");
    const children = parseInlineContent(text.trim());
    // 空标题（只有 #）不画，免得多出一块空白
    return {
      block:
        children.length > 0
          ? { type: "heading", level: heading[1].length, children }
          : null,
      next: index + 1,
    };
  }
  if (HR.test(line)) return { block: { type: "hr" }, next: index + 1 };
  if (depth < MAX_DEPTH && QUOTE.test(line)) {
    return readQuote(lines, index, depth, tables);
  }
  if (depth < MAX_DEPTH) {
    const item = itemHead(line);
    if (item) return readList(lines, index, depth, item, tables);
  }
  if (isTableStart(lines, index, tables)) {
    return readTable(lines, index, tables);
  }
  return readParagraph(lines, index, tables);
}

// ── 代码 ────────────────────────────────────────────────────────────────────

function codeBlock(info: string, body: readonly string[]): MdBlock {
  return {
    type: "code",
    lang: (info.split(/[ \t]/)[0] ?? "").slice(0, 32),
    text: body.join("\n"),
  };
}

function readFence(
  lines: readonly string[],
  start: number,
  fence: Fence,
): Read {
  const body: string[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const close = FENCE_CLOSE.exec(lines[index]);
    if (
      close &&
      close[1][0] === fence.marker[0] &&
      close[1].length >= fence.marker.length
    ) {
      return { block: codeBlock(fence.info, body), next: index + 1 };
    }
    body.push(stripIndent(lines[index], fence.indent));
  }
  // 没有收尾：到结尾都算代码
  return { block: codeBlock(fence.info, body), next: lines.length };
}

function readIndentedCode(lines: readonly string[], start: number): Read {
  let last = start;
  let index = start;
  while (
    index < lines.length &&
    (BLANK.test(lines[index]) || indentOf(lines[index]) >= 4)
  ) {
    if (!BLANK.test(lines[index])) last = index;
    index += 1;
  }
  const body = lines.slice(start, last + 1).map((line) => stripIndent(line, 4));
  return { block: codeBlock("", body), next: last + 1 };
}

// ── 引用、列表 ───────────────────────────────────────────────────────────────

function readQuote(
  lines: readonly string[],
  start: number,
  depth: number,
  tables: TableBudget,
): Read {
  const inner: string[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index];
    const marker = QUOTE.exec(line);
    if (marker) {
      inner.push(line.slice(marker[0].length));
      index += 1;
      continue;
    }
    // 懒惰续行：上一行是文字时，不带 > 的非空行接着算这一段
    const previous = inner[inner.length - 1];
    const lazy =
      !BLANK.test(line) &&
      previous !== undefined &&
      !BLANK.test(previous) &&
      !startsBlock(line);
    if (!lazy) break;
    inner.push(line);
    index += 1;
  }
  return {
    block: { type: "quote", children: parseBlocks(inner, depth + 1, tables) },
    next: index,
  };
}

interface ItemHead {
  ordered: boolean;
  /** 无序是 - + *，有序是 . 或 ) */
  marker: string;
  start: number;
  /** 这一项的内容从第几列开始（续行要缩进到这里） */
  contentIndent: number;
  first: string;
}

function itemHead(line: string): ItemHead | null {
  if (HR.test(line)) return null;
  const match = LIST_ITEM.exec(line);
  if (!match) return null;
  const ordered = match[3] !== undefined;
  const spaces = match[5] ?? "";
  const rest = match[6] ?? "";
  const empty = rest.trim() === "";
  // 标记后面空格超过 4 个：多出来的算内容自己的缩进
  const gap = empty || spaces.length > 4 ? 1 : spaces.length;
  return {
    ordered,
    marker: ordered ? match[4] : match[2],
    start: ordered ? Number(match[3]) : 1,
    contentIndent: match[1].length + match[2].length + gap,
    first: empty ? "" : spaces.length > 4 ? spaces.slice(1) + rest : rest,
  };
}

function sameList(a: ItemHead, b: ItemHead): boolean {
  return a.ordered === b.ordered && a.marker === b.marker;
}

/** 一项的续行（去掉缩进后）和读到哪一行 */
function readItemBody(
  lines: readonly string[],
  start: number,
  item: ItemHead,
): { body: string[]; next: number } {
  const body: string[] = [item.first];
  let index = start;
  while (index < lines.length) {
    const line = lines[index];
    if (BLANK.test(line)) {
      // 空行后面还缩进着：还是这一项（比如第二段、嵌套的列表）
      const after = nextNonBlank(lines, index);
      if (
        after >= lines.length ||
        indentOf(lines[after]) < item.contentIndent
      ) {
        break;
      }
      body.push(...lines.slice(index, after).map(() => ""));
      index = after;
      continue;
    }
    if (indentOf(line) >= item.contentIndent) {
      body.push(line.slice(item.contentIndent));
      index += 1;
      continue;
    }
    if (itemHead(line) || startsBlock(line)) break;
    // 懒惰续行：上一行是文字时接着算
    if (BLANK.test(body[body.length - 1] ?? "")) break;
    body.push(line.trim());
    index += 1;
  }
  return { body, next: index };
}

function readList(
  lines: readonly string[],
  start: number,
  depth: number,
  head: ItemHead,
  tables: TableBudget,
): Read {
  const items: MdBlock[][] = [];
  let index = start;
  while (index < lines.length) {
    const item = itemHead(lines[index]);
    if (!item || !sameList(item, head)) break;
    const { body, next } = readItemBody(lines, index + 1, item);
    items.push(parseBlocks(body, depth + 1, tables));
    index = next;
    // 项和项之间隔着空行：后面还是这个列表的项就接着读
    const after = nextNonBlank(lines, index);
    if (after > index) {
      const sibling = after < lines.length ? itemHead(lines[after]) : null;
      if (!sibling || !sameList(sibling, head)) break;
      index = after;
    }
  }
  return {
    block: { type: "list", ordered: head.ordered, start: head.start, items },
    next: index,
  };
}

// ── 段落 ────────────────────────────────────────────────────────────────────

function readParagraph(
  lines: readonly string[],
  start: number,
  tables: TableBudget,
): Read {
  const body = [lines[start].trim()];
  let index = start + 1;
  while (index < lines.length) {
    const line = lines[index];
    if (isSeparatorLine(line)) break;
    // 下一行全是 = 或 -：上面这段有正文时才是标题（纯空/纯标签不当标题）
    if (SETEXT.test(line)) {
      const children = parseInlineContent(body.join("\n"));
      if (children.length === 0) {
        return { block: null, next: index };
      }
      return {
        block: {
          type: "heading",
          level: line.trim().startsWith("=") ? 1 : 2,
          children,
        },
        next: index + 1,
      };
    }
    if (startsBlock(line) || isTableStart(lines, index, tables)) break;
    body.push(line.trim());
    index += 1;
  }
  const children = parseInlineContent(body.join("\n"));
  // 整段只有标签（去掉后什么都没有）：不画空段落
  return {
    block: children.length > 0 ? { type: "paragraph", children } : null,
    next: index,
  };
}
