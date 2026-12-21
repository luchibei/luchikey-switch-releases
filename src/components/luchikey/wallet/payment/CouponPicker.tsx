import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, Sparkles } from "lucide-react";
import {
  FIELD_LABEL_CLASS,
  FormErrorAlert,
  PillButton,
} from "@/components/luchikey/kit";
import type { UserCoupon } from "@/lib/api/relayCoupons";
import { formatShortPayAmount } from "@/lib/luchikey/payment";
import { cn } from "@/lib/utils";
import type { NextUnlockCoupon } from "./useTopUpCoupon";
import {
  couponErrorText,
  couponExpiryText,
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
  /** 可用券列表还没有数据（有预选时先画骨架，不说「用不了」） */
  loading: boolean;
  /** 券列表没取到：可以先不用券 */
  loadFailed: boolean;
  /** 选中的券已经不在可用列表里、自动换成了「不用券」：它的名字（见 useTopUpCoupon） */
  goneName: string | null;
  /** 这次本来有充值赠送（活动或阶梯）：选了不叠加的券要说一声 */
  tierBonus: boolean;
  /** 只能用银行卡付的币种（应用里选不了这种币种的券） */
  cardOnlyCurrencies: ReadonlySet<string>;
  onReload: () => void;
  selectedId: number | null;
  onChange: (id: number | null) => void;
  /** 输入的金额；还没填或填错时 null（先能选券，再提示门槛） */
  amount: number | null;
  currency: string;
  /** 选中的券是不是系统自动择优勾选的 */
  autoApplied?: boolean;
  /** 没有立即可用的券时，距离最近的门槛凑单推荐 */
  nextUnlock?: NextUnlockCoupon | null;
  /** 一键凑单：把充值金额调到该券门槛 */
  onApplyMinAmount?: (minAmount: number) => void;
  disabled: boolean;
  quote: CouponQuoteState;
}

/**
 * 充值时选券：「不用券」加每张可用的券（单选，方向键切换）。币种不对、没到门槛的灰着，
 * 写明原因（满 ¥100 可用）。选中的券这次用不了时提示「这次不会使用它」，金额改回来又会用上。
 */
