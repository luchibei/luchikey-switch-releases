import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  CirclePlay,
  Compass,
  Lightbulb,
  Route,
  Sparkles,
  Wrench,
  X,
} from "lucide-react";
import {
  IconCircleButton,
  PillButton,
  RoundBadge,
  type KitIcon,
} from "@/components/luchikey/kit";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import heroSwitchMonolith from "@/assets/visuals/hero-switch-monolith.webp";
import guideSetupProtocol from "@/assets/visuals/guide-setup-protocol.webp";
import guideRoutingBridge from "@/assets/visuals/guide-routing-bridge.webp";
import guideTipsMigration from "@/assets/visuals/guide-tips-migration.webp";
import guideFailoverShield from "@/assets/visuals/guide-failover-shield.webp";
import { cn } from "@/lib/utils";
import { getDesktopGuideCopy, type GuideActionId } from "./desktopGuideContent";
import type { DesktopGuideChapterId } from "./guideIntent";

const CHAPTER_ICONS: Record<DesktopGuideChapterId, KitIcon> = {
  overview: Compass,
  setup: Sparkles,
  routing: Route,
  tips: Lightbulb,
  troubleshoot: Wrench,
};

const CHAPTER_HEROES: Record<DesktopGuideChapterId, string> = {
  overview: heroSwitchMonolith,
  setup: guideSetupProtocol,
  routing: guideRoutingBridge,
  tips: guideTipsMigration,
  troubleshoot: guideFailoverShield,
};

function useNarrowGuideTabs(): boolean {
  const [narrow, setNarrow] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 639px)").matches
      : false,
  );
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mq = window.matchMedia("(max-width: 639px)");
    const update = () => setNarrow(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);
  return narrow;
}

export interface DesktopGuideDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 外部唤起时指定的初始章节（默认 overview） */
  chapterId?: DesktopGuideChapterId;
  /** 每次外部打开请求递增，确保连续打开不同/相同章节都能准确重置 */
  requestSeq?: number;
  onNavigatePage: (page: "lkHome" | "lkKeys" | "lkAll") => void;
  onOpenSettingsSection: (section: "routing" | "about") => void;
  onOpenSearch: () => void;
  onOpenWebTutorial: () => void;
  onOpenVideoTutorial: () => void;
}

/**
 * LuchiKey 桌面端应用内《使用教程》双栏弹窗（懒加载，不占首屏体积）。
 * - 桌面端双栏：左侧垂直章节栏（支持 ArrowUp/ArrowDown/Home/End + Windows 高对比度 .lk-choice），右侧内容与操作；
 * - 窄窗（<sm）：自动切为顶部横向可滚动章节条，避免内容裁切。
 */
