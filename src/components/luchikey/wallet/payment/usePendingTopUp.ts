import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  paymentApi,
  type CreatedOrder,
  type PaymentOrder,
} from "@/lib/api/relayPayment";
import { getCalibratedNowMs } from "@/lib/luchikey/paymentClock";
import { recallPayment } from "@/lib/luchikey/paymentStore";
import { relayQueryKeys, useRelaySignedIn } from "../../account/queries";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import { resumeFromServer } from "./orderStatus";

const PENDING_STALE_MS = 15_000;
const TICK_MS = 30_000;

export interface PendingTopUpMatch {
  latest: {
    order: PaymentOrder;
    resume: CreatedOrder;
    minutesLeft: number;
  };
  count: number;
}

function orderExpiryMs(order: PaymentOrder, timeoutMinutes: number): number {
  if (order.expiresAt) {
    const parsed = Date.parse(order.expiresAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  const created = Date.parse(order.createdAt);
  if (Number.isFinite(created)) return created + timeoutMinutes * 60_000;
  return 0;
}

/**
 * 打开充值时查最近待支付的余额单：只挑没过期、非人工核对、有续付数据的订单，
 * 每 30 秒刷新一次剩余分钟。查询失败不报错。
 */
export function usePendingTopUp(
  timeoutMinutes: number,
): PendingTopUpMatch | null {
  const signedIn = useRelaySignedIn();
  const { status } = useRelayAccount();
  const userId = status?.user?.id ?? null;
  const consoleOrigin = status?.effectiveOrigin ?? status?.host;
  const [tick, setTick] = useState(0);

  const query = useQuery({
    queryKey: [...relayQueryKeys.paymentOrders("PENDING"), "resume"],
    queryFn: () => {
      const params = { page: 1, pageSize: 10, status: "PENDING" };
      return consoleOrigin
        ? paymentApi.myOrders(params, consoleOrigin)
        : paymentApi.myOrders(params);
    },
    enabled: signedIn,
    staleTime: PENDING_STALE_MS,
    retry: false,
  });

  const hasItems = (query.data?.items?.length ?? 0) > 0;
  useEffect(() => {
    if (!signedIn || !hasItems) return;
    let timer: number | null = null;
    const start = () => {
      if (timer !== null || document.hidden) return;
      timer = window.setInterval(() => setTick((n) => n + 1), TICK_MS);
    };
    const stop = () => {
      if (timer === null) return;
      window.clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        setTick((n) => n + 1);
        start();
      }
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [signedIn, hasItems]);

  return useMemo(() => {
    void tick;
    void query.dataUpdatedAt;
    const items = query.data?.items;
    if (!items || items.length === 0) return null;
    const now = getCalibratedNowMs();
    const candidates: {
      order: PaymentOrder;
      resume: CreatedOrder;
      expiryMs: number;
      createdMs: number;
    }[] = [];
    for (const order of items) {
      if (order.orderType !== "balance" || order.reviewRequired) continue;
      const expiryMs = orderExpiryMs(order, timeoutMinutes);
      if (expiryMs <= now) continue;
      const resume =
        recallPayment(order.id, now, userId ?? undefined) ??
        resumeFromServer(order);
      if (!resume) continue;
      const createdMs = Date.parse(order.createdAt);
      candidates.push({
        order,
        resume,
        expiryMs,
        createdMs: Number.isFinite(createdMs) ? createdMs : 0,
      });
    }
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => b.createdMs - a.createdMs);
    const top = candidates[0];
    return {
      latest: {
        order: top.order,
        resume: top.resume,
        minutesLeft: Math.floor((top.expiryMs - now) / 60_000),
      },
      count: candidates.length,
    };
  }, [query.data, query.dataUpdatedAt, timeoutMinutes, tick, userId]);
}
