import { useId } from "react";
import { useTranslation } from "react-i18next";
import { FIELD_LABEL_CLASS } from "@/components/luchikey/kit";
import {
  amountPresets,
  currencyDigits,
  formatPayAmount,
} from "@/lib/luchikey/payment";
import { cn } from "@/lib/utils";

/** 充值金额：几个快捷金额加一个输入框（只收数字，小数位按币种）；下面是返现活动说明 */
export function AmountField({
  currency,
  globalMin,
  globalMax,
  bonusNotice,
  value,
  disabled,
  onChange,
}: {
  currency: string;
  globalMin: number;
  globalMax: number;
  bonusNotice: string | null;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const amountId = useId();
  const presets = amountPresets(globalMin, globalMax);
  const digits = currencyDigits(currency);
  const pattern =
    digits === 0 ? /^\d*$/ : new RegExp(`^\\d*(\\.\\d{0,${digits}})?$`);
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={amountId} className={FIELD_LABEL_CLASS}>
        {t("luchikey.pay.amount", { currency })}
      </label>
      <div className="flex flex-wrap gap-1.5">
        {presets.map((preset) => (
          <button
            key={preset}
            type="button"
            disabled={disabled}
            aria-pressed={value === String(preset)}
            onClick={() => {
              if (!disabled) onChange(String(preset));
            }}
            className={cn(
              "lk-num h-9 min-w-[64px] rounded-full px-3 text-[13.5px] font-bold motion-safe:transition-colors disabled:cursor-not-allowed disabled:opacity-55",
              value === String(preset)
                ? "bg-[var(--lk-navy)] text-[var(--lk-navy-fg)]"
                : "bg-[var(--lk-fill)] text-[var(--lk-ink-1)] hover:bg-[var(--lk-fill-hover)]",
            )}
          >
            {formatPayAmount(preset, currency, locale).replace(/\.0+$/, "")}
          </button>
        ))}
      </div>
      <input
        id={amountId}
        inputMode="decimal"
        maxLength={12}
        autoComplete="off"
        disabled={disabled}
        placeholder={t("luchikey.pay.amountPlaceholder")}
        value={value}
        onChange={(event) => {
          const next = event.target.value.trim();
          if (pattern.test(next)) onChange(next);
        }}
        className="lk-num h-11 rounded-[14px] border border-[color:var(--lk-line)] bg-[var(--lk-fill)] px-3.5 text-[16px] font-bold text-[var(--lk-ink-1)] placeholder:font-normal placeholder:text-[var(--lk-ink-3)] focus:bg-[var(--lk-page)] disabled:cursor-not-allowed disabled:opacity-55"
      />
      {bonusNotice && (
        <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-status-ok-fg)]">
          {bonusNotice}
        </p>
      )}
    </div>
  );
}
