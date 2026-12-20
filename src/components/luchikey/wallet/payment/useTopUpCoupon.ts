import { useEffect, useMemo, useRef, useState } from "react";
import type { CouponQuote, UserCoupon } from "@/lib/api/relayCoupons";
import { useCouponQuote, useUsableCoupons } from "../coupons/couponQueries";
import { couponUnusable, sortByExpiry } from "../coupons/couponText";
import type { CouponQuoteState } from "./CouponPicker";

interface TopUpCoupon {
  /** 现在能挑的券（可用的，快到期的在前） */
  coupons: readonly UserCoupon[];
  /** 可用券列表还没有数据（还在取） */
  loading: boolean;
  loadFailed: boolean;
  reload: () => void;
  /** 用户选的券（或从券卡「去使用」带进来的） */
  selectedId: number | null;
  select: (id: number | null) => void;
  /**
   * 选中（或预选）的券取到列表后发现已经不在了，自动换成「不用券」：记下它的名字，
   * 状态行说「现在用不了，这次按不用券算」；用户再选一次就清掉。名字不知道时为空串。
   */
  goneName: string | null;
  /** 这次真正会用的券：选了、还在、币种和门槛都对得上；否则 null */
  activeId: number | null;
  /** 网关的试算（金额、方式停下来之后） */
  quote: CouponQuote | null;
  quoteState: CouponQuoteState;
}

interface TopUpCouponInput {
  enabled: boolean;
  amount: number | null;
  method: string | null;
  currency: string;
  /** 从券卡「去使用」打开时预选的券 */
  initialCoupon?: UserCoupon | null;
}

/**
 * 预选或选中的券在新取到的可用列表里没有了：只在列表数据更新且已稳定时换成「不用券」一次，
 * 不和用户手动选券互相覆盖（用户只能从列表里选，选到的一定在列表里）。
 */
function useResetWhenGone(
  data: readonly UserCoupon[] | undefined,
  dataUpdatedAt: number,
  settled: boolean,
  selectedId: number | null,
  onGone: () => void,
) {
  const onGoneRef = useRef(onGone);
  onGoneRef.current = onGone;
  useEffect(() => {
    if (!settled || !data || selectedId === null) return;
    if (data.some((coupon) => coupon.id === selectedId)) return;
    onGoneRef.current();
    // 只看数据更新与刷新落地：选中项变了不用再查（选得到的都在列表里）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataUpdatedAt, settled]);
}

/**
 * 充值对话框里的券：取可用的券，选中的这次能用时请网关试算。金额、方式一变就重新试算；
 * 用不了时不自动取消选择（金额改回来又能用上），只是这一单不带它。
 */
export function useTopUpCoupon({
  enabled,
  amount,
  method,
  currency,
  initialCoupon = null,
}: TopUpCouponInput): TopUpCoupon {
  const usable = useUsableCoupons(enabled);
  const initialId = initialCoupon?.id ?? null;
  const [selectedId, setSelectedId] = useState<number | null>(initialId);
  const [goneName, setGoneName] = useState<string | null>(null);
  // 选中那张的名字：它从列表里消失后还要能说出是哪一张
  const chosenRef = useRef<UserCoupon | null>(initialCoupon);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 缓存里的 usable 列表可能还是 30s 前旧数据（还没包含刚领到的 initialCoupon）：
  // 命中缓存但缺少 initialCoupon 时主动 refetch 一次，落地前先别重置 selectedId
  const [initialRefetchSettled, setInitialRefetchSettled] = useState(
    () =>
      !(
        initialId !== null &&
        usable.data !== undefined &&
        !usable.data.some((coupon) => coupon.id === initialId)
      ),
  );
  const initialRefetchStartedRef = useRef(false);
  useEffect(() => {
    if (initialRefetchSettled || !enabled || initialRefetchStartedRef.current) {
      return;
    }
    initialRefetchStartedRef.current = true;
    void usable.refetch().finally(() => {
      if (mountedRef.current) setInitialRefetchSettled(true);
    });
  }, [enabled, initialRefetchSettled, usable]);

  const coupons = useMemo(() => sortByExpiry(usable.data ?? []), [usable.data]);
  const settled = initialRefetchSettled && !usable.isFetching && !usable.isError;
  useResetWhenGone(
    usable.data,
    usable.dataUpdatedAt,
    settled,
    selectedId,
    () => {
      setGoneName(chosenRef.current?.name ?? "");
      setSelectedId(null);
    },
  );
  const selected = coupons.find((coupon) => coupon.id === selectedId) ?? null;
  const usableNow =
    enabled &&
    selected !== null &&
    couponUnusable(selected, amount, currency) === null;
  const activeId = usableNow && selected ? selected.id : null;
  const quote = useCouponQuote(
    activeId !== null && amount !== null && method
      ? { couponId: activeId, amount, method }
      : null,
  );
  const select = (id: number | null) => {
    chosenRef.current = coupons.find((coupon) => coupon.id === id) ?? null;
    setGoneName(null);
    setSelectedId(id);
  };
  return {
    coupons,
    loading:
      enabled &&
      ((!usable.data && !usable.isError) || !initialRefetchSettled),
    loadFailed: usable.isError && !usable.data,
    reload: () => void usable.refetch(),
    selectedId,
    select,
    goneName,
    activeId,
    quote: quote.quote,
    quoteState: {
      settling: quote.settling,
      error: quote.error,
      onRequote: () => void quote.refetch(),
    },
  };
}
