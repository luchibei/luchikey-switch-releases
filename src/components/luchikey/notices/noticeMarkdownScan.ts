import type { MdInline } from "./noticeMarkdownTypes";
import type { Token } from "./noticeMarkdownEmphasis";

/**
 * 行内解析共用的扫描状态和小工具（noticeMarkdownInline.ts、noticeMarkdownInlineHtml.ts 都用）。
 */

export interface Scan {
  source: string;
  /** 只把 A-Z 改成小写的原文（长度和原文一样，位置能直接对上） */
  lower: string;
  /** 在链接文字里：不再套链接 */
  inLink: boolean;
  /** 往后找收尾没找到的起点：从更后面再找也一样找不到，直接跳过（免得长文里来回扫） */
  misses: Map<string, number>;
  /** 最后一个 `]` 的位置（后面没有 `]` 的 `[` 不用往后找） */
  lastBracket: number;
  /** 嵌套的一段（链接文字等）按行内语法再解析；层数到了只当纯文字 */
  nested: (source: string) => MdInline[];
}

export type Step =
  | { kind: "text"; text: string; end: number }
  | { kind: "nodes"; nodes: Token[]; end: number; trimBefore?: boolean };

export const textStep = (text: string, end: number): Step => ({
  kind: "text",
  text,
  end,
});

export const BREAK: MdInline = { type: "break" };

/** 只改 A-Z：`toLowerCase` 遇到个别字符（如 İ）会变长，位置就对不上了 */
export function asciiLower(text: string): string {
  return text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}

export function skipSpaces(source: string, from: number): number {
  let index = from;
  while (source[index] === " " || source[index] === "\t") index += 1;
  return index;
}

/** 换行：前面的空格不要，下一行开头的空格也不要 */
export function lineBreak(source: string, after: number): Step {
  return {
    kind: "nodes",
    nodes: [BREAK],
    end: skipSpaces(source, after),
    trimBefore: true,
  };
}

export function runLength(source: string, index: number, char: string): number {
  let end = index;
  while (source[end] === char) end += 1;
  return end - index;
}

/** `from` 之后第一串正好 `length` 个反引号的位置；没有时是 -1 */
export function findBackticks(
  scan: Scan,
  from: number,
  length: number,
): number {
  const key = `code:${length}`;
  const miss = scan.misses.get(key);
  if (miss !== undefined && from >= miss) return -1;
  let at = scan.source.indexOf("`", from);
  while (at !== -1) {
    const run = runLength(scan.source, at, "`");
    if (run === length) return at;
    at = scan.source.indexOf("`", at + run);
  }
  scan.misses.set(key, from);
  return -1;
}

/** 小写原文里 `needle`（小写）的位置；找不到时是 -1（起点记下来，见 Scan.misses） */
export function findText(scan: Scan, needle: string, from: number): number {
  const key = `text:${needle}`;
  const miss = scan.misses.get(key);
  if (miss !== undefined && from >= miss) return -1;
  const at = scan.lower.indexOf(needle, from);
  if (at < 0) scan.misses.set(key, from);
  return at;
}
