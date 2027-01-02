import { useState } from "react";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { DesktopGuideDialog } from "@/components/luchikey/guide/DesktopGuideDialog";
import { getDesktopGuideCopy } from "@/components/luchikey/guide/desktopGuideContent";
import {
  clearDesktopGuideIntent,
  openDesktopGuide,
  useDesktopGuideRequest,
  type DesktopGuideChapterId,
} from "@/components/luchikey/guide";

function makeHandlers() {
  return {
    onOpenChange: vi.fn(),
    onNavigatePage: vi.fn(),
    onOpenSettingsSection: vi.fn(),
    onOpenSearch: vi.fn(),
    onOpenWebTutorial: vi.fn(),
    onOpenVideoTutorial: vi.fn(),
  };
}

function IntentHarness() {
  const [state, setState] = useState<{
    open: boolean;
    chapterId: DesktopGuideChapterId;
    seq: number;
  }>({ open: false, chapterId: "overview", seq: 0 });
  const handlers = makeHandlers();

  useDesktopGuideRequest((chapterId) => {
    setState((prev) => ({
      open: true,
      chapterId: chapterId ?? "overview",
      seq: prev.seq + 1,
    }));
  });

  return (
    <DesktopGuideDialog
      open={state.open}
      onOpenChange={(open) => setState((prev) => ({ ...prev, open }))}
      chapterId={state.chapterId}
      requestSeq={state.seq}
      onNavigatePage={handlers.onNavigatePage}
      onOpenSettingsSection={handlers.onOpenSettingsSection}
      onOpenSearch={handlers.onOpenSearch}
      onOpenWebTutorial={handlers.onOpenWebTutorial}
      onOpenVideoTutorial={handlers.onOpenVideoTutorial}
    />
  );
}

beforeEach(async () => {
  clearDesktopGuideIntent();
  if (i18n.language !== "zh") {
    await i18n.changeLanguage("zh");
  }
});

afterAll(async () => {
  clearDesktopGuideIntent();
  if (i18n.language !== "zh") {
    await i18n.changeLanguage("zh");
  }
});

