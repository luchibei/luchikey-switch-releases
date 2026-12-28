import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  KeyCardFace,
  ToolGlyph,
  ToolMark,
  keyToneForPlatform,
} from "@/components/luchikey/kit";

describe("KeyCardFace", () => {
  it("is an image named after the key, its masked value and expiry", () => {
    render(
      <KeyCardFace
        tone="claude"
        name="我的电脑"
        maskedKey="sk-smo…aaaa"
        expiry="长期有效"
      />,
    );
    const face = screen.getByRole("img", {
      name: "我的电脑 · sk-smo…aaaa · 长期有效",
    });
    expect(face).toHaveAttribute("data-tone", "claude");
    expect(face).toHaveTextContent("sk-smo…aaaa");
    expect(face).toHaveTextContent("我的电脑");
    expect(face).toHaveTextContent("长期有效");
  });

  it("takes the colour from the group platform and a custom name", () => {
    render(
      <KeyCardFace
        tone={keyToneForPlatform("openai")}
        name="Codex 专用"
        maskedKey="sk-smo…bbbb"
        ariaLabel="Codex 专用的 Key"
      />,
    );
    expect(
      screen.getByRole("img", { name: "Codex 专用的 Key" }),
    ).toHaveAttribute("data-tone", "codex");
  });

  it("keeps a usable size and shows the LuchiKey logo on the default card", () => {
    const { container } = render(
      <KeyCardFace
        tone="default"
        name="备用"
        maskedKey="sk-abc…1234"
        width={80}
      />,
    );
    const face = screen.getByRole("img", { name: "备用 · sk-abc…1234" });
    expect(face.style.width).toBe("150px");
    expect(container.querySelector("img")).not.toBeNull();
    expect(container.querySelector(".lk-toolmark[data-app]")).toBeNull();
  });

  it("pins WCAG-compliant fixed danger surface and text-badge sizing on expired keys", () => {
    render(
      <KeyCardFace
        tone="gemini"
        name="已过期测试"
        maskedKey="sk-exp…9999"
        expiry="已过期"
        expiryTone="danger"
      />,
    );
    const badge = screen.getByText("已过期");
    expect(badge.className).toContain("bg-[var(--lk-card-danger)]");
    expect(badge.className).not.toContain("bg-[var(--lk-danger)]");
    expect(badge.className).toContain("text-white");
    expect(badge.className).toContain("text-badge");
    expect(badge.className).toContain("lk-num");
    expect(badge.className).not.toContain("text-[10.5px]");
  });

  it("applies lk-num tabular figures on normal expiry date text", () => {
    render(
      <KeyCardFace
        tone="codex"
        name="主力"
        maskedKey="sk-act…1234"
        expiry="12/31 23:59 到期"
      />,
    );
    expect(screen.getByText("12/31 23:59 到期").className).toContain("lk-num");
  });
});

describe("ToolMark", () => {
  it("draws the tool glyph in a decorative circle", () => {
    const { container } = render(<ToolMark app="gemini" ring current />);
    const mark = container.firstElementChild as HTMLElement;
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(mark).toHaveAttribute("data-app", "gemini");
    expect(mark).toHaveAttribute("data-ring");
    expect(mark).toHaveAttribute("data-current");
    expect(mark.style.width).toBe("44px");
    // 渐变的 id 能被 url(#…) 引用：不带冒号（按 defs 找：jsdom 对驼峰的 SVG 标签名大小写处理不一）
    const gradient = container.querySelector("defs > *");
    expect(gradient?.id).toMatch(/^lk-gem-[^:]+$/);
    expect(container.querySelector("path")).toHaveAttribute(
      "fill",
      `url(#${gradient?.id})`,
    );
  });

  it("renders a bare glyph for inline use", () => {
    const { container } = render(<ToolGlyph app="claude" size={14} />);
    const svg = container.querySelector("svg");
    expect(svg).toHaveAttribute("width", "14");
    expect(svg).toHaveAttribute("aria-hidden", "true");
  });
});
