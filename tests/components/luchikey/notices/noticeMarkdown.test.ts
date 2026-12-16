import { describe, expect, it } from "vitest";
import { parseMarkdown } from "@/components/luchikey/notices/noticeMarkdownBlocks";
import {
  markdownCopyText,
  noticeCopyText,
} from "@/components/luchikey/notices/noticeMarkdownCopy";
import { parseInline } from "@/components/luchikey/notices/noticeMarkdownInline";
import {
  cachedMarkdownPreview,
  markdownPreview,
} from "@/components/luchikey/notices/noticeMarkdownPreview";
import { MAX_TABLE_CELLS } from "@/components/luchikey/notices/noticeMarkdownTable";
import type {
  MdBlock,
  MdInline,
} from "@/components/luchikey/notices/noticeMarkdownTypes";

const text = (value: string): MdInline => ({ type: "text", text: value });
const BR: MdInline = { type: "break" };
const paragraph = (...children: MdInline[]): MdBlock => ({
  type: "paragraph",
  children,
});

/** `count` 行一样的 `line` */
const repeatLines = (count: number, line: string): string[] =>
  Array.from({ length: count }, () => line);

/** 评审里的例子：1000 列的表头、分隔行、28000 行只有一个 `|`（59 KB，没到按纯文本显示的长度） */
const WIDE_TABLE = [
  "|".repeat(1001),
  "-|".repeat(1000),
  ...repeatLines(28_000, "|"),
].join("\n");

/** 64 列的表头和分隔行，下面 `rows` 行只有一个 `|`（每行都要补成 64 格） */
function paddedTable(rows: number, prefix = ""): string {
  return ["|".repeat(65), `${"|-".repeat(64)}|`, ...repeatLines(rows, "|")]
    .map((line) => prefix + line)
    .join("\n");
}

/** 所有表格（包括引用、列表里的）一共几格，表头也算 */
function tableCells(blocks: readonly MdBlock[]): number {
  return blocks.reduce((sum, block) => {
    switch (block.type) {
      case "table":
        return sum + block.header.length * (block.rows.length + 1);
      case "quote":
        return sum + tableCells(block.children);
      case "list":
        return (
          sum + block.items.reduce((total, item) => total + tableCells(item), 0)
        );
      default:
        return sum;
    }
  }, 0);
}

function asTable(block: MdBlock | undefined) {
  if (block?.type !== "table") throw new Error("not a table");
  return block;
}

