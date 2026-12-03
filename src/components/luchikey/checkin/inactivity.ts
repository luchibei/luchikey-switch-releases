import type { CheckinInactivity } from "@/lib/api/relayCheckin";
import { isRelayError } from "@/lib/api/relayAccount";

/**
 * 签到不调用 API 的清零提醒（和网页控制台的签到页一致）：
 * 网关连续签到 `streakLimit`（7）天都没有 API 调用就把签到临时余额和连续签到清零，
 * 之后一直不调用时签到暂时锁住。这里只决定弹窗里说哪一句。
 */

/** 网关：签到触发了清零（或锁着时再签） */
export const CHECKIN_INACTIVITY_RESET = "CHECKIN_INACTIVITY_RESET";

/** 网关没给时按 7 天算（`service.CheckinInactivityStreakDays`） */
export const DEFAULT_INACTIVITY_LIMIT = 7;

/** 离清零还剩几天时开始提醒（网页版：连续签到满 5 天，即还剩 2 天） */
const WARN_WITHIN_DAYS = 2;

export type InactivityNotice =
  | { kind: "locked"; limit: number }
  | {
      kind: "warning";
      /** 已连续签到几天 */
      days: number;
      /** 再连续签到几天仍不调用就清零（至少 1） */
      remaining: number;
      limit: number;
      /** 下一次签到就会清零 */
      urgent: boolean;
    };

/** 要不要提醒、提醒哪一句；老网关（没有这些字段）或最近调用过 API 时不提醒 */
export function inactivityNotice(
  inactivity: CheckinInactivity | undefined,
): InactivityNotice | null {
  if (!inactivity) return null;
  const limit = inactivity.streakLimit;
  if (inactivity.locked) return { kind: "locked", limit };
  if (inactivity.hasRecentApiUsage) return null;
  const days = inactivity.consecutiveDays;
  if (days <= 0 || days < limit - WARN_WITHIN_DAYS) return null;
  const remaining = Math.max(
    1,
    inactivity.daysUntilReset > 0 ? inactivity.daysUntilReset : limit - days,
  );
  return { kind: "warning", days, remaining, limit, urgent: remaining <= 1 };
}

/** 签到失败是因为不调用 API 被清零（或锁住） */
export function isInactivityResetError(error: unknown): boolean {
  return isRelayError(error) && error.reason === CHECKIN_INACTIVITY_RESET;
}
