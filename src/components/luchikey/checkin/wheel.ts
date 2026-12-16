/**
 * 签到轮盘的几何：第 i 格的中心在顺时针 i × 每格角度处（第 0 格在正上方、指针下面）。
 * 落到第 i 格就是把轮盘转到 −i × 每格角度；转之前先多转几整圈，看起来是转出来的。
 */

/** 本月累计签到的里程碑（天数、额外奖励美元），和网页控制台一致 */
export const CHECKIN_MILESTONES = [
  { days: 7, reward: 2 },
  { days: 15, reward: 3 },
  { days: 26, reward: 5 },
] as const;

/** 转出结果前多转几整圈 */
const SPIN_TURNS = 4;
const FULL_TURN = 360;
/** 金额比较的容差（网关给的是浮点数） */
const REWARD_EPSILON = 1e-9;

export interface WheelSlot {
  reward: number;
  weight: number;
}

/** 每格多少度 */
export function slotAngle(count: number): number {
  return count > 0 ? FULL_TURN / count : FULL_TURN;
}

/** 这次的奖励落在哪一格；找不到时 -1（轮盘在两次请求之间改过） */
export function landingIndex(
  wheel: readonly WheelSlot[],
  reward: number | null | undefined,
): number {
  if (reward === null || reward === undefined) return -1;
  return wheel.findIndex(
    (slot) => Math.abs(slot.reward - reward) < REWARD_EPSILON,
  );
}

/** 停在第 `index` 格时轮盘转了多少度（0–359）；找不到格子就不转 */
export function restingRotation(count: number, index: number): number {
  if (index < 0) return 0;
  return (FULL_TURN - ((index * slotAngle(count)) % FULL_TURN)) % FULL_TURN;
}

/** 从 `current` 顺时针转几整圈后停在第 `index` 格，回新的角度（只增不减，动画一直往一个方向） */
export function spinTo(current: number, count: number, index: number): number {
  const target = restingRotation(count, index);
  const offset =
    (((target - (current % FULL_TURN)) % FULL_TURN) + FULL_TURN) % FULL_TURN;
  return current + SPIN_TURNS * FULL_TURN + offset;
}

/** 每日奖励范围；轮盘是空的时 null */
export function rewardRange(
  wheel: readonly WheelSlot[],
): { min: number; max: number } | null {
  if (wheel.length === 0) return null;
  const rewards = wheel.map((slot) => slot.reward);
  return { min: Math.min(...rewards), max: Math.max(...rewards) };
}

/** 轮盘的底色：按格子轮流用套件的几种粉彩（深浅主题都跟着变量走） */
const SLOT_COLORS = [
  "var(--lk-badge-green-bg)",
  "var(--lk-badge-blue-bg)",
  "var(--lk-badge-amber-bg)",
  "var(--lk-badge-purple-bg)",
  "var(--lk-badge-cyan-bg)",
  "var(--lk-badge-slate-bg)",
] as const;

/** `conic-gradient(...)`：第 0 格的中心在正上方 */
export function wheelGradient(count: number): string {
  if (count <= 0) return SLOT_COLORS[0];
  const angle = slotAngle(count);
  const stops = Array.from({ length: count }, (_, index) => {
    // 最后一格和第一格挨着：轮到同一种颜色时（格数是颜色数的倍数加 1）换一种
    const color =
      SLOT_COLORS[
        index === count - 1 && count % SLOT_COLORS.length === 1
          ? 1
          : index % SLOT_COLORS.length
      ];
    return `${color} ${index * angle}deg ${(index + 1) * angle}deg`;
  });
  return `conic-gradient(from ${-angle / 2}deg, ${stops.join(", ")})`;
}
