import { useEffect, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  COUPON_PAGE_SIZE_MAX,
  couponsApi,
  type CouponStatus,
  type UserCoupon,
} from "@/lib/api/relayCoupons";
import { retryTransient, useRelaySignedIn } from "../../account/queries";

/** 「我的优惠券」一页几张 */
const LIST_PAGE_SIZE = 20;
/** 充值时选券最多翻几页（每页 100 张）：再多也不可能一张张挑 */
const USABLE_MAX_PAGES = 5;
const LIST_STALE_MS = 30_000;
const QUOTE_STALE_MS = 30_000;
/** 改金额时停一下再试算，不是每敲一个数字都问一次网关 */
const QUOTE_DEBOUNCE_MS = 250;

/** 都在 luchikey-relay 下面：退出、换账号时一起清掉 */
export const couponKeys = {
  all: ["luchikey-relay", "coupons"] as const,
  list: (status: CouponStatus) =>
    ["luchikey-relay", "coupons", "list", status] as const,
  usable: ["luchikey-relay", "coupons", "usable"] as const,
  quote: (couponId: number, amount: number, method: string) =>
    ["luchikey-relay", "coupons", "quote", couponId, amount, method] as const,
};

/** 我的优惠券（按状态，一次 20 张，「加载更多」往后翻） */
export function useCouponList(status: CouponStatus) {
  const signedIn = useRelaySignedIn();
  return useInfiniteQuery({
    queryKey: couponKeys.list(status),
    queryFn: ({ pageParam }) =>
      couponsApi.mine({ page: pageParam, pageSize: LIST_PAGE_SIZE, status }),
    initialPageParam: 1,
    getNextPageParam: (last) =>
      last.page < last.pages ? last.page + 1 : undefined,
    enabled: signedIn,
    staleTime: LIST_STALE_MS,
    retry: retryTransient,
  });
}

/** 所有可用的券（充值时挑）：每页 100 张，最多翻几页 */
async function fetchUsableCoupons(): Promise<UserCoupon[]> {
  const fetchFrom = async (
    page: number,
    collected: readonly UserCoupon[],
  ): Promise<UserCoupon[]> => {
    const result = await couponsApi.mine({
      page,
      pageSize: COUPON_PAGE_SIZE_MAX,
      status: "available",
    });
    const all = [...collected, ...result.items];
    const done =
      result.items.length === 0 ||
      all.length >= result.total ||
      page >= USABLE_MAX_PAGES;
    return done ? all : fetchFrom(page + 1, all);
  };
  return fetchFrom(1, []);
}

export function useUsableCoupons(enabled: boolean) {
  const signedIn = useRelaySignedIn();
  return useQuery({
    queryKey: couponKeys.usable,
    queryFn: fetchUsableCoupons,
    enabled: signedIn && enabled,
    staleTime: LIST_STALE_MS,
    retry: retryTransient,
  });
}

function useDebounced<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

interface QuoteRequest {
  couponId: number;
  amount: number;
  method: string;
}

/**
 * 用这张券付这么多钱的试算（网关算，只读）。金额、方式停下来 250ms 后才问；
 * 正在等或正在问时 `settling` 为 true，这时不让下单（免得按旧数付）。
 */
export function useCouponQuote(request: QuoteRequest | null) {
  const signedIn = useRelaySignedIn();
  const fingerprint = request
    ? `${request.couponId}|${request.amount}|${request.method}`
    : "";
  const settledFingerprint = useDebounced(fingerprint, QUOTE_DEBOUNCE_MS);
  const waiting = fingerprint !== settledFingerprint;
  const active = request !== null && !waiting;
  const query = useQuery({
    queryKey: couponKeys.quote(
      request?.couponId ?? 0,
      request?.amount ?? 0,
      request?.method ?? "",
    ),
    queryFn: () =>
      couponsApi.quote(request?.couponId ?? 0, {
        amount: request?.amount ?? 0,
        paymentType: request?.method ?? "",
      }),
    enabled: signedIn && active,
    staleTime: QUOTE_STALE_MS,
    retry: retryTransient,
  });
  return {
    quote: active ? (query.data ?? null) : null,
    error: active && query.isError ? query.error : null,
    settling: request !== null && (waiting || query.isFetching),
    refetch: query.refetch,
  };
}
