import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { LifeBuoy, RefreshCw, Undo2 } from "lucide-react";
import { PillButton, StatusPill } from "@/components/luchikey/kit";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import type { RelayAccountStatus } from "@/lib/api/relayAccount";
import {
  paymentApi,
  type CreatedOrder,
  type PaymentOrder,
} from "@/lib/api/relayPayment";
import { formatDateTime, formatUsd } from "@/lib/luchikey/format";
import {
  formatPayAmount,
  isCrediting,
  isCryptoMethod,
  orderPhase,
  type OrderPhase,
} from "@/lib/luchikey/payment";
import { forgetPayment, recallPayment } from "@/lib/luchikey/paymentStore";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { relayQueryKeys } from "../../account/queries";
import { ContactSupportLink } from "../../support/contact/ContactSupportLink";
import type { OrderTicketKind } from "../../support/ticketDraft";
import { couponKeys } from "../coupons/couponQueries";
import { MethodBadge } from "./MethodBadge";
import { OrderFacts } from "./OrderFacts";
import { refreshAfterOrderPaid } from "./orderRefresh";
import {
  orderStatusLabel,
  orderStatusTone,
  resumeFromServer,
} from "./orderStatus";
import { methodLabel, paymentErrorText } from "./paymentText";
import { useCryptoResume } from "./useCryptoResume";
import { canVerifyOrder, useVerifyOrder } from "./useVerifyOrder";

/** 各类订单开哪种工单（付了还在入账的另算，见 orderTicketKind）；没列出的不显示按钮 */
const TICKET_PHASES: Partial<Record<OrderPhase, OrderTicketKind>> = {
  paid: "invoice",
  failed: "problem",
  expired: "problem",
  refunding: "problem",
  refundFailed: "problem",
};

/**
 * 这笔订单开哪种工单，按钮上的字和预填的内容都只看这里：只有已完成（COMPLETED）的是
 * 「开票 / 售后」；付了还在入账的（PAID / RECHARGING）、等人工核对的和失败、过期、退款中、
 * 退款失败的是「问题反馈」；待支付、自己取消的、已退款的不用开（null）。
 */
function orderTicketKind(order: PaymentOrder): OrderTicketKind | null {
  // orderPhase 把付了还在入账的也算成 paid：钱还没加到余额里，多半是来问为什么没到账，不是开票
  if (isCrediting(order.status) || order.reviewRequired) return "problem";
  return TICKET_PHASES[orderPhase(order.status)] ?? null;
}

interface OrderRowProps {
  order: PaymentOrder;
  canRefund: boolean;
  onResume: (order: CreatedOrder) => void;
  onRefund: () => void;
  /** 开这一种工单（就是按钮上写的那种）；网关没开工单时 null */
  onTicket: ((kind: OrderTicketKind) => void) | null;
  onCancellingChange: (busy: boolean) => void;
}

/**
 * 订单的一行：金额、方式、时间、状态；下面是订单号（可复制）、手续费、赠送、券、退款。
 * 待支付的能继续付（本机记着的付款信息，没有时用网关给的付款页 / 二维码）或取消。
 */
