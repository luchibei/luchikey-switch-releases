import { describe, expect, it } from "vitest";
import {
  landingIndex,
  restingRotation,
  rewardRange,
  slotAngle,
  spinTo,
  wheelGradient,
} from "@/components/luchikey/checkin/wheel";

const WHEEL = [0.05, 0.1, 0.2, 0.3, 0.5, 0.8, 1, 0.15].map((reward) => ({
  reward,
  weight: 12.5,
}));

describe("check-in wheel", () => {
  it("finds the landing slot by reward", () => {
    expect(landingIndex(WHEEL, 0.3)).toBe(3);
    expect(landingIndex(WHEEL, 0.30000000000000004)).toBe(3);
    expect(landingIndex(WHEEL, 9)).toBe(-1);
    expect(landingIndex(WHEEL, null)).toBe(-1);
  });

  it("rests the landing slot under the pointer", () => {
    expect(slotAngle(8)).toBe(45);
    expect(restingRotation(8, 0)).toBe(0);
    expect(restingRotation(8, 3)).toBe(225);
    expect(restingRotation(8, -1)).toBe(0);
  });

  it("spins forward several turns and lands exactly", () => {
    const first = spinTo(0, 8, 3);
    expect(first).toBe(4 * 360 + 225);
    expect(first % 360).toBe(restingRotation(8, 3));
    // 第二次从上次停的地方接着转，一直往同一个方向
    const second = spinTo(first, 8, 1);
    expect(second).toBeGreaterThan(first);
    expect(second % 360).toBe(restingRotation(8, 1));
  });

  it("knows the reward range and draws a gradient per slot", () => {
    expect(rewardRange(WHEEL)).toEqual({ min: 0.05, max: 1 });
    expect(rewardRange([])).toBeNull();
    const gradient = wheelGradient(8);
    expect(gradient.startsWith("conic-gradient(from -22.5deg")).toBe(true);
    expect(gradient.match(/deg \d+(\.\d+)?deg/g)).toHaveLength(8);
    // 7 格时最后一格不和第一格同色（两格挨着）
    const colors = [...wheelGradient(7).matchAll(/var\((--[\w-]+)\)/g)].map(
      (match) => match[1],
    );
    expect(colors).toHaveLength(7);
    expect(colors[6]).not.toBe(colors[0]);
  });
});
