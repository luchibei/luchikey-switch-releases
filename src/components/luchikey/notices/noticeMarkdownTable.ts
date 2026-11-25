import { parseInlineContent } from "./noticeMarkdownInline";
import { BLANK, indentOf, startsBlock, type Read } from "./noticeMarkdownLines";
import type { MdAlign, MdInline } from "./noticeMarkdownTypes";

/**
 * 表格（GFM）：表头一行、`| --- | :---: |` 分隔行，后面的行直到空行。格子按没转义的 `|` 拆，
 * 格子数按表头补齐或截掉。
 *
 * 补齐会把格子放大（只有一个 `|` 的行也补成表头那么宽），所以有上限：表头超过 64 列的不当表格；
 * 整篇公告的表格一共最多 5000 格（表头也算，几张表加在一起算），再加一行就超的话表格到此为止，
 * 后面的行按普通段落。不然几十 KB 的正文能补出几百万个格子，把界面卡死。
 */

const TABLE_DELIMITER = /^:?-+:?$/;
/** 表头最多几列（再宽的按普通文字） */
export const MAX_TABLE_COLUMNS = 64;
/** 一篇公告里的表格一共最多几格（表头也算） */
export const MAX_TABLE_CELLS = 5_000;

/** 这一篇还能画几格：解析一篇时建一份，所有表格（包括引用、列表里的）共用 */
export interface TableBudget {
  /** 还剩几格 */
  left: () => number;
  /** 一张表读完，减掉它用的格数 */
  spend: (cells: number) => void;
}

export function createTableBudget(): TableBudget {
  let left = MAX_TABLE_CELLS;
  return {
    left: () => left,
    spend: (cells) => {
      left = Math.max(0, left - cells);
    },
  };
}

/** 按没转义的 `|` 拆成格子；没有 `|` 的行不是表格行 */
function splitCells(line: string): string[] | null {
  let text = line.trim();
  if (!text.includes("|")) return null;
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\" && index + 1 < text.length) {
      cell += char + text[index + 1];
      index += 1;
    } else if (char === "|") {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += char;
    }
  }
  return [...cells, cell.trim()];
}

function delimiterRow(line: string): MdAlign[] | null {
  const cells = splitCells(line);
  if (!cells || !cells.every((cell) => TABLE_DELIMITER.test(cell))) return null;
  return cells.map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    return left ? "left" : null;
  });
}

/**
 * 这一行是表头、下一行是分隔行（格子数一样）。表头超过 64 列、或者这一篇剩下的格数放不下表头时
 * 不算（这几行按普通段落）。
 */
export function isTableStart(
  lines: readonly string[],
  index: number,
  budget: TableBudget,
): boolean {
  if (index + 1 >= lines.length || indentOf(lines[index]) >= 4) return false;
  const header = splitCells(lines[index]);
  if (!header || header.length > Math.min(MAX_TABLE_COLUMNS, budget.left())) {
    return false;
  }
  const align = delimiterRow(lines[index + 1]);
  return align !== null && header.length === align.length;
}

/** 一格的内容；空格子（包括补齐的）不用再解析 */
function cellContent(cell: string | undefined): MdInline[] {
  return cell ? parseInlineContent(cell) : [];
}

export function readTable(
  lines: readonly string[],
  start: number,
  budget: TableBudget,
): Read {
  const header = splitCells(lines[start]) ?? [];
  const align = delimiterRow(lines[start + 1]) ?? [];
  const width = header.length;
  const rows: MdInline[][][] = [];
  let index = start + 2;
  // 表头算一行；再加一行就超出这一篇的格数：表格到此为止，后面的行按普通段落
  while (
    index < lines.length &&
    !BLANK.test(lines[index]) &&
    width * (rows.length + 2) <= budget.left()
  ) {
    const cells = splitCells(lines[index]);
    if (!cells || startsBlock(lines[index])) break;
    rows.push(header.map((_, column) => cellContent(cells[column])));
    index += 1;
  }
  budget.spend(width * (rows.length + 1));
  return {
    block: {
      type: "table",
      align,
      header: header.map((cell) => cellContent(cell)),
      rows,
    },
    next: index,
  };
}
