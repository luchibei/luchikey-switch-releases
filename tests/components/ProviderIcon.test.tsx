import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getProviderInitials, ProviderIcon } from "@/components/ProviderIcon";

describe("getProviderInitials", () => {
  it("extracts uppercase initials from single or multiple words", () => {
    expect(getProviderInitials("Anthropic")).toBe("A");
    expect(getProviderInitials("OpenAI")).toBe("O");
    expect(getProviderInitials("Google Gemini")).toBe("GG");
    expect(getProviderInitials("DeepSeek V3")).toBe("DV");
  });

  it("safely ignores leading, trailing, and redundant consecutive whitespace", () => {
    expect(getProviderInitials("  Custom   Model   Provider  ")).toBe("CM");
    expect(getProviderInitials("   ")).toBe("");
    expect(getProviderInitials("")).toBe("");
  });

  it("handles Unicode surrogate pairs and emojis without truncating code units", () => {
    // Emojis like 🤖 (\ud83e\udd16) and 🚀 (\ud83d\ude80) have 2 UTF-16 code units.
    // Naive string indexing (word[0]) cuts the surrogate pair in half, leaving an unpaired surrogate (\ud83e)
    // that crashes encodeURIComponent and renders corrupted glyphs.
    const emojiFirst = getProviderInitials("🤖 AI");
    expect(emojiFirst).toBe("🤖A");
    expect(() => encodeURIComponent(emojiFirst)).not.toThrow();

    // Naive .slice(0, 2) on "A🚀" (length 3 in UTF-16) cuts the emoji in half ("A\ud83d").
    const emojiSecond = getProviderInitials("Alpha 🚀");
    expect(emojiSecond).toBe("A🚀");
    expect(() => encodeURIComponent(emojiSecond)).not.toThrow();

    const dualEmoji = getProviderInitials("🚀 🔥");
    expect(dualEmoji).toBe("🚀🔥");
    expect(() => encodeURIComponent(dualEmoji)).not.toThrow();

    const singleEmoji = getProviderInitials("🚀");
    expect(singleEmoji).toBe("🚀");
  });
});

describe("ProviderIcon component fallback", () => {
  it("renders safe initials in the fallback container when no icon matches", () => {
    render(<ProviderIcon name="🤖 AI Assistant" icon="non-existent-icon" />);
    expect(screen.getByText("🤖A")).toBeInTheDocument();
  });

  it("renders safe initials when name contains extra whitespace", () => {
    render(<ProviderIcon name="  DeepSeek   V3  " />);
    expect(screen.getByText("DV")).toBeInTheDocument();
  });

  it("renders nothing when showFallback is false and icon is missing", () => {
    const { container } = render(
      <ProviderIcon name="Unknown" showFallback={false} />,
    );
    expect(container.firstChild).toBeNull();
  });
});

describe("ProviderIcon deferred catalog retry & rejection handling", () => {
  afterEach(() => {
    vi.doUnmock("@/icons/extracted/catalog");
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("clears catalogPromise on transient load failure so retries succeed and ProviderIcon does not emit unhandled rejections", async () => {
    vi.resetModules();
    let attempt = 0;
    const realCatalog = await vi.importActual<
      typeof import("@/icons/extracted/catalog")
    >("@/icons/extracted/catalog");

    vi.doMock("@/icons/extracted/catalog", () => {
      attempt += 1;
      if (attempt === 1) {
        return Promise.reject(new Error("transient catalog chunk failure"));
      }
      return realCatalog;
    });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const core = await import("@/icons/extracted/core");
    const { ProviderIcon: FreshProviderIcon } = await import(
      "@/components/ProviderIcon"
    );

    // 首次渲染触发懒加载失败：不抛出未处理拒绝，降级展示首字母
    const { container } = render(
      <FreshProviderIcon name="DeepSeek" icon="deepseek" />,
    );
    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalledWith(
        "[ProviderIcon] Failed to load icon catalog",
        expect.any(Error),
      );
    });
    expect(core.isIconCatalogLoaded()).toBe(false);
    expect(screen.getByText("D")).toBeInTheDocument();

    // 后续重试：catalogPromise 已被清空，第二次加载成功并通知已挂载组件刷新出 SVG
    let loaded!: Awaited<ReturnType<typeof core.ensureIconCatalogLoaded>>;
    await act(async () => {
      loaded = await core.ensureIconCatalogLoaded();
    });
    expect(attempt).toBe(2);
    expect(loaded.icons.deepseek).toContain("<svg");
    expect(core.isIconCatalogLoaded()).toBe(true);
    await waitFor(() => {
      expect(container.querySelector("svg title")?.textContent).toBe(
        "DeepSeek",
      );
    });
  });

  it("renders githubcopilot eagerly from coreIcons without loading catalog", async () => {
    vi.resetModules();
    const catalogLoadSpy = vi.fn();
    vi.doMock("@/icons/extracted/catalog", () => {
      catalogLoadSpy();
      return { catalogIcons: {}, catalogIconUrls: {} };
    });

    const core = await import("@/icons/extracted/core");
    const { ProviderIcon: FreshProviderIcon } = await import(
      "@/components/ProviderIcon"
    );

    const { container } = render(
      <FreshProviderIcon name="GitHub Copilot" icon="githubcopilot" />,
    );
    expect(container.querySelector("svg title")?.textContent).toBe(
      "GithubCopilot",
    );
    expect(core.isIconCatalogLoaded()).toBe(false);
    expect(catalogLoadSpy).not.toHaveBeenCalled();
  });
});
