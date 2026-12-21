import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { CircleCheck, FileText, ListOrdered } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  PillButton,
} from "@/components/luchikey/kit";
import type { CreatedOrder, PaymentOrder } from "@/lib/api/relayPayment";
import { formatUsd } from "@/lib/luchikey/format";
import { formatPayAmount } from "@/lib/luchikey/payment";
import { relayQueryKeys, usePublicSettings } from "../../account/queries";
import { openInvoicesPage } from "../../invoices/invoiceIntent";
import { invoiceQueryKeys } from "../../invoices/invoiceQueries";
import { LotteryAfterCredit } from "../../lottery/LotteryAfterCredit";
import { lotteryQueryKeys } from "../../lottery/lotteryQueries";
import { couponKeys } from "../coupons/couponQueries";
import { PaidFacts } from "./PaidFacts";

/**
 * 加到余额里了：刷新会员卡上的余额和兑换记录（入账时网关生成一张兑换码当场兑换掉，
 * 兑换记录里多一条「+$x」；扫码付款时窗口一直在前台，这里不刷新就要等用户自己点「刷新」）。
 * 余额充值到账时网关在同一个事务里发抽奖次数：抽奖也一起刷新（订阅单不发）。
 */
export function useCreditedRefresh(
  credited: boolean,
  isSubscription: boolean,
  isInvoiceFee = false,
) {
  const queryClient = useQueryClient();
  const refreshed = useRef(false);
  useEffect(() => {
    if (!credited || refreshed.current) return;
    refreshed.current = true;
    const isBalance = !isSubscription && !isInvoiceFee;
    const keys: ReadonlyArray<readonly unknown[]> = [
      relayQueryKeys.dashboard,
      relayQueryKeys.profile,
      relayQueryKeys.subscriptions,
      relayQueryKeys.groups,
      relayQueryKeys.pricing,
      relayQueryKeys.platformQuotas,
      relayQueryKeys.redeemHistory,
      ["luchikey-relay", "billing"],
      ...(isInvoiceFee ? [invoiceQueryKeys.all] : []),
      ...(isBalance
        ? [
            lotteryQueryKeys.all,
            invoiceQueryKeys.summary,
            invoiceQueryKeys.ordersAll,
            relayQueryKeys.checkin,
            couponKeys.all,
          ]
        : []),
    ];
    keys.forEach(
      (queryKey) => void queryClient.invalidateQueries({ queryKey }),
    );
  }, [credited, isSubscription, isInvoiceFee, queryClient]);
}

interface PaidPanelProps {
  order: CreatedOrder;
  latest?: PaymentOrder | null;
  /** 已经加到余额里（付了还在入账时 false） */
  credited: boolean;
  onClose: () => void;
  onOpenOrders: () => void;
}

/** 付款成功：入账中 / 到账了；余额充值到账后还有「去抽奖」（抽奖开着、有奖池时） */
export function PaidPanel({
  order,
  latest,
  credited,
  onClose,
  onOpenOrders,
}: PaidPanelProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const invoiceEnabled = usePublicSettings().data?.invoiceEnabled === true;
  const isSubscription = order.orderType === "subscription";
  const isInvoiceFee = order.orderType === "invoice_fee";
  const canRequestInvoice =
    !isInvoiceFee &&
    credited &&
    invoiceEnabled &&
    (!order.currency || order.currency.trim().toUpperCase() === "CNY");
  const payAmount = formatPayAmount(order.payAmount, order.currency, locale);
  return (
    <>
      <DialogHeading
        icon={CircleCheck}
        tone="green"
        title={
          isInvoiceFee
            ? t("luchikey.invoiceFeeOrder.paidTitle", {
                defaultValue: "开票服务费已支付",
              })
            : t(
                credited
                  ? "luchikey.pay.paidTitle"
                  : "luchikey.pay.creditingTitle",
              )
        }
        description={
          isInvoiceFee
            ? t(
                credited
                  ? "luchikey.invoiceFeeOrder.paidSubtitle"
                  : "luchikey.invoiceFeeOrder.creditingSubtitle",
                {
                  defaultValue: credited
                    ? "发票申请已自动进入待审核队列"
                    : "正在同步发票审核状态…",
                },
              )
            : isSubscription
              ? t("luchikey.subscriptions.subPaidNotice")
              : t(
                  credited
                    ? "luchikey.pay.paidSubtitle"
                    : "luchikey.pay.creditingSubtitle",
                  { amount: formatUsd(order.amount, locale) },
                )
        }
      />
      <div className="flex flex-col items-center gap-3 px-7 py-3">
        <p className="lk-num m-0 text-center text-[32px] font-extrabold leading-10 text-[var(--lk-status-ok-fg)]">
          {isSubscription || isInvoiceFee
            ? payAmount
            : `+${formatUsd(order.amount, locale)}`}
        </p>
        <PaidFacts order={order} latest={latest} credited={credited} />
        {credited && !isSubscription && !isInvoiceFee && (
          <LotteryAfterCredit variant="recharge" onBeforeOpen={onClose} />
        )}
      </div>
      <DialogActions>
        {isInvoiceFee ? (
          <PillButton
            variant="outline"
            icon={FileText}
            onClick={() => {
              onClose();
              const invoiceId = latest?.invoiceId ?? order.invoiceId;
              const invoiceNo = latest?.invoiceNo ?? order.invoiceNo;
              openInvoicesPage(
                invoiceId || invoiceNo
                  ? {
                      ...(invoiceId ? { invoiceId } : {}),
                      ...(invoiceNo ? { invoiceNo } : {}),
                    }
                  : undefined,
              );
            }}
          >
            {t("luchikey.invoiceFeeOrder.viewInvoice", {
              defaultValue: "查看发票",
            })}
          </PillButton>
        ) : (
          <>
            <PillButton
              variant="outline"
              icon={ListOrdered}
              onClick={onOpenOrders}
            >
              {t("luchikey.pay.openOrders")}
            </PillButton>
            {canRequestInvoice && (
              <PillButton
                variant="soft"
                icon={FileText}
                onClick={() => {
                  onClose();
                  openInvoicesPage({
                    source: "gateway",
                    orderId: order.orderId,
                  });
                }}
              >
                {t("luchikey.walletMoney.payExtra.goInvoices")}
              </PillButton>
            )}
          </>
        )}
        <PillButton onClick={onClose}>{t("luchikey.pay.done")}</PillButton>
      </DialogActions>
    </>
  );
}
