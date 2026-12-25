import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { CouponQuote, UserCoupon } from "@/lib/api/relayCoupons";
import type { CheckoutInfo } from "@/lib/api/relayPayment";
import {
  currencyDigits,
  matchTier,
  normalizeCurrency,
  roundAmount,
} from "@/lib/luchikey/payment";
import { relayQueryKeys } from "../../account/queries";
import { useCouponQuote, useUsableCoupons } from "../coupons/couponQueries";
import { couponUnusable, sortByExpiry } from "../coupons/couponText";
import type { CouponQuoteState } from "./CouponPicker";

export interface NextUnlockCoupon {
  coupon: UserCoupon;
  gap: number;
  minAmount: number;
}

/** 估算一张券在指定充值金额下带来的优惠价值（折算到支付币种以便横向比较） */
export function estimateCouponBenefit(
  coupon: UserCoupon,
  amount: number,
): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  const tpl = coupon.template;
  if (tpl.kind === "fixed") {
    return Math.max(0, Math.min(tpl.value, amount));
  }
  if (tpl.kind === "percent") {
    const raw = (amount * tpl.value) / 100;
    const capped = tpl.maxDiscount > 0 ? Math.min(raw, tpl.maxDiscount) : raw;
    return Math.max(0, Math.min(capped, amount));
  }
  if (tpl.kind === "bonus") {
    const raw = (amount * tpl.value) / 100;
    return Math.max(0, raw);
  }
  return 0;
}

/** 挑选当前金额与币种下净优惠最大的可用券（不可叠加券须扣减被放弃的阶梯/活动加赠，同值按更快到期优先） */
export function findBestEligibleCoupon(
  coupons: readonly UserCoupon[],
  amount: number | null,
  currency: string,
  options?: { forfeitedBonus?: number },
): UserCoupon | null {
  if (amount === null || !Number.isFinite(amount) || amount <= 0) return null;
  const rawForfeited = options?.forfeitedBonus ?? 0;
  const forfeited =
    Number.isFinite(rawForfeited) && rawForfeited > 0 ? rawForfeited : 0;
  let best: UserCoupon | null = null;
  let bestNet = 0;
  for (const coupon of coupons) {
    if (couponUnusable(coupon, amount, currency) !== null) continue;
    const benefit = estimateCouponBenefit(coupon, amount);
    const net = coupon.template.stackable ? benefit : benefit - forfeited;
    if (!coupon.template.stackable && forfeited > 0 && net <= 1e-9) {
      continue;
    }
    if (!best || net > bestNet + 1e-9) {
      bestNet = net;
      best = coupon;
    }
  }
  return best;
}

/** 当没有立即可用的券时，找出同币种门槛最近的一张券（用于“再多充 X 即可使用”一键凑单） */
export function findNextUnlockCoupon(
  coupons: readonly UserCoupon[],
  amount: number | null,
  currency: string,
): NextUnlockCoupon | null {
  if (amount === null || !Number.isFinite(amount) || amount <= 0) return null;
  const targetCurrency = normalizeCurrency(currency);
  const digits = currencyDigits(targetCurrency);
  let chosen: NextUnlockCoupon | null = null;
  let chosenBenefit = -1;

  for (const coupon of coupons) {
    if (couponUnusable(coupon, amount, targetCurrency) === null) {
      // 已经有可直接使用的券，不提示凑单
      return null;
    }
    if (normalizeCurrency(coupon.template.currency) !== targetCurrency) {
      continue;
    }
    const min = coupon.template.minAmount;
    if (min <= amount) continue;
    const gap = roundAmount(min - amount, digits);
    if (gap <= 0) continue;
    const benefit = estimateCouponBenefit(coupon, min);
    if (
      !chosen ||
      gap < chosen.gap - 1e-9 ||
      (Math.abs(gap - chosen.gap) <= 1e-9 && benefit > chosenBenefit)
    ) {
      chosen = { coupon, gap, minAmount: min };
      chosenBenefit = benefit;
    }
  }
  return chosen;
}

