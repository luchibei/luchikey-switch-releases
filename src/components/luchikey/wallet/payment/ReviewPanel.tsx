import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { ListOrdered, ShieldAlert } from "lucide-react";
import {
  DialogActions,
  DialogHeading,
  PillButton,
} from "@/components/luchikey/kit";
import type { CreatedOrder } from "@/lib/api/relayPayment";
import { formatPayAmount } from "@/lib/luchikey/payment";
import { forgetPayment } from "@/lib/luchikey/paymentStore";
import { useRelayAccountActions } from "../../account/RelayAccountProvider";
import { ContactSupportLink } from "../../support/contact/ContactSupportLink";
import { couponKeys } from "../coupons/couponQueries";

/**
 * 付了款但优惠券冲突（网关把单置为 FAILED / 超出恢复期的 CANCELLED、EXPIRED，并打上
 * 待核对标记）：只做一次——忘掉本机记的付款信息、刷新订单和券包、钱包不再盯余额
 * （不会马上到账，要等人工核对）。在 PayStep 里调用，早于它自己的到账处理。
 */
export function useReviewEffects(review: boolean, orderId: number) {
  const queryClient = useQueryClient();
  const { stopRechargeWatch } = useRelayAccountActions();
  const handled = useRef(false);
  useEffect(() => {
    if (!review || handled.current) return;
    handled.current = true;
    forgetPayment(orderId);
    void queryClient.invalidateQueries({
      queryKey: ["luchikey-relay", "payment-orders"],
    });
    void queryClient.invalidateQueries({ queryKey: couponKeys.all });
    stopRechargeWatch();
  }, [review, orderId, queryClient, stopRechargeWatch]);
}

interface ReviewPanelProps {
  order: CreatedOrder;
  onClose: () => void;
  onOpenOrders: () => void;
}

/**
 * 待人工核对：说清楚钱已经收到、正在核对，别再付一次。不给「重新充值」「我付好了」「补交哈希」，
 * 也不弹「到账」。管理员确认后订单变成已付款、已到账，「我的订单」里随之更新。
 */
export function ReviewPanel({
  order,
  onClose,
  onOpenOrders,
}: ReviewPanelProps) {
  const { t, i18n } = useTranslation();
  const statusText = t("luchikey.coupons.orders.status.review");
  return (
    <>
      <DialogHeading
        icon={ShieldAlert}
        tone="amber"
        title={t("luchikey.coupons.review.title")}
        description={t("luchikey.coupons.review.hint")}
      />
      <div className="flex flex-col gap-2 px-7 py-3">
        <p className="lk-num m-0 text-[12.5px] leading-[18px] text-[var(--lk-ink-3)]">
          {t("luchikey.coupons.review.paid", {
            amount: formatPayAmount(
              order.payAmount,
              order.currency,
              i18n.language,
            ),
            no: order.outTradeNo,
          })}
        </p>
        <ContactSupportLink
          className="self-start"
          topic={t("luchikey.coupons.review.contactTopic")}
          detail={t("luchikey.coupons.orders.contactDetail", {
            no: order.outTradeNo,
            status: statusText,
          })}
        />
      </div>
      <DialogActions>
        <PillButton variant="outline" icon={ListOrdered} onClick={onOpenOrders}>
          {t("luchikey.coupons.review.openOrders")}
        </PillButton>
        <PillButton onClick={onClose}>{t("luchikey.pay.done")}</PillButton>
      </DialogActions>
    </>
  );
}
