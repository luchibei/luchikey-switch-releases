import {
  isHtmlRuleLine,
  isMarkupOnlyLine,
  startsDroppedHtml,
} from "./noticeMarkdownHtml";
import type { MdBlock } from "./noticeMarkdownTypes";

/**
 * 段落一级解析用的「看一行」的小工具：缩进、空行、各种块的开头（noticeMarkdownBlocks.ts、
 * noticeMarkdownTable.ts 共用）。
 */

/** 读了一块：块（null = 这几行什么都不显示）和下一块从第几行开始 */
export interface Read {
  block: MdBlock | null;
  next: number;
}

export const BLANK = /^[ \t]*$/;
export const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
export const HR =
  /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
export const QUOTE = /^ {0,3}> ?/;
export const LIST_ITEM = /^( {0,3})([-+*]|(\d{1,9})([.)]))(?:([ \t]+)(.*))?$/;
export const SETEXT = /^ {0,3}(?:=+|-+)[ \t]*$/;
const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;

/** 行首的制表符按 4 格展开（算缩进用） */
export function expandTabs(line: string): string {
  if (!line.includes("\t")) return line;
  let column = 0;
  let index = 0;
  let lead = "";
  while (index < line.length && (line[index] === " " || line[index] === "\t")) {
    const width = line[index] === "\t" ? 4 - (column % 4) : 1;
    lead += " ".repeat(width);
    column += width;
    index += 1;
  }
  return lead + line.slice(index);
}

export function indentOf(line: string): number {
  let index = 0;
  while (line[index] === " ") index += 1;
  return index;
}

export function stripIndent(line: string, count: number): string {
  return line.slice(Math.min(count, indentOf(line)));
}

export function nextNonBlank(lines: readonly string[], from: number): number {
  let index = from;
  while (index < lines.length && BLANK.test(lines[index])) index += 1;
  return index;
}

/** 空行，或者只有标签、没有字的行（见 isMarkupOnlyLine）：段落在这里断开 */
export function isSeparatorLine(line: string): boolean {
  return BLANK.test(line) || (indentOf(line) < 4 && isMarkupOnlyLine(line));
}

export interface Fence {
  indent: number;
  marker: string;
  info: string;
}

export function openingFence(line: string): Fence | null {
  const match = FENCE.exec(line);
  if (!match) return null;
  // 反引号围栏的语言说明里不能再有反引号（那是行内代码）
  if (match[2][0] === "`" && match[3].includes("`")) return null;
  return { indent: match[1].length, marker: match[2], info: match[3].trim() };
}

/** 能打断段落的行（段落里遇到它就另起一块） */
export function startsBlock(line: string): boolean {
  if (openingFence(line) || ATX.test(line) || HR.test(line)) return true;
  if (QUOTE.test(line) || startsDroppedHtml(line) || isHtmlRuleLine(line)) {
    return true;
  }
  const item = LIST_ITEM.exec(line);
  // 空的列表项、不从 1 开始的有序列表不打断段落（CommonMark）
  return (
    item !== null &&
    (item[6] ?? "").trim() !== "" &&
    (item[3] === undefined || Number(item[3]) === 1)
  );
}