describe("DesktopGuideDialog", () => {
  it("renders all 5 chapters, supports click and Prev/Next navigation, and marks tabs for forced-colors", async () => {
    const user = userEvent.setup();
    const handlers = makeHandlers();
    render(<DesktopGuideDialog open {...handlers} />);

    const dialog = screen.getByTestId("lk-desktop-guide-dialog");
    const tablist = within(dialog).getByRole("tablist", { name: "教程章节" });
    expect(tablist).toHaveAttribute("aria-orientation", "vertical");

    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs).toHaveLength(5);
    expect(tabs.map((tab) => tab.getAttribute("data-chapter-id"))).toEqual([
      "overview",
      "setup",
      "routing",
      "tips",
      "troubleshoot",
    ]);

    for (const tab of tabs) {
      expect(tab).toHaveClass("lk-choice");
    }
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(tabs[0]).toHaveAttribute("data-checked", "");
    expect(screen.getByTestId("lk-guide-panel-overview")).toHaveTextContent(
      "认识界面（30 秒速览）",
    );
    expect(screen.getByTestId("lk-guide-chapter-hero")).toBeInTheDocument();
    expect(screen.getByTestId("lk-guide-chapter-counter")).toHaveTextContent(
      "1 / 5",
    );

    const prevBtn = screen.getByTestId("lk-guide-prev-chapter");
    const nextBtn = screen.getByTestId("lk-guide-next-chapter");
    expect(prevBtn).toBeDisabled();
    expect(nextBtn).toBeEnabled();

    await user.click(nextBtn);
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    expect(tabs[1]).toHaveAttribute("data-checked", "");
    expect(tabs[0]).not.toHaveAttribute("data-checked");
    expect(screen.getByTestId("lk-guide-panel-setup")).toHaveTextContent(
      "30 秒一键接入工具",
    );
    expect(screen.getByTestId("lk-guide-chapter-counter")).toHaveTextContent(
      "2 / 5",
    );
    expect(prevBtn).toBeEnabled();

    await user.click(tabs[4]);
    expect(tabs[4]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("lk-guide-panel-troubleshoot")).toHaveTextContent(
      "常见问题与排障",
    );
    expect(screen.getByTestId("lk-guide-chapter-counter")).toHaveTextContent(
      "5 / 5",
    );
    expect(nextBtn).toBeDisabled();

    await user.click(prevBtn);
    expect(screen.getByTestId("lk-guide-panel-tips")).toHaveTextContent(
      "托盘、工作台与高频技巧",
    );
  });

  it("supports keyboard ArrowDown, ArrowUp, Home, and End navigation across chapters", async () => {
    const user = userEvent.setup();
    const handlers = makeHandlers();
    render(<DesktopGuideDialog open {...handlers} />);

    const tabs = screen.getAllByRole("tab");
    tabs[0].focus();
    expect(tabs[0]).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(tabs[1]).toHaveFocus());
    expect(screen.getByTestId("lk-guide-panel-setup")).toBeInTheDocument();

    await user.keyboard("{End}");
    expect(tabs[4]).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(tabs[4]).toHaveFocus());
    expect(
      screen.getByTestId("lk-guide-panel-troubleshoot"),
    ).toBeInTheDocument();

    await user.keyboard("{ArrowDown}");
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(tabs[0]).toHaveFocus());
    expect(screen.getByTestId("lk-guide-panel-overview")).toBeInTheDocument();

    await user.keyboard("{ArrowUp}");
    expect(tabs[4]).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(tabs[4]).toHaveFocus());

    await user.keyboard("{Home}");
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(tabs[0]).toHaveFocus());
  });

  it("runs every chapter CTA, closes the dialog automatically, and triggers external tutorials", async () => {
    const user = userEvent.setup();
    const handlers = makeHandlers();
    render(<DesktopGuideDialog open {...handlers} />);

    // Chapter 1: goHome & openSearch
    await user.click(screen.getByTestId("lk-guide-cta-goHome"));
    expect(handlers.onOpenChange).toHaveBeenLastCalledWith(false);
    expect(handlers.onNavigatePage).toHaveBeenLastCalledWith("lkHome");

    await user.click(screen.getByTestId("lk-guide-cta-openSearch"));
    expect(handlers.onOpenChange).toHaveBeenLastCalledWith(false);
    expect(handlers.onOpenSearch).toHaveBeenCalledTimes(1);

    // Chapter 2: goKeys
    await user.click(screen.getAllByRole("tab")[1]);
    await user.click(screen.getByTestId("lk-guide-cta-goKeys"));
    expect(handlers.onOpenChange).toHaveBeenLastCalledWith(false);
    expect(handlers.onNavigatePage).toHaveBeenLastCalledWith("lkKeys");

    // Chapter 3: openRoutingSettings
    await user.click(screen.getAllByRole("tab")[2]);
    await user.click(screen.getByTestId("lk-guide-cta-openRoutingSettings"));
    expect(handlers.onOpenChange).toHaveBeenLastCalledWith(false);
    expect(handlers.onOpenSettingsSection).toHaveBeenLastCalledWith("routing");

    // Chapter 4: goAllFeatures
    await user.click(screen.getAllByRole("tab")[3]);
    await user.click(screen.getByTestId("lk-guide-cta-goAllFeatures"));
    expect(handlers.onOpenChange).toHaveBeenLastCalledWith(false);
    expect(handlers.onNavigatePage).toHaveBeenLastCalledWith("lkAll");

    // Chapter 5: openAboutSelfCheck
    await user.click(screen.getAllByRole("tab")[4]);
    await user.click(screen.getByTestId("lk-guide-cta-openAboutSelfCheck"));
    expect(handlers.onOpenChange).toHaveBeenLastCalledWith(false);
    expect(handlers.onOpenSettingsSection).toHaveBeenLastCalledWith("about");

    // External tutorial links
    await user.click(screen.getByTestId("lk-guide-web-tutorial"));
    expect(handlers.onOpenWebTutorial).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId("lk-guide-video-tutorial"));
    expect(handlers.onOpenVideoTutorial).toHaveBeenCalledTimes(1);
  });

  it("switches trilingual content between zh, zh-TW, and en and adapts macOS vs Ctrl shortcuts", async () => {
    const handlers = makeHandlers();
    render(<DesktopGuideDialog open {...handlers} />);

    expect(screen.getByText("桌面端使用教程")).toBeInTheDocument();
    expect(screen.getByText("网页图文教程")).toBeInTheDocument();

    await act(async () => {
      await i18n.changeLanguage("zh-TW");
    });
    expect(screen.getByText("桌面端使用教學")).toBeInTheDocument();
    expect(screen.getByText("網頁圖文教學")).toBeInTheDocument();
    expect(screen.getByText("新手影片教學")).toBeInTheDocument();

    await act(async () => {
      await i18n.changeLanguage("en");
    });
    expect(screen.getByText("Desktop User Guide")).toBeInTheDocument();
    expect(screen.getByText("Web tutorial")).toBeInTheDocument();
    expect(screen.getByText("Video guide")).toBeInTheDocument();

    const macCopy = getDesktopGuideCopy("zh", true);
    const winCopy = getDesktopGuideCopy("zh", false);
    expect(macCopy.chapters[3].steps[2].body).toContain("⌘K");
    expect(macCopy.chapters[3].steps[2].body).toContain("⌘1–⌘6");
    expect(macCopy.chapters[3].steps[2].body).toContain("⌘,");
    expect(winCopy.chapters[3].steps[2].body).toContain("Ctrl+K");
    expect(winCopy.chapters[3].steps[2].body).toContain("Ctrl+1–Ctrl+6");
    expect(winCopy.chapters[3].steps[2].body).toContain("Ctrl+,");
  });

  it("matches verified UI labels and tray capabilities across zh, zh-TW, and en", () => {
    const zh = getDesktopGuideCopy("zh", false);
    const zhTW = getDesktopGuideCopy("zh-TW", false);
    const en = getDesktopGuideCopy("en", false);

    // Chapter 1: Account menu appears between mirror switcher and Studio
    expect(zh.chapters[0].steps[2].body).toMatch(
      /多镜像线路切换.*账号菜单.*工作台/,
    );
    expect(zhTW.chapters[0].steps[2].body).toMatch(
      /多鏡像線路切換.*帳號選單.*工作台/,
    );
    expect(en.chapters[0].steps[2].body).toMatch(
      /relay mirror switcher.*Account menu.*Studio/,
    );

    // Chapter 2: Home tool card button labels
    expect(zh.chapters[1].steps[2].body).toContain("「配置中转站」");
    expect(zhTW.chapters[1].steps[2].body).toContain("「設定中轉站」");
    expect(en.chapters[1].steps[2].body).toContain("Set up relay");

    // Chapter 3 & 5: Port-conflict button and settings labels
    expect(zh.chapters[2].steps[2].body).toContain("「改用空闲端口并启动」");
    expect(zh.chapters[4].steps[2].body).toContain("「改用空闲端口并启动」");
    expect(zhTW.chapters[2].steps[2].body).toContain(
      "「改用空閒連接埠並啟動」",
    );
    expect(zhTW.chapters[4].steps[2].body).toContain(
      "「改用空閒連接埠並啟動」",
    );
    expect(zhTW.chapters[2].tipBody).toContain("設定 → 通用");
    expect(zhTW.chapters[2].tipBody).toContain("開機自動啟動");
    expect(zhTW.chapters[4].steps[2].body).toContain("設定 → 本地路由");
    expect(en.chapters[2].steps[2].body).toContain("Use free port & start");
    expect(en.chapters[4].steps[2].body).toContain("Use free port & start");
    expect(en.chapters[2].tipBody).toContain("Launch on Startup");

    // Chapter 4: Tray copy matches real tray capabilities (no account switching or routing toggle)
    expect(zh.chapters[3].steps[0].body).toContain("轻量模式");
    expect(zh.chapters[3].steps[0].body).not.toContain("切换账号");
    expect(zh.chapters[3].steps[0].body).not.toContain("一键开关本地路由");
    expect(zhTW.chapters[3].steps[0].body).toContain("輕量模式");
    expect(zhTW.chapters[3].steps[0].body).not.toContain("切換帳號");
    expect(zhTW.chapters[3].steps[0].body).not.toContain("開關本機路由");
    expect(en.chapters[3].steps[0].body).toContain("Lightweight mode");
    expect(en.chapters[3].steps[0].body).not.toContain("switch accounts");
    expect(en.chapters[3].steps[0].body).not.toContain("toggle local routing");
  });

  it("opens directly to a requested chapter via openDesktopGuide(chapterId) intent bus", async () => {
    render(<IntentHarness />);
    expect(screen.queryByTestId("lk-desktop-guide-dialog")).toBeNull();

    act(() => {
      openDesktopGuide("routing");
    });
    expect(
      await screen.findByTestId("lk-guide-panel-routing"),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /本地路由与容灾/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    act(() => {
      openDesktopGuide("troubleshoot");
    });
    await waitFor(() =>
      expect(
        screen.getByTestId("lk-guide-panel-troubleshoot"),
      ).toBeInTheDocument(),
    );

    act(() => {
      openDesktopGuide();
    });
    await waitFor(() =>
      expect(screen.getByTestId("lk-guide-panel-overview")).toBeInTheDocument(),
    );
  });

  it("switches tablist aria-orientation to horizontal on narrow viewports (<640px)", () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(max-width: 639px)",
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    try {
      const handlers = makeHandlers();
      render(<DesktopGuideDialog open {...handlers} />);
      const tablist = screen.getByRole("tablist", { name: "教程章节" });
      expect(tablist).toHaveAttribute("aria-orientation", "horizontal");
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it("renders a visible inset keyboard focus ring on the scrollable tabpanel (C-05)", () => {
    const handlers = makeHandlers();
    render(<DesktopGuideDialog open {...handlers} />);
    const panel = screen.getByTestId("lk-guide-panel-overview");
    expect(panel).toHaveAttribute("role", "tabpanel");
    expect(panel).toHaveAttribute("tabindex", "0");
    expect(panel.className).toContain("focus-visible:ring-2");
    expect(panel.className).toContain("focus-visible:ring-inset");
    expect(panel.className).toContain("focus-visible:ring-[var(--lk-link)]");
  });
});
