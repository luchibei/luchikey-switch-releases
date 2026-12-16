import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { BadgeSize, BadgeTone, KitIcon } from "./types";

const SIZE_CLASS: Record<BadgeSize, string> = {
  26: "h-[26px] w-[26px]",
  28: "h-7 w-7",
  32: "h-8 w-8",
  36: "h-9 w-9",
  40: "h-10 w-10",
  44: "h-11 w-11",
};

/** 各尺寸里图标的边长，照效果图（26→14、28→16、32→17、36/40→18、44→20） */
const ICON_CLASS: Record<BadgeSize, string> = {
  26: "h-3.5 w-3.5",
  28: "h-4 w-4",
  32: "h-[17px] w-[17px]",
  36: "h-[18px] w-[18px]",
  40: "h-[18px] w-[18px]",
  44: "h-5 w-5",
};

const TONE_CLASS: Record<BadgeTone, string> = {
  blue: "bg-[var(--lk-badge-blue-bg)] text-[var(--lk-badge-blue-fg)]",
  green: "bg-[var(--lk-badge-green-bg)] text-[var(--lk-badge-green-fg)]",
  amber: "bg-[var(--lk-badge-amber-bg)] text-[var(--lk-badge-amber-fg)]",
  purple: "bg-[var(--lk-badge-purple-bg)] text-[var(--lk-badge-purple-fg)]",
  cyan: "bg-[var(--lk-badge-cyan-bg)] text-[var(--lk-badge-cyan-fg)]",
  slate: "bg-[var(--lk-badge-slate-bg)] text-[var(--lk-badge-slate-fg)]",
  navy: "bg-[var(--lk-badge-navy-bg)] text-[var(--lk-badge-navy-fg)]",
  danger: "bg-[var(--lk-danger-bg)] text-[var(--lk-danger-fg)]",
  light:
    "lk-shadow-card bg-[var(--lk-badge-light-bg)] text-[var(--lk-badge-light-fg)]",
};

export interface RoundBadgeProps
  extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  /** 默认 blue */
  tone?: BadgeTone;
  /** 边长（px），默认 32 */
  size?: BadgeSize;
  /** 图标；不给时显示 children（如首字母、AppGlyph） */
  icon?: KitIcon;
  children?: ReactNode;
}

/**
 * 圆形图标底（导航、快捷操作、指标格、页头……）。默认 aria-hidden：意思由旁边的文字说；
 * 里面放的是要读出来的内容时传 `aria-hidden={false}` 并给 aria-label。
 */
export function RoundBadge({
  tone = "blue",
  size = 32,
  icon: Icon,
  children,
  className,
  "aria-hidden": ariaHidden = true,
  ...rest
}: RoundBadgeProps) {
  return (
    <span
      data-lk-badge=""
      aria-hidden={ariaHidden}
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full",
        SIZE_CLASS[size],
        TONE_CLASS[tone],
        className,
      )}
      {...rest}
    >
      {Icon ? <Icon className={cn("lk-icon", ICON_CLASS[size])} /> : children}
    </span>
  );
}
