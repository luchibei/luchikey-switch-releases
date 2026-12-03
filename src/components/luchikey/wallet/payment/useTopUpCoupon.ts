import { useState } from "react";
import type { CouponQuote, UserCoupon } from "@/lib/api/relayCoupons";
import { useCouponQuote, useUsableCoupons } from "../coupons/couponQueries";
import { couponUnusable } from "../coupons/couponText";
import type { CouponQuoteState } from "./CouponPicker";

interface TopUpCoupon {
  /** 现在能挑的券（可用的） */
  coupons: readonly UserCoupon[];
  loadFailed: boolean;
  reload: () => void;
  /** 用户选的券 */
  selectedId: number | null;
  select: (id: number | null) => void;
  /** 这次真正会用的券：选了、还在、币种和门槛都对得上；否则 null */
  activeId: number | null;
  /** 网关的试算（金额、方式停下来之后） */
  quote: CouponQuote | null;
  quoteState: CouponQuoteState;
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
}: {
  enabled: boolean;
  amount: number | null;
  method: string | null;
  currency: string;
}): TopUpCoupon {
  const usable = useUsableCoupons(enabled);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const coupons = usable.data ?? [];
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
  return {
    coupons,
    loadFailed: usable.isError && !usable.data,
    reload: () => void usable.refetch(),
    selectedId,
    select: setSelectedId,
    activeId,
    quote: quote.quote,
    quoteState: {
      settling: quote.settling,
      error: quote.error,
      onRequote: () => void quote.refetch(),
    },
  };
}