interface TopUpCoupon {
  /** 现在能挑的券（可用的，快到期的在前） */
  coupons: readonly UserCoupon[];
  /** 可用券列表还没有数据（还在取） */
  loading: boolean;
  loadFailed: boolean;
  reload: () => void;
  /** 用户选的券（或从券卡「去使用」带进来的 / 自动择优的） */
  selectedId: number | null;
  /** 是否由系统自动择优选中的（用户手动选或清空后变为 false） */
  autoApplied: boolean;
  /** 无可用券时的最近门槛凑单推荐 */
  nextUnlock: NextUnlockCoupon | null;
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
  paymentSubtype?: string | null;
  currency: string;
  /** 从券卡「去使用」打开时预选的券 */
  initialCoupon?: UserCoupon | null;
  /** 当前金额命中的阶梯/活动加赠等值（支付币种）；未传时从 checkoutInfo 缓存自动计算 */
  baselineBonus?: number;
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
 * 充值对话框里的券：取可用的券，未手动清空时自动择优勾选优惠最大的一张；选中的这次能用时请网关试算。
 * 金额、方式一变就重新试算；手动选中的券用不了时不自动取消选择（金额改回来又能用上），只是这一单不带它。
 */
export function useTopUpCoupon({
  enabled,
  amount,
  method,
  paymentSubtype,
  currency,
  initialCoupon = null,
  baselineBonus,
}: TopUpCouponInput): TopUpCoupon {
  const queryClient = useQueryClient();
  const usable = useUsableCoupons(enabled);
  const initialId = initialCoupon?.id ?? null;
  const [selectedId, setSelectedId] = useState<number | null>(initialId);
  const [autoApplied, setAutoApplied] = useState(false);
  const [userManuallyCleared, setUserManuallyCleared] = useState(false);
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
  const settled =
    initialRefetchSettled && !usable.isFetching && !usable.isError;
  useResetWhenGone(
    usable.data,
    usable.dataUpdatedAt,
    settled,
    selectedId,
    () => {
      setGoneName(chosenRef.current?.name ?? "");
      setSelectedId(null);
      setAutoApplied(false);
    },
  );

  const checkoutInfo = queryClient.getQueryData<CheckoutInfo>(
    relayQueryKeys.paymentCheckout,
  );
  const forfeitedBonus = useMemo(() => {
    if (typeof baselineBonus === "number" && Number.isFinite(baselineBonus)) {
      return Math.max(0, baselineBonus);
    }
    if (
      !checkoutInfo ||
      amount === null ||
      !Number.isFinite(amount) ||
      amount <= 0
    ) {
      return 0;
    }
    const tiers = checkoutInfo.campaign
      ? [
          {
            minAmount: 0,
            percent: Math.max(
              0,
              Math.round(checkoutInfo.campaign.rate * 10_000) / 100,
            ),
          },
        ]
      : checkoutInfo.bonusTiers;
    const tier = matchTier(tiers, amount);
    if (!tier || tier.percent <= 0) return 0;
    return (amount * tier.percent) / 100;
  }, [amount, baselineBonus, checkoutInfo]);

  const bestEligible = useMemo(
    () =>
      enabled
        ? findBestEligibleCoupon(coupons, amount, currency, { forfeitedBonus })
        : null,
    [enabled, coupons, amount, currency, forfeitedBonus],
  );
  const nextUnlock = useMemo(
    () => (enabled ? findNextUnlockCoupon(coupons, amount, currency) : null),
    [enabled, coupons, amount, currency],
  );

  // 自动择优：用户未手动选「不用券」、无券卡预选、且当前未手动指定特定券时，自动应用最优券
  useEffect(() => {
    if (
      !enabled ||
      usable.isError ||
      !initialRefetchSettled ||
      userManuallyCleared ||
      initialId !== null ||
      goneName !== null
    ) {
      return;
    }
    if (selectedId !== null && !autoApplied) return;
    const nextId = bestEligible?.id ?? null;
    if (nextId !== selectedId) {
      chosenRef.current = bestEligible;
      setSelectedId(nextId);
      setAutoApplied(nextId !== null);
    }
  }, [
    enabled,
    usable.isError,
    initialRefetchSettled,
    userManuallyCleared,
    initialId,
    goneName,
    selectedId,
    autoApplied,
    bestEligible,
  ]);

  const selected = coupons.find((coupon) => coupon.id === selectedId) ?? null;
  const usableNow =
    enabled &&
    selected !== null &&
    couponUnusable(selected, amount, currency) === null;
  const activeId = usableNow && selected ? selected.id : null;
  const quote = useCouponQuote(
    activeId !== null && amount !== null && method
      ? {
          couponId: activeId,
          amount,
          method,
          ...(paymentSubtype ? { paymentSubtype } : {}),
        }
      : null,
  );
  const select = (id: number | null) => {
    chosenRef.current = coupons.find((coupon) => coupon.id === id) ?? null;
    setGoneName(null);
    setAutoApplied(false);
    setUserManuallyCleared(id === null);
    setSelectedId(id);
  };
  return {
    coupons,
    loading:
      enabled && ((!usable.data && !usable.isError) || !initialRefetchSettled),
    loadFailed: usable.isError && !usable.data,
    reload: () => void usable.refetch(),
    selectedId,
    autoApplied,
    nextUnlock,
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