describe("parseMarkdown blocks", () => {
  it("reads headings and keeps single line breaks inside a paragraph", () => {
    expect(parseMarkdown("# 标题 #\n\n第一行\n第二行")).toEqual([
      { type: "heading", level: 1, children: [text("标题")] },
      paragraph(text("第一行"), BR, text("第二行")),
    ]);
    // 「#」后面没有空格不是标题（和网页版一样）
    expect(parseMarkdown("#标题")).toEqual([paragraph(text("#标题"))]);
  });

  it("reads underlined headings and thematic breaks", () => {
    expect(parseMarkdown("大标题\n===\n小标题\n---\n\n***")).toEqual([
      { type: "heading", level: 1, children: [text("大标题")] },
      { type: "heading", level: 2, children: [text("小标题")] },
      { type: "hr" },
    ]);
  });

  it("keeps fenced code verbatim, even when the fence is never closed", () => {
    expect(
      parseMarkdown("```js\nconst a = '<b>**x**</b>';\n```\n\n~~~\n未闭合 *x*"),
    ).toEqual([
      { type: "code", lang: "js", text: "const a = '<b>**x**</b>';" },
      { type: "code", lang: "", text: "未闭合 *x*" },
    ]);
    expect(parseMarkdown("    indented();\n    code();")).toEqual([
      { type: "code", lang: "", text: "indented();\ncode();" },
    ]);
  });

  it("reads bullet, ordered and nested lists", () => {
    expect(parseMarkdown("- 第一\n- 第二\n  - 嵌套\n\n3. 三\n4. 四")).toEqual([
      {
        type: "list",
        ordered: false,
        start: 1,
        items: [
          [paragraph(text("第一"))],
          [
            paragraph(text("第二")),
            {
              type: "list",
              ordered: false,
              start: 1,
              items: [[paragraph(text("嵌套"))]],
            },
          ],
        ],
      },
      {
        type: "list",
        ordered: true,
        start: 3,
        items: [[paragraph(text("三"))], [paragraph(text("四"))]],
      },
    ]);
  });

  it("lets a list interrupt a paragraph and keeps lazy lines in an item", () => {
    expect(parseMarkdown("注意事项：\n- 第一条\n接着写")).toEqual([
      paragraph(text("注意事项：")),
      {
        type: "list",
        ordered: false,
        start: 1,
        items: [[paragraph(text("第一条"), BR, text("接着写"))]],
      },
    ]);
  });

  it("reads nested and lazy block quotes", () => {
    expect(parseMarkdown("> 引用第一行\n继续\n> > 嵌套")).toEqual([
      {
        type: "quote",
        children: [
          paragraph(text("引用第一行"), BR, text("继续")),
          { type: "quote", children: [paragraph(text("嵌套"))] },
        ],
      },
    ]);
  });

  it("reads tables with alignment and pads short rows", () => {
    expect(
      parseMarkdown(
        "| 模型 | 价格 |\n| :--- | ---: |\n| GPT | **$1** |\n| 只有一格 |",
      ),
    ).toEqual([
      {
        type: "table",
        align: ["left", "right"],
        header: [[text("模型")], [text("价格")]],
        rows: [
          [[text("GPT")], [{ type: "strong", children: [text("$1")] }]],
          [[text("只有一格")], []],
        ],
      },
    ]);
    // 没有分隔行就不是表格
    expect(parseMarkdown("a | b\nc | d")).toEqual([
      paragraph(text("a | b"), BR, text("c | d")),
    ]);
  });

  it("does not recurse forever on deeply nested quotes", () => {
    const blocks = parseMarkdown(`${">".repeat(5000)} 很深`);
    expect(blocks).toHaveLength(1);
  });

  it("drops multi-line script, style and comment blocks but keeps code that shows them", () => {
    expect(
      parseMarkdown("<style>\np { color: red }\n\nb {}\n</style>\n正文"),
    ).toEqual([paragraph(text("正文"))]);
    expect(parseMarkdown("第一段\n<!--\n隐藏\n\n-->\n第二段")).toEqual([
      paragraph(text("第一段")),
      paragraph(text("第二段")),
    ]);
    // 收尾标签后面同一行的字照常显示
    expect(parseMarkdown("<script>\nsteal()\n</script> 后面的字")).toEqual([
      paragraph(text("后面的字")),
    ]);
    expect(
      parseMarkdown("```html\n<script>\nalert(1)\n\n</script>\n```"),
    ).toEqual([
      { type: "code", lang: "html", text: "<script>\nalert(1)\n\n</script>" },
    ]);
  });

  it("treats lines that only hold tags as blank lines and <hr> as a rule", () => {
    expect(
      parseMarkdown(
        '<p align="center">\n  <img src="https://x.example/y.png" alt="横幅">\n</p>\n\n正文',
      ),
    ).toEqual([
      paragraph({ type: "image", src: "https://x.example/y.png", alt: "横幅" }),
      paragraph(text("正文")),
    ]);
    expect(parseMarkdown("上面\n<hr>\n下面")).toEqual([
      paragraph(text("上面")),
      { type: "hr" },
      paragraph(text("下面")),
    ]);
    // 只有标签的段落、空标题不画
    expect(parseMarkdown("<div></div>\n\n#\n\n正文")).toEqual([
      paragraph(text("正文")),
    ]);
  });

  it("stays fast on long runs of markup", () => {
    const started = performance.now();
    parseMarkdown("_a_ ".repeat(30_000));
    parseMarkdown("**a".repeat(40_000));
    parseMarkdown(`${"http://a.example/"}${")".repeat(2000)} `.repeat(50));
    parseMarkdown("<script>\n".repeat(5000));
    // 平方级的写法在这些输入上要好几秒；线性的不到 0.1 秒
    expect(performance.now() - started).toBeLessThan(2500);
  });
});

