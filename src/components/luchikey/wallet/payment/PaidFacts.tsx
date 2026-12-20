import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";
import { useCopyFeedback } from "@/components/luchikey/kit";
import type { CreatedOrder, PaymentOrder } from "@/lib/api/relayPayment";
import { formatUsd } from "@/lib/luchikey/format";
import { formatPayAmount } from "@/lib/luchikey/payment";
import { useRelayDashboard } from "../../account/queries";
import { methodLabel } from "./paymentText";

/**
 * 付款成功页凭证信息：订单号（可复制）、实付和方式、余额单显示到账（含赠送）与现在可用余额。
 */
export function PaidFacts({
  order,
  latest,
  credited,
}: {
  order: CreatedOrder;
  latest?: PaymentOrder | null;
  credited: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { copied, copy } = useCopyFeedback();
  const creditedAtRef = useRef<number | null>(null);
  if (credited && creditedAtRef.current === null) {
    creditedAtRef.current = Date.now();
  }
  const isSubscription = order.orderType === "subscription";
  const isInvoiceFee = order.orderType === "invoice_fee";
  const showBalanceCredit = !isSubscription && !isInvoiceFee;
  const invoiceNo = latest?.invoiceNo ?? order.invoiceNo ?? null;
  const dashboard = useRelayDashboard();

  const payAmount = latest?.payAmount ?? order.payAmount;
  const bonusAmount = latest?.bonusAmount ?? order.bonusAmount;
  const paidText = `${formatPayAmount(payAmount, order.currency, locale)} · ${methodLabel(t, order.paymentType)}`;

  const balanceReady =
    Boolean(dashboard.data) &&
    creditedAtRef.current !== null &&
    dashboard.dataUpdatedAt >= creditedAtRef.current;

  return (
    <div className="lk-panel w-full rounded-[16px] px-4 py-3">
      <dl className="m-0 grid grid-cols-[1fr_auto] items-baseline gap-x-4 gap-y-2 text-[12.5px]">
        <dt className="text-[var(--lk-ink-3)]">
          {t("luchikey.pay.paidFacts.orderNo")}
        </dt>
        <dd className="lk-num m-0 flex items-center gap-1.5 font-semibold text-[var(--lk-ink-1)]">
          <span>{order.outTradeNo}</span>
          {order.outTradeNo && (
            <button
              type="button"
              aria-label={t("luchikey.coupons.orders.copyNo", {
                no: order.outTradeNo,
              })}
              onClick={() =>
                void copy(order.outTradeNo, {
                  successMessage: t("luchikey.pay.paidFacts.copied"),
                  errorMessage: t("luchikey.coupons.orders.copyFailed", {
                    no: order.outTradeNo,
                  }),
                })
              }
              className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[var(--lk-ink-3)] hover:bg-[var(--lk-fill)] hover:text-[var(--lk-ink-1)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--lk-link)]"
            >
              {copied ? (
                <Check aria-hidden="true" className="h-3.5 w-3.5" />
              ) : (
                <Copy aria-hidden="true" className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </dd>

        <dt className="text-[var(--lk-ink-3)]">
          {t("luchikey.pay.paidFacts.paid")}
        </dt>
        <dd className="lk-num m-0 font-semibold text-[var(--lk-ink-1)]">
          {paidText}
        </dd>

        {isInvoiceFee && invoiceNo && (
          <>
            <dt className="text-[var(--lk-ink-3)]">
              {t("luchikey.invoices.detail.invoiceNo", {
                defaultValue: "申请单号",
              })}
            </dt>
            <dd className="lk-num m-0 font-semibold text-[var(--lk-ink-1)]">
              {invoiceNo}
            </dd>
          </>
        )}

        {showBalanceCredit && (
          <>
            <dt className="text-[var(--lk-ink-3)]">
              {t("luchikey.pay.paidFacts.credited")}
            </dt>
            <dd className="lk-num m-0 font-semibold text-[var(--lk-ink-1)]">
              +{formatUsd(order.amount, locale)}
              {bonusAmount > 0 && (
                <span className="text-[var(--lk-ink-3)]">
                  {" "}
                  (
                  {t("luchikey.pay.paidFacts.bonusIncluded", {
                    amount: formatUsd(bonusAmount, locale),
                  })}
                  )
                </span>
              )}
            </dd>
            {credited && (
              <>
                <dt className="text-[var(--lk-ink-3)]">
                  {t("luchikey.pay.paidFacts.balanceNow")}
                </dt>
                <dd className="lk-num m-0 font-semibold text-[var(--lk-ink-1)]">
                  {balanceReady && dashboard.data ? (
                    formatUsd(dashboard.data.availableBalance, locale)
                  ) : dashboard.isError ? (
                    <button
                      type="button"
                      onClick={() => void dashboard.refetch()}
                      className="text-[var(--lk-link)] underline underline-offset-2 hover:opacity-80"
                    >
                      {t("luchikey.home.retry")}
                    </button>
                  ) : (
                    t("luchikey.pay.paidFacts.refreshing")
                  )}
                </dd>
              </>
            )}
          </>
        )}
      </dl>
    </div>
  );
}
