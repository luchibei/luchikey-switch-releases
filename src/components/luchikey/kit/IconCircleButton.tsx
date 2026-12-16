import { forwardRef, type ButtonHTMLAttributes } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { KitIconSlot } from "./KitIconSlot";
import type { KitIcon } from "./types";

/**
 * outline 白底细描边（列表行里的复制、⋯）；soft 浅灰底（页头的搜索、⋯）；ghost 透明；
 * white 白色凸起（标题条的设置）；primary 藏青。
 */
export type IconCircleVariant =
  | "outline"
  | "soft"
  | "ghost"
  | "white"
  | "primary";

export type IconCircleSize = 32 | 36 | 44;

const VARIANT_CLASS: Record<IconCircleVariant, string> = {
  outline:
    "lk-shadow-hairline bg-[var(--lk-page)] text-[var(--lk-ink-icon)] hover:bg-[var(--lk-fill)]",
  soft: "bg-[var(--lk-fill)] text-[var(--lk-ink-icon)] hover:bg-[var(--lk-fill-hover)]",
  ghost: "bg-transparent text-[var(--lk-ink-icon)] hover:bg-[var(--lk-fill)]",
  white:
    "lk-shadow-chip bg-[var(--lk-raised)] text-[var(--lk-ink-icon)] hover:bg-[var(--lk-raised-hover)]",
  primary:
    "lk-shadow-navy bg-[var(--lk-navy)] text-[var(--lk-navy-fg)] hover:bg-[var(--lk-navy-hover)]",
};

const SIZE_CLASS: Record<IconCircleSize, string> = {
  32: "h-8 w-8",
  36: "h-9 w-9",
  44: "h-11 w-11",
};

const ICON_CLASS: Record<IconCircleSize, string> = {
  32: "h-[15px] w-[15px]",
  36: "h-4 w-4",
  44: "h-[18px] w-[18px]",
};

export interface IconCircleButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  /** 只有图标的按钮必须有名字（读屏读它；也用作 title，鼠标悬停能看到） */
  "aria-label": string;
  icon: KitIcon;
  /** 默认 outline */
  variant?: IconCircleVariant;
  /** 边长（px），默认 36 */
  size?: IconCircleSize;
  loading?: boolean;
}

/** 圆形图标按钮。ref 转给 <button>，可以直接当 Radix 的 asChild 触发器。 */
export const IconCircleButton = forwardRef<
  HTMLButtonElement,
  IconCircleButtonProps
>(function IconCircleButton(
  {
    icon,
    variant = "outline",
    size = 36,
    loading = false,
    disabled,
    type,
    title,
    className,
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type ?? "button"}
      title={title ?? rest["aria-label"]}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        // lk-pill-button：Windows 对比度主题里补边框（kit.css）
        "lk-pill-button inline-flex shrink-0 items-center justify-center rounded-full",
        "disabled:cursor-not-allowed disabled:opacity-45",
        "motion-safe:transition-[background-color,color,box-shadow,transform] motion-safe:duration-150 motion-safe:active:scale-[0.94] [&[aria-haspopup]]:active:scale-100",
        SIZE_CLASS[size],
        VARIANT_CLASS[variant],
        className,
      )}
      {...rest}
    >
      {loading ? (
        <Loader2
          aria-hidden="true"
          className={cn("lk-icon motion-safe:animate-spin", ICON_CLASS[size])}
        />
      ) : (
        <KitIconSlot icon={icon} className={ICON_CLASS[size]} />
      )}
    </button>
  );
});
