import type { MdInline } from "./noticeMarkdownTypes";

/** 纯文字最多往里看几层（解析时已经限了层数，这里再兜一次） */
const MAX_TEXT_DEPTH = 32;

/** 行内内容去掉格式后的文字（图片说明、列表里的摘要、嵌套太深时用）；换行算一个空格 */
export function inlinePlainText(nodes: readonly MdInline[], depth = 0): string {
  if (depth > MAX_TEXT_DEPTH) return "";
  return nodes
    .map((node) => {
      switch (node.type) {
        case "text":
        case "code":
          return node.text;
        case "break":
          return " ";
        case "image":
          return node.alt;
        default:
          return inlinePlainText(node.children, depth + 1);
      }
    })
    .join("");
}
