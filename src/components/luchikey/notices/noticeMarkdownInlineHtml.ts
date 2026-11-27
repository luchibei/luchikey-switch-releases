import { safeHttpUrl } from "./noticeLinks";
import {
  attributeOf,
  DROP_CONTENT_TAGS,
  matchTag,
  type HtmlTag,
} from "./noticeMarkdownHtml";
import {
  findText,
  lineBreak,
  skipSpaces,
  textStep,
  type Scan,
  type Step,
} from "./noticeMarkdownScan";
import { MAX_URL_CHARS } from "./noticeMarkdownUrls";
import { linkChildrenOrUrl } from "./noticeMarkdownText";
import type { MdInline } from "./noticeMarkdownTypes";

/**
 * 行内的尖括号：`<https://…>` 自动链接（只认 http(s)，别的只留文字）、邮箱（只显示文字，
 * 不开邮件程序）、HTML 注释和标签（一律去掉，见 noticeMarkdownHtml.ts）。
 */

const AUTOLINK = /^<([a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*)>/;
const EMAIL_AUTOLINK = /^<([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>/;

export function readAngle(scan: Scan, index: number): Step | null {
  const head = scan.source.slice(index, index + MAX_URL_CHARS);
  const auto = AUTOLINK.exec(head);
  if (auto) {
    const href = scan.inLink ? null : safeHttpUrl(auto[1]);
    const label: MdInline = { type: "text", text: auto[1] };
    return {
      kind: "nodes",
      nodes: [href ? { type: "link", href, children: [label] } : label],
      end: index + auto[0].length,
    };
  }
  const email = EMAIL_AUTOLINK.exec(head);
  if (email) return textStep(email[1], index + email[0].length);
  if (scan.source.startsWith("<!--", index)) {
    const end = findText(scan, "-->", index + 4);
    return end < 0 ? null : textStep("", end + 3);
  }
  const tag = matchTag(scan.source, index);
  return tag ? readTag(scan, tag) : null;
}

/** `name` 的收尾标签 `</name>`：返回它的起止位置 */
function findClosingTag(
  scan: Scan,
  name: string,
  from: number,
): { start: number; end: number } | null {
  const needle = `</${name}`;
  let at = findText(scan, needle, from);
  while (at >= 0) {
    const tag = matchTag(scan.source, at);
    if (tag?.closing && tag.name === name) return { start: at, end: tag.end };
    at = findText(scan, needle, at + needle.length);
  }
  return null;
}

/** 标签一律去掉；`<br>` 换行，`<a href>`、`<img src>` 换成链接、图片按钮 */
function readTag(scan: Scan, tag: HtmlTag): Step {
  if (tag.closing) return textStep("", tag.end);
  if (tag.name === "br") {
    // `<br>` 后面紧跟的换行算同一次换行
    const after = skipSpaces(scan.source, tag.end);
    return lineBreak(
      scan.source,
      scan.source[after] === "\n" ? after + 1 : tag.end,
    );
  }
  if (DROP_CONTENT_TAGS.has(tag.name)) {
    const close = findClosingTag(scan, tag.name, tag.end);
    return textStep("", close ? close.end : tag.end);
  }
  if (tag.name === "img") {
    return {
      kind: "nodes",
      nodes: [
        {
          type: "image",
          src: safeHttpUrl(attributeOf(tag.attributes, "src") ?? ""),
          alt: (attributeOf(tag.attributes, "alt") ?? "").trim(),
        },
      ],
      end: tag.end,
    };
  }
  if (tag.name === "a" && !scan.inLink) {
    const href = safeHttpUrl(attributeOf(tag.attributes, "href") ?? "");
    const close = href ? findClosingTag(scan, "a", tag.end) : null;
    if (href && close) {
      const label = scan.source.slice(tag.end, close.start);
      return {
        kind: "nodes",
        nodes: [
          {
            type: "link",
            href,
            children: linkChildrenOrUrl(scan.nested(label), href),
          },
        ],
        end: close.end,
      };
    }
  }
  return textStep("", tag.end);
}
