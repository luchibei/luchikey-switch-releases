import type { TFunction } from "i18next";
import { isRelayError } from "@/lib/api/relayAccount";
import type { CouponTemplate, UserCoupon } from "@/lib/api/relayCoupons";
import { formatDate } from "@/lib/luchikey/format";
import {
  currencyDigits,
  formatPayAmount,
  normalizeCurrency,
} from "@/lib/luchikey/payment";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";

/**
 * 整数金额不写 .00：「满 ¥100 可用」。只去掉恰好那几位小数的零（看币种的小数位数）：
 * 日元、韩元这类没有小数的币种不动，免得把千分位「¥1,000」误当成小数削成「¥1」。
 */
export function shortMoney(
  amount: number,
  currency: string,
  locale: string,
): string {
  const text = formatPayAmount(amount, currency, locale);
  const digits = currencyDigits(currency);
  if (digits === 0) return text;
  return text.replace(new RegExp(`[.,]0{${digits}}$`), "");
}

/** 百分比最多两位小数（7.5 → 7.5，7.000000001 → 7） */
const percent = (value: number) => String(Math.round(value * 100) / 100);

/** 券种类的名字：满减 / 折扣 / 赠送（网关新加的种类写「优惠券」） */
export function couponKindLabel(
  t: TFunction,
  template: CouponTemplate,
): string {
  return t(`luchikey.coupons.kind.${template.kind ?? "other"}`);
}

/** 券面上最大的那行字：减 ¥10 / 减 5% / 加赠 5% */
export function couponValueText(
  t: TFunction,
  template: CouponTemplate,
  locale: string,
): string {
  switch (template.kind) {
    case "fixed":
      return t("luchikey.coupons.value.fixed", {
        amount: shortMoney(template.value, template.currency, locale),
      });
    case "percent":
      return t("luchikey.coupons.value.percent", {
        percent: percent(template.value),
      });
    case "bonus":
      return t("luchikey.coupons.value.bonus", {
        percent: percent(template.value),
      });
    default:
      return String(template.value);
  }
}

/** 门槛：满 ¥100 可用 / 无门槛；折扣券有封顶时加上「最多减 ¥20」 */
export function couponRuleText(
  t: TFunction,
  template: CouponTemplate,
  locale: string,
): string {
  const threshold =
    template.minAmount > 0
      ? t("luchikey.coupons.rule.min", {
          amount: shortMoney(template.minAmount, template.currency, locale),
        })
      : t("luchikey.coupons.rule.noMin");
  if (template.kind !== "percent" || template.maxDiscount <= 0) {
    return threshold;
  }
  return t("luchikey.coupons.rule.withCap", {
    rule: threshold,
    cap: shortMoney(template.maxDiscount, template.currency, locale),
  });
}

/** 发放来源：认识的写中文，其余原样 */
const KNOWN_SOURCES = new Set([
  "admin",
  "qq_checkin",
  "qq_invite",
  "qq_lottery",
  "qq_growth",
  "qq_streak",
  "qq_ranking",
]);

export function couponSourceLabel(t: TFunction, source: string): string {
  const code = source.trim().toLowerCase();
  if (KNOWN_SOURCES.has(code)) return t(`luchikey.coupons.source.${code}`);
  return code ? source : t("luchikey.coupons.source.unknown");
}

type CouponUnusable =
  | { kind: "currency"; currency: string }
  | { kind: "minAmount"; min: number; currency: string };

/**
 * 这张券这次能不能用（和网页控制台一样只看币种和门槛；其余由网关试算时判断）。
 * 金额还没填时不算不能用：先让人选券，再提示门槛。
 */
export function couponUnusable(
  coupon: UserCoupon,
  amount: number | null,
  currency: string,
): CouponUnusable | null {
  const couponCurrency = normalizeCurrency(coupon.template.currency);
  if (couponCurrency !== normalizeCurrency(currency)) {
    return { kind: "currency", currency: couponCurrency };
  }
  if (amount !== null && amount < coupon.template.minAmount) {
    return {
      kind: "minAmount",
      min: coupon.template.minAmount,
      currency: couponCurrency,
    };
  }
  return null;
}

export function unusableText(
  t: TFunction,
  reason: CouponUnusable,
  locale: string,
): string {
  return reason.kind === "currency"
    ? t("luchikey.coupons.unusable.currency", { currency: reason.currency })
    : t("luchikey.coupons.unusable.minAmount", {
        amount: shortMoney(reason.min, reason.currency, locale),
      });
}

/** 网关的券错误码里有专门说法的 */
const COUPON_REASONS = new Set([
  "COUPON_UNAVAILABLE",
  "COUPON_MIN_AMOUNT",
  "COUPON_CURRENCY_MISMATCH",
  "COUPON_NO_BENEFIT",
  "COUPON_QUOTE_CHANGED",
  "COUPON_INVALID",
]);

export function isCouponReason(error: unknown): boolean {
  return (
    isRelayError(error) &&
    Boolean(error.reason && COUPON_REASONS.has(error.reason))
  );
}

/** 券相关的出错提示：认识的错误码说人话，其余照通用的说法 */
export function couponErrorText(t: TFunction, error: unknown): string {
  if (isRelayError(error) && error.reason && COUPON_REASONS.has(error.reason)) {
    return t(`luchikey.coupons.errors.${error.reason}`);
  }
  return relayErrorMessage(t, error);
}

/** 几天内到期算「快到期」（用警示色） */
const EXPIRES_SOON_DAYS = 3;
const DAY_MS = 86_400_000;

const startOfDay = (time: number) => {
  const date = new Date(time);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
};

export interface CouponExpiry {
  text: string;
  /** 3 天内到期：用警示色 */
  soon: boolean;
}

/**
 * 到期时间（按本机日期算天数）：当天写「今天到期」，1–3 天写「N 天后到期」，其余写「日期 到期」。
 * 没有到期时间或认不出时 null。
 */
export function couponExpiryText(
  t: TFunction,
  expiresAt: string | null,
  locale: string,
  now: number = Date.now(),
): CouponExpiry | null {
  if (!expiresAt) return null;
  const at = Date.parse(expiresAt);
  if (!Number.isFinite(at)) return null;
  const days = Math.round((startOfDay(at) - startOfDay(now)) / DAY_MS);
  if (days < 0) return null;
  if (days === 0) {
    return { text: t("luchikey.coupons.picker.expiresToday"), soon: true };
  }
  if (days <= EXPIRES_SOON_DAYS) {
    return {
      text: t("luchikey.coupons.picker.expiresSoon", { count: days }),
      soon: true,
    };
  }
  return {
    text: t("luchikey.coupons.picker.expires", {
      date: formatDate(expiresAt, locale),
    }),
    soon: false,
  };
}

/** 可用的券按到期先后排（快到期的在前，没有到期时间的放最后；同时到期按 id） */
export function sortByExpiry(coupons: readonly UserCoupon[]): UserCoupon[] {
  const expiry = (coupon: UserCoupon) => {
    const at = coupon.expiresAt ? Date.parse(coupon.expiresAt) : Number.NaN;
    return Number.isFinite(at) ? at : Number.POSITIVE_INFINITY;
  };
  return [...coupons].sort((a, b) => {
    const [first, second] = [expiry(a), expiry(b)];
    if (first !== second) return first < second ? -1 : 1;
    return a.id - b.id;
  });
}