export function DesktopGuideDialog({
  open,
  onOpenChange,
  chapterId = "overview",
  requestSeq = 0,
  onNavigatePage,
  onOpenSettingsSection,
  onOpenSearch,
  onOpenWebTutorial,
  onOpenVideoTutorial,
}: DesktopGuideDialogProps) {
  const { i18n } = useTranslation();
  const copy = useMemo(
    () => getDesktopGuideCopy(i18n.resolvedLanguage ?? i18n.language),
    [i18n.language, i18n.resolvedLanguage],
  );
  const [activeId, setActiveId] = useState<DesktopGuideChapterId>(chapterId);
  const narrowTabs = useNarrowGuideTabs();
  const tabRefs = useRef<
    Partial<Record<DesktopGuideChapterId, HTMLButtonElement | null>>
  >({});
  const panelScrollRef = useRef<HTMLDivElement>(null);
  const skipFocusRestoreRef = useRef(false);

  useEffect(() => {
    if (open) {
      setActiveId(chapterId);
    }
  }, [open, chapterId, requestSeq]);

  useEffect(() => {
    if (!open) return;
    panelScrollRef.current?.scrollTo?.({ top: 0 });
  }, [activeId, open]);

  const activeIndex = Math.max(
    0,
    copy.chapters.findIndex((item) => item.id === activeId),
  );
  const current = copy.chapters[activeIndex] ?? copy.chapters[0];

  const selectChapter = (nextId: DesktopGuideChapterId, focusTab = false) => {
    setActiveId(nextId);
    if (focusTab) {
      window.requestAnimationFrame(() => {
        tabRefs.current[nextId]?.focus();
      });
    }
  };

  const handleTabKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    const total = copy.chapters.length;
    let nextIndex: number | null = null;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      nextIndex = (index + 1) % total;
    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      nextIndex = (index - 1 + total) % total;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = total - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const target = copy.chapters[nextIndex];
    if (target) {
      selectChapter(target.id, true);
    }
  };

  const runAction = (actionId: GuideActionId) => {
    if (actionId === "openSearch") {
      skipFocusRestoreRef.current = true;
    }
    onOpenChange(false);
    switch (actionId) {
      case "goHome":
        onNavigatePage("lkHome");
        break;
      case "goKeys":
        onNavigatePage("lkKeys");
        break;
      case "goAllFeatures":
        onNavigatePage("lkAll");
        break;
      case "openRoutingSettings":
        onOpenSettingsSection("routing");
        break;
      case "openAboutSelfCheck":
        onOpenSettingsSection("about");
        break;
      case "openSearch":
        onOpenSearch();
        break;
    }
  };

  const tabId = `lk-guide-tab-${current.id}`;
  const panelId = `lk-guide-panel-${current.id}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="lk-desktop-guide-dialog"
        className="h-[min(82vh,640px)] max-h-[min(82vh,640px)] max-w-[780px] gap-0 overflow-hidden border-[var(--lk-line)] p-0"
        onInteractOutside={() => onOpenChange(false)}
        onCloseAutoFocus={(event) => {
          if (skipFocusRestoreRef.current) {
            event.preventDefault();
          }
          skipFocusRestoreRef.current = false;
        }}
      >
        {/* 顶栏：图标 + 标题 + 关闭钮 */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--lk-line)] px-6 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <RoundBadge icon={CircleHelp} tone="blue" size={36} />
            <div className="min-w-0">
              <DialogTitle className="truncate text-[16px] font-extrabold leading-5 tracking-[-0.01em] text-[var(--lk-ink-1)]">
                {copy.ui.dialogTitle}
              </DialogTitle>
              <DialogDescription className="mt-0.5 truncate text-[12px] leading-4 text-[var(--lk-ink-3)]">
                {copy.ui.dialogDescription}
              </DialogDescription>
            </div>
          </div>
          <IconCircleButton
            aria-label={copy.ui.close}
            title=""
            icon={X}
            variant="ghost"
            size={32}
            onClick={() => onOpenChange(false)}
          />
        </div>

        {/* 主体：<sm 顶部横向章节条；>=sm 左侧章节栏 + 右侧内容区 */}
        <div className="flex min-h-0 flex-auto flex-col overflow-hidden sm:flex-row">
          <div
            role="tablist"
            aria-label={copy.ui.chapterListAria}
            aria-orientation={narrowTabs ? "horizontal" : "vertical"}
            className="flex shrink-0 flex-row gap-1.5 overflow-x-auto border-b border-[var(--lk-line)] bg-[var(--lk-panel-2)] px-3 py-2.5 sm:w-[228px] sm:flex-col sm:overflow-x-hidden sm:overflow-y-auto sm:border-b-0 sm:border-e sm:p-3"
          >
            {copy.chapters.map((chapter, index) => {
              const Icon = CHAPTER_ICONS[chapter.id];
              const isActive = chapter.id === current.id;
              return (
                <button
                  key={chapter.id}
                  ref={(node) => {
                    tabRefs.current[chapter.id] = node;
                  }}
                  type="button"
                  role="tab"
                  id={`lk-guide-tab-${chapter.id}`}
                  aria-selected={isActive}
                  aria-controls={`lk-guide-panel-${chapter.id}`}
                  tabIndex={isActive ? 0 : -1}
                  data-checked={isActive ? "" : undefined}
                  data-chapter-id={chapter.id}
                  onClick={() => selectChapter(chapter.id)}
                  onKeyDown={(event) => handleTabKeyDown(event, index)}
                  className={cn(
                    "lk-choice flex shrink-0 items-center gap-2.5 rounded-[14px] px-3 py-2 text-start motion-safe:transition-colors sm:w-full sm:py-2.5",
                    isActive
                      ? "lk-shadow-navy bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
                      : "bg-transparent text-[var(--lk-ink-2)] hover:bg-[var(--lk-fill)] hover:text-[var(--lk-ink-1)]",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
                      isActive
                        ? "bg-[color-mix(in_srgb,var(--lk-navy-fg)_16%,transparent)] text-[var(--lk-navy-fg)]"
                        : "bg-[var(--lk-fill)] text-[var(--lk-ink-icon)]",
                    )}
                  >
                    <Icon className="lk-icon h-4 w-4" />
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-[13px] font-bold leading-[18px]">
                      {chapter.navTitle}
                    </span>
                    <span
                      className={cn(
                        "hidden truncate text-[11.5px] leading-4 sm:block",
                        isActive
                          ? "text-[var(--lk-navy-fg)] opacity-85"
                          : "text-[var(--lk-ink-3)]",
                      )}
                    >
                      {chapter.navSubtitle}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          {/* 右侧：章节正文（独立滚动）+ 底部导航与外链 */}
          <div className="flex min-h-0 min-w-0 flex-auto flex-col overflow-hidden">
            <div
              ref={panelScrollRef}
              role="tabpanel"
              id={panelId}
              aria-labelledby={tabId}
              tabIndex={0}
              data-testid={`lk-guide-panel-${current.id}`}
              className="min-h-0 flex-auto overflow-y-auto px-6 py-5 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--lk-link)]"
            >
              <figure
                data-testid="lk-guide-chapter-hero"
                className="m-0 mb-4 aspect-[16/5] w-full overflow-hidden rounded-[16px] border border-[var(--lk-line-soft)] bg-[#09152f]"
              >
                <img
                  src={CHAPTER_HEROES[current.id]}
                  alt=""
                  draggable={false}
                  className="h-full w-full object-cover"
                />
              </figure>
              <p className="m-0 text-[11.5px] font-bold tracking-[0.02em] text-[var(--lk-link)]">
                {current.eyebrow}
              </p>
              <h3 className="m-0 mt-1 text-[19px] font-extrabold leading-7 tracking-[-0.015em] text-[var(--lk-ink-1)]">
                {current.title}
              </h3>
              <p className="m-0 mt-1.5 text-[13px] leading-5 text-[var(--lk-ink-2)]">
                {current.summary}
              </p>

              <ol className="m-0 mt-4 flex list-none flex-col gap-2.5 p-0">
                {current.steps.map((step, index) => (
                  <li
                    key={`${current.id}-${index}`}
                    className="flex items-start gap-3 rounded-[16px] border border-[var(--lk-line-soft)] bg-[var(--lk-fill)] px-4 py-3 forced-colors:border-[CanvasText]"
                  >
                    <span
                      aria-hidden="true"
                      className="lk-num mt-0.5 inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-[var(--lk-badge-blue-bg)] px-1.5 text-[11.5px] font-extrabold text-[var(--lk-badge-blue-fg)] forced-colors:border forced-colors:border-[CanvasText]"
                    >
                      {step.badge ?? String(index + 1)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]">
                        {step.title}
                      </div>
                      <p className="m-0 mt-1 text-[12.5px] leading-[1.6] text-[var(--lk-ink-2)]">
                        {step.body}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>

              {/* 贴士条 */}
              <div className="mt-4 flex items-start gap-2.5 rounded-[14px] border border-[color-mix(in_srgb,var(--lk-status-info-dot)_22%,transparent)] bg-[var(--lk-status-info-bg)] px-3.5 py-2.5 text-[var(--lk-status-info-fg)] forced-colors:border-[CanvasText]">
                <Lightbulb
                  aria-hidden="true"
                  className="lk-icon mt-0.5 h-4 w-4 shrink-0"
                />
                <div className="min-w-0 text-[12.5px] leading-[1.55]">
                  <strong className="font-bold">
                    {current.tipTitle}
                    {copy.locale === "en" ? ": " : "："}
                  </strong>
                  <span>{current.tipBody}</span>
                </div>
              </div>

              {/* 章内情境直达 CTA */}
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <PillButton
                  variant="primary"
                  size="sm"
                  trailingIcon={ArrowRight}
                  data-testid={`lk-guide-cta-${current.primaryAction.id}`}
                  onClick={() => runAction(current.primaryAction.id)}
                >
                  {current.primaryAction.label}
                </PillButton>
                {current.secondaryAction && (
                  <PillButton
                    variant="outline"
                    size="sm"
                    data-testid={`lk-guide-cta-${current.secondaryAction.id}`}
                    onClick={() => runAction(current.secondaryAction!.id)}
                  >
                    {current.secondaryAction.label}
                  </PillButton>
                )}
              </div>
            </div>

            {/* 底部栏：网页图文/视频教程外链 + 上一章/下一章 */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--lk-line)] px-6 py-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <PillButton
                  variant="ghost"
                  size="sm"
                  icon={BookOpen}
                  trailingIcon={ArrowUpRight}
                  data-testid="lk-guide-web-tutorial"
                  onClick={onOpenWebTutorial}
                >
                  {copy.ui.webTutorial}
                  <span className="sr-only">{copy.ui.opensOutsideSr}</span>
                </PillButton>
                <PillButton
                  variant="ghost"
                  size="sm"
                  icon={CirclePlay}
                  trailingIcon={ArrowUpRight}
                  data-testid="lk-guide-video-tutorial"
                  onClick={onOpenVideoTutorial}
                >
                  {copy.ui.videoTutorial}
                  <span className="sr-only">{copy.ui.opensOutsideSr}</span>
                </PillButton>
              </div>
              <div className="flex items-center gap-2">
                <PillButton
                  variant="muted"
                  size="sm"
                  icon={ChevronLeft}
                  disabled={activeIndex === 0}
                  data-testid="lk-guide-prev-chapter"
                  onClick={() => {
                    const prev = copy.chapters[activeIndex - 1];
                    if (prev) selectChapter(prev.id);
                  }}
                >
                  {copy.ui.prevChapter}
                </PillButton>
                <span
                  data-testid="lk-guide-chapter-counter"
                  className="lk-num min-w-[38px] text-center text-[12px] font-semibold text-[var(--lk-ink-3)]"
                >
                  {activeIndex + 1} / {copy.chapters.length}
                </span>
                <PillButton
                  variant="outline"
                  size="sm"
                  trailingIcon={ChevronRight}
                  disabled={activeIndex === copy.chapters.length - 1}
                  data-testid="lk-guide-next-chapter"
                  onClick={() => {
                    const next = copy.chapters[activeIndex + 1];
                    if (next) selectChapter(next.id);
                  }}
                >
                  {copy.ui.nextChapter}
                </PillButton>
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
