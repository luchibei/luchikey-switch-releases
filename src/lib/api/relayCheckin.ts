import { z } from "zod";
import {
  bool,
  list,
  num,
  optionalNum,
  optionalStr,
  relayCall,
  str,
} from "./relayGateway";

/**
 * 每日签到（网关 `GET / POST /api/v1/user/check-in`）：每天转一次轮盘，领本周有效的临时余额；
 * 本月累计 7 / 15 / 26 天各有一次里程碑奖励。签到过了再签网关回 409
 * `CHECKIN_ALREADY_COMPLETED`；没开签到功能回 501 `CHECKIN_UNAVAILABLE`。
 * 连续签到 7 天都没调用过 API 时，网关把签到临时余额和连续签到清零，签到回 403
 * `CHECKIN_INACTIVITY_RESET`；状态里的 `consecutive_days` 等字段用来提前提醒（老网关没有）。
 */

/** 网关的默认值：连续签到几天没调用 API 就清零（`service.CheckinInactivityStreakDays`） */
const DEFAULT_INACTIVITY_STREAK_LIMIT = 7;

const RecordSchema = z
  .object({
    id: num(),
    signed_date: str(),
    daily_reward: num(),
    drawn_daily_reward: optionalNum(),
    milestone_days: optionalNum(),
    milestone_reward: optionalNum(),
    total_reward: num(),
    expires_at: str(),
  })
  .transform((record) => ({
    id: record.id,
    /** `YYYY-MM-DD`（可能带时间，只看前 10 位） */
    signedDate: record.signed_date.slice(0, 10),
    dailyReward: record.daily_reward,
    /** 轮盘实际抽中的金额（受上限/政策截断时 dailyReward 可能为 0，转盘仍应落在这里） */
    ...(record.drawn_daily_reward !== null
      ? { drawnDailyReward: record.drawn_daily_reward }
      : {}),
    milestoneDays: record.milestone_days,
    milestoneReward: record.milestone_reward,
    totalReward: record.total_reward,
    expiresAt: record.expires_at,
  }));

const PolicyMilestoneSchema = z
  .object({
    days: num(),
    standard_reward: num(),
    desired_reward: num(),
    reward: num(),
    reached: bool(),
    claimed: bool(),
    paid_eligible: bool(),
    fallback: bool(),
    cap_limited: bool(),
  })
  .transform((m) => ({
    days: m.days,
    standardReward: m.standard_reward,
    desiredReward: m.desired_reward,
    reward: m.reward,
    reached: m.reached,
    claimed: m.claimed,
    paidEligible: m.paid_eligible,
    fallback: m.fallback,
    capLimited: m.cap_limited,
  }));

export type CheckinPolicyMilestone = z.output<typeof PolicyMilestoneSchema>;

const PolicySchema = z
  .object({
    enforced: bool(),
    hybrid_enabled: bool(),
    match_percent: num(),
    hybrid_remaining_cap_usd: optionalNum(),
    qualifying_principal_balance: optionalNum(),
    spendable_checkin_balance: optionalNum(),
    net_paid_cny: num(),
    min_net_paid_cny: num(),
    lifetime_cap_percent: num(),
    lifetime_cap_usd: num(),
    lifetime_granted_usd: num(),
    remaining_lifetime_usd: num(),
    recent_usage_usd: num(),
    recent_usage_min_usd: num(),
    recent_usage_window_days: num(),
    recent_usage_qualifies: bool(),
    milestones: list(PolicyMilestoneSchema),
  })
  .transform((p) => ({
    enforced: p.enforced,
    hybridEnabled: p.hybrid_enabled,
    matchPercent: p.match_percent,
    hybridRemainingCapUsd: p.hybrid_remaining_cap_usd,
    ...(p.qualifying_principal_balance !== null
      ? { qualifyingPrincipalBalance: p.qualifying_principal_balance }
      : {}),
    ...(p.spendable_checkin_balance !== null
      ? { spendableCheckinBalance: p.spendable_checkin_balance }
      : {}),
    netPaidCny: p.net_paid_cny,
    minNetPaidCny: p.min_net_paid_cny,
    lifetimeCapPercent: p.lifetime_cap_percent,
    lifetimeCapUsd: p.lifetime_cap_usd,
    lifetimeGrantedUsd: p.lifetime_granted_usd,
    remainingLifetimeUsd: p.remaining_lifetime_usd,
    recentUsageUsd: p.recent_usage_usd,
    recentUsageMinUsd: p.recent_usage_min_usd,
    recentUsageWindowDays: p.recent_usage_window_days,
    recentUsageQualifies: p.recent_usage_qualifies,
    milestones: p.milestones,
  }));

export type CheckinPolicyStatus = z.output<typeof PolicySchema>;

