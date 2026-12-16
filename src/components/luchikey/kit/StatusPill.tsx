import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { KitIconSlot } from "./KitIconSlot";
import type { KitIcon, StatusTone } from "./types";

const PILL_CLASS: Record<StatusTone, string> = {
  ok: "bg-[var(--lk-status-ok-bg)] text-[var(--lk-status-ok-fg)]",
  exhausted:
    "bg-[var(--lk-status-exhausted-bg)] text-[var(--lk-status-exhausted-fg)]",
  warn: "bg-[var(--lk-status-warn-bg)] text-[var(--lk-status-warn-fg)]",
  off: "bg-[var(--lk-status-off-bg)] text-[var(--lk-status-off-fg)]",
  info: "bg-[var(--lk-status-info-bg)] text-[var(--lk-status-info-fg)]",
  cyan: "bg-[var(--lk-status-cyan-bg)] text-[var(--lk-status-cyan-fg)]",
};

const TEXT_CLASS: Record<StatusTone, string> = {
  ok: "text-[var(--lk-status-ok-fg)]",
  exhausted: "text-[var(--lk-status-exhausted-fg)]",
  warn: "text-[var(--lk-status-warn-fg)]",
  off: "text-[var(--lk-status-off-fg)]",
  info: "text-[var(--lk-status-info-fg)]",
  cyan: "text-[var(--lk-status-cyan-fg)]",
};

const DOT_CLASS: Record<StatusTone, string> = {
  ok: "bg-[var(--lk-status-ok-dot)]",
  exhausted: "bg-[var(--lk-status-exhausted-dot)]",
  warn: "bg-[var(--lk-status-warn-dot)]",
  // 「未配置 / 已停用」画成空心圈：和实心点的状态一眼分得开
  off: "border-[1.5px] border-[var(--lk-status-off-dot)] bg-transparent",
  info: "bg-[var(--lk-status-info-dot)]",
  cyan: "bg-[var(--lk-status-cyan-dot)]",
};

export type StatusPillVariant = "pill" | "text";
export type StatusPillSize = "sm" | "md";

// 字号用字体角色（随「界面密度」变）；字重统一由下面的 font-bold 定
const SIZE_CLASS: Record<StatusPillSize, string> = {
  sm: "h-[22px] gap-1 pe-2 ps-[7px] text-badge",
  md: "h-6 gap-[5px] pe-[9px] ps-2 text-caption",
};

export interface StatusPillProps
  extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  tone: StatusTone;
  /** 状态文字（必须有：颜色只是辅助） */
  children: ReactNode;
  /** 换掉前面的圆点（如额度用完的感叹号） */
  icon?: KitIcon;
  /** 不要前面的圆点，默认显示 */
  dot?: boolean;
  /** pill：带底色的药丸；text：只有彩色文字和圆点（工具卡上的状态行） */
  variant?: StatusPillVariant;
  /** 药丸的高度：sm 22、md 24（默认） */
  size?: StatusPillSize;
}

/** 状态：正常 / 额度用完 / 提醒 / 未配置 / 官方 / 中转站…… */
export function StatusPill({
  tone,
  children,
  icon,
  dot = true,
  variant = "pill",
  size = "md",
  className,
  ...rest
}: StatusPillProps) {
  const lead = icon ? (
    <KitIconSlot icon={icon} className="h-[13px] w-[13px]" />
  ) : dot ? (
    <span
      aria-hidden="true"
      className={cn(
        "shrink-0 rounded-full",
        variant === "text" ? "h-[7px] w-[7px]" : "h-1.5 w-1.5",
        DOT_CLASS[tone],
      )}
    />
  ) : null;
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center whitespace-nowrap",
        variant === "pill"
          ? cn("rounded-full font-bold", SIZE_CLASS[size], PILL_CLASS[tone])
          : cn(
              "gap-1.5 text-caption font-semibold leading-[18px]",
              TEXT_CLASS[tone],
            ),
        className,
      )}
      {...rest}
    >
      {lead}
      <span className="truncate">{children}</span>
    </span>
  );
}
