import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import {
  DRAG_REGION_ATTR,
  DRAG_REGION_ENABLED,
  DRAG_REGION_STYLE,
  isMac,
  isWindows,
} from "@/lib/platform";
import { cn } from "@/lib/utils";

/** 由外壳提供：Linux 自绘窗口按钮要接在每一屏页头的最右端。 */
export const WindowControlsContext = createContext<ReactNode>(null);

/**
 * 窗口按钮放在哪（LuchiKey 版）：header 是上游的做法，接在每一屏页头的最右端；strip 是
 * LuchiKey 外壳顶上的标题条，按钮在标题条里——页头不再放按钮，弹窗遮罩上复刻的那组画在窗口
 * 右上角、标题条的高度里，抽屉从标题条下沿开始。
 */
export type ChromePlacement = "header" | "strip";
export const ChromePlacementContext = createContext<ChromePlacement>("header");

/**
 * LuchiKey 外壳开着（窗口按钮在外壳的标题条上）。上游页面只在外壳里加的东西（接入工具页的
 * 供应商小标题、「添加自定义供应商」虚线行……）看这个，不看 LUCHIKEY_SHELL_ENABLED：
 * 测试里外壳关着，给一个 strip 的 ChromePlacementContext 就能测到。
 */
export function useInLuchiKeyShell(): boolean {
  return useContext(ChromePlacementContext) === "strip";
}

/**
 * LuchiKey 外壳：给页头标题后面加一个东西（用量页的「账户用量 / 本机统计」切换）。外面的页面
 * 包一层 Provider 就行，上游页面不用改；外壳关着时不显示。
 */
export const ShellHeaderAddonContext = createContext<ReactNode>(null);

/**
 * Windows 的窗口按钮照系统的画（HIG windows.md：自绘的窗口按钮要和系统的一模一样）：
 * 46×44、方角、三颗连成一片，关闭钮贴着窗口右上角。Linux 的应用内按钮保持原样。
 */
const WINDOWS_CAPTION = isWindows();

/**
 * LuchiKey 外壳的标题条：高度，和窗口按钮离窗口右缘的距离（遮罩上复刻的那组照这两个数摆）——
 * Windows 贴边（0），Linux 的应用内按钮离 6；没有应用内窗口按钮时（macOS）标题条右端留 endPadding。
 */
export const TITLE_STRIP = {
  height: 44,
  controlsInset: WINDOWS_CAPTION ? 0 : 6,
  endPadding: 6,
} as const;

/**
 * 标题条里那组窗口按钮外层的标记；遮罩上复刻的一份带同一个，样式（按钮尺寸）跟着一起走。
 * Windows 上多一个 data-caption="windows"：shell.css 照系统的窗口按钮画。
 */
export const STRIP_CONTROLS_ATTR = {
  "data-window-controls": "strip",
  "data-caption": WINDOWS_CAPTION ? "windows" : undefined,
} as const;

/** 外壳用：一次给出窗口按钮（没有应用内按钮时为 null）和它们放在哪 */
export function WindowChromeProvider({
  controls,
  placement,
  children,
}: {
  controls: ReactNode;
  placement: ChromePlacement;
  children: ReactNode;
}) {
  return (
    <WindowControlsContext.Provider value={controls}>
      <ChromePlacementContext.Provider value={placement}>
        {children}
      </ChromePlacementContext.Provider>
    </WindowControlsContext.Provider>
  );
}

const NO_DRAG: React.CSSProperties = isMac()
  ? ({ WebkitAppRegion: "no-drag" } as React.CSSProperties)
  : {};
const PAGE_HEADER_HEIGHT = 52;

interface AppPageHeaderProps {
  /** 标题前的可操作元素（二级页的返回按钮）；和 icon 二选一 */
  leading?: ReactNode;
  icon?: ReactNode;
  title: ReactNode;
  /** 应用页用 16px 的名字 + 13px 的页面名；全局页和设置用 18px 的页面标题 */
  variant?: "app" | "page";
  /** 应用页的页面名（如「供应商」），灰字跟在应用名后面 */
  subtitle?: ReactNode;
  /** 标题后面的「?」、Beta 徽标、计数等 */
  titleExtra?: ReactNode;
  /** 右侧操作区：主按钮放最后一个、⋯ 放它后面 */
  actions?: ReactNode;
  /** 标题可能很长（如会话阅读页的会话名）：标题占满剩余宽度，放不下就截断 */
  truncateTitle?: boolean;
  /** LuchiKey 外壳里标题下面的一行小字（接入工具页的「接入工具」）；外壳关着时不显示 */
  shellSubtitle?: ReactNode;
  className?: string;
}

/**
 * 内容区页头：高 52，整条可拖动窗口，左边是图标 + 标题，右边是操作。
 */
