import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronUp,
  Globe,
  Headset,
  LogIn,
  TriangleAlert,
  WifiOff,
  X,
} from "lucide-react";
import { PillButton } from "@/components/luchikey/kit";
import { ChromePlacementContext } from "@/components/shell/AppPageHeader";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  formatSessionExpiredMessage,
  useOptionalRelayAccount,
} from "../account/RelayAccountProvider";
import { EDITION, mapEditionUrlForHost } from "@/config/editionCore";
import { settingsApi } from "@/lib/api/settings";
import type { SettingsSection } from "@/lib/navigation";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
  openDesktopGuide,
  useDesktopGuideRequest,
  type DesktopGuideChapterId,
} from "../guide";
import { useCommandPalette } from "../hub/useCommandPalette";
import { useContactSupport } from "../support/contact/ContactCenter";
import { useOpenRelayConsole } from "../useOpenRelayConsole";

const CommandPalette = lazy(() =>
  import("../hub/CommandPalette").then((m) => ({ default: m.CommandPalette })),
);
const DesktopGuideDialog = lazy(() =>
  import("../guide/DesktopGuideDialog").then((m) => ({
    default: m.DesktopGuideDialog,
  })),
);
const AnnouncementTicker = lazy(() =>
  import("../notices/AnnouncementTicker").then((m) => ({
    default: m.AnnouncementTicker,
  })),
);
import {
  MirrorOriginMenuItems,
  useMirrorOriginSwitch,
} from "./MirrorOriginMenu";
import {
  PAGE_FADE_DURATION_MS,
  SKELETON_REVEAL_DURATION_MS,
  ShellRailContext,
  WALLET_EXPANDED_WIDTH,
  WALLET_RAIL_WIDTH,
  WALLET_TOGGLE_EASING,
  animateWalletToggle,
  cancelWalletToggle,
  useCollapsedWallet,
  useNarrowWindow,
} from "./rail";
import { SettingsPane } from "./SettingsPane";
import { SHELL_FLAG_VALUE, SHELL_ROOT_PROPS } from "./shellRoot";
import { TitleStrip } from "./TitleStrip";
import { usePageScrollEdge } from "./usePageScrollEdge";
import { WalletPane, type WalletPaneProps } from "./WalletPane";
import "./shell.css";

export interface LuchiKeyShellProps extends WalletPaneProps {
  settingsSection: SettingsSection;
  onSelectSettingsSection: (section: SettingsSection) => void;
  onExitSettings: () => void;
  /** 白纸 main#content-area 的 ref（App 切页时用它把滚动位置归零） */
  mainRef: RefObject<HTMLElement>;
  /** 网关离线 / 5xx 提示条（不阻塞页面切换与设置操作） */
  gatewayBanner?: {
    error: string;
    onRetry: () => void;
    onOpenProxy: () => void;
    onDismiss: () => void;
  };
  /** 会话过期提示条（在首页之外的工具页/账号页也全局提示重新登录） */
  sessionExpiredBanner?: {
    error?: unknown;
    onSignIn: () => void;
  };
  /** 环境变量冲突警告条（由壳层与公告/离线横幅统一走优先级单槽位，避免并发压空首屏） */
  envBanner?: ReactNode;
  /** 白纸里的内容（当前页、更新提示） */
  children: ReactNode;
}

const MAX_SHALLOW_SKELETON_CHILDREN = 6;

function isReducedMotion(): boolean {
  return Boolean(
    typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
  );
}

function isSkeletonElement(el: Element): boolean {
  if (el.hasAttribute("data-lk-skeleton")) return true;
  const cls = el.classList;
  if (
    !cls.contains("motion-safe:animate-pulse") &&
    !cls.contains("animate-pulse")
  ) {
    return false;
  }
  if (cls.contains("lk-status-shape")) return false;
  if (cls.contains("h-2") && cls.contains("w-2")) return false;
  return true;
}

function isSkeletonWrapper(el: HTMLElement): boolean {
  return (
    el.hasAttribute("data-lk-skeleton-group") ||
    el.getAttribute("aria-hidden") === "true" ||
    el.getAttribute("role") === "status"
  );
}

