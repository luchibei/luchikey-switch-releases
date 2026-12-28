import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import type { RelayAccountStatus } from "@/lib/api/relayAccount";
import {
  newIdempotencyKey,
  paymentApi,
  type CreatedOrder,
} from "@/lib/api/relayPayment";
import {
  clearOrderAttempt,
  readOrderAttempt,
  rememberPayment,
  saveOrderAttempt,
} from "@/lib/luchikey/paymentStore";
import { useRelayAccountActions } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { relayQueryKeys } from "../../account/queries";
import { couponKeys } from "../coupons/couponQueries";
import { isCouponReason } from "../coupons/couponText";
import { saveLastChoice } from "./lastChoice";
import {
  afterFailure,
  nextAttempt,
  orderFingerprint,
  type OrderAttempt,
} from "./orderAttempt";
import {
  createOrderErrorText,
  isPaymentSwitchReason,
  isTooManyPending,
} from "./paymentText";
import { refreshIfPaymentSwitched } from "./paymentSwitches";

interface TopUpRequest {
  amount: number;
  /** 输入框里的原文（记下来下次默认填上） */
  amountText: string;
  method: string;
  paymentSubtype?: string | null;
  couponId: number | null;
}

/**
 * 充值下单：同一时间只下一单；每次下单带幂等键（同样的内容在断网、超时后重试时沿用，
 * 内容变了换新的，见 orderAttempt.ts）。下单失败把原因写在对话框里；券的问题顺手刷新
 * 券列表和试算（`COUPON_QUOTE_CHANGED` 之后显示的就是新的金额）。
 */
export function useTopUpSubmit({
  onCreated,
  onCreatingChange,
}: {
  onCreated: (order: CreatedOrder) => void;
  onCreatingChange: (creating: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { watchRecharge, reportError } = useRelayAccountActions();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingLimit, setPendingLimit] = useState(false);
  /** 上一次下单是不是被支付开关拒的（开关重新打开后那条原因就过时了） */
  const [switchRefused, setSwitchRefused] = useState(false);
  const attemptRef = useRef<OrderAttempt | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const finish = () => {
    inFlightRef.current = false;
    if (mountedRef.current) {
      setCreating(false);
      onCreatingChange(false);
    }
  };

  const succeed = (order: CreatedOrder, request: TopUpRequest) => {
    attemptRef.current = null;
    const userId = queryClient.getQueryData<RelayAccountStatus>(
      relayQueryKeys.status,
    )?.user?.id;
    if (userId !== undefined) clearOrderAttempt(userId, "topup");
    saveLastChoice({ amount: request.amountText, method: request.method });
    rememberPayment(order, Date.now(), userId);
    // 券被这一单占住了：券包里它不再是「可用」
    if (request.couponId !== null) {
      void queryClient.invalidateQueries({ queryKey: couponKeys.all });
    }
    // 对话框关了也接着盯余额，到账了提示
    watchRecharge();
    if (mountedRef.current) onCreated(order);
  };

  const fail = (attempt: OrderAttempt, err: unknown, userId?: number) => {
    const next = afterFailure(attempt, err);
    attemptRef.current = next;
    if (userId !== undefined) {
      if (next.retryable) {
        saveOrderAttempt({
          userId,
          scope: "topup",
          fingerprint: next.fingerprint,
          key: next.key,
          retryable: true,
        });
      } else {
        clearOrderAttempt(userId, "topup");
      }
    }
    // 支付或余额直充刚被网关关掉：对话框关了也要刷新，各处「充值」入口跟着收起
    refreshIfPaymentSwitched(queryClient, err);
    if (!mountedRef.current) return;
    setError(createOrderErrorText(t, err));
    setPendingLimit(isTooManyPending(err));
    setSwitchRefused(isPaymentSwitchReason(err));
    // 券过期、被占用、优惠变了：重新取券和试算，界面上是最新的
    if (isCouponReason(err)) {
      void queryClient.invalidateQueries({ queryKey: couponKeys.all });
    }
    reportError(err);
  };

  const submit = async (request: TopUpRequest) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setError(null);
    setPendingLimit(false);
    setSwitchRefused(false);
    setCreating(true);
    onCreatingChange(true);
    const target = captureProfileTarget(queryClient);
    const accountStatus = queryClient.getQueryData<RelayAccountStatus>(
      relayQueryKeys.status,
    );
    const userId = accountStatus?.user?.id;
    const previous =
      attemptRef.current ??
      (userId !== undefined ? readOrderAttempt(userId, "topup") : null);
    const attempt = nextAttempt(
      previous,
      orderFingerprint(request),
      newIdempotencyKey,
    );
    attemptRef.current = attempt;
    if (userId !== undefined) {
      saveOrderAttempt({
        userId,
        scope: "topup",
        fingerprint: attempt.fingerprint,
        key: attempt.key,
        retryable: true,
      });
    }
    const relayBaseUrl = accountStatus?.effectiveOrigin ?? accountStatus?.host;
    try {
      const order = await paymentApi.createTopUp({
        amount: request.amount,
        paymentType: request.method,
        ...(request.paymentSubtype
          ? { paymentSubtype: request.paymentSubtype }
          : {}),
        idempotencyKey: attempt.key,
        relayBaseUrl,
        ...(request.couponId !== null ? { couponId: request.couponId } : {}),
      });
      if (isSameSessionTarget(queryClient, target)) succeed(order, request);
    } catch (err) {
      if (isSameSessionTarget(queryClient, target)) fail(attempt, err, userId);
    } finally {
      finish();
    }
  };

  /** 开关重新打开了：被开关拒的那条原因过时了，清掉；别的原因留着 */
  const clearSwitchRefusal = () => {
    if (!switchRefused) return;
    setSwitchRefused(false);
    setError(null);
  };

  /** 表单自己写或清掉提示（金额不对、改了输入）：这时显示的已经不是开关拒单那条了 */
  const showError = (text: string | null) => {
    setError(text);
    setSwitchRefused(false);
  };

  return {
    creating,
    error,
    setError: showError,
    pendingLimit,
    submit,
    clearSwitchRefusal,
  };
}
