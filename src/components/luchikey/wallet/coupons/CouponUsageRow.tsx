import { useTranslation } from "react-i18next";
import { TicketPercent } from "lucide-react";
import { RoundBadge, StatusPill } from "@/components/luchikey/kit";
import type { CouponUsage } from "@/lib/api/relayCoupons";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import { formatPayAmount } from "@/lib/luchikey/payment";
import {
  usageBadgeTone,
  usageOrderStatus,
  usagePillTone,
  usageStatusLabel,
} from "./couponUsageText";

/**
 * 用券记录的一行：券名和券号；订单号（点开订单详情）、那一单的状态、下单时间；核销时间；
 * 右边是省了多少（减免 / 加赠）和这笔记录的状态。冲突的行加一句「请不要再付一次」。
 */
export function CouponUsageRow({
  usage,
  onOpenOrder,
}: {
  usage: CouponUsage;
  onOpenOrder: (orderId: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const orderStatus = usageOrderStatus(t, usage);
  const facts = [
    orderStatus,
    usage.createdAt
      ? t("luchikey.coupons.usage.created", {
          date: formatDateTime(usage.createdAt, locale),
        })
      : null,
  ].filter((fact): fact is string => Boolean(fact));
  return (
    <li className="lk-row flex gap-3 px-3 py-2.5" data-testid="lk-coupon-usage">
      <RoundBadge
        tone={usageBadgeTone(usage.status)}
        size={36}
        icon={TicketPercent}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-[13.5px] leading-5">
          <span className="truncate font-bold text-[var(--lk-ink-1)]">
            {usage.name || t("luchikey.coupons.usage.couponName")}
          </span>
          <span className="lk-num text-[12px] text-[var(--lk-ink-3)]">
            #{usage.couponId}
          </span>
        </p>
        <p className="lk-num m-0 flex flex-wrap items-center gap-x-1.5 text-[12px] leading-4 text-[var(--lk-ink-3)]">
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label={t("luchikey.coupons.usage.orderAria", {
              id: usage.orderId,
            })}
            onClick={() => onOpenOrder(usage.orderId)}
            className="rounded font-semibold text-[var(--lk-link)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
          >
            {t("luchikey.coupons.usage.order", { id: usage.orderId })}
          </button>
          {facts.map((fact) => (
            <span key={fact}>· {fact}</span>
          ))}
        </p>
        {usage.usedAt && (
          <p className="lk-num m-0 text-[12px] leading-4 text-[var(--lk-ink-3)]">
            {t("luchikey.coupons.usage.used", {
              date: formatDateTime(usage.usedAt, locale),
            })}
          </p>
        )}
        {usage.status === "conflict" && (
          <p className="m-0 text-[12px] leading-4 text-[var(--lk-status-warn-fg)]">
            {t("luchikey.coupons.orders.reviewHint")}
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <UsageAmount usage={usage} locale={locale} />
        <StatusPill
          size="sm"
          tone={usagePillTone(usage.status)}
          title={
            usage.status === "released"
              ? t("luchikey.coupons.usage.releasedTitle")
              : undefined
          }
        >
          {usageStatusLabel(t, usage)}
        </StatusPill>
      </div>
    </li>
  );
}

/** 省了多少：减免（支付币种）、加赠（美元）；都没有写「—」 */
function UsageAmount({
  usage,
  locale,
}: {
  usage: CouponUsage;
  locale: string;
}) {
  const lines = [
    usage.discountAmount > 0
      ? `−${formatPayAmount(usage.discountAmount, usage.currency, locale)}`
      : null,
    usage.bonusAmount > 0 ? `+${formatUsd(usage.bonusAmount, locale)}` : null,
  ].filter((line): line is string => line !== null);
  return (
    <span className="lk-num flex flex-col items-end text-[13px] font-bold leading-[18px] text-[var(--lk-ink-1)]">
      {lines.length > 0
        ? lines.map((line) => <span key={line}>{line}</span>)
        : "—"}
    </span>
  );
}
