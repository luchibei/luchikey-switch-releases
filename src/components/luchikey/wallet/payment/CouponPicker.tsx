import { useId } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw } from "lucide-react";
import {
  FIELD_LABEL_CLASS,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import type { UserCoupon } from "@/lib/api/relayCoupons";
import { cn } from "@/lib/utils";
import {
  couponErrorText,
  couponRuleText,
  couponUnusable,
  couponValueText,
  unusableText,
} from "../coupons/couponText";

export interface CouponQuoteState {
  /** 正在等金额停下来或正在问网关 */
  settling: boolean;
  error: unknown;
  onRequote: () => void;
}

interface CouponPickerProps {
  coupons: readonly UserCoupon[];
  /** 券列表没取到：可以先不用券 */
  loadFailed: boolean;
  onReload: () => void;
  selectedId: number | null;
  onChange: (id: number | null) => void;
  /** 输入的金额；还没填或填错时 null（先能选券，再提示门槛） */
  amount: number | null;
  currency: string;
  disabled: boolean;
  quote: CouponQuoteState;
}

/**
 * 充值时选券：「不用券」加每张可用的券（单选，方向键切换）。币种不对、没到门槛的灰着，
 * 写明原因（满 ¥100 可用）。选中的券这次用不了时提示「这次不会使用它」，金额改回来又会用上。
 */
export function CouponPicker(props: CouponPickerProps) {
  const { t } = useTranslation();
  const labelId = useId();
  const { coupons, loadFailed, selectedId } = props;
  if (loadFailed) return <LoadFailedNote onReload={props.onReload} />;
  if (coupons.length === 0 && selectedId === null) return null;
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend
        id={labelId}
        className={cn(FIELD_LABEL_CLASS, "mb-1.5 flex w-full p-0")}
      >
        <span className="flex-1">{t("luchikey.coupons.picker.label")}</span>
        <span className="lk-num font-normal text-[var(--lk-ink-3)]">
          {t("luchikey.coupons.picker.count", { count: coupons.length })}
        </span>
      </legend>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        className="flex max-h-[188px] flex-col gap-1.5 overflow-y-auto"
      >
        <CouponOption
          name={labelId}
          checked={selectedId === null}
          disabled={props.disabled}
          title={t("luchikey.coupons.picker.none")}
          detail={t("luchikey.coupons.picker.noneHint")}
          onSelect={() => props.onChange(null)}
        />
        {coupons.map((coupon) => (
          <CouponChoice
            key={coupon.id}
            group={labelId}
            coupon={coupon}
            {...props}
          />
        ))}
      </div>
      <PickerStatus {...props} />
    </fieldset>
  );
}

function CouponChoice({
  group,
  coupon,
  selectedId,
  onChange,
  amount,
  currency,
  disabled,
}: CouponPickerProps & { group: string; coupon: UserCoupon }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const blocked = couponUnusable(coupon, amount, currency);
  const checked = coupon.id === selectedId;
  return (
    <CouponOption
      name={group}
      checked={checked}
      // 选中的那张就算这次用不了也留着能选中（金额改回来又能用）；没选的用不了就灰掉
      disabled={disabled || (blocked !== null && !checked)}
      dimmed={blocked !== null}
      title={coupon.name || couponValueText(t, coupon.template, locale)}
      badge={couponValueText(t, coupon.template, locale)}
      detail={
        blocked
          ? unusableText(t, blocked, locale)
          : couponRuleText(t, coupon.template, locale)
      }
      onSelect={() => onChange(coupon.id)}
    />
  );
}

function CouponOption({
  name,
  checked,
  disabled,
  dimmed = false,
  title,
  badge,
  detail,
  onSelect,
}: {
  name: string;
  checked: boolean;
  disabled: boolean;
  dimmed?: boolean;
  title: string;
  badge?: string;
  detail: string;
  onSelect: () => void;
}) {
  return (
    <label
      className={cn(
        "block",
        disabled ? "cursor-not-allowed" : "cursor-pointer",
      )}
    >
      <input
        type="radio"
        name={name}
        className="peer sr-only"
        checked={checked}
        disabled={disabled}
        onChange={onSelect}
      />
      <span
        className={cn(
          "flex min-w-0 items-center gap-2.5 rounded-[14px] px-3 py-2 motion-safe:transition-colors",
          "peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--lk-link)]",
          checked
            ? "bg-[var(--lk-selected)] shadow-[inset_0_0_0_1.5px_var(--lk-link)]"
            : "bg-[var(--lk-fill)] hover:bg-[var(--lk-fill-hover)]",
          dimmed && "opacity-55",
        )}
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13px] font-bold leading-5 text-[var(--lk-ink-1)]">
            {title}
          </span>
          <span className="truncate text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
            {detail}
          </span>
        </span>
        {badge && (
          <span className="lk-num shrink-0 text-[13px] font-extrabold text-[var(--lk-status-warn-fg)]">
            {badge}
          </span>
        )}
      </span>
    </label>
  );
}

/** 选中的券这次用不了 / 已经没了 / 正在核算 / 核算失败 */
function PickerStatus({
  coupons,
  selectedId,
  amount,
  currency,
  quote,
}: CouponPickerProps) {
  const { t, i18n } = useTranslation();
  if (selectedId === null) return null;
  const selected = coupons.find((coupon) => coupon.id === selectedId);
  if (!selected) {
    return <StatusNote>{t("luchikey.coupons.picker.gone")}</StatusNote>;
  }
  const blocked = couponUnusable(selected, amount, currency);
  if (blocked) {
    return (
      <StatusNote>
        {t("luchikey.coupons.picker.notUsed", {
          name: selected.name,
          reason: unusableText(t, blocked, i18n.language),
        })}
      </StatusNote>
    );
  }
  if (quote.error) {
    return (
      <div className="flex flex-col gap-1.5">
        <FormErrorAlert>
          {t("luchikey.coupons.picker.quoteFailed", {
            error: couponErrorText(t, quote.error),
          })}
        </FormErrorAlert>
        <PillButton
          size="sm"
          variant="link"
          icon={RefreshCw}
          className="-ms-2.5 self-start"
          loading={quote.settling}
          onClick={quote.onRequote}
        >
          {t("luchikey.coupons.picker.requote")}
        </PillButton>
      </div>
    );
  }
  return quote.settling ? (
    <StatusNote muted>{t("luchikey.coupons.picker.quoting")}</StatusNote>
  ) : null;
}

function StatusNote({
  children,
  muted = false,
}: {
  children: string;
  muted?: boolean;
}) {
  return (
    <p
      role="status"
      className={cn(
        "m-0 text-[12.5px] leading-[18px]",
        muted ? "text-[var(--lk-ink-3)]" : "text-[var(--lk-status-warn-fg)]",
      )}
    >
      {children}
    </p>
  );
}

function LoadFailedNote({ onReload }: { onReload: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <p className="m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
        {t("luchikey.coupons.picker.loadFailed")}
      </p>
      <PillButton size="sm" variant="link" icon={RefreshCw} onClick={onReload}>
        {t("luchikey.coupons.picker.reload")}
      </PillButton>
    </div>
  );
}
