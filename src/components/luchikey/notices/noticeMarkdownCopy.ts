import { MARKDOWN_PARSE_LIMIT, parseMarkdown } from "./noticeMarkdownBlocks";
import type { MdBlock, MdInline } from "./noticeMarkdownTypes";

/**
 * 「复制全文」复制的文字：和界面上看到的一样，不带 Markdown 符号和标签。
 * - 链接写成「文字 (地址)」（文字本身就是这个网址时只写一次），能打开的图片写「说明 (地址)」；
 * - 段落之间空一行，段落里的换行照旧，代码照原样；
 * - 列表每项前面加「• 」或序号，续行和嵌套的往里缩；表格一行一行，格子之间用制表符
 *   （贴到表格软件里也是一格一格的）；
 * - 正文太长、界面上按纯文本显示时，照原文复制。
 */

/** 最多往里看几层（解析时已经限了层数，这里再兜一次） */
const MAX_COPY_DEPTH = 32;

/** 标题和正文，中间空一行；标题空着时只有正文 */
export function noticeCopyText(title: string, content: string): string {
  return [title.trim(), markdownCopyText(content)]
    .filter((part) => part !== "")
    .join("\n\n");
}

/** 正文去掉格式后的文字 */
export function markdownCopyText(source: string): string {
  if (source.length > MARKDOWN_PARSE_LIMIT) return source.trim();
  return blocksText(parseMarkdown(source), 0, "\n\n");
}

function blocksText(
  blocks: readonly MdBlock[],
  depth: number,
  gap: string,
): string {
  if (depth > MAX_COPY_DEPTH) return "";
  return blocks
    .map((block) => blockText(block, depth))
    .filter((text) => text !== "")
    .join(gap);
}

function blockText(block: MdBlock, depth: number): string {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return inlineText(block.children, 0, false);
    case "code":
      return block.text;
    case "quote":
      return blocksText(block.children, depth + 1, "\n\n");
    case "list":
      return listText(block, depth);
    case "table":
      return [block.header, ...block.rows]
        .map((row) => row.map(cellText).join("\t"))
        .join("\n");
    default:
      // 分隔线：前后的段落本来就隔着一个空行
      return "";
  }
}

/** 一项前面是「• 」或序号；一项里的几块挨着写（界面上是紧凑的列表），续行缩到文字下面 */
function listText(
  block: Extract<MdBlock, { type: "list" }>,
  depth: number,
): string {
  return block.items
    .map((item, index) => {
      const marker = block.ordered ? `${block.start + index}. ` : "• ";
      const indent = " ".repeat(marker.length);
      return blocksText(item, depth + 1, "\n")
        .split("\n")
        .map((line, at) =>
          at === 0 ? `${marker}${line}`.trimEnd() : line && indent + line,
        )
        .join("\n");
    })
    .join("\n");
}

/** 格子里的换行换成空格（不然一行表格会断成几行） */
function cellText(cell: readonly MdInline[]): string {
  return inlineText(cell, 0, false)
    .replace(/[ \t]*\n[ \t]*/g, " ")
    .trim();
}

function inlineText(
  nodes: readonly MdInline[],
  depth: number,
  inLink: boolean,
): string {
  if (depth > MAX_COPY_DEPTH) return "";
  return nodes.map((node) => inlineNodeText(node, depth, inLink)).join("");
}

function inlineNodeText(
  node: MdInline,
  depth: number,
  inLink: boolean,
): string {
  switch (node.type) {
    case "text":
    case "code":
      return node.text;
    case "break":
      return "\n";
    case "image":
      // 界面上能打开的图片是个按钮；在链接里、或者地址打不开时只显示说明
      return node.src && !inLink ? withAddress(node.alt, node.src) : node.alt;
    case "link":
      // 链接里不再套链接（解析时已经去掉，这里再兜一次）
      return inLink
        ? inlineText(node.children, depth + 1, true)
        : withAddress(inlineText(node.children, depth + 1, true), node.href);
    default:
      return inlineText(node.children, depth + 1, inLink);
  }
}

/** 「文字 (地址)」；没有文字、或者文字就是这个网址时只写一次 */
function withAddress(label: string, href: string): string {
  const text = label.trim();
  if (text === "") return href;
  return sameAddress(text, href) ? text : `${text} (${href})`;
}

/** 不看协议、末尾的 `/` 和大小写（文中写的 `www.a.com` 打开的是 `https://www.a.com/`） */
function sameAddress(text: string, href: string): boolean {
  return bareAddress(text) === bareAddress(decodedUrl(href));
}

function bareAddress(value: string): string {
  return value
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
}

/** 地址里转义过的中文等先还原再比（还原不了时用原样） */
function decodedUrl(href: string): string {
  try {
    return decodeURI(href);
  } catch {
    return href;
  }
}
