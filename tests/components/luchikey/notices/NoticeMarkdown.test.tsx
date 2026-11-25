import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

const settingsApi = vi.hoisted(() => ({ openExternal: vi.fn() }));
const copyText = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("@/lib/api/settings", () => ({ settingsApi }));
vi.mock("@/lib/clipboard", () => ({ copyText }));
vi.mock("@/lib/toast", () => ({ toast }));

import { NoticeMarkdown } from "@/components/luchikey/notices/NoticeMarkdown";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  settingsApi.openExternal.mockReset().mockResolvedValue(undefined);
  copyText.mockReset().mockResolvedValue(undefined);
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("NoticeMarkdown", () => {
  it("renders headings, emphasis, code, lists, quotes and tables", () => {
    const { container } = render(
      <NoticeMarkdown
        text={[
          "# 维护通知",
          "## 影响范围",
          "**粗体** *斜体* ~~删除~~ `inline`",
          "第二行",
          "",
          "- 第一项",
          "- 第二项",
          "",
          "3. 第三步",
          "4. 第四步",
          "",
          "> 引用的话",
          "",
          "```bash",
          "npm i -g luchikey",
          "```",
          "",
          "| 模型 | 价格 |",
          "| --- | ---: |",
          "| GPT | $1 |",
        ].join("\n")}
      />,
    );
    // 对话框标题已经是 h2：正文的 # 从 h3 起
    expect(
      screen.getByRole("heading", { level: 3, name: "维护通知" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 4, name: "影响范围" }),
    ).toBeInTheDocument();
    expect(screen.getByText("粗体").tagName).toBe("STRONG");
    expect(screen.getByText("斜体").tagName).toBe("EM");
    expect(screen.getByText("删除").tagName).toBe("DEL");
    expect(screen.getByText("inline").tagName).toBe("CODE");
    // 段落里的单个换行就换行（和网页版一样）
    expect(
      screen.getByText("第二行").closest("p")?.querySelector("br"),
    ).not.toBeNull();
    const [bullets, steps] = screen.getAllByRole("list");
    expect(bullets.tagName).toBe("UL");
    expect(within(bullets).getAllByRole("listitem")).toHaveLength(2);
    expect(steps.tagName).toBe("OL");
    expect(steps).toHaveAttribute("start", "3");
    expect(container.querySelector("blockquote")).toHaveTextContent("引用的话");
    expect(container.querySelector("pre code")).toHaveTextContent(
      "npm i -g luchikey",
    );
    const table = screen.getByRole("table");
    expect(
      within(table).getByRole("columnheader", { name: "价格" }),
    ).toHaveStyle({ textAlign: "right" });
    expect(within(table).getByRole("cell", { name: "$1" })).toBeInTheDocument();
  });

  it("keeps scripts, raw HTML, images and unsafe links inert", () => {
    const { container } = render(
      <NoticeMarkdown
        text={[
          "<script>window.__pwned = 1</script>开头",
          '<img src="https://tracker.example/pixel.gif" onerror="alert(1)">',
          "![横幅](https://img.example/banner.png)",
          "[官网](https://luchikey.com/docs) [点我](javascript:alert(1)) [数据](data:text/html,hi)",
          '<a href="vbscript:x">坏链接</a> <iframe src="https://evil.example"></iframe><b onclick="alert(1)">粗体标签</b>',
          "<style>\nbody { display: none }\n\n</style>",
          "&lt;script&gt; 字面",
        ].join("\n\n")}
      />,
    );
    expect(
      container.querySelector("script, style, iframe, img, object, embed"),
    ).toBeNull();
    for (const element of Array.from(container.querySelectorAll("*"))) {
      expect(
        element.getAttributeNames().filter((name) => name.startsWith("on")),
      ).toEqual([]);
    }
    const links = Array.from(container.querySelectorAll("a"));
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "https://luchikey.com/docs",
    ]);
    expect(container).not.toHaveTextContent("__pwned");
    expect(container).not.toHaveTextContent("display: none");
    expect(screen.getByText(/开头/)).toBeInTheDocument();
    // 不安全的地址只留文字
    expect(screen.getByText(/点我/).closest("a")).toBeNull();
    expect(screen.getByText(/坏链接/).closest("a")).toBeNull();
    expect(screen.getByText(/粗体标签/).tagName).toBe("P");
    // 转义的标签照字面显示
    expect(screen.getByText("<script> 字面")).toBeInTheDocument();
    // 远程图片不加载：变成「在浏览器里看」的按钮，悬停看得到是哪个网站
    expect(screen.getByRole("button", { name: "图片：横幅" })).toHaveAttribute(
      "title",
      "在浏览器中查看图片：img.example",
    );
    expect(screen.getByRole("button", { name: "图片" })).toHaveAttribute(
      "title",
      "在浏览器中查看图片：tracker.example",
    );
  });

  it("opens links and images in the system browser and says when it cannot", async () => {
    const user = userEvent.setup();
    render(
      <NoticeMarkdown text="见 [文档](https://docs.example.com/a) 和 ![示意图](https://img.example/x.png)" />,
    );
    const link = screen.getByRole("link", { name: /文档/ });
    expect(link).toHaveAttribute("title", "在浏览器中打开：docs.example.com");
    await user.click(link);
    expect(settingsApi.openExternal).toHaveBeenCalledWith(
      "https://docs.example.com/a",
    );

    settingsApi.openExternal.mockRejectedValueOnce(new Error("blocked"));
    await user.click(screen.getByRole("button", { name: "图片：示意图" }));
    expect(settingsApi.openExternal).toHaveBeenLastCalledWith(
      "https://img.example/x.png",
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "打不开链接：https://img.example/x.png",
      ),
    );
  });

  it("copies a code block", async () => {
    const user = userEvent.setup();
    render(
      <NoticeMarkdown
        text={"```bash\nexport LUCHIKEY_BASE=https://api.example.com\n```"}
      />,
    );
    await user.click(screen.getByRole("button", { name: "复制代码" }));
    expect(copyText).toHaveBeenCalledWith(
      "export LUCHIKEY_BASE=https://api.example.com",
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("已复制代码"),
    );
  });

  it("shows very long text as plain text", () => {
    const long = `**不解析** ${"字".repeat(60_001)}`;
    const { container } = render(<NoticeMarkdown text={long} />);
    expect(container.querySelector("strong")).toBeNull();
    expect(container).toHaveTextContent("**不解析**");
  });

  it("does not draw a table for a header wider than 64 columns", () => {
    // 1000 列的表头，下面每行只有一个 `|`：以前每行都补成 1000 个格子
    const { container } = render(
      <NoticeMarkdown
        text={[
          "|".repeat(1001),
          "-|".repeat(1000),
          ...Array.from({ length: 50 }, () => "|"),
        ].join("\n")}
      />,
    );
    expect(container.querySelector("table")).toBeNull();
    expect(container.querySelectorAll("th, td")).toHaveLength(0);
    expect(container.querySelectorAll("p")).toHaveLength(1);
  });
});