export function CouponPicker(props: CouponPickerProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const labelId = useId();
  const [expanded, setExpanded] = useState(false);
  const { coupons, loadFailed, selectedId } = props;
  if (loadFailed) {
    return (
      <LoadFailedNote
        onReload={props.onReload}
        selected={selectedId !== null}
        disabled={props.disabled}
        onUseNone={() => props.onChange(null)}
      />
    );
  }
  const waiting = props.loading && selectedId !== null;
  if (coupons.length === 0 && selectedId === null && props.goneName === null) {
    return null;
  }
  const selectedCoupon =
    selectedId !== null
      ? (coupons.find((coupon) => coupon.id === selectedId) ?? null)
      : null;
  // 「N 张可用」只数这次金额、币种能用的（灰掉的不算）
  const usableCount = coupons.filter(
    (coupon) => couponUnusable(coupon, props.amount, props.currency) === null,
  ).length;
  const visibleCoupons =
    expanded || coupons.length <= 3
      ? coupons
      : coupons.filter((c, i) => i < 3 || c.id === selectedId);
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend
        id={labelId}
        className={cn(
          FIELD_LABEL_CLASS,
          "mb-1.5 flex w-full items-center gap-2 p-0",
        )}
      >
        <span className="flex-1">{t("luchikey.coupons.picker.label")}</span>
        <span className="lk-num font-normal text-[var(--lk-ink-3)]">
          {t("luchikey.coupons.picker.count", { count: usableCount })}
        </span>
      </legend>
      {props.autoApplied && selectedCoupon && (
        <div
          data-testid="lk-coupon-auto-applied"
          className="inline-flex items-center gap-1.5 self-start rounded-full bg-[var(--lk-status-ok-bg)] px-2.5 py-1 text-[11.5px] font-semibold leading-4 text-[var(--lk-status-ok-fg)]"
        >
          <Sparkles aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span>
            {t("luchikey.coupons.picker.autoApplied", {
              name:
                selectedCoupon.name ||
                couponValueText(t, selectedCoupon.template, locale),
              benefit: couponValueText(t, selectedCoupon.template, locale),
            })}
          </span>
        </div>
      )}
      {usableCount === 0 && props.nextUnlock && props.onApplyMinAmount && (
        <div
          data-testid="lk-coupon-unlock-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] bg-[var(--lk-status-warn-bg)] px-3 py-2 text-[12px] leading-[17px] text-[var(--lk-status-warn-fg)]"
        >
          <span className="min-w-0 flex-1">
            {t("luchikey.coupons.picker.unlockHint", {
              gap: formatShortPayAmount(
                props.nextUnlock.gap,
                props.currency,
                locale,
              ),
              name:
                props.nextUnlock.coupon.name ||
                couponValueText(t, props.nextUnlock.coupon.template, locale),
              benefit: couponValueText(
                t,
                props.nextUnlock.coupon.template,
                locale,
              ),
            })}
          </span>
          <PillButton
            size="sm"
            variant="outline"
            disabled={props.disabled}
            onClick={() =>
              props.onApplyMinAmount?.(props.nextUnlock!.minAmount)
            }
          >
            {t("luchikey.coupons.picker.unlockFill", {
              amount: formatShortPayAmount(
                props.nextUnlock.minAmount,
                props.currency,
                locale,
              ),
            })}
          </PillButton>
        </div>
      )}
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        className="flex min-w-0 flex-col gap-1.5"
      >
        <CouponOption
          name={labelId}
          checked={selectedId === null}
          disabled={props.disabled}
          title={t("luchikey.coupons.picker.none")}
          detail={t("luchikey.coupons.picker.noneHint")}
          onSelect={() => props.onChange(null)}
        />
        {waiting && (
          <div
            aria-hidden="true"
            className="h-10 rounded-[14px] bg-[var(--lk-fill)] motion-safe:animate-pulse"
          />
        )}
        {visibleCoupons.map((coupon) => (
          <CouponChoice
            key={coupon.id}
            group={labelId}
            coupon={coupon}
            {...props}
          />
        ))}
      </div>
      {!expanded && coupons.length > 3 && (
        <PillButton
          size="sm"
          variant="link"
          className="-ms-2.5 self-start"
          onClick={() => setExpanded(true)}
        >
          {t("luchikey.coupons.picker.showAll", { count: coupons.length })}
        </PillButton>
      )}
      <NoStackNote {...props} />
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
  const expiry = couponExpiryText(t, coupon.expiresAt, locale);
  const rule = couponRuleText(t, coupon.template, locale);
  return (
    <CouponOption
      name={group}
      checked={checked}
      // 选中的那张就算这次用不了也留着能选中（金额改回来又能用）；没选的用不了就灰掉
      disabled={disabled || (blocked !== null && !checked)}
      dimmed={blocked !== null}
      title={coupon.name || couponValueText(t, coupon.template, locale)}
      badge={couponValueText(t, coupon.template, locale)}
      detail={blocked ? unusableText(t, blocked, locale) : rule}
      expiry={blocked ? null : expiry}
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
  expiry = null,
  onSelect,
}: {
  name: string;
  checked: boolean;
  disabled: boolean;
  dimmed?: boolean;
  title: string;
  badge?: string;
  detail: string;
  /** 到期时间（快到期的用警示色）；用不了的券只写原因 */
  expiry?: { text: string; soon: boolean } | null;
  onSelect: () => void;
}) {
  return (
    <label
      // 窄窗口里说明行可能放不下：悬停能看到全文
      title={
        expiry
          ? `${title} · ${detail} · ${expiry.text}`
          : `${title} · ${detail}`
      }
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
        onClick={() => {
          if (checked && !disabled) onSelect();
        }}
        onChange={onSelect}
      />
      {/* lk-choice + data-checked：Windows 对比度主题里补边框、选中的换高亮色，键盘焦点画在这里（kit.css） */}
      <span
        data-checked={checked || undefined}
        className={cn(
          "lk-choice flex min-w-0 items-center gap-2.5 rounded-[14px] px-3 py-2 motion-safe:transition-colors",
          "peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--lk-link)]",
          checked
            ? "bg-[var(--lk-selected)] shadow-[inset_0_0_0_1.5px_var(--lk-link)]"
            : dimmed
              ? "bg-transparent shadow-[inset_0_0_0_1px_var(--lk-line)]"
              : "bg-[var(--lk-fill)] hover:bg-[var(--lk-fill-hover)]",
        )}
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={cn(
              "truncate text-[13px] font-bold leading-5",
              dimmed && !checked
                ? "text-[var(--lk-ink-2)]"
                : "text-[var(--lk-ink-1)]",
            )}
          >
            {title}
          </span>
          {/* 说明（含用不了的原因）最多两行，不截成一行：灰掉的券要看得到为什么 */}
          <span className="lk-num line-clamp-2 break-words text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
            {detail}
            {expiry && (
              <>
                {" · "}
                <span
                  className={cn(
                    expiry.soon &&
                      "font-semibold text-[var(--lk-status-warn-fg)]",
                  )}
                >
                  {expiry.text}
                </span>
              </>
            )}
          </span>
        </span>
        {badge && (
          <span
            className={cn(
              "lk-num shrink-0 text-[13px] font-extrabold",
              dimmed
                ? "text-[var(--lk-ink-3)]"
                : "text-[var(--lk-status-warn-fg)]",
            )}
          >
            {badge}
          </span>
        )}
      </span>
    </label>
  );
}

