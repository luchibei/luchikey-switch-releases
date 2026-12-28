import { useId } from "react";
import { Gift } from "lucide-react";
import {
  RoundBadge,
  type BadgeTone,
  type KitIcon,
} from "@/components/luchikey/kit";
import { HoverTip } from "@/components/ui/hover-tip";
import { cn } from "@/lib/utils";
import { ariaShortcut, shortcutLabel } from "../hub/useCommandPalette";
import { useShellRail } from "./rail";

export interface NavPillProps {
  label: string;
  icon: KitIcon;
  /** 圆形图标底的色调 */
  tone: BadgeTone;
  current: boolean;
  onClick: () => void;
  /** 行尾的计数（如账号里有几把 Key）：看得见；读屏读 hint */
  count?: number;
  /** 补充说明，读屏作为描述读出（如「共 2 把」「有新版本」） */
  hint?: string;
  /** 行尾的小蓝点（有新东西，如新版本）：意思写在 hint 里，悬停也能看到 */
  dot?: boolean;
  /** 小点色调：ok（默认绿）或 danger（红，用于工单未读） */
  dotTone?: "ok" | "danger";
  /** 行尾待抽奖次数（显示礼物图标与次数） */
  draws?: number;
  /** 当前处于此入口的子页（高亮相邻父级，aria-current="true"） */
  parentOfCurrent?: boolean;
  /** 全局快捷键（如 "1".."6"） */
  shortcut?: string;
}

/**
 * 钱包栏和设置目录里的导航大胶囊：彩色圆形图标 + 名字；当前页是藏青实心胶囊。
 * 名字放在 aria-label 里：行尾有计数时读屏和冒烟脚本按名字找到的仍是「API Key」，计数作为描述。
 * 图标轨里只剩图标（计数和小蓝点挂在右上角），名字在右边的悬停提示里。
 */
export function NavPill({
  label,
  icon,
  tone,
  current,
  onClick,
  count,
  hint,
  dot = false,
  dotTone,
  draws,
  parentOfCurrent = false,
  shortcut,
}: NavPillProps) {
  const hintId = useId();
  const rail = useShellRail();
  // 当前页是藏青胶囊（深色下浅底 #e9edfa）：红点与绿点放上去对比度不够，均补 --lk-navy-fg 高对比描边环，默认蓝点改用胶囊文字色
  const dotFill =
    dotTone === "danger"
      ? current
        ? "bg-[var(--lk-danger)] ring-2 ring-[color:var(--lk-navy-fg)]"
        : "bg-[var(--lk-danger)]"
      : dotTone === "ok"
        ? current
          ? "bg-success ring-2 ring-[color:var(--lk-navy-fg)]"
          : "bg-success"
        : current
          ? "bg-[var(--lk-navy-fg)]"
          : "bg-[var(--lk-new-dot)]";
  const hintText = hint && (
    <span id={hintId} className="sr-only">
      {hint}
    </span>
  );

  const baseTip = hint ? `${label} · ${hint}` : label;
  const railTip = shortcut
    ? `${baseTip} · ${shortcutLabel(shortcut)}`
    : baseTip;
  const fullTip =
    [hint, shortcut ? shortcutLabel(shortcut) : undefined]
      .filter(Boolean)
      .join(" · ") || undefined;
  const ariaCurrent = current ? (parentOfCurrent ? "true" : "page") : undefined;
  const keyShortcut = shortcut ? ariaShortcut(shortcut) : undefined;

  if (rail) {
    return (
      <HoverTip content={railTip} side="right" disableHoverableContent>
        <button
          type="button"
          onClick={onClick}
          aria-label={label}
          aria-current={ariaCurrent}
          aria-keyshortcuts={keyShortcut}
          aria-describedby={hint ? hintId : undefined}
          className={cn(
            "relative flex h-[var(--lk-pane-nav-h,40px)] w-full shrink-0 items-center justify-center rounded-full",
            "motion-safe:transition-[background-color,box-shadow,transform] motion-safe:[transition-duration:var(--lk-dur-fast)] motion-safe:[transition-timing-function:var(--lk-ease-out)] motion-safe:active:scale-[0.97]",
            current
              ? "lk-shadow-navy bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
              : "text-[var(--lk-ink-icon)] hover:bg-[var(--lk-window-hover)]",
          )}
        >
          <RoundBadge tone={tone} size={28} icon={icon} />
          {count !== undefined && (
            <span
              aria-hidden="true"
              className="lk-nav-count lk-num absolute end-1 top-0 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10.5px] font-bold leading-none"
            >
              {count}
            </span>
          )}
          {dot && (
            <span
              aria-hidden="true"
              className={cn(
                "absolute end-2 top-1 h-2 w-2 rounded-full",
                dotFill,
              )}
            />
          )}
          {draws !== undefined && draws > 0 && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute bottom-0 start-1 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--lk-status-ok-dot)] ring-2 ring-[color:var(--lk-window)]"
            >
              <Gift
                className="h-2.5 w-2.5 text-[var(--lk-page)]"
                strokeWidth={2.5}
              />
            </span>
          )}
          {hintText}
        </button>
      </HoverTip>
    );
  }

  const fullButton = (
    <button
      type="button"
      data-lk-pane-nav=""
      onClick={onClick}
      aria-label={label}
      aria-current={ariaCurrent}
      aria-keyshortcuts={keyShortcut}
      aria-describedby={hint ? hintId : undefined}
      title={
        !fullTip && dot && !(draws !== undefined && draws > 0)
          ? hint
          : undefined
      }
      className={cn(
        "flex h-[var(--lk-pane-nav-h,40px)] w-full shrink-0 items-center gap-3 rounded-full pe-3.5 ps-1.5 text-start text-[14px] leading-5",
        "motion-safe:transition-[background-color,color,box-shadow,transform] motion-safe:[transition-duration:var(--lk-dur-fast)] motion-safe:[transition-timing-function:var(--lk-ease-out)] motion-safe:active:scale-[0.97]",
        count !== undefined && "pe-2.5",
        current
          ? "lk-shadow-navy bg-[var(--lk-navy)] font-bold text-[var(--lk-navy-fg)]"
          : "font-semibold text-[var(--lk-ink-icon)] hover:bg-[var(--lk-window-hover)]",
      )}
    >
      <RoundBadge tone={tone} size={28} icon={icon} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && (
        <span
          aria-hidden="true"
          className="lk-nav-count lk-num flex h-[22px] min-w-[22px] shrink-0 items-center justify-center rounded-full px-[7px] text-[12px] font-bold"
        >
          {count}
        </span>
      )}
      {dot && (
        <span
          aria-hidden="true"
          className={cn("h-2 w-2 shrink-0 rounded-full", dotFill)}
        />
      )}
      {draws !== undefined && draws > 0 && (
        <span
          aria-hidden="true"
          className="lk-num flex h-[22px] shrink-0 items-center gap-1 rounded-full bg-[var(--lk-status-ok-bg)] px-[7px] text-[12px] font-bold text-[var(--lk-status-ok-fg)]"
        >
          <Gift className="h-3 w-3" aria-hidden="true" />
          {draws > 99 ? "99+" : draws}
        </span>
      )}
      {hintText}
    </button>
  );

  return fullTip ? (
    <HoverTip content={fullTip} side="right" disableHoverableContent>
      {fullButton}
    </HoverTip>
  ) : (
    fullButton
  );
}
