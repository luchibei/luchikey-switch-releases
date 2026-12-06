import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { isRelayError } from "@/lib/api/relayAccount";
import { paymentApi, type PaymentOrder } from "@/lib/api/relayPayment";
import { orderPhase } from "@/lib/luchikey/payment";
import { forgetPayment } from "@/lib/luchikey/paymentStore";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { relayQueryKeys } from "../../account/queries";
import { refreshAfterOrderPaid } from "./orderRefresh";
import { orderStatusLabel } from "./orderStatus";
import { paymentErrorText } from "./paymentText";

const COOLDOWN_SECONDS = 5;
const EXPIRED_VERIFY_WINDOW_MS = 24 * 60 * 60 * 1000;

/** 网关只核验 PENDING，以及过期不超过 24 小时的 EXPIRED 订单（reviewRequired 不核验） */
export function canVerifyOrder(order: PaymentOrder, now = Date.now()): boolean {
  if (order.reviewRequired || !order.outTradeNo.trim()) return false;
  const phase = orderPhase(order.status);
  if (phase === "pending") return true;
  if (phase === "expired" && order.expiresAt) {
    const expiresMs = Date.parse(order.expiresAt);
    return (
      Number.isFinite(expiresMs) && now - expiresMs <= EXPIRED_VERIFY_WINDOW_MS
    );
  }
  return false;
}

/** 订单行「核验状态」：调 `payment.verify`，完成后 5 秒冷却，仍待支付或出错时给出行内提示与求助入口 */
export function useVerifyOrder(order: PaymentOrder) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { reportError } = useRelayAccount();
  const [verifying, setVerifying] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);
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

  const cooling = cooldownSec > 0;
  useEffect(() => {
    if (!cooling) return;
    const timer = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooling]);

  const run = async () => {
    if (inFlightRef.current || cooldownSec > 0) return;
    inFlightRef.current = true;
    setVerifying(true);
    setInlineMessage(null);
    setShowSupport(false);
    const target = captureProfileTarget(queryClient);
    try {
      const updated = await paymentApi.verify(order.outTradeNo);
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
      if (updated.reviewRequired) {
        forgetPayment(order.id);
        if (mountedRef.current) {
          setInlineMessage(orderStatusLabel(t, updated));
          setShowSupport(true);
        }
      } else if (code === "COMPLETED") {
        toast.success(t("luchikey.orders.verifyCompleted"));
        forgetPayment(order.id);
        refreshAfterOrderPaid(queryClient, order);
      } else if (code === "PAID" || code === "RECHARGING") {
        toast.success(t("luchikey.orders.verifyCrediting"));
        forgetPayment(order.id);
        refreshAfterOrderPaid(queryClient, order);
      } else if (orderPhase(updated.status) !== "pending") {
        forgetPayment(order.id);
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
      const status = isRelayError(err) ? err.status : undefined;
      let msg: string;
      if (reason === "NOT_FOUND" || status === 404) {
        msg = t("luchikey.orders.verifyNotFound");
      } else if (reason === "FORBIDDEN" || status === 403) {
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
        setVerifying(false);
        setCooldownSec(COOLDOWN_SECONDS);
      }
    }
  };

  return { verifying, cooldownSec, inlineMessage, showSupport, run };
}
