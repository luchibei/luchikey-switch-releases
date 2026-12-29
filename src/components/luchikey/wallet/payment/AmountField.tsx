import { useId, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert } from "lucide-react";
import { FIELD_LABEL_CLASS } from "@/components/luchikey/kit";
import {
  amountPresets,
  currencyDigits,
  effectiveMethodLimits,
  formatPayAmount,
  formatShortPayAmount,
  normalizeTiers,
  quoteRechargeBonus,
  type BonusMode,
  type BonusTier,
} from "@/lib/luchikey/payment";
import { AmountPresetButton } from "./AmountPresetButton";

function normalizeAmountInput(raw: string): string {
  const cleaned = raw
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[。．]/g, ".")
    .replace(/，/g, ",")
    .replace(/[¥￥$元\s]/g, "");
  if (!cleaned.includes(",")) return cleaned;
  if (cleaned.includes(".")) {
    const lastComma = cleaned.lastIndexOf(",");
    const lastDot = cleaned.lastIndexOf(".");
    if (lastComma > lastDot) {
      // 欧洲格式：点为千分位，逗号为小数点（如 1.000,55）
      return `${cleaned.slice(0, lastComma).replace(/[.,]/g, "")}.${cleaned.slice(lastComma + 1).replace(/\./g, "")}`;
    }
    // 常见格式：逗号为千分位，点为小数点（如 1,000.55）
    return cleaned.replace(/,/g, "");
  }
  const commas = cleaned.match(/,/g)?.length ?? 0;
  if (commas === 1 && /^\d+,\d{0,2}$/.test(cleaned)) {
    return cleaned.replace(",", ".");
  }
  return cleaned.replace(/,/g, "");
}

const AMOUNT_INPUT_PATTERN = /^\d*(?:\.\d*)?$/;
const MAX_CLEANED_AMOUNT_LENGTH = 24;

/** 充值金额：全部快捷金额（三列网格，含优惠角标与到账/实付）加一个输入框；下面是限额说明与报错 */
export function AmountField({
  currency,
  globalMin,
  globalMax,
  min,
  max,
  tiers,
  mode,
  multiplier,
  hasBonusNotice = false,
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
  tiers: readonly BonusTier[];
  mode: BonusMode;
  multiplier: number;
  hasBonusNotice?: boolean;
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
  const { min: effectiveMin, max: effectiveMax } = effectiveMethodLimits(
    { singleMin: min, singleMax: max },
    { globalMin, globalMax },
  );
  const presets = amountPresets(effectiveMin, effectiveMax);
  const digits = currencyDigits(currency);
  const hasTiers = normalizeTiers(tiers).length > 0;
  const presetQuotes = presets.map((preset) => ({
    preset,
    quote: quoteRechargeBonus(tiers, preset, {
      multiplier,
      mode,
      digits,
    }),
  }));
  const firstQuote = presetQuotes[0]?.quote;
  const allUniformBonus =
    hasBonusNotice &&
    presetQuotes.length > 1 &&
    firstQuote !== undefined &&
    firstQuote.percent > 0 &&
    presetQuotes.every(
      ({ quote }) =>
        quote.percent === firstQuote.percent && quote.mode === firstQuote.mode,
    );

  const formatShort = (v: number) => formatShortPayAmount(v, currency, locale);

  const rangeMin = effectiveMin;
  const rangeMax = effectiveMax;
  const placeholder =
    rangeMin > 0 && rangeMax > 0
      ? t("luchikey.pay.amountPlaceholderRange", {
          min: formatShort(rangeMin),
          max: formatShort(rangeMax),
        })
      : rangeMin > 0
        ? t("luchikey.pay.amountAtLeast", { min: formatShort(rangeMin) })
        : rangeMax > 0
          ? t("luchikey.pay.amountAtMost", { max: formatShort(rangeMax) })
          : t("luchikey.pay.amountPlaceholder");

  const hint =
    effectiveMin > 0 && effectiveMax > 0
      ? t("luchikey.pay.amountRange", {
          min: formatPayAmount(effectiveMin, currency, locale),
          max: formatPayAmount(effectiveMax, currency, locale),
        })
      : effectiveMin > 0
        ? t("luchikey.pay.amountMin", {
            min: formatPayAmount(effectiveMin, currency, locale),
          })
        : effectiveMax > 0
          ? t("luchikey.pay.amountMax", {
              max: formatPayAmount(effectiveMax, currency, locale),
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
      <div
        role="group"
        aria-label={t("luchikey.pay.amount", { currency })}
        className="grid grid-cols-3 gap-2"
      >
        {presetQuotes.map(({ preset, quote }) => {
          const presetValue = String(preset);
          return (
            <AmountPresetButton
              key={preset}
              label={formatShort(preset)}
              selected={value === presetValue}
              disabled={disabled}
              hasTiers={hasTiers}
              showBadge={!allUniformBonus}
              currency={currency}
              quote={quote}
              onSelect={() => onChange(presetValue)}
            />
          );
        })}
      </div>
      <input
        ref={inputRef}
        id={amountId}
        inputMode="decimal"
        autoComplete="off"
        disabled={disabled}
        aria-invalid={problem ? true : undefined}
        aria-describedby={describedBy}
        placeholder={placeholder}
        value={value}
        onChange={(event) => {
          const next = normalizeAmountInput(event.target.value);
          if (
            next.length <= MAX_CLEANED_AMOUNT_LENGTH &&
            AMOUNT_INPUT_PATTERN.test(next)
          ) {
            onChange(next);
          }
        }}
        className="lk-num h-11 rounded-[14px] border border-[color:var(--lk-control-border)] bg-[var(--lk-fill)] px-3.5 text-[16px] font-bold text-[var(--lk-ink-1)] placeholder:font-normal placeholder:text-[var(--lk-ink-3)] hover:border-[color:var(--lk-ink-3)] focus:border-ring focus:bg-[var(--lk-page)] focus:outline-none focus:ring-[3px] focus:ring-ring/20 dark:focus:ring-ring/15 aria-[invalid=true]:border-danger disabled:cursor-not-allowed disabled:opacity-55"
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
    </div>
  );
}
