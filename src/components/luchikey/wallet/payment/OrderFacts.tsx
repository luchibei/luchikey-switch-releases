import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Check, Copy } from "lucide-react";
import { useCopyFeedback } from "@/components/luchikey/kit";
import type { PaymentOrder } from "@/lib/api/relayPayment";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import { formatPayAmount } from "@/lib/luchikey/payment";

/** 手续费、赠送、券、退款：有才写 */
function amountFacts(
  t: TFunction,
  order: PaymentOrder,
  locale: string,
): string[] {
  const coupon = order.coupon;
  const couponParts = coupon
    ? [
        t("luchikey.coupons.orders.coupon", { name: coupon.name }),
        ...(coupon.discountAmount > 0
          ? [
              t("luchikey.coupons.orders.couponDiscount", {
                amount: formatPayAmount(
                  coupon.discountAmount,
                  order.currency,
                  locale,
                ),
              }),
            ]
          : []),
        ...(coupon.bonusAmount > 0
          ? [
              t("luchikey.coupons.orders.couponBonus", {
                amount: formatUsd(coupon.bonusAmount, locale),
              }),
            ]
          : []),
      ].join(" ")
    : null;
  return [
    order.invoiceNo
      ? t("luchikey.invoiceFeeOrder.linkedInvoice", {
          no: order.invoiceNo,
          defaultValue: `关联发票：${order.invoiceNo}`,
        })
      : null,
    order.feeRate > 0
      ? t("luchikey.coupons.orders.fee", { rate: order.feeRate })
      : null,
    order.bonusAmount > 0
      ? t("luchikey.coupons.orders.bonus", {
          amount: formatUsd(order.bonusAmount, locale),
        })
      : null,
    couponParts,
    (order.refundAmount ?? 0) > 0
      ? t("luchikey.coupons.orders.refunded", {
          amount: formatPayAmount(
            order.refundAmount ?? 0,
            order.amountCurrency ??
              (order.orderType === "balance"
                ? "USD"
                : (order.currency ?? "USD")),
            locale,
          ),
        })
      : null,
  ].filter((fact): fact is string => Boolean(fact));
}

/**
 * 订单一行下面的小字：订单号（点一下复制，找客服、对账都要它）和金额细节；
 * 退款说明、等人工核对的提醒各占一行。
 */
export function OrderFacts({ order }: { order: PaymentOrder }) {
  const { t, i18n } = useTranslation();
  const { copied, copy } = useCopyFeedback();
  const facts = amountFacts(t, order, i18n.language);
  return (
    <div className="flex w-full min-w-0 flex-col gap-0.5 ps-[52px]">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
        {order.outTradeNo && (
          <button
            type="button"
            aria-label={t("luchikey.coupons.orders.copyNo", {
              no: order.outTradeNo,
            })}
            title={t("luchikey.coupons.orders.copyNo", {
              no: order.outTradeNo,
            })}
            onClick={() =>
              void copy(order.outTradeNo, {
                successMessage: t("luchikey.coupons.orders.copied"),
                errorMessage: t("luchikey.coupons.orders.copyFailed", {
                  no: order.outTradeNo,
                }),
              })
            }
            className="lk-num inline-flex min-w-0 items-center gap-1 rounded-full hover:text-[var(--lk-ink-1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lk-link)]"
          >
            <span className="truncate">
              {t("luchikey.coupons.orders.orderNo", { no: order.outTradeNo })}
            </span>
            {copied ? (
              <Check aria-hidden="true" className="lk-icon h-3 w-3 shrink-0" />
            ) : (
              <Copy aria-hidden="true" className="lk-icon h-3 w-3 shrink-0" />
            )}
          </button>
        )}
        {facts.map((fact) => (
          <span key={fact} className="lk-num">
            {fact}
          </span>
        ))}
      </div>
      {order.refundRequestReason && (
        <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
          {t("luchikey.coupons.orders.refundRequestReason", {
            reason: order.refundRequestReason,
            defaultValue: `退款申请原因：${order.refundRequestReason}`,
          })}
          {order.refundRequestedAt
            ? `（${formatDateTime(order.refundRequestedAt, i18n.language)}）`
            : ""}
        </p>
      )}
      {!order.refundRequestReason && order.refundRequestedAt && (
        <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
          {t("luchikey.coupons.orders.refundRequestedAt", {
            time: formatDateTime(order.refundRequestedAt, i18n.language),
            defaultValue: `退款申请时间：${formatDateTime(order.refundRequestedAt, i18n.language)}`,
          })}
        </p>
      )}
      {order.refundReason && (
        <p className="m-0 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
          {t("luchikey.coupons.orders.refundReason", {
            reason: order.refundReason,
          })}
        </p>
      )}
      {order.failReason && (
        <p className="m-0 text-[12px] leading-4 text-[var(--lk-danger-fg)]">
          {t("luchikey.coupons.orders.failReason", {
            reason: order.failReason,
          })}
        </p>
      )}
      {order.reviewRequired && (
        <p className="m-0 text-[12px] leading-4 text-[var(--lk-status-warn-fg)]">
          {t("luchikey.coupons.orders.reviewHint")}
        </p>
      )}
    </div>
  );
}
