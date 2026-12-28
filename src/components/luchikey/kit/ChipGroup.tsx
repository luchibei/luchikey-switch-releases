import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ChipOption<T extends string> {
  value: T;
  label: ReactNode;
  /** 跟在文字后面的数（等宽数字、稍淡），如「全部 9」 */
  count?: ReactNode;
  disabled?: boolean;
}

/** sm 高 28（图表的「看哪一项」）、md 高 32（筛选）、lg 高 36（金额） */
export type ChipSize = "sm" | "md" | "lg";

/**
 * navy：选中项是藏青实心；outline：选中项是凸起的白块 + 藏青内描边，
 * 用在挨着藏青主按钮的地方（如充值金额旁边就是「去付款」），免得选中项看着像主按钮
 */
export type ChipTone = "navy" | "outline";

export interface ChipGroupProps<T extends string> {
  options: readonly ChipOption<T>[];
  /** 当前选中的一项；null = 哪个都没选 */
  value: T | null;
  /** 点了没选中的一项时调用；点已选中的不调用 */
  onChange: (value: T) => void;
  /** 整组的名字，读屏和测试按它找这一组 */
  ariaLabel: string;
  /** 默认 sm */
  size?: ChipSize;
  /** 默认 navy */
  tone?: ChipTone;
  /** 整组禁用 */
  disabled?: boolean;
  className?: string;
  /** 加在每个胶囊上的类（如金额要等宽数字、最小宽度） */
  chipClassName?: string;
}

const SIZE_CLASS: Record<ChipSize, string> = {
  sm: "h-7 gap-1 px-2.5 text-caption",
  md: "h-8 gap-1.5 px-3.5 text-caption",
  lg: "h-9 gap-1.5 px-3.5 text-body",
};

const CHECK_SIZE: Record<ChipSize, string> = {
  sm: "h-3 w-3",
  md: "h-3 w-3",
  lg: "h-3.5 w-3.5",
};

const SELECTED_CLASS: Record<ChipTone, string> = {
  navy: "bg-[var(--lk-navy)] font-bold text-[var(--lk-navy-fg)]",
  outline:
    "bg-[var(--lk-raised)] font-bold text-[var(--lk-ink-1)] shadow-[inset_0_0_0_1.5px_var(--lk-navy)]",
};

const IDLE_CLASS =
  "bg-[var(--lk-fill)] font-semibold text-[var(--lk-ink-2)] enabled:hover:bg-[var(--lk-fill-hover)] enabled:hover:text-[var(--lk-ink-1)]";

/**
 * 一排胶囊，多选一（时间段、按状态筛选、图表看哪一项、充值金额……）：role="group" + 每项一个
 * aria-pressed 的按钮。选中项除了换底色，还多一个对勾、字更粗，不只靠颜色区分；
 * Windows 对比度主题下靠 kit.css 里 `.lk-choice` 的边框分出选中项。
 */
export function ChipGroup<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = "sm",
  tone = "navy",
  disabled = false,
  className,
  chipClassName,
}: ChipGroupProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn("flex flex-wrap items-center gap-1.5", className)}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={selected}
            disabled={disabled || Boolean(option.disabled)}
            onClick={() => {
              if (!selected) onChange(option.value);
            }}
            className={cn(
              "lk-choice inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-full",
              "motion-safe:transition-[background-color,color,box-shadow,transform] motion-safe:[transition-duration:var(--lk-dur-fast)] motion-safe:[transition-timing-function:var(--lk-ease-out)] motion-safe:enabled:active:scale-[0.97]",
              "disabled:cursor-not-allowed disabled:opacity-45",
              SIZE_CLASS[size],
              selected ? SELECTED_CLASS[tone] : IDLE_CLASS,
              chipClassName,
            )}
          >
            {selected && (
              <Check
                aria-hidden="true"
                strokeWidth={2.5}
                className={cn("shrink-0", CHECK_SIZE[size])}
              />
            )}
            <span>{option.label}</span>
            {option.count !== undefined && (
              <span className="lk-num opacity-80">{option.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
