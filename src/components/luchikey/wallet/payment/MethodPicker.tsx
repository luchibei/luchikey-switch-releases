import { useId } from "react";
import { useTranslation } from "react-i18next";
import { FIELD_LABEL_CLASS } from "@/components/luchikey/kit";
import type { PayMethod } from "@/lib/api/relayPayment";
import type { MethodIssue } from "@/lib/luchikey/methodFit";
import {
  feeRange,
  feeWaiverMinForMethod,
  formatPayAmount,
  formatRate,
  isCardMethod,
  isUidTransferMethod,
} from "@/lib/luchikey/payment";
import { cn } from "@/lib/utils";
import { MethodBadge } from "./MethodBadge";
import { methodLabel } from "./paymentText";

/**
 * 付款方式（单选组）：方向键、Home、End 在能用的方式之间移动，Tab 只停在选中的一项；
 * 当天额度用完的方式灰着显示，选不了。
 */
export function MethodPicker({
  names,
  methods,
  method,
  globalFeeRate = 0,
  rechargeFeeWaiverMin = 0,
  usdtRechargeFeeWaiverMin = 0,
  amount = null,
  issues,
  disabled,
  onChange,
}: {
  names: readonly string[];
  methods: ReadonlyMap<string, PayMethod>;
  method: string | null;
  globalFeeRate?: number;
  rechargeFeeWaiverMin?: number;
  usdtRechargeFeeWaiverMin?: number;
  amount?: number | null;
  issues?: ReadonlyMap<string, MethodIssue | null>;
  disabled: boolean;
  onChange: (method: string) => void;
}) {
  const { t } = useTranslation();
  const legendId = useId();
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend id={legendId} className={cn(FIELD_LABEL_CLASS, "mb-1.5 p-0")}>
        {t("luchikey.pay.methodLabel")}
      </legend>
      <div
        role="radiogroup"
        aria-labelledby={legendId}
        className="grid grid-cols-2 gap-2"
        onKeyDown={(event) => {
          if (disabled) return;
          const next = arrowTarget(event.key, names, method, methods, issues);
          if (next === null) return;
          event.preventDefault();
          onChange(next);
          [
            ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
              "[data-method]",
            ),
          ]
            .find((button) => button.dataset.method === next)
            ?.focus();
        }}
      >
        {names.map((name, index) => (
          <MethodOption
            key={name}
            name={name}
            limits={methods.get(name)}
            globalFeeRate={globalFeeRate}
            waiverMin={feeWaiverMinForMethod(name, {
              rechargeFeeWaiverMin,
              usdtRechargeFeeWaiverMin,
            })}
            amount={amount}
            issue={issues?.get(name) ?? null}
            checked={name === method}
            // 方向键在组里移动；Tab 只停在选中的一项（都没选时停在第一项）
            focusable={method === null ? index === 0 : name === method}
            disabled={disabled}
            onChange={onChange}
          />
        ))}
      </div>
    </fieldset>
  );
}

