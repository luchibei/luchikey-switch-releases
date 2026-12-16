import { useEffect, useState } from "react";
import type { LotteryPool } from "@/lib/api/relayLottery";
import {
  subscribeLotteryIntent,
  takeLotteryIntent,
  type LotteryIntent,
} from "./lotteryIntent";
import { poolCardId } from "./PoolCard";

/** 定位到的奖池高亮多久 */
const HIGHLIGHT_MS = 1600;

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** 要定位的奖池：指定的（下线了就 null，停在页顶）；没指定时第一个开着且有次数的 */
function targetPoolId(
  intent: LotteryIntent,
  pools: readonly LotteryPool[],
): number | null {
  if (intent.poolId !== null) {
    return pools.some((pool) => pool.id === intent.poolId)
      ? intent.poolId
      : null;
  }
  return (
    pools.find((pool) => pool.drawEnabled && pool.available > 0)?.id ?? null
  );
}

/** 滚到奖池卡片、焦点放到卡片标题上；找不到卡片时返回 false */
function revealPool(poolId: number): boolean {
  const card = document.getElementById(poolCardId(poolId));
  if (!card) return false;
  card.scrollIntoView?.({
    block: "start",
    behavior: prefersReducedMotion() ? "auto" : "smooth",
  });
  card.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  return true;
}

/**
 * 别处（铃铛、到账页、充值提示……）要求打开抽奖页并定位到某个奖池（代替网页的 ?pool=）：
 * 挂载时读一次请求；页面开着时订阅新的请求。等奖池列表到了再滚动、聚焦、高亮一下。
 * `ignore`（没登录、抽奖没开）时丢掉请求，页面照常显示对应的空状态。
 * 返回正在高亮的奖池 id。
 */
export function usePoolIntent(
  pools: readonly LotteryPool[] | undefined,
  ignore: boolean,
): number | null {
  const [intent, setIntent] = useState<LotteryIntent | undefined>(() =>
    takeLotteryIntent(),
  );
  const [highlighted, setHighlighted] = useState<number | null>(null);

  useEffect(
    () =>
      subscribeLotteryIntent(() => {
        const next = takeLotteryIntent();
        if (next) setIntent(next);
      }),
    [],
  );

  useEffect(() => {
    if (!intent) return;
    if (ignore) {
      setIntent(undefined);
      return;
    }
    if (!pools) return;
    setIntent(undefined);
    const poolId = targetPoolId(intent, pools);
    if (poolId !== null && revealPool(poolId)) setHighlighted(poolId);
  }, [intent, ignore, pools]);

  useEffect(() => {
    if (highlighted === null) return;
    const timer = window.setTimeout(() => setHighlighted(null), HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [highlighted]);

  return highlighted;
}
