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

/** 付款中每隔多久查一次订单（和网页控制台一样） */
const POLL_MS = 3000;
/** 支付宝、微信：每隔多久让网关去渠道主动查一次，最多几次（和网页控制台一样） */
const VERIFY_MS = 15_000;
const MAX_VERIFIES = 6;
/** 单次打开付款页的兜底最大轮询时长（35 分钟，覆盖 30 分钟默认有效期） */
const MAX_WATCH_MS = 35 * 60_000;
const MAX_BACKOFF_MS = 30_000;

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
  const startedAtRef = useRef<{ orderId: number | null; at: number }>({
    orderId,
    at: Date.now(),
  });
  const [watchTimedOut, setWatchTimedOut] = useState(false);
  const [watchGeneration, setWatchGeneration] = useState(0);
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
    queryFn: () => paymentApi.order(orderId ?? 0),
    enabled: orderId !== null && signedIn,
    refetchInterval: (current) => {
      if (Date.now() - startedAtRef.current.at > MAX_WATCH_MS) {
        return false;
      }
      if (current.state.status === "error") {
        const err = current.state.error;
        if (isTerminalWatchError(err)) return false;
        if (isRelayError(err) && err.kind === "rateLimited" && err.retryAfter) {
          return Math.min(
            MAX_BACKOFF_MS,
            Math.max(POLL_MS, err.retryAfter * 1000),
          );
        }
        return Math.min(
          MAX_BACKOFF_MS,
          POLL_MS *
            2 ** Math.min(3, Math.max(1, current.state.fetchFailureCount)),
        );
      }
      // 付了但券冲突、等人工核对：立即停（和网页一样），不会马上到账
      if (current.state.data?.reviewRequired) return false;
      const status = current.state.data?.status;
      // 待支付、以及付了还在入账时接着查：真加到余额里了对话框才说「到账了」
      if (!status || orderPhase(status) === "pending" || isCrediting(status)) {
        return POLL_MS;
      }
      return false;
    },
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
    const timer = window.setInterval(() => {
      if (verifies.current >= MAX_VERIFIES) {
        window.clearInterval(timer);
        return;
      }
      verifies.current += 1;
      paymentApi
        .verify(outTradeNo)
        .then((order: PaymentOrder) => {
          if (!isSameSessionTarget(queryClient, target)) return;
          queryClient.setQueryData(relayQueryKeys.paymentOrder(orderId), order);
        })
        // 查不到不要紧：轮询照常
        .catch(() => undefined);
    }, VERIFY_MS);
    return () => window.clearInterval(timer);
  }, [orderId, outTradeNo, paymentType, pending, queryClient, signedIn]);

  /** 「我付好了」：马上查一次（支付宝、微信顺带去渠道查），并重置自动轮询计时 */
  const checkNow = async () => {
    if (orderId === null) return;
    startedAtRef.current = { orderId, at: Date.now() };
    setWatchTimedOut(false);
    setWatchGeneration((g) => g + 1);
    if (outTradeNo && canVerifyWithProvider(paymentType)) {
      const target = captureProfileTarget(queryClient);
      try {
        const order = await paymentApi.verify(outTradeNo);
        if (!isSameSessionTarget(queryClient, target)) return;
        queryClient.setQueryData(relayQueryKeys.paymentOrder(orderId), order);
        return;
      } catch {
        // 去渠道查失败就退回普通查询
      }
    }
    const result = await query.refetch();
    if (result.error) throw result.error;
  };

  const phase = query.data ? orderPhase(query.data.status) : "pending";
  return {
    order: query.data ?? null,
    phase,
    /** 已经加到余额里（付了还在入账时 false） */
    credited:
      phase === "paid" && !!query.data && !isCrediting(query.data.status),
    checking: query.isFetching,
    watchTimedOut,
    error: query.isError ? query.error : null,
    checkNow,
  };
}