function MethodOption({
  name,
  limits,
  globalFeeRate,
  waiverMin,
  amount,
  issue,
  checked,
  focusable,
  disabled,
  onChange,
}: {
  name: string;
  limits: PayMethod | undefined;
  globalFeeRate: number;
  waiverMin: number;
  amount: number | null;
  issue: MethodIssue | null;
  checked: boolean;
  focusable: boolean;
  disabled: boolean;
  onChange: (method: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const unavailable = limits?.available === false;
  const overLimit = issue?.kind === "tooLow" || issue?.kind === "tooHigh";
  const blocked = unavailable || overLimit;
  const rawRange = limits
    ? feeRange(limits, globalFeeRate)
    : { min: 0, max: 0 };
  const feeWaived =
    waiverMin > 0 &&
    amount !== null &&
    Number.isFinite(amount) &&
    amount + 1e-9 >= waiverMin;
  const range = feeWaived ? { min: 0, max: 0 } : rawRange;
  const subtitle = unavailable
    ? t("luchikey.pay.unavailable")
    : issue?.kind === "tooLow"
      ? t("luchikey.pay.methodMin", {
          min: formatPayAmount(issue.min, limits?.currency, locale),
        })
      : issue?.kind === "tooHigh"
        ? t("luchikey.pay.methodMax", {
            max: formatPayAmount(issue.max, limits?.currency, locale),
          })
        : isCardMethod(name)
          ? t("luchikey.pay.cardInBrowser")
          : isUidTransferMethod(name)
            ? range.max <= 0
              ? t("luchikey.walletMoney.uidPay.subtitle")
              : range.min === range.max
                ? t("luchikey.pay.feeRate", { rate: formatRate(range.max) })
                : t("luchikey.pay.feeRateRange", {
                    min: formatRate(range.min),
                    max: formatRate(range.max),
                  })
            : range.max <= 0
              ? t("luchikey.pay.noFee")
              : range.min === range.max
                ? t("luchikey.pay.feeRate", { rate: formatRate(range.max) })
                : t("luchikey.pay.feeRateRange", {
                    min: formatRate(range.min),
                    max: formatRate(range.max),
                  });
  return (
    <button
      type="button"
      role="radio"
      data-method={name}
      disabled={disabled}
      aria-checked={checked}
      aria-disabled={blocked || disabled || undefined}
      tabIndex={focusable ? 0 : -1}
      onClick={() => {
        if (blocked || disabled) return;
        onChange(name);
      }}
      // lk-choice：Windows 对比度主题里补边框，选中的一项换高亮色（kit.css）
      className={cn(
        "lk-choice flex min-w-0 items-center gap-2.5 rounded-[16px] px-3 py-2.5 text-start motion-safe:transition-colors",
        checked
          ? "bg-[var(--lk-selected)] shadow-[inset_0_0_0_1.5px_var(--lk-link)]"
          : blocked
            ? "bg-transparent shadow-[inset_0_0_0_1px_var(--lk-line)]"
            : "bg-[var(--lk-fill)] hover:bg-[var(--lk-fill-hover)]",
        blocked && "cursor-not-allowed",
        overLimit && !checked && "opacity-55",
      )}
    >
      <span
        className={cn(
          "inline-flex shrink-0",
          blocked && !checked && "opacity-50 grayscale",
        )}
      >
        <MethodBadge method={name} />
      </span>
      <span className="flex min-w-0 flex-col">
        <span
          className={cn(
            "truncate text-[13.5px] font-bold leading-5",
            blocked && !checked
              ? "text-[var(--lk-ink-2)]"
              : "text-[var(--lk-ink-1)]",
          )}
        >
          {methodLabel(t, name, limits?.displayName)}
        </span>
        <span
          className={cn(
            "truncate text-[11.5px] leading-4",
            overLimit && checked
              ? "font-medium text-[var(--lk-danger-fg)]"
              : "text-[var(--lk-ink-3)]",
          )}
        >
          {subtitle}
        </span>
      </span>
    </button>
  );
}

/** 方向键、Home、End 在付款方式之间移动（跳过不可用的）；不是这几个键时 null */
function arrowTarget(
  key: string,
  names: readonly string[],
  current: string | null,
  methods: ReadonlyMap<string, PayMethod>,
  issues?: ReadonlyMap<string, MethodIssue | null>,
): string | null {
  const usable = names.filter(
    (name) => methods.get(name)?.available !== false && !issues?.get(name),
  );
  if (usable.length === 0) return null;
  const at = current ? usable.indexOf(current) : -1;
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return usable[(at + 1) % usable.length];
    case "ArrowLeft":
    case "ArrowUp":
      // 没选中能用的那项时从最后一项开始
      return usable[at <= 0 ? usable.length - 1 : at - 1];
    case "Home":
      return usable[0];
    case "End":
      return usable[usable.length - 1];
    default:
      return null;
  }
}
