import { cn } from "@/lib/utils";

interface ChipGroupProps<T extends string> {
  /** 整组的名字（读屏） */
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  className?: string;
}

/** 一排小胶囊，选一个（图表的「看哪一项」「按什么分」） */
export function ChipGroup<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: ChipGroupProps<T>) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn("flex flex-wrap gap-1", className)}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={cn(
            "h-7 rounded-full px-2.5 text-[12px] font-bold motion-safe:transition-colors",
            option.value === value
              ? "bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
              : "bg-[var(--lk-fill)] text-[var(--lk-ink-2)] hover:bg-[var(--lk-fill-hover)]",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
