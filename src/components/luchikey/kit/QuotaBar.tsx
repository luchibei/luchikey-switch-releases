import type { HTMLAttributes, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { clampPercent } from "./helpers";

export type QuotaTone = "normal" | "warn" | "exhausted";

export interface QuotaBarProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  /** 已用百分比，夹到 0–100 */
  percent: number;
  /** warn：接近上限（琥珀）；exhausted：橙红（额度用完） */
  tone?: QuotaTone;
  /** 条上方左边的说明，如「5 小时额度 $3.20 / $5.00」 */
  label?: ReactNode;
  /** 条上方右边的小字，如「已用 64% · 11/23 06:20 重置」 */
  hint?: ReactNode;
  /** 读屏用的名字，如「5 小时额度已用 64%」；不给时是「已用 64%」 */
  ariaLabel?: string;
}

/** 额度条：12px 粗的圆头进度条，上面可以带一行说明。 */
export function QuotaBar({
  percent,
  tone = "normal",
  label,
  hint,
  ariaLabel,
  className,
  ...rest
}: QuotaBarProps) {
  const { t } = useTranslation();
  const value = clampPercent(percent);
  const rounded = Math.round(value);
  const hasCaption = Boolean(label) || Boolean(hint);
  return (
    <div className={cn("min-w-0", className)} {...rest}>
      {hasCaption && (
        <div className="lk-num flex min-w-0 flex-wrap items-baseline justify-between gap-x-2.5 gap-y-0.5 text-[12.5px] leading-[18px]">
          <span
            title={typeof label === "string" ? label : undefined}
            className="min-w-0 text-[var(--lk-ink-2)]"
          >
            {label}
          </span>
          {hint && (
            <span
              className={cn(
                "shrink-0 whitespace-nowrap font-semibold",
                tone === "exhausted"
                  ? "text-[var(--lk-status-exhausted-fg)]"
                  : tone === "warn"
                    ? "text-[var(--lk-status-warn-fg)]"
                    : "text-[var(--lk-ink-3)]",
              )}
            >
              {hint}
            </span>
          )}
        </div>
      )}
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={rounded}
        aria-label={
          ariaLabel ?? t("luchikey.kit.quotaUsed", { percent: rounded })
        }
        data-tone={tone}
        className={cn(
          "lk-quota h-3 overflow-hidden rounded-full",
          hasCaption && "mt-2",
        )}
      >
        {/* 纯 GPU scaleX 合成层缩放，避免动画 width 触发 Layout 重排 */}
        <span
          className="lk-quota-fill block h-full w-full origin-left rounded-full motion-safe:transition-transform"
          style={{ transform: `scaleX(${value / 100})` }}
        />
      </div>
    </div>
  );
}
