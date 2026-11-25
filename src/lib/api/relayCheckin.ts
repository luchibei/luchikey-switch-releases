import { z } from "zod";
import { list, num, optionalNum, relayCall, str } from "./relayGateway";

/**
 * 每日签到（网关 `GET / POST /api/v1/user/check-in`）：每天转一次轮盘，领本周有效的临时余额；
 * 本月累计 7 / 15 / 26 天各有一次里程碑奖励。签到过了再签网关回 409
 * `CHECKIN_ALREADY_COMPLETED`；没开签到功能回 501 `CHECKIN_UNAVAILABLE`。
 */

const RecordSchema = z
  .object({
    id: num(),
    signed_date: str(),
    daily_reward: num(),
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
    milestoneDays: record.milestone_days,
    milestoneReward: record.milestone_reward,
    totalReward: record.total_reward,
    expiresAt: record.expires_at,
  }));

const StatusSchema = z
  .object({
    current_date: str(),
    wheel: list(z.object({ reward: num(), weight: num() })),
    today: RecordSchema.nullish(),
    total_days: num(),
    next_milestone_days: num(),
    week_records: list(RecordSchema),
    temporary_expires_at: str(),
    result: z
      .object({ record: RecordSchema.nullish(), total_days: num() })
      .nullish(),
  })
  .transform((status) => ({
    currentDate: status.current_date.slice(0, 10),
    /** 轮盘的几格（奖励金额、权重百分比），顺时针 */
    wheel: status.wheel,
    /** 今天签过了的话，今天的记录 */
    today: status.result?.record ?? status.today ?? null,
    /** 本月累计签到天数 */
    totalDays: status.result?.total_days ?? status.total_days,
    nextMilestoneDays: status.next_milestone_days,
    weekRecords: status.week_records,
    /** 临时余额到什么时候失效（RFC 3339） */
    temporaryExpiresAt: status.temporary_expires_at,
  }));

export type CheckinStatus = z.output<typeof StatusSchema>;

export const checkinApi = {
  status: (): Promise<CheckinStatus> =>
    relayCall("checkin.status", StatusSchema),

  /** 转一次轮盘；回签到后的状态（`today` 是这次的结果） */
  checkIn: (): Promise<CheckinStatus> => relayCall("checkin.do", StatusSchema),
};