describe("parseMarkdown table limits", () => {
  it("does not read a header wider than 64 columns as a table", () => {
    expect(WIDE_TABLE.length).toBeLessThan(60_000);
    const started = performance.now();
    const blocks = parseMarkdown(WIDE_TABLE);
    // 以前补出 2800 万个格子：要好几秒、好几 GB 内存
    expect(performance.now() - started).toBeLessThan(1000);
    expect(blocks.map((block) => block.type)).toEqual(["paragraph"]);
    expect(tableCells(blocks)).toBe(0);
    // 64 列还是表格，65 列按普通文字
    expect(
      parseMarkdown(`${"|a".repeat(64)}|\n${"|-".repeat(64)}|`)[0],
    ).toMatchObject({ type: "table" });
    expect(
      parseMarkdown(`${"|a".repeat(65)}|\n${"|-".repeat(65)}|`)[0],
    ).toMatchObject({ type: "paragraph" });
  });

  it("ends a table before it passes 5000 cells and reads the rest as text", () => {
    const started = performance.now();
    const blocks = parseMarkdown(paddedTable(28_000));
    expect(performance.now() - started).toBeLessThan(1000);
    // 64 ×（77 行 + 表头）= 4992 格，再加一行就超了；后面的行是一段普通文字
    expect(asTable(blocks[0]).rows).toHaveLength(77);
    expect(blocks.map((block) => block.type)).toEqual(["table", "paragraph"]);
    expect(tableCells(blocks)).toBeLessThanOrEqual(MAX_TABLE_CELLS);
  });

  it("counts all tables of one notice against the same limit, also inside quotes", () => {
    const started = performance.now();
    const many = parseMarkdown(repeatLines(150, paddedTable(77)).join("\n"));
    expect(performance.now() - started).toBeLessThan(1000);
    expect(many.map((block) => block.type)).toEqual(["table", "paragraph"]);
    expect(tableCells(many)).toBeLessThanOrEqual(MAX_TABLE_CELLS);

    const quoted = parseMarkdown(
      [paddedTable(77, "> "), "", paddedTable(77)].join("\n"),
    );
    expect(quoted.map((block) => block.type)).toEqual(["quote", "paragraph"]);
    expect(tableCells(quoted)).toBeLessThanOrEqual(MAX_TABLE_CELLS);
    // 每篇重新算
    expect(asTable(parseMarkdown(paddedTable(77))[0]).rows).toHaveLength(77);
  });

  it("keeps list previews of huge tables short and fast", () => {
    const started = performance.now();
    const previews = [
      markdownPreview(WIDE_TABLE),
      markdownPreview(paddedTable(28_000)),
      markdownPreview(repeatLines(150, paddedTable(77)).join("\n")),
    ];
    expect(performance.now() - started).toBeLessThan(1000);
    for (const preview of previews) {
      // 140 个字加省略号
      expect(Array.from(preview).length).toBeLessThanOrEqual(141);
    }
  });
});

describe("parseInline", () => {
  it("reads bold, italic, strikethrough and inline code", () => {
    expect(
      parseInline(
        "**粗体** *斜体* ~~删除~~ `<b>code</b>` 1~3 天 snake_case_name",
      ),
    ).toEqual([
      { type: "strong", children: [text("粗体")] },
      text(" "),
      { type: "em", children: [text("斜体")] },
      text(" "),
      { type: "del", children: [text("删除")] },
      text(" "),
      { type: "code", text: "<b>code</b>" },
      text(" 1~3 天 snake_case_name"),
    ]);
  });

  it("bolds Chinese text that ends with full-width punctuation", () => {
    expect(parseInline("**注意：**请勿外传")).toEqual([
      { type: "strong", children: [text("注意：")] },
      text("请勿外传"),
    ]);
    expect(parseInline("***都要***")).toEqual([
      { type: "em", children: [{ type: "strong", children: [text("都要")] }] },
    ]);
  });

  it("keeps only http(s) links and shows the text of the others", () => {
    expect(
      parseInline(
        "[官网](https://luchikey.com) [坏](javascript:alert(1)) [伪装](https://luchikey.com@evil.example/) [相对](/docs)",
      ),
    ).toEqual([
      {
        type: "link",
        href: "https://luchikey.com/",
        children: [text("官网")],
      },
      text(" 坏 伪装 相对"),
    ]);
  });

  it("finds bare and angle-bracket URLs and stops at Chinese text", () => {
    expect(
      parseInline("访问https://b.com/path，或 <https://a.com/x> (www.c.com)。"),
    ).toEqual([
      text("访问"),
      {
        type: "link",
        href: "https://b.com/path",
        children: [text("https://b.com/path")],
      },
      text("，或 "),
      {
        type: "link",
        href: "https://a.com/x",
        children: [text("https://a.com/x")],
      },
      text(" ("),
      {
        type: "link",
        href: "https://www.c.com/",
        children: [text("www.c.com")],
      },
      text(")。"),
    ]);
    expect(parseInline("<javascript:alert(1)>")).toEqual([
      text("javascript:alert(1)"),
    ]);
  });

  it("keeps images as data and only accepts http(s) image addresses", () => {
    expect(
      parseInline(
        "![logo](https://img.example/logo.png) ![x](data:image/png;base64,AAAA)",
      ),
    ).toEqual([
      { type: "image", src: "https://img.example/logo.png", alt: "logo" },
      text(" "),
      { type: "image", src: null, alt: "x" },
    ]);
  });

  it("strips raw HTML and drops script and style contents", () => {
    expect(
      parseInline(
        '<script>alert(1)</script>正文<style>p{}</style><b onclick="x()">粗</b><a href="javascript:alert(1)">点我</a><a href="https://ok.example">好链接</a><br>\n下一行<!-- 注释 --><iframe src="https://evil.example"></iframe>',
      ),
    ).toEqual([
      text("正文粗点我"),
      {
        type: "link",
        href: "https://ok.example/",
        children: [text("好链接")],
      },
      BR,
      text("下一行"),
    ]);
    expect(
      parseInline(
        '<img src="x" onerror="alert(1)"><img src="https://i.example/a.png" alt="横幅">',
      ),
    ).toEqual([
      { type: "image", src: null, alt: "" },
      { type: "image", src: "https://i.example/a.png", alt: "横幅" },
    ]);
  });

  it("decodes entities and escapes without reading them as markup", () => {
    expect(
      parseInline(
        "&lt;b&gt; &amp; \\*不是斜体\\* &#x4F60;&#22909; &bogus; &#0;",
      ),
    ).toEqual([text("<b> & *不是斜体* 你好 &bogus; �")]);
  });
  it("falls back empty markdown and html links to their destination url", () => {
    expect(
      parseInline('[](https://example.com) <a href="https://a.example/x"></a>'),
    ).toEqual([
      {
        type: "link",
        href: "https://example.com/",
        children: [text("https://example.com/")],
      },
      text(" "),
      {
        type: "link",
        href: "https://a.example/x",
        children: [text("https://a.example/x")],
      },
    ]);
  });

  it("avoids turning empty comment blocks followed by dashes into headings", () => {
    expect(parseMarkdown("<!-- only comment -->\n---")).toEqual([
      { type: "hr" },
    ]);
  });
});