/** 选中的券不叠加充值赠送，而这次本来有赠送：提示一句（不拦着付款） */
function NoStackNote({ coupons, selectedId, tierBonus }: CouponPickerProps) {
  const { t } = useTranslation();
  const selected = coupons.find((coupon) => coupon.id === selectedId);
  if (!tierBonus || !selected || selected.template.stackable) return null;
  return (
    <p className="m-0 text-[12px] leading-[18px] text-[var(--lk-ink-3)]">
      {t("luchikey.coupons.picker.noStack")}
    </p>
  );
}

/** 已经自动换成「不用券」：说是哪一张、为什么 */
function GoneNote({ name }: { name: string }) {
  const { t } = useTranslation();
  return (
    <StatusNote>
      {name
        ? t("luchikey.coupons.picker.preselectGone", { name })
        : t("luchikey.coupons.picker.gone")}
    </StatusNote>
  );
}

/** 选中的券还在加载 / 这次用不了 / 已经没了 / 正在核算 / 核算失败 */
function PickerStatus(props: CouponPickerProps) {
  const { coupons, selectedId, amount, currency, quote } = props;
  const { t, i18n } = useTranslation();
  if (selectedId === null) {
    return props.goneName !== null ? <GoneNote name={props.goneName} /> : null;
  }
  const selected = coupons.find((coupon) => coupon.id === selectedId);
  if (!selected) {
    return props.loading ? (
      <StatusNote muted>{t("luchikey.coupons.picker.loading")}</StatusNote>
    ) : (
      <GoneNote name="" />
    );
  }
  const blocked = couponUnusable(selected, amount, currency);
  if (blocked) {
    const cardOnly =
      blocked.kind === "currency" &&
      props.cardOnlyCurrencies.has(blocked.currency);
    return (
      <div className="flex flex-col gap-1">
        <StatusNote>
          {t("luchikey.coupons.picker.notUsed", {
            name: selected.name,
            reason: unusableText(t, blocked, i18n.language),
          })}
        </StatusNote>
        {cardOnly && (
          <StatusNote muted>
            {t("luchikey.coupons.picker.cardOnlyCurrency", {
              currency: blocked.currency,
            })}
          </StatusNote>
        )}
      </div>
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

/**
 * 券列表没取到。选着（或从券卡预选了）一张券时不能悄悄按原价付：说清这张券还用不上，
 * 付款按钮由 AmountForm 拦着，直到重新加载成功或用户点「不用券」。
 */
function LoadFailedNote({
  onReload,
  selected,
  disabled,
  onUseNone,
}: {
  onReload: () => void;
  selected: boolean;
  disabled: boolean;
  onUseNone: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <p
        role={selected ? "status" : undefined}
        className={cn(
          "m-0 text-[12.5px] leading-[18px]",
          selected
            ? "text-[var(--lk-status-warn-fg)]"
            : "text-[var(--lk-ink-3)]",
        )}
      >
        {t(
          selected
            ? "luchikey.coupons.picker.loadFailedSelected"
            : "luchikey.coupons.picker.loadFailed",
        )}
      </p>
      <PillButton size="sm" variant="link" icon={RefreshCw} onClick={onReload}>
        {t("luchikey.coupons.picker.reload")}
      </PillButton>
      {selected && (
        <PillButton
          size="sm"
          variant="link"
          disabled={disabled}
          onClick={onUseNone}
        >
          {t("luchikey.coupons.picker.useNone")}
        </PillButton>
      )}
    </div>
  );
}