export function OrderRow(props: OrderRowProps) {
  const { order, canRefund, onResume, onRefund, onTicket } = props;
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const phase = orderPhase(order.status);
  const currentUserId = queryClient.getQueryData<RelayAccountStatus>(
    relayQueryKeys.status,
  )?.user?.id;
  // 付了但券冲突、等人工核对：不再给「继续支付」「补交哈希」（免得再付一次）
  const reviewing = order.reviewRequired;
  const expiredCrypto =
    !reviewing && phase === "expired" && isCryptoMethod(order.paymentType);
  const needResume = !reviewing && (phase === "pending" || expiredCrypto);
  const recallKey = needResume ? `${order.id}:${currentUserId ?? ""}` : null;
  const [recallState, setRecallState] = useState<{
    key: string;
    order: CreatedOrder | null;
  } | null>(null);
  useEffect(() => {
    if (!recallKey) {
      setRecallState(null);
      return;
    }
    setRecallState({
      key: recallKey,
      order: recallPayment(order.id, Date.now(), currentUserId),
    });
  }, [recallKey, order.id, currentUserId]);
  const recallPending = recallKey !== null && recallState?.key !== recallKey;
  const localStored = needResume
    ? ((recallState?.key === recallKey ? recallState.order : null) ??
      resumeFromServer(order))
    : null;
  const cryptoResume = useCryptoResume(
    order,
    localStored !== null || recallPending,
  );
  const stored = localStored ?? cryptoResume.resolved;
  const canVerify = canVerifyOrder(order);
  const verify = useVerifyOrder(order);
  const ticketKind = orderTicketKind(order);
  const cancel = useCancelOrder(order, props.onCancellingChange);
  const [confirming, setConfirming] = useState(false);
  const statusText = orderStatusLabel(t, order);

  const title =
    order.orderType === "subscription"
      ? t("luchikey.orders.subscription")
      : t("luchikey.orders.topUpRow", {
          amount: formatUsd(order.amount, locale),
        });
  return (
    <li className="lk-row flex flex-wrap items-center gap-3 px-3 py-2.5">
      <MethodBadge method={order.paymentType} />
      <div className="flex min-w-0 flex-[1_1_180px] flex-col">
        <span className="truncate text-[13.5px] font-bold leading-5 text-[var(--lk-ink-1)]">
          {title}
        </span>
        <span className="lk-num truncate text-[12px] leading-4 text-[var(--lk-ink-3)]">
          {[
            formatPayAmount(order.payAmount, order.currency, locale),
            methodLabel(t, order.paymentType),
            formatDateTime(order.createdAt, locale),
          ].join(" · ")}
        </span>
      </div>
      <StatusPill tone={orderStatusTone(order)}>{statusText}</StatusPill>
      <div className="flex flex-wrap items-center gap-1.5">
        {(stored || cryptoResume.loading) && (
          <PillButton
            size="sm"
            variant="soft"
            loading={cryptoResume.loading}
            disabled={cryptoResume.loading || !stored}
            onClick={() => stored && onResume(stored)}
          >
            {expiredCrypto
              ? t("luchikey.orders.submitHashResume")
              : t("luchikey.orders.resume")}
          </PillButton>
        )}
        {canVerify && (
          <PillButton
            size="sm"
            variant="soft"
            icon={RefreshCw}
            loading={verify.verifying}
            disabled={verify.verifying || verify.cooldownSec > 0}
            title={
              verify.cooldownSec > 0
                ? t("luchikey.orders.verifyCooldown", {
                    seconds: verify.cooldownSec,
                  })
                : undefined
            }
            onClick={() => void verify.run()}
          >
            {t("luchikey.orders.verify")}
          </PillButton>
        )}
        {phase === "pending" && (
          <PillButton
            size="sm"
            variant="muted"
            loading={cancel.cancelling}
            onClick={() => setConfirming(true)}
          >
            {t("luchikey.orders.cancel")}
          </PillButton>
        )}
        {canRefund && (
          <PillButton size="sm" variant="muted" icon={Undo2} onClick={onRefund}>
            {t("luchikey.orders.refund")}
          </PillButton>
        )}
        {onTicket && ticketKind && (
          <PillButton
            size="sm"
            variant="ghost"
            icon={LifeBuoy}
            onClick={() => onTicket(ticketKind)}
          >
            {t(
              ticketKind === "invoice"
                ? "luchikey.orders.invoiceTicket"
                : "luchikey.orders.problemTicket",
            )}
          </PillButton>
        )}
        {!onTicket && ticketKind === "problem" && (
          // 网关没开工单：出了问题的订单至少能找到客服，订单号和状态一起带过去
          <ContactSupportLink
            topic={t("luchikey.coupons.contactTopic")}
            detail={t("luchikey.coupons.orders.contactDetail", {
              no: order.outTradeNo,
              status: statusText,
            })}
          />
        )}
      </div>
      {cryptoResume.unavailable && (
        <p className="m-0 basis-full ps-[52px] text-[12px] text-[var(--lk-ink-3)]">
          {t("luchikey.orders.checkoutGone")}
        </p>
      )}
      {verify.inlineMessage && (
        <div
          role="status"
          className="flex basis-full flex-wrap items-center gap-2 ps-[52px] text-[12.5px] text-[var(--lk-ink-2)]"
        >
          <span>{verify.inlineMessage}</span>
          {verify.showSupport &&
            (onTicket ? (
              <PillButton
                size="sm"
                variant="link"
                icon={LifeBuoy}
                onClick={() => onTicket("problem")}
              >
                {t("luchikey.orders.problemTicket")}
              </PillButton>
            ) : (
              <ContactSupportLink
                topic={t("luchikey.coupons.contactTopic")}
                detail={t("luchikey.coupons.orders.contactDetail", {
                  no: order.outTradeNo,
                  status: statusText,
                })}
              />
            ))}
        </div>
      )}
      <OrderFacts order={order} />
      <ConfirmDialog
        isOpen={confirming}
        title={t("luchikey.orders.cancelTitle")}
        message={t("luchikey.orders.cancelMessage")}
        confirmText={t("luchikey.orders.cancelConfirm")}
        cancelText={t("luchikey.orders.keepOrder")}
        variant="destructive"
        zIndex="top"
        onConfirm={() => {
          setConfirming(false);
          void cancel.run();
        }}
        onCancel={() => setConfirming(false)}
      />
    </li>
  );
}

/** 取消待支付的订单：渠道那边其实已经付了时按到账处理，刷新余额、兑换记录（订阅的再加订阅） */
function useCancelOrder(
  order: PaymentOrder,
  onCancellingChange: (busy: boolean) => void,
) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { reportError } = useRelayAccount();
  const [cancelling, setCancelling] = useState(false);
  const mountedRef = useRef(true);
  const cancellingRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (cancellingRef.current) {
        cancellingRef.current = false;
        onCancellingChange(false);
      }
    };
  }, [onCancellingChange]);

  const run = async () => {
    if (cancellingRef.current) return;
    cancellingRef.current = true;
    setCancelling(true);
    onCancellingChange(true);
    const target = captureProfileTarget(queryClient);
    try {
      const result = await paymentApi.cancel(order.id);
      if (!isSameSessionTarget(queryClient, target)) return;
      forgetPayment(order.id);
      toast.success(
        result.alreadyPaid
          ? t("luchikey.orders.alreadyPaid")
          : t("luchikey.orders.cancelled"),
      );
      await queryClient.invalidateQueries({
        queryKey: ["luchikey-relay", "payment-orders"],
      });
      // 用了券的单取消后券退回来；按 id 打开的订单详情也要刷新，不然一直停在待支付
      void queryClient.invalidateQueries({ queryKey: couponKeys.all });
      void queryClient.invalidateQueries({
        queryKey: relayQueryKeys.paymentOrder(order.id),
      });
      if (result.alreadyPaid) refreshAfterOrderPaid(queryClient, order);
    } catch (error) {
      if (!isSameSessionTarget(queryClient, target)) return;
      toast.error(
        t("luchikey.pay.cancelFailed", { error: paymentErrorText(t, error) }),
      );
      reportError(error);
    } finally {
      if (cancellingRef.current) {
        cancellingRef.current = false;
        onCancellingChange(false);
      }
      if (mountedRef.current) setCancelling(false);
    }
  };

  return { cancelling, run };
}
