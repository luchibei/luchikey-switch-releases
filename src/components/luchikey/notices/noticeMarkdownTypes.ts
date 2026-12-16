/**
 * 公告正文（Markdown 子集）解析出来的结构。界面只按这个结构画 React 元素，从不把正文当 HTML。
 */

/** 行内的内容 */
export type MdInline =
  | { type: "text"; text: string }
  | { type: "break" }
  | { type: "code"; text: string }
  | { type: "strong" | "em" | "del"; children: MdInline[] }
  /** 链接：href 一定是检查过的 http(s) 地址 */
  | { type: "link"; href: string; children: MdInline[] }
  /** 图片：不自动加载，画成「在浏览器里看」的按钮；地址不是 http(s) 时 src 是 null（只显示说明文字） */
  | { type: "image"; src: string | null; alt: string };

/** 表格一列的对齐 */
export type MdAlign = "left" | "center" | "right" | null;

/** 段落一级的内容 */
export type MdBlock =
  | { type: "paragraph"; children: MdInline[] }
  /** level 是 Markdown 里的 1-6 */
  | { type: "heading"; level: number; children: MdInline[] }
  | { type: "code"; lang: string; text: string }
  | { type: "quote"; children: MdBlock[] }
  /** 每一项是一组段落级内容（可以再套列表） */
  | { type: "list"; ordered: boolean; start: number; items: MdBlock[][] }
  | {
      type: "table";
      align: MdAlign[];
      header: MdInline[][];
      rows: MdInline[][][];
    }
  | { type: "hr" };