export function AppPageHeader({
  leading,
  icon,
  title,
  variant = "page",
  subtitle,
  titleExtra,
  actions,
  truncateTitle = false,
  shellSubtitle,
  className,
}: AppPageHeaderProps) {
  const windowControls = useContext(WindowControlsContext);
  const inShell = useInLuchiKeyShell();
  // LuchiKey 外壳里窗口按钮在标题条上，页头只放标题和操作
  const controlsInHeader = inShell ? null : windowControls;
  const stackedSubtitle = inShell ? shellSubtitle : undefined;
  const shellAddon = useContext(ShellHeaderAddonContext);
  // 只放在页面级的页头上：同一页里的全屏面板、抽屉（variant="app"）不跟着放
  const addon = inShell && variant === "page" ? shellAddon : null;
  // 自绘窗口按钮启用时没有系统标题栏，页头必须同时提供拖动入口。
  const dragRegionAttr = windowControls
    ? { "data-tauri-drag-region": true }
    : DRAG_REGION_ATTR;
  const titleLine = (
    <>
      <h1
        {...dragRegionAttr}
        className={cn(
          "m-0 whitespace-nowrap",
          variant === "app" ? "text-title" : "text-page",
          truncateTitle && "min-w-0 truncate",
        )}
      >
        {title}
      </h1>
      {(subtitle || titleExtra || addon) && (
        <div className="flex min-w-0 items-center gap-1" style={NO_DRAG}>
          {subtitle && (
            <span className="whitespace-nowrap text-body text-fg-3">
              {subtitle}
            </span>
          )}
          {titleExtra}
          {addon && <span className="ms-2 flex shrink-0">{addon}</span>}
        </div>
      )}
    </>
  );
  return (
    <header
      data-page-header=""
      className={cn(
        "flex h-[52px] shrink-0 items-center gap-5 border-b border-border pe-4 ps-6",
        className,
      )}
      {...dragRegionAttr}
      style={DRAG_REGION_STYLE as React.CSSProperties}
    >
      {/* Tauri 只认按下的元素自身带拖动属性：标题区、标题、占位条都要带，整条才能拖窗口 */}
      <div
        {...dragRegionAttr}
        className={cn(
          "flex min-w-0 items-center gap-2.5",
          truncateTitle ? "flex-1" : "shrink-0",
        )}
      >
        {leading && (
          <span className="-ms-2 flex shrink-0 items-center" style={NO_DRAG}>
            {leading}
          </span>
        )}
        {icon && (
          <span
            aria-hidden="true"
            className="pointer-events-none flex h-[22px] w-[22px] shrink-0 items-center justify-center text-fg-1"
          >
            {icon}
          </span>
        )}
        {stackedSubtitle ? (
          // 外壳里：标题一行（连同后面的状态胶囊），下面一行小字
          <div {...dragRegionAttr} className="flex min-w-0 flex-1 flex-col">
            <div
              {...dragRegionAttr}
              className="flex min-w-0 items-center gap-2.5"
            >
              {titleLine}
            </div>
            <p
              {...dragRegionAttr}
              className="m-0 truncate text-[13px] leading-[18px] text-[var(--lk-ink-3)]"
            >
              {stackedSubtitle}
            </p>
          </div>
        ) : (
          titleLine
        )}
      </div>
      {!truncateTitle && <div {...dragRegionAttr} className="flex-1" />}
      {actions && (
        <div
          className="flex min-w-0 shrink items-center justify-end gap-2"
          style={NO_DRAG}
        >
          {actions}
        </div>
      )}
      {controlsInHeader && (
        <div className="flex shrink-0 items-center gap-1" style={NO_DRAG}>
          {controlsInHeader}
        </div>
      )}
    </header>
  );
}

/**
 * 页头下沿离窗口顶部多远。页头上方可能有环境变量警告条，得量实际位置，
 * 遮罩上复刻的窗口按钮才能和页头里的对齐。
 */
export function usePageHeaderBottom() {
  const [bottom, setBottom] = useState(PAGE_HEADER_HEIGHT);
  useLayoutEffect(() => {
    const header = document.querySelector("#content-area header");
    const measured = header?.getBoundingClientRect().bottom;
    if (measured) setBottom(measured);
  }, []);
  return bottom;
}

/**
 * 模态遮罩的子元素：遮罩盖住了页头，这一条铺到页头下沿，弹窗打开时照样能拖窗口，
 * 页头最右端的窗口按钮也在这里再放一份。
 * 放在遮罩里才收得到指针事件（Radix 把遮罩外的 body 设成 pointer-events: none），
 * 也自然排在弹窗内容下面。
 * LuchiKey 外壳（placement 为 strip）里铺的是顶上的标题条，按钮摆在标题条里同样的位置。
 */
export function ModalDragStrip() {
  const windowControls = useContext(WindowControlsContext);
  const inStrip = useContext(ChromePlacementContext) === "strip";
  const headerBottom = usePageHeaderBottom();
  if (!windowControls && !DRAG_REGION_ENABLED) return null;
  return (
    <div
      data-tauri-drag-region
      className="absolute inset-x-0 top-0"
      style={{
        height: inStrip ? TITLE_STRIP.height : headerBottom,
        ...DRAG_REGION_STYLE,
      }}
      // 不让 pointerdown 冒到 document：「点遮罩就关」的弹窗不能一拖窗口就关掉
      onPointerDown={(event) => event.stopPropagation()}
      // 同理不让焦点跑到遮罩里：焦点离开弹窗也算「点外面」
      onMouseDown={(event) => event.preventDefault()}
    >
      {windowControls &&
        (inStrip ? (
          // 和标题条里那组离右缘同样远、同样的按钮尺寸，半透明遮罩下不会有重影。
          // 只有 Windows / Linux 有应用内窗口按钮，那里没有原生拖拽 CSS，不用 no-drag
          <div
            {...STRIP_CONTROLS_ATTR}
            className="absolute inset-y-0 flex items-center gap-1"
            style={{ insetInlineEnd: TITLE_STRIP.controlsInset }}
          >
            {windowControls}
          </div>
        ) : (
          // 让开页头 1px 下边框，和页头里的按钮严丝合缝，不然半透明遮罩下会有重影
          <div
            className="absolute bottom-px end-4 flex items-center gap-1"
            style={{ height: PAGE_HEADER_HEIGHT - 1, ...NO_DRAG }}
          >
            {windowControls}
          </div>
        ))}
    </div>
  );
}