/**
 * 浅层 O(1) 骨架匹配（B-02）：
 * 绝不对卸载/新增子树调用 `querySelectorAll`，仅检查节点自身及骨架包装容器的有限直接子节点，
 * 彻底消除虚拟滚动回收与大表格筛选时的全子树 DOM 扫描。
 */
function hasShallowSkeletonMarker(node: Node): boolean {
  if (!(node instanceof HTMLElement)) return false;
  if (isSkeletonElement(node)) return true;
  if (!isSkeletonWrapper(node)) return false;
  let child = node.firstElementChild;
  let inspected = 0;
  while (child && inspected < MAX_SHALLOW_SKELETON_CHILDREN) {
    if (isSkeletonElement(child)) return true;
    child = child.nextElementSibling;
    inspected += 1;
  }
  return false;
}

function findPageFadeTarget(stage: HTMLElement): HTMLElement {
  return (
    stage.querySelector<HTMLElement>(".lk-page-scroll") ??
    stage.querySelector<HTMLElement>(
      "[data-page-header] ~ #main-content, [data-page-header] ~ .scroll-stable",
    ) ??
    stage
  );
}

/** 挂着时给 <html> 加 data-lk-shell="on"（theme.css 的外壳规则看它），卸载时拿掉 */
function useShellFlag() {
  // 布局阶段就加上：第一帧上游控件的圆角就是外壳里的样子
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.lkShell = SHELL_FLAG_VALUE;
    return () => {
      delete root.dataset.lkShell;
    };
  }, []);
}

/**
 * LuchiKey 客户端的外壳（风格 D「卡包」）：窗口底色上，顶部 44px 标题条，左边 280px 的钱包栏
 * （进了设置换成设置目录），右边一张圆角 28 的白纸放页面（main#content-area）。
 * 窗口窄时（rail.ts）钱包栏收成 76px 的图标轨。窗口按钮在标题条里（ChromePlacementContext
 * 为 strip），页头不再放。Ctrl K（macOS ⌘K）或标题条的搜索钮打开快捷搜索（hub/）。
 */