const YYYY_MM_DD_PREFIX = /^\d{4}-\d{2}-\d{2}/;

function parseMonthDates(
  raw: readonly unknown[] | null | undefined,
): string[] | undefined {
  if (!raw) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && YYYY_MM_DD_PREFIX.test(item)) {
      out.push(item.slice(0, 10));
    }
  }
  return out;
}

function parseClaimedMilestones(
  raw: readonly unknown[] | null | undefined,
): number[] | undefined {
  if (!raw) return undefined;
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item === "number" && Number.isInteger(item) && item > 0) {
      out.push(item);
    }
  }
  return out;
}

const StatusSchema = z
  .object({
    current_date: str(),
    wheel: list(z.object({ reward: num(), weight: num() })),
    today: RecordSchema.nullish(),
    total_days: num(),
    next_milestone_days: num(),
    week_records: list(RecordSchema),
    month_dates: z.array(z.unknown()).nullish(),
    claimed_milestones: z.array(z.unknown()).nullish(),
    temporary_expires_at: str(),
    result: z
      .object({
        record: RecordSchema.nullish(),
        total_days: num(),
        temporary_balance: optionalNum(),
        reward_eligible: z.boolean().nullish(),
        reward_blocked_reason: optionalStr(),
      })
      .nullish(),
    reward_eligible: z.boolean().nullish(),
    reward_blocked_reason: optionalStr(),
    policy: PolicySchema.nullish(),
    consecutive_days: num(),
    // 老网关没有这几个字段：当作有调用、没锁，不提醒
    has_recent_api_usage: bool(true),
    days_until_inactivity_reset: num(),
    inactivity_locked: bool(false),
    inactivity_streak_limit: num(DEFAULT_INACTIVITY_STREAK_LIMIT),
  })
  .transform((status) => {
    const monthDates = parseMonthDates(status.month_dates);
    const claimedMilestones = parseClaimedMilestones(status.claimed_milestones);
    const temporaryBalance = status.result?.temporary_balance;
    const rewardEligible =
      status.result?.reward_eligible ?? status.reward_eligible;
    const rewardBlockedReason =
      status.result?.reward_blocked_reason ?? status.reward_blocked_reason;
    return {
      currentDate: status.current_date.slice(0, 10),
      /** 轮盘的几格（奖励金额、权重百分比），顺时针 */
      wheel: status.wheel,
      /** 今天签过了的话，今天的记录 */
      today: status.result?.record ?? status.today ?? null,
      /** 本月累计签到天数 */
      totalDays: status.result?.total_days ?? status.total_days,
      nextMilestoneDays: status.next_milestone_days,
      weekRecords: status.week_records,
      ...(monthDates !== undefined ? { monthDates } : {}),
      ...(claimedMilestones !== undefined ? { claimedMilestones } : {}),
      ...(temporaryBalance !== undefined ? { temporaryBalance } : {}),
      ...(typeof rewardEligible === "boolean" ? { rewardEligible } : {}),
      ...(rewardBlockedReason ? { rewardBlockedReason } : {}),
      ...(status.policy !== undefined ? { policy: status.policy } : {}),
      /** 临时余额到什么时候失效（RFC 3339） */
      temporaryExpiresAt: status.temporary_expires_at,
      /** 签到不调用 API 的清零提醒（见 checkin/inactivity.ts） */
      inactivity: {
        /** 连续签到几天（到今天，今天没签时到昨天） */
        consecutiveDays: status.consecutive_days,
        /** 近 `streakLimit` 天有没有调用过 API */
        hasRecentApiUsage: status.has_recent_api_usage,
        /** 再连续签到几天仍不调用就清零（0：不会清零或已经清零） */
        daysUntilReset: status.days_until_inactivity_reset,
        /** 已经清零过、之后一直没调用：签到暂时锁住，调用一次后自动恢复 */
        locked: status.inactivity_locked,
        streakLimit:
          status.inactivity_streak_limit > 0
            ? status.inactivity_streak_limit
            : DEFAULT_INACTIVITY_STREAK_LIMIT,
      },
    };
  });

type ParsedCheckinStatus = z.output<typeof StatusSchema>;

export type CheckinInactivity = ParsedCheckinStatus["inactivity"];

/** 解析出来总有 `inactivity`；类型上可以没有（手写的状态、老的缓存不带它） */
export type CheckinStatus = Omit<ParsedCheckinStatus, "inactivity"> & {
  inactivity?: CheckinInactivity;
  policy?: CheckinPolicyStatus | null;
};

export const checkinApi = {
  status: (): Promise<CheckinStatus> =>
    relayCall("checkin.status", StatusSchema),

  /** 转一次轮盘；回签到后的状态（`today` 是这次的结果） */
  checkIn: (): Promise<CheckinStatus> => relayCall("checkin.do", StatusSchema),
};
