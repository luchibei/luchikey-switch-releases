import { Fragment, memo, useMemo, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { MARKDOWN_PARSE_LIMIT, parseMarkdown } from "./noticeMarkdownBlocks";
import {
  NoticeCodeBlock,
  NoticeImage,
  NoticeLink,
} from "./NoticeMarkdownParts";
import { inlinePlainText } from "./noticeMarkdownText";
import type { MdAlign, MdBlock, MdInline } from "./noticeMarkdownTypes";

/**
 * 公告正文（网关原样给的 Markdown，可能夹着 HTML）：自己解析成结构再画成 React 元素，
 * 不用 innerHTML，也不引第三方库。标签一律不当 HTML（去掉），链接、图片只认 http(s)，
 * 点了用系统浏览器打开，远程图片不自动加载。太长的正文按纯文本显示。
 */

/** 嵌套得再深就只显示文字（防止异常内容画出几百层） */
const MAX_RENDER_DEPTH = 24;

const ROOT_CLASS =
  "min-w-0 break-words text-[13.5px] leading-[21px] text-[var(--lk-ink-1)] [overflow-wrap:anywhere]";

const HEADING_CLASS: Record<number, string> = {
  1: "mb-2 mt-4 text-[17px] font-extrabold leading-6",
  2: "mb-1.5 mt-4 text-[15.5px] font-extrabold leading-[22px]",
  3: "mb-1 mt-3 text-[14px] font-bold leading-5",
};

const INLINE_CODE_CLASS =
  "rounded-[6px] bg-[var(--lk-fill)] px-1 py-px font-mono text-[12.5px] text-[var(--lk-ink-1)]";

const CELL_CLASS = "border border-[var(--lk-line)] px-2.5 py-1.5 align-top";

export interface NoticeMarkdownProps {
  text: string;
  className?: string;
}

export const NoticeMarkdown = memo(function NoticeMarkdown({
  text,
  className,
}: NoticeMarkdownProps) {
  const blocks = useMemo(
    () => (text.length > MARKDOWN_PARSE_LIMIT ? null : parseMarkdown(text)),
    [text],
  );
  return (
    <div data-notice-markdown="" className={cn(ROOT_CLASS, className)}>
      {blocks ? (
        renderBlocks(blocks, 0)
      ) : (
        <p className="m-0 whitespace-pre-wrap">{text}</p>
      )}
    </div>
  );
});

function renderBlocks(blocks: readonly MdBlock[], depth: number): ReactNode[] {
  return blocks.map((block, index) => renderBlock(block, index, depth));
}

function renderBlock(block: MdBlock, key: number, depth: number): ReactNode {
  switch (block.type) {
    case "paragraph":
      return (
        <p key={key} className="my-2 first:mt-0 last:mb-0">
          {renderInline(block.children, depth)}
        </p>
      );
    case "heading":
      return renderHeading(
        block.level,
        renderInline(block.children, depth),
        key,
      );
    case "code":
      return <NoticeCodeBlock key={key} code={block.text} lang={block.lang} />;
    case "quote":
      return (
        <blockquote
          key={key}
          className="my-2 border-s-[3px] border-[var(--lk-line-strong)] ps-3 text-[var(--lk-ink-2)] first:mt-0 last:mb-0"
        >
          {renderBlocks(block.children, depth + 1)}
        </blockquote>
      );
    case "list":
      return renderList(block, key, depth);
    case "table":
      return renderTable(block, key, depth);
    case "hr":
      return (
        <hr
          key={key}
          className="my-3 border-0 border-t border-[var(--lk-line)]"
        />
      );
    default:
      return null;
  }
}

/** 对话框的标题已经是 h2：正文里的 # 从 h3 起，读屏的大纲不乱 */
function renderHeading(level: number, children: ReactNode, key: number) {
  const className = cn(
    "tracking-[-0.01em] text-[var(--lk-ink-1)] first:mt-0",
    HEADING_CLASS[level] ??
      "mb-1 mt-3 text-[13.5px] font-bold leading-5 text-[var(--lk-ink-2)]",
  );
  switch (Math.min(level + 2, 6)) {
    case 3:
      return (
        <h3 key={key} className={className}>
          {children}
        </h3>
      );
    case 4:
      return (
        <h4 key={key} className={className}>
          {children}
        </h4>
      );
    case 5:
      return (
        <h5 key={key} className={className}>
          {children}
        </h5>
      );
    default:
      return (
        <h6 key={key} className={className}>
          {children}
        </h6>
      );
  }
}

function renderList(
  block: Extract<MdBlock, { type: "list" }>,
  key: number,
  depth: number,
): ReactNode {
  const items = block.items.map((item, index) => (
    <li key={index} className="ps-0.5">
      {renderItem(item, depth + 1)}
    </li>
  ));
  const className =
    "my-2 space-y-1 ps-5 marker:text-[var(--lk-ink-3)] first:mt-0 last:mb-0";
  return block.ordered ? (
    <ol key={key} start={block.start} className={cn("list-decimal", className)}>
      {items}
    </ol>
  ) : (
    <ul key={key} className={cn("list-disc", className)}>
      {items}
    </ul>
  );
}

/** 一项开头是一段文字时不包 <p>（紧凑的列表） */
function renderItem(blocks: readonly MdBlock[], depth: number): ReactNode {
  const [first, ...rest] = blocks;
  if (first?.type !== "paragraph") return renderBlocks(blocks, depth);
  return (
    <>
      {renderInline(first.children, depth)}
      {renderBlocks(rest, depth)}
    </>
  );
}

function alignStyle(align: MdAlign | undefined) {
  return align ? { textAlign: align } : undefined;
}

function renderTable(
  block: Extract<MdBlock, { type: "table" }>,
  key: number,
  depth: number,
): ReactNode {
  return (
    <div
      key={key}
      className="my-2 max-w-full overflow-x-auto first:mt-0 last:mb-0"
    >
      <table className="w-full border-collapse text-[12.5px] leading-[18px]">
        <thead>
          <tr>
            {block.header.map((cell, column) => (
              <th
                key={column}
                style={alignStyle(block.align[column])}
                className={cn(
                  CELL_CLASS,
                  "bg-[var(--lk-fill)] text-start font-bold",
                )}
              >
                {renderInline(cell, depth)}
              </th>
            ))}
          </tr>
        </thead>
        {block.rows.length > 0 && (
          <tbody>
            {block.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, column) => (
                  <td
                    key={column}
                    style={alignStyle(block.align[column])}
                    className={CELL_CLASS}
                  >
                    {renderInline(cell, depth)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        )}
      </table>
    </div>
  );
}

function renderInline(
  nodes: readonly MdInline[],
  depth: number,
  inLink = false,
): ReactNode[] {
  if (depth > MAX_RENDER_DEPTH) return [inlinePlainText(nodes)];
  return nodes.map((node, key) => renderInlineNode(node, key, depth, inLink));
}

function renderInlineNode(
  node: MdInline,
  key: number,
  depth: number,
  inLink: boolean,
): ReactNode {
  switch (node.type) {
    case "text":
      return <Fragment key={key}>{node.text}</Fragment>;
    case "break":
      return <br key={key} />;
    case "code":
      return (
        <code key={key} className={INLINE_CODE_CLASS}>
          {node.text}
        </code>
      );
    case "strong":
      return (
        <strong key={key} className="font-extrabold">
          {renderInline(node.children, depth + 1, inLink)}
        </strong>
      );
    case "em":
      return (
        <em key={key}>{renderInline(node.children, depth + 1, inLink)}</em>
      );
    case "del":
      return (
        <del key={key} className="text-[var(--lk-ink-3)]">
          {renderInline(node.children, depth + 1, inLink)}
        </del>
      );
    case "link":
      // 链接里不再套链接（解析时已经去掉，这里再兜一次）
      return inLink ? (
        <Fragment key={key}>
          {renderInline(node.children, depth + 1, true)}
        </Fragment>
      ) : (
        <NoticeLink key={key} href={node.href}>
          {renderInline(node.children, depth + 1, true)}
        </NoticeLink>
      );
    case "image":
      return (
        <NoticeImage key={key} src={node.src} alt={node.alt} inLink={inLink} />
      );
    default:
      return null;
  }
}