export function LuchiKeyShell({
  settingsSection,
  onSelectSettingsSection,
  onExitSettings,
  mainRef,
  gatewayBanner,
  sessionExpiredBanner,
  envBanner,
  children,
  ...pane
}: LuchiKeyShellProps) {
  const { t } = useTranslation();
  useShellFlag();
  const narrow = useNarrowWindow();
  const [collapsed, setCollapsed] = useCollapsedWallet();
  // 窗口窄时一定收起；宽窗口里听用户的
  const rail = narrow || collapsed;
  const walletWidth = rail ? WALLET_RAIL_WIDTH : WALLET_EXPANDED_WIDTH;
  const walletRef = useRef<HTMLDivElement>(null);
  const animateFromWidthRef = useRef<number | null>(null);
  const pageStageRef = useRef<HTMLDivElement>(null);
  const pageKey = `${pane.view}:${pane.view === "settings" ? settingsSection : pane.activeApp}`;
  const prevPageKeyRef = useRef(pageKey);
  const pageFadeRef = useRef<Animation | null>(null);
  const skipSkeletonBatchRef = useRef(false);
  const inSettings = pane.view === "settings";
  const relayAccount = useOptionalRelayAccount();
  const signedIn = Boolean(relayAccount?.signedIn);
  const [tickerActiveCount, setTickerActiveCount] = useState(0);
  const [shellBannersExpanded, setShellBannersExpanded] = useState(false);
  const palette = useCommandPalette();
  const [paletteEverOpened, setPaletteEverOpened] = useState(false);
  if (palette.open && !paletteEverOpened) {
    setPaletteEverOpened(true);
  }
  const [guide, setGuide] = useState<{
    open: boolean;
    everOpened: boolean;
    chapterId: DesktopGuideChapterId;
    seq: number;
  }>({
    open: false,
    everOpened: false,
    chapterId: "overview",
    seq: 0,
  });
  useDesktopGuideRequest((chapterId) => {
    setGuide((prev) => ({
      open: true,
      everOpened: true,
      chapterId: chapterId ?? "overview",
      seq: prev.seq + 1,
    }));
  });
  const openConsole = useOpenRelayConsole();
  const relayOrigin =
    relayAccount?.status?.effectiveOrigin ?? relayAccount?.status?.host;
  const openVideoTutorial = useCallback(() => {
    const url = mapEditionUrlForHost(EDITION.videoTutorialUrl, relayOrigin);
    settingsApi.openExternal(url).catch(() => {
      toast.error(t("luchikey.hub.videoOpenFailed", { url }));
    });
  }, [relayOrigin, t]);
  const contact = useContactSupport();
  usePageScrollEdge();

  // 壳层顶部横幅优先级单槽位（同屏默认仅展示最高优先级 1 条 +「更多」展开），避免多条横幅并发挤空首屏
  type ShellBannerId = "gateway" | "session" | "env" | "ticker";
  const showSessionBanner =
    !inSettings && pane.view !== "lkHome" && Boolean(sessionExpiredBanner);
  const activeShellBanners: ShellBannerId[] = [];
  if (!inSettings) {
    if (gatewayBanner) activeShellBanners.push("gateway");
    if (showSessionBanner) activeShellBanners.push("session");
    if (envBanner) activeShellBanners.push("env");
    if (signedIn && tickerActiveCount > 0) activeShellBanners.push("ticker");
  }
  const hiddenShellBannerCount = Math.max(0, activeShellBanners.length - 1);
  const primaryShellBanner = activeShellBanners[0] ?? null;
  const isShellBannerVisible = (id: ShellBannerId) =>
    shellBannersExpanded || primaryShellBanner === id;

  useEffect(() => {
    if (hiddenShellBannerCount === 0 && shellBannersExpanded) {
      setShellBannersExpanded(false);
    }
  }, [hiddenShellBannerCount, shellBannersExpanded]);

  // 手动收起/展开钱包栏时执行 200ms 纯合成层盖板过渡；拖窗口自动收起则直接到位并清理旧动画
  useLayoutEffect(() => {
    const fromWidth = animateFromWidthRef.current;
    animateFromWidthRef.current = null;
    if (fromWidth === null) {
      cancelWalletToggle();
      return;
    }
    if (walletRef.current) {
      animateWalletToggle(
        walletRef.current,
        mainRef.current,
        fromWidth,
        walletWidth,
      );
    }
  }, [mainRef, walletWidth]);

  // 白纸主区切页：淡入下沉至 .lk-page-scroll（opacity 0→1 + translate3d(0,4px,0)→0、140ms），
  // 保持 80px SheetHeader 稳态零闪烁，不影响冷启首帧并自动遵循 prefers-reduced-motion
  useLayoutEffect(() => {
    if (prevPageKeyRef.current === pageKey) return;
    prevPageKeyRef.current = pageKey;
    skipSkeletonBatchRef.current = true;
    queueMicrotask(() => {
      skipSkeletonBatchRef.current = false;
    });
    const stage = pageStageRef.current;
    pageFadeRef.current?.cancel();
    pageFadeRef.current = null;
    if (!stage || isReducedMotion()) {
      return;
    }
    const target = findPageFadeTarget(stage);
    if (typeof target.animate !== "function") {
      return;
    }
    const animation = target.animate(
      [
        { opacity: 0, transform: "translate3d(0, 4px, 0)" },
        { opacity: 1, transform: "translate3d(0, 0, 0)" },
      ],
      {
        duration: PAGE_FADE_DURATION_MS,
        easing: WALLET_TOGGLE_EASING,
      },
    );
    pageFadeRef.current = animation;
    const clear = () => {
      if (pageFadeRef.current === animation) pageFadeRef.current = null;
    };
    animation.onfinish = clear;
    animation.oncancel = clear;
  }, [pageKey]);

  // 骨架切真实数据：同容器内骨架节点卸载并换入真实内容时补 160ms opacity: 0.65→1 轻量交融
  useEffect(() => {
    const stage = pageStageRef.current;
    if (!stage || typeof MutationObserver === "undefined") return;
    const running = new Set<Animation>();
    const observer = new MutationObserver((records) => {
      if (skipSkeletonBatchRef.current) {
        skipSkeletonBatchRef.current = false;
        return;
      }
      if (isReducedMotion()) return;
      // 仅收集本批次确实有真实元素插入的容器：纯卸载（如虚拟滚动/关浮层）直接 O(1) 返回
      const addedTargets = new Set<Node>();
      for (const record of records) {
        const addedNodes = record.addedNodes;
        for (let i = 0; i < addedNodes.length; i += 1) {
          const added = addedNodes[i];
          if (
            added instanceof HTMLElement &&
            added.getAttribute("aria-hidden") !== "true"
          ) {
            addedTargets.add(record.target);
            break;
          }
        }
      }
      if (addedTargets.size === 0) return;

      const skeletonTargets = new Set<Node>();
      for (const record of records) {
        if (
          record.removedNodes.length === 0 ||
          !addedTargets.has(record.target)
        ) {
          continue;
        }
        const removedNodes = record.removedNodes;
        for (let i = 0; i < removedNodes.length; i += 1) {
          if (hasShallowSkeletonMarker(removedNodes[i])) {
            skeletonTargets.add(record.target);
            break;
          }
        }
      }
      if (skeletonTargets.size === 0) return;
      const toReveal = new Set<HTMLElement>();
      for (const record of records) {
        if (
          record.addedNodes.length === 0 ||
          !skeletonTargets.has(record.target)
        ) {
          continue;
        }
        const addedNodes = record.addedNodes;
        for (let i = 0; i < addedNodes.length; i += 1) {
          const added = addedNodes[i];
          if (!(added instanceof HTMLElement)) continue;
          if (added.getAttribute("aria-hidden") === "true") continue;
          if (hasShallowSkeletonMarker(added)) continue;
          toReveal.add(added);
        }
      }
      for (const el of toReveal) {
        if (typeof el.animate !== "function") continue;
        const anim = el.animate([{ opacity: 0.65 }, { opacity: 1 }], {
          duration: SKELETON_REVEAL_DURATION_MS,
          easing: WALLET_TOGGLE_EASING,
        });
        running.add(anim);
        const done = () => running.delete(anim);
        anim.onfinish = done;
        anim.oncancel = done;
      }
    });
    observer.observe(stage, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      for (const anim of running) {
        anim.cancel();
      }
      running.clear();
    };
  }, []);

  useEffect(
    () => () => {
      cancelWalletToggle();
      pageFadeRef.current?.cancel();
      pageFadeRef.current = null;
    },
    [],
  );

  return (
    <ChromePlacementContext.Provider value="strip">
      <ShellRailContext.Provider value={rail}>
        <div
          {...SHELL_ROOT_PROPS}
          className="lk-window relative flex h-screen flex-col overflow-hidden text-fg-1 selection:bg-[color-mix(in_srgb,var(--action-bg)_25%,transparent)]"
        >
          {/* 跳到白纸：上游的跳转目标 #main-content 只有部分页面有，白纸每页都在 */}
          <a
            href="#content-area"
            className="lk-shadow-raised absolute -start-[999px] top-2 z-10 rounded-full bg-[var(--lk-raised)] px-3 py-1.5 text-caption text-[var(--lk-ink-1)] focus:start-2"
          >
            {t("nav.skipToContent")}
          </a>
          <TitleStrip
            inSettings={inSettings}
            isStatusPage={pane.view === "lkStatus"}
            onOpenSettings={() => pane.onSelectPage("settings")}
            onOpenAccount={() => pane.onSelectPage("lkAccount")}
            onOpenInvoices={() => pane.onSelectPage("lkInvoices")}
            onOpenStatus={() => pane.onSelectPage("lkStatus")}
            onOpenSearch={palette.show}
            onOpenGuide={() => openDesktopGuide()}
            gatewayOffline={Boolean(gatewayBanner)}
            walletToggle={
              narrow
                ? undefined
                : {
                    collapsed,
                    onToggle: () => {
                      animateFromWidthRef.current = walletWidth;
                      setCollapsed(!collapsed);
                    },
                  }
            }
          />
          <div className="flex min-h-0 flex-1 gap-3 pb-4 pe-4 ps-4 pt-2">
            <div
              ref={walletRef}
              data-rail={rail ? "" : undefined}
              className={cn(
                "lk-on-window flex shrink-0 flex-col",
                rail ? "w-[76px]" : "w-[280px]",
              )}
            >
              {inSettings ? (
                <SettingsPane
                  settingsSection={settingsSection}
                  onSelectSettingsSection={onSelectSettingsSection}
                  onExitSettings={onExitSettings}
                />
              ) : (
                <WalletPane {...pane} />
              )}
            </div>
            <main
              ref={mainRef}
              id="content-area"
              // 跳转链接能把焦点放进来；鼠标点白纸时不画焦点框
              tabIndex={-1}
              className="lk-sheet relative isolate flex min-w-0 flex-1 flex-col overflow-hidden focus:outline-none"
            >
              {!inSettings && (
                <div
                  data-testid="lk-shell-banner-slot"
                  className="flex shrink-0 flex-col"
                >
                  {gatewayBanner && isShellBannerVisible("gateway") && (
                    <div
                      role="status"
                      data-testid="lk-gateway-offline-banner"
                      className="mx-5 mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[color-mix(in_srgb,var(--lk-status-warn-dot)_32%,transparent)] bg-[var(--lk-status-warn-bg)] px-3.5 py-2 text-[var(--lk-status-warn-fg)]"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <WifiOff
                          className="h-4 w-4 shrink-0"
                          aria-hidden="true"
                        />
                        <span
                          title={gatewayBanner.error}
                          className="min-w-0 truncate text-[12.5px] font-medium"
                        >
                          {gatewayBanner.error}
                        </span>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <OfflineMirrorButton />
                        <PillButton
                          size="sm"
                          variant="outline"
                          onClick={gatewayBanner.onOpenProxy}
                        >
                          {t("luchikey.nav.checkProxy")}
                        </PillButton>
                        <PillButton
                          size="sm"
                          variant="outline"
                          onClick={gatewayBanner.onRetry}
                        >
                          {t("luchikey.home.retry")}
                        </PillButton>
                        <PillButton
                          size="sm"
                          variant="outline"
                          icon={Headset}
                          onClick={() =>
                            contact.open({
                              topic: t(
                                "luchikey.contact.topics.gatewayOffline",
                              ),
                              detail: gatewayBanner.error,
                            })
                          }
                        >
                          {t("luchikey.contact.link")}
                        </PillButton>
                        <button
                          type="button"
                          aria-label={t("luchikey.nav.dismissNotice")}
                          onClick={gatewayBanner.onDismiss}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-full text-current opacity-80 motion-safe:transition-colors hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  )}
                  {showSessionBanner &&
                    sessionExpiredBanner &&
                    isShellBannerVisible("session") && (
                      <div
                        role="status"
                        data-testid="lk-session-expired-banner"
                        className="mx-5 mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[color-mix(in_srgb,var(--lk-status-warn-dot)_32%,transparent)] bg-[var(--lk-status-warn-bg)] px-3.5 py-2 text-[var(--lk-status-warn-fg)]"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <TriangleAlert
                            className="h-4 w-4 shrink-0"
                            aria-hidden="true"
                          />
                          <span
                            title={formatSessionExpiredMessage(
                              t,
                              sessionExpiredBanner.error,
                            )}
                            className="min-w-0 truncate text-[12.5px] font-medium"
                          >
                            {formatSessionExpiredMessage(
                              t,
                              sessionExpiredBanner.error,
                            )}
                          </span>
                        </div>
                        <PillButton
                          size="sm"
                          icon={LogIn}
                          onClick={sessionExpiredBanner.onSignIn}
                        >
                          {t("luchikey.home.reSignIn")}
                        </PillButton>
                      </div>
                    )}
                  {envBanner && isShellBannerVisible("env") && (
                    <div
                      data-testid="lk-shell-env-banner"
                      className="mx-5 mt-3 overflow-hidden rounded-[14px]"
                    >
                      {envBanner}
                    </div>
                  )}
                  <div
                    data-lk-ticker-slot=""
                    className="lk-ticker-slot mx-5 shrink-0"
                  >
                    <div className="min-h-0 overflow-hidden">
                      {signedIn && (
                        <Suspense fallback={null}>
                          <AnnouncementTicker
                            suppressed={
                              !shellBannersExpanded &&
                              primaryShellBanner !== null &&
                              primaryShellBanner !== "ticker"
                            }
                            onActiveCountChange={setTickerActiveCount}
                          />
                        </Suspense>
                      )}
                    </div>
                  </div>
                  {hiddenShellBannerCount > 0 && (
                    <div className="mx-5 mt-1.5 flex items-center">
                      <PillButton
                        variant="link"
                        size="sm"
                        data-testid="lk-shell-banner-more"
                        aria-expanded={shellBannersExpanded}
                        trailingIcon={
                          shellBannersExpanded ? ChevronUp : ChevronDown
                        }
                        className="px-1 text-[12px]"
                        onClick={() => setShellBannersExpanded((prev) => !prev)}
                      >
                        {shellBannersExpanded
                          ? t("luchikey.shell.collapseBanners", {
                              defaultValue: "收起提示",
                            })
                          : t("luchikey.shell.moreBanners", {
                              count: hiddenShellBannerCount,
                              defaultValue: `还有 ${hiddenShellBannerCount} 条提示`,
                            })}
                      </PillButton>
                    </div>
                  )}
                </div>
              )}
              <div
                ref={pageStageRef}
                data-lk-page-stage=""
                className="flex min-h-0 flex-1 flex-col"
              >
                {children}
              </div>
            </main>
          </div>
          {(palette.open || paletteEverOpened) && (
            <Suspense fallback={null}>
              <CommandPalette
                open={palette.open}
                onOpenChange={palette.setOpen}
                onNavigate={pane.onSelectPage}
                onSelectApp={pane.onSelectApp}
                onSelectSettingsSection={onSelectSettingsSection}
                visibleApps={pane.visibleApps}
              />
            </Suspense>
          )}
          {(guide.open || guide.everOpened) && (
            <Suspense fallback={null}>
              <DesktopGuideDialog
                open={guide.open}
                onOpenChange={(nextOpen) =>
                  setGuide((prev) => ({ ...prev, open: nextOpen }))
                }
                chapterId={guide.chapterId}
                requestSeq={guide.seq}
                onNavigatePage={(page) => pane.onSelectPage(page)}
                onOpenSettingsSection={(section) =>
                  onSelectSettingsSection(section)
                }
                onOpenSearch={() => palette.setOpen(true)}
                onOpenWebTutorial={() => void openConsole("tutorial")}
                onOpenVideoTutorial={openVideoTutorial}
              />
            </Suspense>
          )}
        </div>
      </ShellRailContext.Provider>
    </ChromePlacementContext.Provider>
  );
}

/** 网关离线横幅内的一键镜像线路切换下拉，让用户在当前域名受阻时直接自救 */
function OfflineMirrorButton() {
  const { t } = useTranslation();
  const {
    availableOrigins,
    preferredOrigin,
    effectiveOrigin,
    switching,
    selectMirror,
  } = useMirrorOriginSwitch(true);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <PillButton
          size="sm"
          variant="primary"
          icon={Globe}
          trailingIcon={ChevronDown}
          disabled={switching}
          data-testid="lk-offline-switch-mirror"
        >
          {t("luchikey.shell.switchMirrorAction")}
        </PillButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[220px]">
        <MirrorOriginMenuItems
          availableOrigins={availableOrigins}
          preferredOrigin={preferredOrigin}
          effectiveOrigin={effectiveOrigin}
          switching={switching}
          onSelect={(target) => void selectMirror(target)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
