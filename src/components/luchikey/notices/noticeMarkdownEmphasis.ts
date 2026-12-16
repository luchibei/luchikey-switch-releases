import type { MdInline } from "./noticeMarkdownTypes";

/**
 * 粗体、斜体、删除线：扫一段文字时先把连续的 `*`、`_`、`~~` 记成「分隔符」，扫完再按 CommonMark
 * 的规则配对。边界判断加了一条中文友好的放宽：挨着中日韩文字也算边界，
 * 「**注意：**请勿……」这种全角标点后面紧跟汉字的写法也能加粗（网页版的 marked 不认）。
 */
export interface Delimiter {
  type: "delim";
  char: "*" | "_" | "~";
  /** 还没配上的个数 */
  count: number;
  /** 这一串原来有几个（「三的倍数」规则看它） */
  original: number;
  canOpen: boolean;
  canClose: boolean;
}

export type Token = MdInline | Delimiter;

/** 超过 3 个的 `*`、`_` 当普通字符（也免得嵌套出几百层） */
const MAX_EMPHASIS_RUN = 3;
/** 找开头时最多往回看多少个片段（异常长的段落里也不会来回扫） */
const MAX_OPENER_LOOKBACK = 128;

const WHITESPACE = /\s/u;
const PUNCTUATION = /[\p{P}\p{S}]/u;
const CJK = /[⺀-鿿가-힯豈-﫿︰-﹏＀-￯]/u;

interface CharClass {
  space: boolean;
  punct: boolean;
  cjk: boolean;
}

/** 空串表示行首、行尾，按空白算 */
function classify(char: string): CharClass {
  if (char === "") return { space: true, punct: false, cjk: false };
  return {
    space: WHITESPACE.test(char),
    punct: PUNCTUATION.test(char),
    cjk: CJK.test(char),
  };
}

/**
 * 一串 `count` 个 `char`，前一个字是 `before`、后一个字是 `after`：能不能开头、能不能收尾。
 * 不能当分隔符的（单个 `~`、太长的一串）返回 null，原样当文字。
 */
export function delimiterRun(
  char: Delimiter["char"],
  count: number,
  before: string,
  after: string,
): Delimiter | null {
  if (char === "~" ? count !== 2 : count > MAX_EMPHASIS_RUN) return null;
  const prev = classify(before);
  const next = classify(after);
  const left =
    !next.space && (!next.punct || prev.space || prev.punct || prev.cjk);
  const right =
    !prev.space && (!prev.punct || next.space || next.punct || next.cjk);
  // 下划线在词中间不算（snake_case_name）
  const canOpen = char === "_" ? left && (!right || prev.punct) : left;
  const canClose = char === "_" ? right && (!left || next.punct) : right;
  return { type: "delim", char, count, original: count, canOpen, canClose };
}

function isDelimiter(token: Token): token is Delimiter {
  return token.type === "delim";
}

/** CommonMark 的「三的倍数」规则：`*a**b*` 这类不配 */
function oddMatch(opener: Delimiter, closer: Delimiter): boolean {
  return (
    (opener.canClose || closer.canOpen) &&
    (opener.original + closer.original) % 3 === 0 &&
    !(opener.original % 3 === 0 && closer.original % 3 === 0)
  );
}

/** 剩下的分隔符当文字，相邻的文字并成一段 */
function flatten(tokens: readonly Token[]): MdInline[] {
  const result: MdInline[] = [];
  for (const token of tokens) {
    const node: MdInline = isDelimiter(token)
      ? { type: "text", text: token.char.repeat(token.count) }
      : token;
    const last = result[result.length - 1];
    if (node.type === "text" && last?.type === "text") {
      result[result.length - 1] = { type: "text", text: last.text + node.text };
    } else if (node.type !== "text" || node.text !== "") {
      result.push(node);
    }
  }
  return result;
}

/**
 * 配对时用的双向链表（只在这个函数里用）：配上一对时把中间那段换成一个节点，不用整个数组
 * 挪位置，很长的段落里也是线性的。
 */
interface Cell {
  token: Token;
  prev: Cell | null;
  next: Cell | null;
}

function findOpener(closerCell: Cell): Cell | null {
  const closer = closerCell.token as Delimiter;
  let cell = closerCell.prev;
  for (let steps = 0; cell && steps < MAX_OPENER_LOOKBACK; steps += 1) {
    const token = cell.token;
    const fits =
      isDelimiter(token) &&
      token.char === closer.char &&
      token.canOpen &&
      (closer.char === "~" || !oddMatch(token, closer));
    if (fits) return cell;
    cell = cell.prev;
  }
  return null;
}

/** 开头和收尾之间的片段包成粗体 / 斜体 / 删除线；返回接着往后找的位置 */
function wrapPair(openerCell: Cell, closerCell: Cell): Cell | null {
  const opener = openerCell.token as Delimiter;
  const closer = closerCell.token as Delimiter;
  const use =
    closer.char === "~" ? 2 : Math.min(opener.count, closer.count) >= 2 ? 2 : 1;
  const inner: Token[] = [];
  for (
    let cell = openerCell.next;
    cell && cell !== closerCell;
    cell = cell.next
  ) {
    inner.push(cell.token);
  }
  const node: Cell = {
    token: {
      type: closer.char === "~" ? "del" : use === 2 ? "strong" : "em",
      children: flatten(inner),
    },
    prev: null,
    next: null,
  };
  const openRest = opener.count - use;
  const closeRest = closer.count - use;
  // 开头那串还有剩就留着（改个数）；表头有个占位的格子，prev 不会是 null
  if (openRest > 0) openerCell.token = { ...opener, count: openRest };
  const before = openRest > 0 ? openerCell : (openerCell.prev as Cell);
  if (closeRest > 0) closerCell.token = { ...closer, count: closeRest };
  const after = closeRest > 0 ? closerCell : closerCell.next;
  before.next = node;
  node.prev = before;
  node.next = after;
  if (after) after.prev = node;
  // 收尾的这一串还有剩：留在原处，再往回找一次开头
  return after;
}

/** 配对分隔符：配上的一对连同中间的内容包成粗体 / 斜体 / 删除线，配不上的留作文字 */
export function resolveEmphasis(tokens: readonly Token[]): MdInline[] {
  const root: Cell = {
    token: { type: "text", text: "" },
    prev: null,
    next: null,
  };
  let tail = root;
  for (const token of tokens) {
    const cell: Cell = { token, prev: tail, next: null };
    tail.next = cell;
    tail = cell;
  }
  let cursor = root.next;
  while (cursor) {
    const closer = cursor.token;
    const openerCell =
      isDelimiter(closer) && closer.canClose ? findOpener(cursor) : null;
    cursor = openerCell ? wrapPair(openerCell, cursor) : cursor.next;
  }
  const result: Token[] = [];
  for (let cell = root.next; cell; cell = cell.next) result.push(cell.token);
  return flatten(result);
}
