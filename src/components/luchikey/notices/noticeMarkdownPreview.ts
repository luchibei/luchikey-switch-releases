import { parseMarkdown } from "./noticeMarkdownBlocks";
import { inlinePlainText } from "./noticeMarkdownText";
import type { MdBlock } from "./noticeMarkdownTypes";

/** 公告列表里每条下面那一行摘要：正文开头的纯文字（去掉 Markdown 符号和标签） */

/** 只看正文开头这么多字 */
const PREVIEW_SOURCE_CHARS = 4000;
/** 引用、列表最多往里看几层（解析时最多 6 层，这里再兜一次） */
const MAX_PREVIEW_DEPTH = 8;
/** 记住多少条摘要（网关一次最多给 200 条公告） */
const PREVIEW_CACHE_LIMIT = 300;

/** 正文开头 → 摘要：标已读、刷新后列表重画时不用每条再解析一遍 */
const previewCache = new Map<string, string>();

function blocksText(blocks: readonly MdBlock[], depth: number): string[] {
  if (depth > MAX_PREVIEW_DEPTH) return [];
  return blocks.flatMap((block): string[] => {
    switch (block.type) {
      case "paragraph":
      case "heading":
        return [inlinePlainText(block.children)];
      case "quote":
        return blocksText(block.children, depth + 1);
      case "list":
        return block.items.flatMap((item) => blocksText(item, depth + 1));
      case "table":
        return [...block.header, ...block.rows.flat()].map((cell) =>
          inlinePlainText(cell),
        );
      default:
        // 代码、分隔线不进摘要
        return [];
    }
  });
}

/** 正文开头的纯文字，最多 `maxChars` 个字（按字符算，不会把 emoji 切成两半） */
export function markdownPreview(source: string, maxChars = 140): string {
  const blocks = parseMarkdown(source.slice(0, PREVIEW_SOURCE_CHARS));
  const text = blocksText(blocks, 0).join(" ").replace(/\s+/g, " ").trim();
  const chars = Array.from(text);
  return chars.length > maxChars
    ? `${chars.slice(0, maxChars).join("").trimEnd()}…`
    : text;
}

/** 列表用的摘要（默认长度），同样的正文开头只解析一次；记满了丢掉最早的 */
export function cachedMarkdownPreview(source: string): string {
  const key = source.slice(0, PREVIEW_SOURCE_CHARS);
  const hit = previewCache.get(key);
  if (hit !== undefined) return hit;
  const preview = markdownPreview(key);
  if (previewCache.size >= PREVIEW_CACHE_LIMIT) {
    const oldest = previewCache.keys().next();
    if (!oldest.done) previewCache.delete(oldest.value);
  }
  previewCache.set(key, preview);
  return preview;
}

/** 退出或切换账号时清空摘要缓存 */
export function clearNoticePreviewCache(): void {
  previewCache.clear();
}
