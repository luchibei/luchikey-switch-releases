import { useTranslation } from "react-i18next";
import { formatUsd } from "@/lib/luchikey/format";
import {
  formatPayAmount,
  formatRate,
  type BonusQuote,
} from "@/lib/luchikey/payment";
import { cn } from "@/lib/utils";

/**
 * 充值快捷金额档位按钮：
 * - 配了阶梯或活动时显示第二行（赠送模式「到账 $x」，折扣模式「实付 ¥x」），否则回到 h-9；
 * - 命中优惠时右上角显示「+x%」或「省 x%」角标。
 */
export function AmountPresetButton({
  label,
  selected,
  disabled,
  hasTiers,
  showBadge = true,
  currency,
  quote,
  onSelect,
}: {
  label: string;
  selected: boolean;
  disabled: boolean;
  hasTiers: boolean;
  /** 当全场统一活动且顶部已展示横幅说明时，可隐藏每个按钮上重复的相同百分比角标 */
  showBadge?: boolean;
  currency: string;
  quote: BonusQuote;
  onSelect: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const percentText = quote.percent > 0 ? formatRate(quote.percent) : null;
  const visibleBadge = showBadge && percentText !== null;
  const creditedText = formatUsd(quote.credited, locale);
  const ariaLabel = [
    t("luchikey.pay.presetAria", { amount: label, credited: creditedText }),
    percentText
      ? quote.mode === "discount"
        ? t("luchikey.pay.presetAriaDiscount", { percent: percentText })
        : t("luchikey.pay.presetAriaBonus", { percent: percentText })
      : "",
  ].join("");

  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={selected}
      aria-label={ariaLabel}
      onClick={onSelect}
      className={cn(
        "lk-choice lk-num relative flex min-w-0 flex-col items-center justify-center overflow-hidden rounded-[14px] px-2 text-center motion-safe:transition-colors",
        hasTiers
          ? visibleBadge
            ? "min-h-[50px] pb-1.5 pt-4"
            : "min-h-[44px] py-1.5"
          : "h-9",
        selected
          ? "bg-[var(--lk-navy)] font-bold text-[var(--lk-navy-fg)]"
          : "bg-[var(--lk-fill)] font-semibold text-[var(--lk-ink-2)] enabled:hover:bg-[var(--lk-fill-hover)] enabled:hover:text-[var(--lk-ink-1)]",
        disabled && "cursor-not-allowed opacity-55",
      )}
    >
      {visibleBadge && percentText && (
        <span
          aria-hidden="true"
          className="absolute right-1.5 top-1 rounded-full bg-[var(--lk-badge-amber-bg)] px-1.5 text-[10px] font-extrabold leading-[15px] text-[var(--lk-badge-amber-fg)]"
        >
          {quote.mode === "discount"
            ? t("luchikey.pay.presetDiscountBadge", { percent: percentText })
            : t("luchikey.pay.presetBonusBadge", { percent: percentText })}
        </span>
      )}
      <span className="truncate text-[13.5px] leading-4">{label}</span>
      {hasTiers && (
        <span
          aria-hidden="true"
          className={cn(
            "truncate text-[11px] font-medium leading-4",
            selected
              ? "text-[var(--lk-navy-fg)] opacity-80"
              : quote.percent > 0
                ? "text-[var(--lk-status-ok-fg)]"
                : "text-[var(--lk-ink-3)]",
          )}
        >
          {quote.mode === "discount"
            ? t("luchikey.pay.presetPay", {
                amount: formatPayAmount(quote.payBase, currency, locale),
              })
            : t("luchikey.pay.presetCredited", { amount: creditedText })}
        </span>
      )}
    </button>
  );
}
