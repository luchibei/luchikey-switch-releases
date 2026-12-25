import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isRelayError } from "@/lib/api/relayAccount";
import { paymentApi, type PaymentOrder } from "@/lib/api/relayPayment";
import {
  canVerifyWithProvider,
  isCrediting,
  orderPhase,
} from "@/lib/luchikey/payment";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { relayQueryKeys, useRelaySignedIn } from "../../account/queries";
import { useRelayAccount } from "../../account/RelayAccountProvider";

/** 付款中每隔多久查一次订单（和网页控制台一样） */
export const ORDER_POLL_MS = 3000;
/** 限流（429）时 retryAfter 的最小下限（防止服务端返回 0 或过小值导致高频空转） */
export const ORDER_MIN_RETRY_AFTER_MS = 3000;
/** 支付宝、微信：每隔多久让网关去渠道主动查一次，最多几次（和网页控制台一样） */
const VERIFY_MS = 15_000;
const MAX_VERIFIES = 6;
/** 单次打开付款页的兜底最大轮询时长（35 分钟，覆盖 30 分钟默认有效期） */
const MAX_WATCH_MS = 35 * 60_000;
export const ORDER_MAX_BACKOFF_MS = 30_000;
/** 服务端显式返回 429 retryAfter 时的最大上限（5 分钟），避免被普通退避上限压回 30 秒 */
export const ORDER_MAX_RETRY_AFTER_MS = 300_000;

function isTerminalWatchError(error: unknown): boolean {
  return (
    isRelayError(error) &&
    (error.kind === "notFound" ||
      error.kind === "forbidden" ||
      error.kind === "invalidRequest" ||
      error.kind === "notSignedIn" ||
      error.kind === "sessionExpired")
  );
}

/** 计算订单轮询下次间隔：限流 retryAfter 做正数/有限值校验并施加最小下限保护 */
export function computeOrderPollInterval(params: {
  elapsedMs: number;
  status: "pending" | "error" | "success";
  error: unknown;
  fetchFailureCount: number;
  data?: PaymentOrder;
}): number | false {
  if (params.elapsedMs > MAX_WATCH_MS) {
    return false;
  }
  if (params.status === "error") {
    if (isTerminalWatchError(params.error)) return false;
    const expBackoff = Math.min(
      ORDER_MAX_BACKOFF_MS,
      ORDER_POLL_MS * 2 ** Math.min(3, Math.max(1, params.fetchFailureCount)),
    );
    if (isRelayError(params.error) && params.error.kind === "rateLimited") {
      const retryAfter = params.error.retryAfter;
      if (
        typeof retryAfter === "number" &&
        Number.isFinite(retryAfter) &&
        retryAfter > 0
      ) {
        return Math.min(
          ORDER_MAX_RETRY_AFTER_MS,
          Math.max(ORDER_MIN_RETRY_AFTER_MS, retryAfter * 1000),
        );
      }
      return Math.max(ORDER_MIN_RETRY_AFTER_MS, expBackoff);
    }
    return expBackoff;
  }
  // 付了但券冲突、等人工核对：立即停（和网页一样），不会马上到账
  if (params.data?.reviewRequired) return false;
  const status = params.data?.status;
  // 待支付、以及付了还在入账时接着查：真加到余额里了对话框才说「到账了」
  if (!status || orderPhase(status) === "pending" || isCrediting(status)) {
    return ORDER_POLL_MS;
  }
  return false;
}

/**
 * 盯着一笔订单直到它不再是「待支付」：每 3 秒查一次状态；支付宝、微信还会每 15 秒让网关去
 * 渠道主动查一次（最多 6 次），付了的话当场入账，不用等渠道回调。对话框关掉就停。
 */
