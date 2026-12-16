import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { RoundBadge } from "./RoundBadge";
import type { BadgeTone, KitIcon } from "./types";

export interface DashedAddRowProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  /** 粗体一行，如「再加一张 Key」 */
  label: ReactNode;
  /** 下面一行说明 */
  hint?: ReactNode;
  /** 默认加号 */
  icon?: KitIcon;
  /** 图标底色，默认 blue */
  tone?: BadgeTone;
}

/** 列表最后的虚线「添加」行：整行是一个按钮。样式见 kit.css 的 `.lk-add-row`。 */
export const DashedAddRow = forwardRef<HTMLButtonElement, DashedAddRowProps>(
  function DashedAddRow(
    { label, hint, icon = Plus, tone = "blue", type, className, ...rest },
    ref,
  ) {
    return (
      <button
        ref={ref}
        type={type ?? "button"}
        className={cn(
          "lk-add-row flex w-full min-w-0 items-center gap-3.5 rounded-[24px] border-[1.5px] border-dashed py-[11px] pe-[18px] ps-3 text-start",
          "disabled:cursor-not-allowed disabled:opacity-45",
          className,
        )}
        {...rest}
      >
        <RoundBadge icon={icon} tone={tone} size={40} />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[14px] font-extrabold leading-5 text-[var(--lk-ink-1)]">
            {label}
          </span>
          {hint && (
            <span className="text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
              {hint}
            </span>
          )}
        </span>
      </button>
    );
  },
);
