import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { KitIconSlot } from "./KitIconSlot";
import type { KitIcon } from "./types";

/**
 * primary 藏青实心（一屏一个）；soft 浅蓝（「用于…」「启用」）；outline 白底描边；ghost 透明；
 * white 白色凸起胶囊（钱包栏的快捷操作）；muted 浅灰（页头的「刷新」）；link 链接色文字。
 */
export type PillVariant =
  | "primary"
  | "soft"
  | "outline"
  | "ghost"
  | "white"
  | "muted"
  | "danger"
  | "link";

/** sm 随 --h-control（紧凑 32 / 舒适 36）、md 随 --h-control + 4（紧凑 36 / 舒适 40）、lg 高 44 */
export type PillSize = "sm" | "md" | "lg";

const VARIANT_CLASS: Record<PillVariant, string> = {
  primary:
    "lk-shadow-navy bg-[var(--lk-navy)] font-bold text-[var(--lk-navy-fg)] hover:bg-[var(--lk-navy-hover)] disabled:opacity-100 disabled:bg-[var(--lk-navy-disabled-bg)] disabled:text-[var(--lk-navy-disabled-fg)] disabled:hover:bg-[var(--lk-navy-disabled-bg)]",
  soft: "bg-[var(--lk-soft)] font-bold text-[var(--lk-soft-fg)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--lk-soft-fg)_14%,transparent)] hover:bg-[var(--lk-soft-hover)]",
  outline:
    "lk-shadow-outline bg-[var(--lk-page)] font-bold text-[var(--lk-ink-1)] hover:bg-[var(--lk-fill)]",
  ghost:
    "bg-transparent font-semibold text-[var(--lk-ink-icon)] hover:bg-[var(--lk-fill)]",
  white:
    "lk-shadow-raised bg-[var(--lk-raised)] font-bold text-[var(--lk-ink-1)] hover:bg-[var(--lk-raised-hover)]",
  muted:
    "bg-[var(--lk-fill)] font-semibold text-[var(--lk-ink-icon)] hover:bg-[var(--lk-fill-hover)]",
  danger:
    "bg-[var(--lk-danger-bg)] font-bold text-[var(--lk-danger-fg)] hover:brightness-95 dark:hover:brightness-110",
  link: "bg-transparent font-bold text-[var(--lk-link)] hover:bg-[var(--lk-selected)] hover:text-[var(--lk-link-hover)]",
};

// 字号用字体角色（随「界面密度」变）：sm 辅助字、md 正文、lg 强调。字重由 VARIANT_CLASS 定
// （压过 text-strong 自带的 500）。行高写在字号后面：tailwind-merge 遇到后出现的字号类会去掉前面的行高类
const SIZE_CLASS: Record<PillSize, string> = {
  sm: "h-[var(--h-control)] gap-1.5 px-3 text-caption leading-none",
  md: "h-[calc(var(--h-control)_+_4px)] gap-1.5 px-4 text-body leading-none",
  lg: "h-11 gap-2 px-[18px] text-strong leading-none",
};

/** 带图标时左边留得窄一点，和效果图一致 */
const ICON_PAD: Record<PillSize, string> = {
  sm: "ps-2.5",
  md: "ps-3",
  lg: "ps-3.5",
};

/** 带圆形图标底时贴着左边，图标底和胶囊同心 */
const BADGE_PAD: Record<PillSize, string> = {
  sm: "gap-2 pe-3 ps-1",
  md: "gap-2 pe-3.5 ps-1",
  lg: "gap-2.5 pe-3 ps-1.5",
};

const ICON_SIZE: Record<PillSize, string> = {
  sm: "h-3.5 w-3.5",
  md: "h-4 w-4",
  lg: "h-4 w-4",
};

export interface PillButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** 默认 primary */
  variant?: PillVariant;
  /** 默认 md */
  size?: PillSize;
  /** 文字前的线性图标 */
  icon?: KitIcon;
  /** 文字前的圆形图标底（如 `<RoundBadge tone="green" icon={…} />`），给了就不显示 icon */
  badge?: ReactNode;
  /** 文字后的小图标（如 ChevronDown） */
  trailingIcon?: KitIcon;
  /** 进行中：图标换成转圈、按钮禁用、aria-busy */
  loading?: boolean;
  fullWidth?: boolean;
}

/** 胶囊按钮。ref 转给 <button>，可以直接当 Radix 的 asChild 触发器。 */
export const PillButton = forwardRef<HTMLButtonElement, PillButtonProps>(
  function PillButton(
    {
      variant = "primary",
      size = "md",
      icon,
      badge,
      trailingIcon,
      loading = false,
      fullWidth = false,
      disabled,
      type,
      className,
      children,
      ...rest
    },
    ref,
  ) {
    const lead = loading ? (
      <Loader2
        aria-hidden="true"
        className={cn(
          "lk-icon shrink-0 motion-safe:animate-spin",
          ICON_SIZE[size],
        )}
      />
    ) : (
      (badge ??
      (icon ? <KitIconSlot icon={icon} className={ICON_SIZE[size]} /> : null))
    );
    return (
      <button
        ref={ref}
        type={type ?? "button"}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        className={cn(
          // lk-pill-button：Windows 对比度主题里补边框（kit.css）
          "lk-pill-button inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-full",
          "disabled:cursor-not-allowed disabled:opacity-45",
          "motion-safe:transition-[background-color,color,box-shadow,transform] motion-safe:[transition-duration:var(--lk-dur-fast)] motion-safe:[transition-timing-function:var(--lk-ease-out)] motion-safe:enabled:active:scale-[0.97] [&[aria-haspopup]]:active:scale-100",
          SIZE_CLASS[size],
          VARIANT_CLASS[variant],
          badge && !loading ? BADGE_PAD[size] : lead ? ICON_PAD[size] : null,
          fullWidth && "w-full",
          className,
        )}
        {...rest}
      >
        {lead}
        {children}
        {trailingIcon && (
          <KitIconSlot icon={trailingIcon} className="h-3.5 w-3.5" />
        )}
      </button>
    );
  },
);
