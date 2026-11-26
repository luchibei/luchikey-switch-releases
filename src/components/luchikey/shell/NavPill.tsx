import { useId } from "react";
import {
  RoundBadge,
  type BadgeTone,
  type KitIcon,
} from "@/components/luchikey/kit";
import { HoverTip } from "@/components/ui/hover-tip";
import { cn } from "@/lib/utils";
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
  /** 行尾的小绿点（有新版本）：意思写在 hint 里，悬停也能看到 */
  dot?: boolean;
}

/**
 * 钱包栏和设置目录里的导航大胶囊：彩色圆形图标 + 名字；当前页是藏青实心胶囊。
 * 名字放在 aria-label 里：行尾有计数时读屏和冒烟脚本按名字找到的仍是「API Key」，计数作为描述。
 * 图标轨里只剩图标（计数和小绿点挂在右上角），名字在右边的悬停提示里。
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
}: NavPillProps) {
  const hintId = useId();
  const rail = useShellRail();
  const hintText = hint && (
    <span id={hintId} className="sr-only">
      {hint}
    </span>
  );

  if (rail) {
    return (
      <HoverTip
        content={hint ? `${label} · ${hint}` : label}
        side="right"
        disableHoverableContent
      >
        <button
          type="button"
          onClick={onClick}
          aria-label={label}
          aria-current={current ? "page" : undefined}
          aria-describedby={hint ? hintId : undefined}
          className={cn(
            "relative flex h-[var(--lk-pane-nav-h,40px)] w-full shrink-0 items-center justify-center rounded-full",
            "motion-safe:transition-[background-color,box-shadow] motion-safe:duration-150",
            current
              ? "lk-shadow-navy bg-[var(--lk-navy)]"
              : "hover:bg-[var(--lk-window-hover)]",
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
              className="absolute end-2 top-1 h-2 w-2 rounded-full bg-success"
            />
          )}
          {hintText}
        </button>
      </HoverTip>
    );
  }

  return (
    <button
      type="button"
      data-lk-pane-nav=""
      onClick={onClick}
      aria-label={label}
      aria-current={current ? "page" : undefined}
      aria-describedby={hint ? hintId : undefined}
      title={dot ? hint : undefined}
      className={cn(
        "flex h-[var(--lk-pane-nav-h,40px)] w-full shrink-0 items-center gap-3 rounded-full pe-3.5 ps-1.5 text-start text-[14px] leading-5",
        "motion-safe:transition-[background-color,color,box-shadow] motion-safe:duration-150",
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
          className="h-2 w-2 shrink-0 rounded-full bg-success"
        />
      )}
      {hintText}
    </button>
  );
}
