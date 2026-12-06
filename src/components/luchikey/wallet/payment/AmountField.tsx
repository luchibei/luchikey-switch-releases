import { useId, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert } from "lucide-react";
import { ChipGroup, FIELD_LABEL_CLASS } from "@/components/luchikey/kit";
import {
  amountPresets,
  currencyDigits,
  formatPayAmount,
} from "@/lib/luchikey/payment";

/** 充值金额：几个快捷金额加一个输入框（只收数字，小数位按币种）；下面是限额说明、报错与返现活动说明 */
export function AmountField({
  currency,
  globalMin,
  globalMax,
  min,
  max,
  bonusNotice,
  value,
  problem,
  disabled,
  inputRef,
  onChange,
}: {
  currency: string;
  globalMin: number;
  globalMax: number;
  min: number;
  max: number;
  bonusNotice: string | null;
  value: string;
  problem: string | null;
  disabled: boolean;
  inputRef?: Ref<HTMLInputElement>;
  onChange: (value: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const amountId = useId();
  const hintId = useId();
  const errorId = useId();
  const presets = amountPresets(globalMin, globalMax);
  const digits = currencyDigits(currency);
  const pattern =
    digits === 0 ? /^\d*$/ : new RegExp(`^\\d*(\\.\\d{0,${digits}})?$`);
  const hint =
    min > 0 && max > 0
      ? t("luchikey.pay.amountRange", {
          min: formatPayAmount(min, currency, locale),
          max: formatPayAmount(max, currency, locale),
        })
      : min > 0
        ? t("luchikey.pay.amountMin", {
            min: formatPayAmount(min, currency, locale),
          })
        : max > 0
          ? t("luchikey.pay.amountMax", {
              max: formatPayAmount(max, currency, locale),
            })
          : null;
  const describedBy =
    [hint ? hintId : null, problem ? errorId : null]
      .filter(Boolean)
      .join(" ") || undefined;
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={amountId} className={FIELD_LABEL_CLASS}>
        {t("luchikey.pay.amount", { currency })}
      </label>
      {/* 描边款：选中的金额不和同一张卡上藏青的「去付款」长得一样 */}
      <ChipGroup
        ariaLabel={t("luchikey.pay.amount", { currency })}
        size="lg"
        tone="outline"
        disabled={disabled}
        chipClassName="lk-num min-w-[64px]"
        value={value}
        onChange={onChange}
        options={presets.map((preset) => ({
          value: String(preset),
          label: formatPayAmount(preset, currency, locale).replace(/\.0+$/, ""),
        }))}
      />
      <input
        ref={inputRef}
        id={amountId}
        inputMode="decimal"
        maxLength={12}
        autoComplete="off"
        disabled={disabled}
        aria-invalid={problem ? true : undefined}
        aria-describedby={describedBy}
        placeholder={t("luchikey.pay.amountPlaceholder")}
        value={value}
        onChange={(event) => {
          const next = event.target.value
            .replace(/[０-９]/g, (c) =>
              String.fromCharCode(c.charCodeAt(0) - 0xfee0),
            )
            .replace(/[。．]/g, ".")
            .replace(/[¥￥$,，元\s]/g, "");
          if (pattern.test(next)) onChange(next);
        }}
        className="lk-num h-11 rounded-[14px] border border-[color:var(--lk-line)] bg-[var(--lk-fill)] px-3.5 text-[16px] font-bold text-[var(--lk-ink-1)] placeholder:font-normal placeholder:text-[var(--lk-ink-3)] focus:bg-[var(--lk-page)] disabled:cursor-not-allowed disabled:opacity-55"
      />
      {hint && (
        <p
          id={hintId}
          className="m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]"
        >
          {hint}
        </p>
      )}
      {problem && (
        <p
          id={errorId}
          role="alert"
          className="m-0 flex items-start gap-1.5 text-[12.5px] font-medium leading-[18px] text-[var(--lk-danger-fg)]"
        >
          <CircleAlert aria-hidden="true" className="mt-px h-4 w-4 shrink-0" />
          <span>{problem}</span>
        </p>
      )}
      {bonusNotice && (
        <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-status-ok-fg)]">
          {bonusNotice}
        </p>
      )}
    </div>
  );
}
