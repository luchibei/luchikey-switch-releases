import { z } from "zod";
import { EDITION, mapEditionUrlForHost } from "@/config/edition";
import { isRelayError } from "./relayAccount";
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
 * 邀请返利（网关 `GET /user/aff`、`POST /user/aff/transfer`）。
 *
 * 被邀请的人每次充值，邀请人按自己的返利比例得到返利额度（可能先冻结一段时间）；可用额度
 * 一次全部转入余额（没有最低额、没有手续费、不能只转一部分、用户这边不能提现）。
 * 公开设置里的 `affiliate_enabled` 是总开关，但网关不拦这两个接口：开关关了、手上还有可转
 * 额度时也让人转。被邀请的人最多列最近 100 位，邮箱是网关打过码的。
 */
export const AFFILIATE_INVITEES_LIMIT = 100;
/** 解锁受邀好友注册奖励所需的邀请人累计充值门槛（美元）；邀请人自身充值返利无此门槛 */
export const INVITER_RECHARGE_THRESHOLD_USD = 50;
/** 单名受邀好友累计返利上限（美元） */
export const INVITEE_REBATE_CAP_USD = 200;
/** 代理商对外售价倍率上限（对齐后端 `AgentRateMultiplierMax`） */
export const AGENT_MAX_SELL_MULTIPLIER = 100;

const InviteeCouponRuleSchema = z
  .object({
    template_id: optionalNum(),
    name: str(),
    kind: str(),
    currency: str("CNY"),
    min_amount: num(),
    value: num(),
    max_discount: num(),
    valid_days: num(30),
    stackable: bool(),
  })
  .transform((coupon) => ({
    templateId: coupon.template_id,
    name: coupon.name,
    kind: coupon.kind,
    currency: coupon.currency,
    minAmount: coupon.min_amount,
    value: coupon.value,
    maxDiscount: coupon.max_discount,
    validDays: coupon.valid_days,
    stackable: coupon.stackable,
  }));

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
    is_agent: bool(),
    aff_count: num(),
    aff_quota: num(),
    aff_frozen_quota: num(),
    aff_history_quota: num(),
    effective_rebate_rate_percent: num(),
    effective_invitee_signup_balance: optionalNum(),
    effective_invitee_signup_balance_limit: optionalNum(),
    effective_invitee_signup_balance_granted: optionalNum(),
    effective_invitee_signup_balance_remaining: optionalNum(),
    effective_invitee_coupon: InviteeCouponRuleSchema.nullish(),
    inviter_recharge_threshold_usd: optionalNum(),
    invitee_rebate_cap_usd: optionalNum(),
    invitees: list(InviteeSchema),
  })
  .transform((detail) => ({
    code: detail.aff_code,
    isAgent: detail.is_agent,
    invitedCount: detail.aff_count,
    /** 现在能转入余额的（美元） */
    available: detail.aff_quota,
    /** 冻结中（冻结期过了自动变成可转） */
    frozen: detail.aff_frozen_quota,
    /** 累计得到过的 */
    lifetime: detail.aff_history_quota,
    /** 返利比例（%） */
    ratePercent: detail.effective_rebate_rate_percent,
    ...(detail.effective_invitee_signup_balance !== null
      ? { inviteeSignupBalance: detail.effective_invitee_signup_balance }
      : {}),
    ...(detail.effective_invitee_signup_balance_limit !== null
      ? {
          inviteeSignupBalanceLimit:
            detail.effective_invitee_signup_balance_limit,
        }
      : {}),
    ...(detail.effective_invitee_signup_balance_granted !== null
      ? {
          inviteeSignupBalanceGranted:
            detail.effective_invitee_signup_balance_granted,
        }
      : {}),
    ...(detail.effective_invitee_signup_balance_remaining !== null
      ? {
          inviteeSignupBalanceRemaining:
            detail.effective_invitee_signup_balance_remaining,
        }
      : {}),
    ...(detail.effective_invitee_coupon
      ? { inviteeCoupon: detail.effective_invitee_coupon }
      : {}),
    ...(detail.inviter_recharge_threshold_usd !== null &&
    detail.inviter_recharge_threshold_usd > 0
      ? { inviterRechargeThresholdUsd: detail.inviter_recharge_threshold_usd }
      : {}),
    ...(detail.invitee_rebate_cap_usd !== null &&
    detail.invitee_rebate_cap_usd > 0
      ? { inviteeRebateCapUsd: detail.invitee_rebate_cap_usd }
      : {}),
    invitees: detail.invitees,
  }));