export function useOrderWatch(
  orderId: number | null,
  outTradeNo: string,
  paymentType: string,
) {
  const queryClient = useQueryClient();
  const signedIn = useRelaySignedIn();
  const { status } = useRelayAccount();
  const consoleOrigin = status?.effectiveOrigin ?? status?.host;
  const startedAtRef = useRef<{ orderId: number | null; at: number }>({
    orderId,
    at: Date.now(),
  });
  const [watchTimedOut, setWatchTimedOut] = useState(false);
  const [watchGeneration, setWatchGeneration] = useState(0);
  const [manualChecking, setManualChecking] = useState(false);
  const verifyInFlightRef = useRef<{
    orderId: number;
    token: number;
    promise: Promise<PaymentOrder | null>;
  } | null>(null);
  const verifyTokenRef = useRef(0);
  const manualCheckTokenRef = useRef(0);
  const mountedRef = useRef(true);
  const currentOrderIdRef = useRef<number | null>(orderId);
  currentOrderIdRef.current = orderId;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  if (startedAtRef.current.orderId !== orderId) {
    startedAtRef.current = { orderId, at: Date.now() };
  }

  useEffect(() => {
    setWatchTimedOut(false);
  }, [orderId]);

  useEffect(() => {
    if (orderId === null || !signedIn) return;
    const elapsed = Date.now() - startedAtRef.current.at;
    const remainingMs = Math.max(0, MAX_WATCH_MS - elapsed);
    const timer = window.setTimeout(() => {
      setWatchTimedOut(true);
    }, remainingMs);
    return () => window.clearTimeout(timer);
  }, [orderId, signedIn, watchGeneration]);

  const query = useQuery({
    queryKey: relayQueryKeys.paymentOrder(orderId ?? 0),
    queryFn: () =>
      consoleOrigin
        ? paymentApi.order(orderId ?? 0, consoleOrigin)
        : paymentApi.order(orderId ?? 0),
    enabled: orderId !== null && signedIn,
    refetchInterval: (current) =>
      computeOrderPollInterval({
        elapsedMs: Date.now() - startedAtRef.current.at,
        status: current.state.status,
        error: current.state.error,
        fetchFailureCount: current.state.fetchFailureCount,
        data: current.state.data,
      }),
    // 用户切到支付宝 / 微信去付款时窗口在后台，照样要查
    refetchIntervalInBackground: true,
    retry: 1,
  });

  const verifies = useRef(0);
  const pending =
    (!query.data || orderPhase(query.data.status) === "pending") &&
    !query.data?.reviewRequired &&
    !(query.isError && isTerminalWatchError(query.error));
  useEffect(() => {
    verifies.current = 0;
  }, [orderId]);
  useEffect(() => {
    if (
      !signedIn ||
      orderId === null ||
      !outTradeNo ||
      !canVerifyWithProvider(paymentType)
    ) {
      return;
    }
    if (!pending) return;
    const target = captureProfileTarget(queryClient);
    const activeOrderId = orderId;
    const timer = window.setInterval(() => {
      if (verifyInFlightRef.current?.orderId === activeOrderId) return;
      if (verifies.current >= MAX_VERIFIES) {
        window.clearInterval(timer);
        return;
      }
      verifies.current += 1;
      const token = ++verifyTokenRef.current;
      const promise: Promise<PaymentOrder | null> = (
        consoleOrigin
          ? paymentApi.verify(outTradeNo, consoleOrigin)
          : paymentApi.verify(outTradeNo)
      )
        .then((order: PaymentOrder) => {
          if (!isSameSessionTarget(queryClient, target)) return null;
          if (currentOrderIdRef.current !== activeOrderId) return null;
          queryClient.setQueryData(
            relayQueryKeys.paymentOrder(activeOrderId),
            order,
          );
          return order;
        })
        // 查不到不要紧：轮询照常
        .catch(() => null)
        .finally(() => {
          if (verifyInFlightRef.current?.token === token) {
            verifyInFlightRef.current = null;
          }
        });
      verifyInFlightRef.current = { orderId: activeOrderId, token, promise };
    }, VERIFY_MS);
    return () => window.clearInterval(timer);
  }, [
    consoleOrigin,
    orderId,
    outTradeNo,
    paymentType,
    pending,
    queryClient,
    signedIn,
  ]);

  /** 「我付好了」：马上查一次（全渠道主动核验），并重置自动轮询计时 */
  const checkNow = async () => {
    if (orderId === null) return;
    const activeOrderId = orderId;
    startedAtRef.current = { orderId: activeOrderId, at: Date.now() };
    setWatchTimedOut(false);
    setWatchGeneration((g) => g + 1);
    const manualToken = ++manualCheckTokenRef.current;
    setManualChecking(true);
    const target = captureProfileTarget(queryClient);
    try {
      const existing = verifyInFlightRef.current;
      if (existing?.orderId === activeOrderId) {
        const order = await existing.promise;
        if (!isSameSessionTarget(queryClient, target)) return;
        if (currentOrderIdRef.current !== activeOrderId) return;
        if (order && orderPhase(order.status) !== "pending") return;
      } else if (outTradeNo && canVerifyWithProvider(paymentType)) {
        const token = ++verifyTokenRef.current;
        const promise: Promise<PaymentOrder | null> = (
          consoleOrigin
            ? paymentApi.verify(outTradeNo, consoleOrigin)
            : paymentApi.verify(outTradeNo)
        )
          .then((order: PaymentOrder) => {
            if (!isSameSessionTarget(queryClient, target)) return null;
            if (currentOrderIdRef.current !== activeOrderId) return null;
            queryClient.setQueryData(
              relayQueryKeys.paymentOrder(activeOrderId),
              order,
            );
            return order;
          })
          // 去渠道查失败就退回普通查询
          .catch(() => null)
          .finally(() => {
            if (verifyInFlightRef.current?.token === token) {
              verifyInFlightRef.current = null;
            }
          });
        verifyInFlightRef.current = { orderId: activeOrderId, token, promise };
        const order = await promise;
        if (!isSameSessionTarget(queryClient, target)) return;
        if (currentOrderIdRef.current !== activeOrderId) return;
        if (order) return;
      }
      if (currentOrderIdRef.current !== activeOrderId) return;
      const result = await query.refetch();
      if (result.error) throw result.error;
    } finally {
      if (mountedRef.current && manualCheckTokenRef.current === manualToken) {
        setManualChecking(false);
      }
    }
  };

  const phase = query.data ? orderPhase(query.data.status) : "pending";
  return {
    order: query.data ?? null,
    phase,
    /** 已经加到余额里（付了还在入账时 false） */
    credited:
      phase === "paid" && !!query.data && !isCrediting(query.data.status),
    checking: manualChecking || query.isFetching,
    watchTimedOut,
    error: query.isError ? query.error : null,
    checkNow,
  };
}
