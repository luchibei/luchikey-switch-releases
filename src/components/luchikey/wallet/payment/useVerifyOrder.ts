import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { isRelayError } from "@/lib/api/relayAccount";
import { paymentApi, type PaymentOrder } from "@/lib/api/relayPayment";
import { isCryptoMethod, orderPhase } from "@/lib/luchikey/payment";
import { forgetPayment } from "@/lib/luchikey/paymentStore";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { relayQueryKeys } from "../../account/queries";
import { couponKeys } from "../coupons/couponQueries";
import { refreshAfterOrderPaid } from "./orderRefresh";
import { orderStatusLabel } from "./orderStatus";
import { paymentErrorText } from "./paymentText";

const COOLDOWN_SECONDS = 5;

/** 网关支持对 PENDING、EXPIRED、CANCELLED 全渠道订单重新核验（reviewRequired 不核验） */
export function canVerifyOrder(order: PaymentOrder): boolean {
  if (order.reviewRequired || !order.outTradeNo.trim()) return false;
  const phase = orderPhase(order.status);
  return phase === "pending" || phase === "expired" || phase === "cancelled";
}

/** 订单行「核验状态」：调 `payment.verify`，完成后 5 秒冷却，仍待支付或出错时给出行内提示与求助入口 */
export function useVerifyOrder(order: PaymentOrder) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { status, reportError } = useRelayAccount();
  const consoleOrigin = status?.effectiveOrigin ?? status?.host;
  const [verifying, setVerifying] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [inlineMessage, setInlineMessage] = useState<string | null>(null);
  const [showSupport, setShowSupport] = useState(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const cooldownSec =
    cooldownUntil > now ? Math.ceil((cooldownUntil - now) / 1000) : 0;

  useEffect(() => {
    if (cooldownUntil <= Date.now()) return;
    let timer: number | null = null;
    const stop = () => {
      if (timer === null) return;
      window.clearInterval(timer);
      timer = null;
    };
    const sync = () => {
      const current = Date.now();
      setNow(current);
      if (current >= cooldownUntil) stop();
    };
    const start = () => {
      if (timer !== null || document.hidden || Date.now() >= cooldownUntil) {
        return;
      }
      timer = window.setInterval(sync, 1000);
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        sync();
        start();
      }
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [cooldownUntil]);

  const run = async () => {
    if (inFlightRef.current || cooldownSec > 0) return;
    inFlightRef.current = true;
    setVerifying(true);
    setInlineMessage(null);
    setShowSupport(false);
    const target = captureProfileTarget(queryClient);
    try {
      const updated = await (consoleOrigin
        ? paymentApi.verify(order.outTradeNo, consoleOrigin)
        : paymentApi.verify(order.outTradeNo));
      if (!isSameSessionTarget(queryClient, target)) return;
      queryClient.setQueryData(relayQueryKeys.paymentOrder(order.id), updated);
      if (
        updated.status !== order.status ||
        updated.reviewRequired !== order.reviewRequired
      ) {
        void queryClient.invalidateQueries({
          queryKey: ["luchikey-relay", "payment-orders"],
        });
      }
      const code = updated.status.trim().toUpperCase();
      const orderType = updated.orderType ?? order.orderType;
      if (updated.reviewRequired) {
        forgetPayment(order.id);
        if (orderPhase(order.status) === "pending") {
          void queryClient.invalidateQueries({ queryKey: couponKeys.all });
        }
        if (mountedRef.current) {
          setInlineMessage(orderStatusLabel(t, updated));
          setShowSupport(true);
        }
      } else if (code === "COMPLETED") {
        toast.success(
          orderType === "invoice_fee"
            ? t("luchikey.invoiceFeeOrder.paidTitle", {
                defaultValue: "开票服务费已支付",
              })
            : orderType === "subscription"
              ? t("luchikey.subscriptions.subPaidNotice")
              : t("luchikey.orders.verifyCompleted"),
        );
        forgetPayment(order.id);
        refreshAfterOrderPaid(queryClient, order);
      } else if (code === "PAID" || code === "RECHARGING") {
        toast.success(
          orderType === "invoice_fee"
            ? t("luchikey.invoiceFeeOrder.creditingSubtitle", {
                defaultValue: "正在同步发票审核状态…",
              })
            : orderType === "subscription"
              ? t("luchikey.orders.verifyCreditingSubscription", {
                  defaultValue: "付款已确认，正在为您开通订阅",
                })
              : t("luchikey.orders.verifyCrediting"),
        );
        forgetPayment(order.id);
        refreshAfterOrderPaid(queryClient, order);
      } else if (orderPhase(updated.status) !== "pending") {
        const nextPhase = orderPhase(updated.status);
        if (!(nextPhase === "expired" && isCryptoMethod(order.paymentType))) {
          forgetPayment(order.id);
        }
        if (orderPhase(order.status) === "pending") {
          void queryClient.invalidateQueries({ queryKey: couponKeys.all });
        }
        if (mountedRef.current) {
          setInlineMessage(orderStatusLabel(t, updated));
          setShowSupport(true);
        }
      } else {
        if (mountedRef.current) {
          setInlineMessage(t("luchikey.orders.verifyPending"));
          setShowSupport(true);
        }
      }
    } catch (err) {
      if (!isSameSessionTarget(queryClient, target)) return;
      const reason = isRelayError(err) ? err.reason : undefined;
      const statusCode = isRelayError(err) ? err.status : undefined;
      let msg: string;
      if (reason === "NOT_FOUND" || statusCode === 404) {
        msg = t("luchikey.orders.verifyNotFound");
      } else if (reason === "FORBIDDEN" || statusCode === 403) {
        msg = t("luchikey.orders.verifyForbidden");
      } else {
        msg = t("luchikey.orders.verifyFailed", {
          error: paymentErrorText(t, err),
        });
      }
      if (mountedRef.current) {
        setInlineMessage(msg);
        setShowSupport(true);
      }
      reportError(err);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        const current = Date.now();
        setVerifying(false);
        setNow(current);
        setCooldownUntil(current + COOLDOWN_SECONDS * 1000);
      }
    }
  };

  return { verifying, cooldownSec, inlineMessage, showSupport, run };
}