type ParsedAffiliateDetail = z.output<typeof AffiliateSchema>;
export type AffiliateDetail = Omit<ParsedAffiliateDetail, "isAgent"> & {
  isAgent?: boolean;
};

export const AgentGroupRateSchema = z
  .object({
    group_id: num(),
    group_name: str(),
    purchase_multiplier: num(),
    sell_multiplier: num(),
    enabled: bool(true),
  })
  .transform((row) => ({
    groupId: row.group_id,
    groupName: row.group_name,
    purchaseMultiplier: row.purchase_multiplier,
    sellMultiplier: row.sell_multiplier,
    enabled: row.enabled,
  }));

export type AgentGroupRate = z.output<typeof AgentGroupRateSchema>;

export const AgentSettlementSchema = z
  .object({
    id: num(),
    kind: str("usage"),
    original_id: optionalNum(),
    settlement_batch_id: optionalNum(),
    request_id: str(),
    user_id: num(),
    user_email: str(),
    group_id: num(),
    group_name: str(),
    actual_cost: num(),
    purchase_multiplier: num(),
    sell_multiplier: num(),
    purchase_amount: num(),
    commission_amount: num(),
    settlement_status: str("pending"),
    created_at: str(),
    settled_at: optionalStr(),
  })
  .transform((row) => ({
    id: row.id,
    kind: row.kind,
    originalId: row.original_id,
    settlementBatchId: row.settlement_batch_id,
    requestId: row.request_id,
    userId: row.user_id,
    userEmail: row.user_email,
    groupId: row.group_id,
    groupName: row.group_name,
    actualCost: row.actual_cost,
    purchaseMultiplier: row.purchase_multiplier,
    sellMultiplier: row.sell_multiplier,
    purchaseAmount: row.purchase_amount,
    commissionAmount: row.commission_amount,
    status: row.settlement_status,
    createdAt: row.created_at,
    settledAt: row.settled_at,
  }));

export type AgentSettlement = z.output<typeof AgentSettlementSchema>;

export const AgentTotalsSchema = z
  .object({
    commission: num(),
    pending: num(),
    settled: num(),
  })
  .transform((totals) => ({
    commission: totals.commission,
    pending: totals.pending,
    settled: totals.settled,
  }));

export type AgentTotals = z.output<typeof AgentTotalsSchema>;

const AgentRateUpdateSchema = z
  .object({
    group_id: num(),
    sell_multiplier: num(),
  })
  .transform((res) => ({
    groupId: res.group_id,
    sellMultiplier: res.sell_multiplier,
  }));

export interface AgentSettlementsQuery {
  limit?: number;
  beforeId?: number;
  userId?: number;
  groupId?: number;
  startAt?: string;
  endAt?: string;
}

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
  /** 代理商：查询各分组进价与当前对外售价倍率 */
  agentGroups: (): Promise<AgentGroupRate[]> =>
    relayCall("affiliate.agentGroups", list(AgentGroupRateSchema)),
  /** 代理商：更新指定分组的对外售价倍率 */
  agentUpdateRate: (
    groupId: number,
    sellMultiplier: number,
  ): Promise<{ groupId: number; sellMultiplier: number }> =>
    relayCall("affiliate.agentUpdateRate", AgentRateUpdateSchema, {
      path: { id: String(groupId) },
      body: { sell_multiplier: sellMultiplier },
    }),
  /** 代理商：按游标分页查询客户用量分润与退款冲正流水 */
  agentSettlements: (
    query: AgentSettlementsQuery = {},
  ): Promise<AgentSettlement[]> => {
    const limit =
      query.limit !== undefined
        ? Math.min(500, Math.max(1, Math.floor(query.limit)))
        : undefined;
    return relayCall(
      "affiliate.agentSettlements",
      list(AgentSettlementSchema),
      {
        query: {
          ...(limit !== undefined ? { limit: String(limit) } : {}),
          ...(query.beforeId && query.beforeId > 0
            ? { before_id: String(query.beforeId) }
            : {}),
          ...(query.userId && query.userId > 0
            ? { user_id: String(query.userId) }
            : {}),
          ...(query.groupId && query.groupId > 0
            ? { group_id: String(query.groupId) }
            : {}),
          ...(query.startAt?.trim() ? { start_at: query.startAt.trim() } : {}),
          ...(query.endAt?.trim() ? { end_at: query.endAt.trim() } : {}),
        },
      },
    );
  },
  /** 代理商：查询分销佣金汇总（总佣金 / 待结算 / 已结算） */
  agentTotals: (): Promise<AgentTotals> =>
    relayCall("affiliate.agentTotals", AgentTotalsSchema),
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
