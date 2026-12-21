import { z } from "zod";
import {
  num,
  optionalStr,
  page,
  relayCall,
  str,
  type Page,
} from "./relayGateway";

/**
 * 兑换记录（网关 `GET /redeem/history`）。总是带分页参数：不带时网关回旧格式（最近 25 条的
 * 数组）。没有按类型筛选的参数。码是完整的兑换码，界面只露前几位。
 */
export const REDEEM_HISTORY_PAGE_SIZE = 20;

/** 兑换码的类型：余额、并发、订阅、邀请码、返利转入、开票手续费、信用额抵扣、管理员加 / 扣余额、管理员改并发 */
export const REDEEM_TYPES = [
  "balance",
  "concurrency",
  "subscription",
  "invitation",
  "affiliate_balance",
  "invoice_fee",
  "auto_credit",
  "admin_balance",
  "admin_concurrency",
] as const;

const RedeemRecordSchema = z
  .object({
    id: num(),
    code: str(),
    type: str(),
    value: num(),
    status: str(),
    used_at: optionalStr(),
    created_at: str(),
    expires_at: optionalStr(),
    validity_days: num(),
    group: z
      .object({ id: num(), name: str() })
      .nullish()
      .transform((group) => group ?? null),
    notes: optionalStr(),
  })
  .transform((record) => ({
    id: record.id,
    code: record.code,
    type: record.type,
    /** 管理员扣余额时是负数 */
    value: record.value,
    status: record.status,
    usedAt: record.used_at ?? record.created_at,
    validityDays: record.validity_days,
    groupName: record.group?.name ?? null,
    /** 管理员写的备注（只有管理员加 / 扣的记录有） */
    notes: record.notes,
  }));

export type RedeemRecord = z.output<typeof RedeemRecordSchema>;

export const redeemHistoryApi = {
  history: (
    pageNo: number,
    pageSize = REDEEM_HISTORY_PAGE_SIZE,
  ): Promise<Page<RedeemRecord>> =>
    relayCall("redeem.history", page(RedeemRecordSchema), {
      query: { page: String(pageNo), page_size: String(pageSize) },
    }),
};

/** 还有下一页（不靠 `pages`，网关不一定给） */
export function hasMoreRedeem(last: Page<RedeemRecord>): boolean {
  return last.page * last.pageSize < last.total;
}
