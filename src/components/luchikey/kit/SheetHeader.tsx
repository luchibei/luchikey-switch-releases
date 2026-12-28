import {
  isValidElement,
  useContext,
  type CSSProperties,
  type ReactNode,
} from "react";
import { WindowControlsContext } from "@/components/shell/AppPageHeader";
import { DRAG_REGION_ATTR, DRAG_REGION_STYLE, isMac } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { RoundBadge } from "./RoundBadge";
import type { BadgeTone, KitIcon } from "./types";

const NO_DRAG: CSSProperties = isMac()
  ? ({ WebkitAppRegion: "no-drag" } as CSSProperties)
  : {};

export interface SheetHeaderProps {
  /** 页面标题，渲染成 <h1> */
  title: ReactNode;
  /** 标题下面的一行灰字 */
  subtitle?: ReactNode;
  /** 44px 圆形图标底里的图标：图标组件，或现成的节点（如 <ToolMark />、<AppGlyph />） */
  icon?: KitIcon | ReactNode;
  /** 图标底色，默认 navy */
  tone?: BadgeTone;
  /** 加在图标底上的类（如工具色描边） */
  badgeClassName?: string;
  /** 紧跟标题的小东西（状态药丸、计数） */
  titleAddon?: ReactNode;
  /** 右边的操作；放不下时整组换到下一行 */
  actions?: ReactNode;
  className?: string;
}

// 图标组件是函数，或 forwardRef / memo 包出来的对象（带 $$typeof、不是元素）
function isIconComponent(value: unknown): value is KitIcon {
  if (typeof value === "function") return true;
  return (
    typeof value === "object" &&
    value !== null &&
    !isValidElement(value) &&
    "$$typeof" in value
  );
}

/**
 * 白纸里的页头：44px 圆形图标 + 标题（h1）+ 副标题，右边是操作。整条可以拖动窗口
 * （和上游的 AppPageHeader 一样，Tauri 只认按下的元素自身带的拖动属性，所以标题区各层都带）。
 */
export function SheetHeader({
  title,
  subtitle,
  icon,
  tone = "navy",
  badgeClassName,
  titleAddon,
  actions,
  className,
}: SheetHeaderProps) {
  const windowControls = useContext(WindowControlsContext);
  // 自绘窗口按钮时没有系统标题栏，页头要提供拖动入口
  const dragAttr = windowControls
    ? { "data-tauri-drag-region": true }
    : DRAG_REGION_ATTR;
  const badgeClass = cn("pointer-events-none", badgeClassName);
  const badge = isIconComponent(icon) ? (
    <RoundBadge icon={icon} tone={tone} size={44} className={badgeClass} />
  ) : icon != null && icon !== false ? (
    <RoundBadge tone={tone} size={44} className={badgeClass}>
      {icon}
    </RoundBadge>
  ) : null;

  return (
    <header
      {...dragAttr}
      style={DRAG_REGION_STYLE as CSSProperties}
      className={cn(
        "lk-sheet-header flex min-h-[80px] shrink-0 flex-wrap items-center gap-x-4 gap-y-3 border-b border-[var(--lk-line)] px-[30px] py-4",
        className,
      )}
    >
      <div
        {...dragAttr}
        className="flex min-w-0 flex-[1_1_220px] items-center gap-3.5"
      >
        {badge}
        <div {...dragAttr} className="min-w-0 flex-1">
          <div
            {...dragAttr}
            className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5"
          >
            <h1
              {...dragAttr}
              title={typeof title === "string" ? title : undefined}
              className="m-0 max-w-full shrink-0 truncate text-[length:calc(var(--fs-page)_+_4px)] font-extrabold leading-7 tracking-[-0.01em] text-[var(--lk-ink-1)]"
            >
              {title}
            </h1>
            {titleAddon && (
              <span className="flex shrink-0 items-center" style={NO_DRAG}>
                {titleAddon}
              </span>
            )}
          </div>
          {subtitle && (
            <p
              {...dragAttr}
              title={typeof subtitle === "string" ? subtitle : undefined}
              className="m-0 mt-px truncate text-body leading-[18px] text-[var(--lk-ink-3)]"
            >
              {subtitle}
            </p>
          )}
        </div>
      </div>
      {actions && (
        <div
          className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-2"
          style={NO_DRAG}
        >
          {actions}
        </div>
      )}
    </header>
  );
}
