import { useId } from "react";
import { useTranslation } from "react-i18next";
import { FIELD_LABEL_CLASS } from "@/components/luchikey/kit";
import type { PayMethod } from "@/lib/api/relayPayment";
import { isCardMethod } from "@/lib/luchikey/payment";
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
  disabled,
  onChange,
}: {
  names: readonly string[];
  methods: ReadonlyMap<string, PayMethod>;
  method: string | null;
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
          const next = arrowTarget(event.key, names, method, methods);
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
  checked,
  focusable,
  disabled,
  onChange,
}: {
  name: string;
  limits: PayMethod | undefined;
  checked: boolean;
  focusable: boolean;
  disabled: boolean;
  onChange: (method: string) => void;
}) {
  const { t } = useTranslation();
  const unavailable = limits?.available === false;
  const feeRate = limits ? (limits.feeRateMax ?? limits.feeRate) : 0;
  return (
    <button
      type="button"
      role="radio"
      data-method={name}
      disabled={disabled}
      aria-checked={checked}
      aria-disabled={unavailable || disabled || undefined}
      tabIndex={focusable ? 0 : -1}
      onClick={() => {
        if (unavailable || disabled) return;
        onChange(name);
      }}
      // lk-choice：Windows 对比度主题里补边框，选中的一项换高亮色（kit.css）
      className={cn(
        "lk-choice flex min-w-0 items-center gap-2.5 rounded-[16px] px-3 py-2.5 text-start motion-safe:transition-colors",
        checked
          ? "bg-[var(--lk-selected)] shadow-[inset_0_0_0_1.5px_var(--lk-link)]"
          : unavailable
            ? "bg-transparent shadow-[inset_0_0_0_1px_var(--lk-line)]"
            : "bg-[var(--lk-fill)] hover:bg-[var(--lk-fill-hover)]",
        unavailable && "cursor-not-allowed",
      )}
    >
      <span
        className={cn(
          "inline-flex shrink-0",
          unavailable && "opacity-50 grayscale",
        )}
      >
        <MethodBadge method={name} />
      </span>
      <span className="flex min-w-0 flex-col">
        <span
          className={cn(
            "truncate text-[13.5px] font-bold leading-5",
            unavailable ? "text-[var(--lk-ink-2)]" : "text-[var(--lk-ink-1)]",
          )}
        >
          {methodLabel(t, name, limits?.displayName)}
        </span>
        <span className="truncate text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
          {unavailable
            ? t("luchikey.pay.unavailable")
            : isCardMethod(name)
              ? t("luchikey.pay.cardInBrowser")
              : feeRate > 0
                ? t("luchikey.pay.feeRate", { rate: feeRate })
                : t("luchikey.pay.noFee")}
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
): string | null {
  const usable = names.filter((name) => methods.get(name)?.available !== false);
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