describe("markdownPreview", () => {
  it("gives the plain text of the first blocks, without markup or code", () => {
    expect(
      markdownPreview(
        "# 标题\n\n**加粗**内容 [链接](https://a.com) <b>标签</b>\n\n```\ncode\n```\n\n- 项目",
      ),
    ).toBe("标题 加粗内容 链接 标签 项目");
  });

  it("cuts long text without splitting characters", () => {
    expect(markdownPreview("😀".repeat(20), 5)).toBe("😀😀😀😀😀…");
  });

  it("gives the same preview from the cache", () => {
    const source = "**缓存**的摘要 <script>x()</script>";
    expect(cachedMarkdownPreview(source)).toBe("缓存的摘要");
    expect(cachedMarkdownPreview(source)).toBe(markdownPreview(source));
  });
});

describe("markdownCopyText", () => {
  it("copies the title and the text as shown, with link addresses", () => {
    expect(
      noticeCopyText(
        "维护通知",
        "**维护通知**<br>今晚 [状态页](https://status.example) 更新",
      ),
    ).toBe("维护通知\n\n维护通知\n今晚 状态页 (https://status.example/) 更新");
    // 没有标题时只有正文
    expect(noticeCopyText("  ", "正文")).toBe("正文");
  });

  it("writes headings, lists, quotes, code and tables as plain text", () => {
    expect(
      markdownCopyText(
        [
          "# 标题",
          "",
          "第一段 *斜体* `code`",
          "第二行",
          "",
          "- 第一项",
          "- 第二项",
          "  - 嵌套",
          "",
          "3. 三",
          "4. 四",
          "",
          "> 引用 **重点**",
          "",
          "```bash",
          "npm i -g luchikey",
          "```",
          "",
          "---",
          "",
          "| 模型 | 价格 |",
          "| --- | ---: |",
          "| GPT<br>4 | **$1** |",
        ].join("\n"),
      ),
    ).toBe(
      [
        "标题",
        "",
        "第一段 斜体 code",
        "第二行",
        "",
        "• 第一项",
        "• 第二项",
        "  • 嵌套",
        "",
        "3. 三",
        "4. 四",
        "",
        "引用 重点",
        "",
        "npm i -g luchikey",
        "",
        "模型\t价格",
        "GPT 4\t$1",
      ].join("\n"),
    );
  });

  it("writes an address once when the text already is the address", () => {
    expect(
      markdownCopyText(
        "访问https://b.com/path，或 <https://a.com/x> (www.c.com) [官网](https://luchikey.com) [坏](javascript:alert(1))",
      ),
    ).toBe(
      "访问https://b.com/path，或 https://a.com/x (www.c.com) 官网 (https://luchikey.com/) 坏",
    );
    // 能打开的图片写说明和地址；在链接里、地址打不开时只有说明
    expect(
      markdownCopyText(
        "![横幅](https://img.example/banner.png) ![](https://img.example/x.png) ![数据](data:image/png;base64,AAAA) [![logo](https://img.example/l.png)](https://luchikey.com/home)",
      ),
    ).toBe(
      "横幅 (https://img.example/banner.png) https://img.example/x.png 数据 logo (https://luchikey.com/home)",
    );
  });

  it("drops tags and copies text that is too long to parse as it is shown", () => {
    expect(
      markdownCopyText("<script>alert(1)</script>正文&amp;<b>粗</b>"),
    ).toBe("正文&粗");
    const long = `**不解析** ${"字".repeat(60_001)}`;
    expect(markdownCopyText(long)).toBe(long);
  });
});
