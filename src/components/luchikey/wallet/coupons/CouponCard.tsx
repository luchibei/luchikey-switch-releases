import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { StatusPill, type StatusTone } from "@/components/luchikey/kit";
import type { CouponKind, UserCoupon } from "@/lib/api/relayCoupons";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import { cn } from "@/lib/utils";
import { orderStatusCodeLabel } from "../payment/orderStatus";
import {
  couponKindLabel,
  couponRuleText,
  couponSourceLabel,
  couponValueText,
  shortMoney,
} from "./couponText";

/** 券左边那一块的颜色：满减偏橙、折扣偏蓝、赠送偏绿；用过、过期的变灰 */
const KIND_TONE: Record<CouponKind | "other", string> = {
  fixed: "bg-[var(--lk-status-warn-bg)] text-[var(--lk-status-warn-fg)]",
  percent: "bg-[var(--lk-status-info-bg)] text-[var(--lk-status-info-fg)]",
  bonus: "bg-[var(--lk-status-ok-bg)] text-[var(--lk-status-ok-fg)]",
  other: "bg-[var(--lk-status-cyan-bg)] text-[var(--lk-status-cyan-fg)]",
};
const ENDED_TONE =
  "bg-[var(--lk-status-off-bg)] text-[var(--lk-status-off-fg)]";

const STATUS_TONE: Record<string, StatusTone> = {
  available: "ok",
  reserved: "warn",
  used: "off",
  expired: "off",
  revoked: "off",
};

/**
 * 一张券（卡包风格的票根）：左边是优惠多少和种类，右边是券名、门槛、有效期、来源和券号；
 * 用过的写用在哪一单（和那一单现在的状态）、省了多少。`actions` 放在右列底部（去使用、查看订单）。
 */
export function CouponCard({
  coupon,
  actions,
}: {
  coupon: UserCoupon;
  actions?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const template = coupon.template;
  const status = coupon.status ?? "unknown";
  const ended = status !== "available" && status !== "reserved";
  return (
    <article
      aria-label={coupon.name || couponKindLabel(t, template)}
      data-testid="lk-coupon-card"
      className="lk-row flex h-full min-w-0 items-stretch gap-3 p-2"
    >
      <div
        className={cn(
          "flex w-[92px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-[14px] px-2 py-2.5 text-center",
          ended ? ENDED_TONE : KIND_TONE[template.kind ?? "other"],
        )}
      >
        <span className="lk-num text-[16px] font-extrabold leading-5">
          {couponValueText(t, template, locale)}
        </span>
        <span className="text-[11.5px] font-semibold leading-4">
          {couponKindLabel(t, template)}
        </span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5 pe-1.5">
        <div className="flex min-w-0 items-start justify-between gap-2">
          <h3 className="m-0 truncate text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]">
            {coupon.name || couponKindLabel(t, template)}
          </h3>
          {status !== "available" && (
            <StatusPill size="sm" tone={STATUS_TONE[status] ?? "off"}>
              {t(`luchikey.coupons.status.${status}`)}
            </StatusPill>
          )}
        </div>
        <p className="m-0 flex flex-wrap gap-x-1 break-keep break-words text-[12.5px] leading-[18px] text-[var(--lk-ink-2)]">
          <span>{couponRuleText(t, template, locale)}</span>
          <span>
            ·{" "}
            {t("luchikey.coupons.card.currency", {
              currency: template.currency,
            })}
          </span>
        </p>
        <CouponMeta coupon={coupon} />
        {actions && (
          <div className="mt-auto flex flex-wrap items-center justify-end gap-1.5 pt-1">
            {actions}
          </div>
        )}
      </div>
    </article>
  );
}

/** 第一行小字：用在哪一单（加上那一单现在的状态，比如「已退款」）/ 锁在哪一单 / 有效期 */
function orderLine(t: TFunction, coupon: UserCoupon, locale: string) {
  if (coupon.status === "used" && coupon.usedAt && coupon.orderId) {
    const line = t("luchikey.coupons.card.usedOn", {
      date: formatDateTime(coupon.usedAt, locale),
      order: coupon.orderId,
    });
    const status = orderStatusCodeLabel(t, coupon.orderStatus);
    return status
      ? t("luchikey.coupons.card.orderStatus", { line, status })
      : line;
  }
  if (coupon.status === "reserved" && coupon.orderId) {
    return t("luchikey.coupons.card.lockedOn", { order: coupon.orderId });
  }
  return coupon.expiresAt
    ? t("luchikey.coupons.card.expires", {
        date: formatDateTime(coupon.expiresAt, locale),
      })
    : null;
}

/** 小字：有效期 / 用在哪一单、省了多少、来源和券号、能不能叠加 */
function CouponMeta({ coupon }: { coupon: UserCoupon }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const sourceParts = [
    t("luchikey.coupons.card.source", {
      source: couponSourceLabel(t, coupon.source),
    }),
    // 券号：用券记录按券 ID 搜索时要用
    `#${coupon.id}`,
    t(
      coupon.template.stackable
        ? "luchikey.coupons.card.stackYes"
        : "luchikey.coupons.card.stackNo",
    ),
  ];
  const lines = [
    orderLine(t, coupon, locale),
    coupon.status === "used" && coupon.discountAmount > 0
      ? t("luchikey.coupons.card.saved", {
          amount: shortMoney(
            coupon.discountAmount,
            coupon.template.currency,
            locale,
          ),
        })
      : null,
    coupon.status === "used" && coupon.bonusAmount > 0
      ? t("luchikey.coupons.card.bonusGot", {
          amount: formatUsd(coupon.bonusAmount, locale),
        })
      : null,
  ].filter((line): line is string => Boolean(line));
  return (
    <>
      {lines.map((line) => (
        <p
          key={line}
          className="lk-num m-0 break-keep break-words text-[11.5px] leading-4 text-[var(--lk-ink-3)]"
        >
          {line}
        </p>
      ))}
      <p className="lk-num m-0 flex flex-wrap gap-x-1 break-keep break-words text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
        {sourceParts.map((part, index) => (
          <span key={part}>{index === 0 ? part : `· ${part}`}</span>
        ))}
      </p>
    </>
  );
}
