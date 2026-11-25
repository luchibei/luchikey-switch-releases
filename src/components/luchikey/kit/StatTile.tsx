import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { RoundBadge } from "./RoundBadge";
import type { BadgeTone, KitIcon } from "./types";

/** 数值旁边小字的语气：muted 灰、exhausted 橙（如「1 张已用完」）、ok 绿 */
export type StatHintTone = "muted" | "exhausted" | "ok";

const HINT_CLASS: Record<StatHintTone, string> = {
  muted: "text-[var(--lk-ink-3)]",
  exhausted: "text-[var(--lk-status-exhausted-fg)]",
  ok: "text-[var(--lk-status-ok-fg)]",
};

export interface StatTileProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  label: ReactNode;
  /** 金额、次数……（等宽数字） */
  value: ReactNode;
  /** 数值后面的小字，窄了换到下一行 */
  hint?: ReactNode;
  /** 默认 muted */
  hintTone?: StatHintTone;
  /** 标签前 26px 的圆形图标 */
  icon?: KitIcon;
  /** 图标底色，默认 blue */
  tone?: BadgeTone;
}

/**
 * 指标格：白底小卡（放在 `lk-panel` 的灰色面板里两两排开，见首页「用量概览」）。
 * 不定宽，由外面的网格决定；窄了标签和数值都会截断，悬停能看到全文（金额不能只剩半截）。
 */
export function StatTile({
  label,
  value,
  hint,
  hintTone = "muted",
  icon,
  tone = "blue",
  className,
  ...rest
}: StatTileProps) {
  return (
    <div
      className={cn(
        "lk-shadow-card min-w-0 rounded-[17px] bg-[var(--lk-page)] px-4 py-[15px]",
        className,
      )}
      {...rest}
    >
      <div className="flex min-w-0 items-center gap-2">
        {icon && <RoundBadge icon={icon} tone={tone} size={26} />}
        <span
          title={typeof label === "string" ? label : undefined}
          className="truncate text-[12.5px] font-semibold leading-4 text-[var(--lk-ink-3)]"
        >
          {label}
        </span>
      </div>
      <div className="mt-2.5 flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span
          title={typeof value === "string" ? value : undefined}
          className="lk-num min-w-0 truncate text-[24px] font-extrabold leading-[30px] tracking-[-0.01em] text-[var(--lk-ink-1)]"
        >
          {value}
        </span>
        {hint && (
          // 窄的时候折行，不伸出卡片（如「输入 · 输出 · 缓存」三段）
          <span
            className={cn(
              "min-w-0 max-w-full text-[12px] font-semibold leading-4",
              HINT_CLASS[hintTone],
            )}
          >
            {hint}
          </span>
        )}
      </div>
    </div>
  );
}
