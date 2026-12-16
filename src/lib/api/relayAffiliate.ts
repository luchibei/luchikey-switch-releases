import { z } from "zod";
import { EDITION, mapEditionUrlForHost } from "@/config/edition";
import { isRelayError } from "./relayAccount";
import {
  list,
  num,
  optionalNum,
  optionalStr,
  relayCall,
  str,
} from "./relayGateway";

/**
 * 邀请返利（网关 `GET /user/aff`、`POST /user/aff/transfer`）。
 *
 * 被邀请的人每次充值，邀请人按自己的返利比例得到返利额度（可能先冻结一段时间）；可用额度
 * 一次全部转入余额（没有最低额、没有手续费、不能只转一部分、用户这边不能提现）。
 * 公开设置里的 `affiliate_enabled` 是总开关，但网关不拦这两个接口：开关关了、手上还有可转
 * 额度时也让人转。被邀请的人最多列最近 100 位，邮箱是网关打过码的。
 */
export const AFFILIATE_INVITEES_LIMIT = 100;

const InviteeSchema = z
  .object({
    user_id: num(),
    email: str(),
    username: str(),
    created_at: optionalStr(),
    total_rebate: num(),
  })
  .transform((invitee) => ({
    userId: invitee.user_id,
    email: invitee.email,
    username: invitee.username,
    joinedAt: invitee.created_at,
    totalRebate: invitee.total_rebate,
  }));

export type AffiliateInvitee = z.output<typeof InviteeSchema>;

const AffiliateSchema = z
  .object({
    aff_code: str(),
    inviter_id: optionalNum(),
    aff_count: num(),
    aff_quota: num(),
    aff_frozen_quota: num(),
    aff_history_quota: num(),
    effective_rebate_rate_percent: num(),
    invitees: list(InviteeSchema),
  })
  .transform((detail) => ({
    code: detail.aff_code,
    invitedCount: detail.aff_count,
    /** 现在能转入余额的（美元） */
    available: detail.aff_quota,
    /** 冻结中（冻结期过了自动变成可转） */
    frozen: detail.aff_frozen_quota,
    /** 累计得到过的 */
    lifetime: detail.aff_history_quota,
    /** 返利比例（%） */
    ratePercent: detail.effective_rebate_rate_percent,
    invitees: detail.invitees,
  }));

export type AffiliateDetail = z.output<typeof AffiliateSchema>;

const TransferSchema = z
  .object({ transferred_quota: num(), balance: optionalNum() })
  .transform((result) => ({
    transferred: result.transferred_quota,
    /** 转入后的余额（网关给了才有） */
    balance: result.balance,
  }));

export type AffiliateTransfer = z.output<typeof TransferSchema>;

/** 网关的原因码：没有可转入的额度（比如在网页上已经转过了） */
const AFFILIATE_QUOTA_EMPTY = "AFFILIATE_QUOTA_EMPTY";

export const affiliateApi = {
  /** 也顺带把冻结期过了的额度变成可转 */
  detail: (): Promise<AffiliateDetail> =>
    relayCall("affiliate.detail", AffiliateSchema),
  /** 可转的全部转入余额；没有可转的时网关回 `AFFILIATE_QUOTA_EMPTY` */
  transfer: (): Promise<AffiliateTransfer> =>
    relayCall("affiliate.transfer", TransferSchema),
};

/** 转入时网关说「没有可转入的额度」 */
export function isAffiliateQuotaEmpty(error: unknown): boolean {
  return isRelayError(error) && error.reason === AFFILIATE_QUOTA_EMPTY;
}

/** 邀请链接：注册页 + `?aff=邀请码`（和控制台一样） */
export function inviteLink(
  code: string,
  relayHostOrUrl?: string | null,
): string {
  return `${mapEditionUrlForHost(EDITION.registerUrl, relayHostOrUrl)}?aff=${encodeURIComponent(code)}`;
}
