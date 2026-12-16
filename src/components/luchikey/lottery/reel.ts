import type { LotteryPrize } from "@/lib/api/relayLottery";

/**
 * 揭晓动画的卡片排列（移植自网页 components/lottery/reel.ts）。纯展示：排列和停靠位置不参与
 * 抽奖，中奖结果以网关返回的为准。
 */

/** 一行多少张卡 */
export const REEL_LENGTH = 70;
/** 中奖卡放在第几张（前面留足滚动距离） */
export const WINNER_INDEX = 55;

export type ReelPrize = Pick<
  LotteryPrize,
  "id" | "name" | "kind" | "amount" | "planName" | "validityDays"
>;

/** 现在抽得到的奖品（开着、有库存、权重大于 0） */
export function availablePrizes(
  prizes: readonly LotteryPrize[],
): readonly LotteryPrize[] {
  return prizes.filter(
    (prize) =>
      prize.available && prize.enabled && prize.stock !== 0 && prize.weight > 0,
  );
}

/**
 * 按权重随机排一行卡片，WINNER_INDEX 放中奖的那个；没有可抽的奖品时整行都是中奖奖品。
 * 中奖卡两边放金额最高的余额奖品（只是好看，和网页一样）。
 */
export function createReel(
  prizes: readonly LotteryPrize[],
  winner: ReelPrize,
  random: () => number = Math.random,
): readonly ReelPrize[] {
  const pool = availablePrizes(prizes);
  if (pool.length === 0) {
    return Array.from({ length: REEL_LENGTH }, () => winner);
  }
  const total = pool.reduce((sum, prize) => sum + prize.weight, 0);
  const pick = (): ReelPrize => {
    let cursor = random() * total;
    return (
      pool.find((prize) => {
        cursor -= prize.weight;
        return cursor < 0;
      }) ?? pool[pool.length - 1]
    );
  };
  const highlights = pool
    .filter((prize) => prize.kind === "balance" && prize.id !== winner.id)
    .sort((a, b) => b.amount - a.amount);
  return Array.from({ length: REEL_LENGTH }, (_, index): ReelPrize => {
    if (index === WINNER_INDEX) return winner;
    if (highlights.length > 0 && index === WINNER_INDEX - 1) {
      return highlights[0];
    }
    if (highlights.length > 0 && index === WINNER_INDEX + 1) {
      return highlights[1] ?? highlights[0];
    }
    return pick();
  });
}

/** 指针停在中奖卡的哪个位置（0..1）：多数停在边缘附近，显得惊险 */
export function landingFraction(random: () => number = Math.random): number {
  if (random() < 0.75) {
    return random() < 0.5 ? 0.09 + random() * 0.09 : 0.82 + random() * 0.09;
  }
  return 0.35 + random() * 0.3;
}

/** 第 index 张卡上 fraction 处离行首多远（像素） */
export function reelOffset(
  index: number,
  cardWidth: number,
  gap: number,
  fraction: number,
): number {
  return index * (cardWidth + gap) + cardWidth * fraction;
}
