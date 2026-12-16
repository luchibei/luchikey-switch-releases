import { describe, expect, it } from "vitest";
import {
  REEL_LENGTH,
  WINNER_INDEX,
  availablePrizes,
  createReel,
  landingFraction,
  reelOffset,
} from "@/components/luchikey/lottery/reel";
import { prize } from "./lotteryFixtures";

/** 依次返回给定的数，用完从头再来 */
function sequence(...values: number[]) {
  let index = 0;
  return () => {
    const value = values[index % values.length];
    index += 1;
    return value;
  };
}

describe("reel", () => {
  const small = prize({ id: 1, name: "小", amount: 1, weight: 3 });
  const big = prize({ id: 2, name: "大", amount: 5, weight: 1 });
  const off = prize({ id: 3, name: "停用", enabled: false, weight: 5 });
  const gone = prize({ id: 4, name: "抽完", stock: 0, weight: 5 });
  const zero = prize({ id: 5, name: "零权重", weight: 0 });

  it("only uses prizes that can be won", () => {
    expect(
      availablePrizes([small, big, off, gone, zero]).map((p) => p.id),
    ).toEqual([1, 2]);
  });

  it("puts the winner at WINNER_INDEX and fills the rest", () => {
    const cards = createReel([small, big, off], small);
    expect(cards).toHaveLength(REEL_LENGTH);
    expect(cards[WINNER_INDEX]).toBe(small);
    expect(cards.every((card) => card.id === 1 || card.id === 2)).toBe(true);
    // 中奖卡旁边放金额最高的余额奖品
    expect(cards[WINNER_INDEX - 1]).toBe(big);
    expect(cards[WINNER_INDEX + 1]).toBe(big);
  });

  it("follows the weights with an injected random", () => {
    // 总权重 4：<0.75 落在「小」（权重 3），其余落在「大」
    const low = createReel([small, big], big, sequence(0.7));
    const high = createReel([small, big], big, sequence(0.8));
    expect(low[0]).toBe(small);
    expect(high[0]).toBe(big);
  });

  it("fills the row with the winner when nothing can be won", () => {
    const missingWeight = prize({ id: 9, weight: 0 });
    expect(availablePrizes([missingWeight])).toEqual([]);
    const cards = createReel([missingWeight], missingWeight);
    expect(cards).toHaveLength(REEL_LENGTH);
    expect(cards.every((card) => card === missingWeight)).toBe(true);
  });

  it("lands inside the winning card", () => {
    for (const values of [
      [0.1, 0.1, 0.5],
      [0.1, 0.9, 0.5],
      [0.9, 0.5],
    ]) {
      const fraction = landingFraction(sequence(...values));
      expect(fraction).toBeGreaterThan(0);
      expect(fraction).toBeLessThan(1);
    }
    expect(reelOffset(2, 80, 8, 0.5)).toBe(2 * 88 + 40);
  });
});
