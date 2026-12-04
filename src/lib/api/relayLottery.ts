import { z } from "zod";
import {
  bool,
  list,
  num,
  optionalStr,
  page,
  relayCall,
  str,
  type Page,
} from "./relayGateway";

/**
 * 抽奖（网关 `/api/v1/lottery/*`，和网页控制台的「幸运抽奖」一样）：奖池、抽奖、中奖记录、
 * 邀请好友得次数。抽奖必须带幂等键：同一个键在同一个奖池上再发一次，网关回同一次抽奖
 * （不再扣次数），所以断网、超时后重试要用原来的键。
 * `lottery.claimInvitation` 靠浏览器 cookie 认受邀人，应用里调用什么也不绑定，这里不用。
 */

export type LotteryMode =
  | "single"
  | "cumulative"
  | "invite_visit"
  | "invite_signup"
  | "invite_recharge";

export type LotteryPrizeKind = "balance" | "subscription" | "text";

const MODES: readonly LotteryMode[] = [
  "single",
  "cumulative",
  "invite_visit",
  "invite_signup",
  "invite_recharge",
];
const KINDS: readonly LotteryPrizeKind[] = ["balance", "subscription", "text"];

/** 认不出的方式按「单笔」显示（老网关、新网关多了方式时都不至于整页报错） */
const ModeSchema = str("single").transform(
  (value): LotteryMode =>
    (MODES as readonly string[]).includes(value)
      ? (value as LotteryMode)
      : "single",
);

/** 认不出的奖品种类按「文字奖品」显示 */
const KindSchema = str("text").transform(
  (value): LotteryPrizeKind =>
    (KINDS as readonly string[]).includes(value)
      ? (value as LotteryPrizeKind)
      : "text",
);

const PrizeSchema = z
  .object({
    id: num(),
    pool_id: num(),
    name: str(),
    kind: KindSchema,
    stock: num(-1),
    enabled: bool(true),
    available: bool(true),
    sort_order: num(),
    amount: num(),
    plan_id: num(),
    plan_name: str(),
    validity_days: num(),
    probability: num(),
    weight: num(),
    text: optionalStr(),
    pool_name: str(),
  })
  .transform((prize) => ({
    id: prize.id,
    poolId: prize.pool_id,
    name: prize.name,
    kind: prize.kind,
    /** 剩余库存；-1 不限 */
    stock: prize.stock,
    /** 后台有没有启用（停用的奖品抽不到） */
    enabled: prize.enabled,
    /** 还能不能抽到（停用或抽完了是 false） */
    available: prize.available,
    sortOrder: prize.sort_order,
    /** 余额奖品的金额（USD） */
    amount: prize.amount,
    planId: prize.plan_id,
    planName: prize.plan_name,
    /** 订阅奖品的有效天数 */
    validityDays: prize.validity_days,
    /** 当前概率 0..1 */
    probability: Math.min(1, Math.max(0, prize.probability)),
    /** 权重（揭晓动画按它排卡片；不参与概率计算，概率以网关给的为准） */
    weight: Math.max(0, prize.weight),
    /** 文字奖品的内容：只有抽中的那一份带（奖池列表里没有） */
    text: prize.text,
    /** 抽奖记录里带的奖池名 */
    poolName: prize.pool_name,
  }));

export type LotteryPrize = z.output<typeof PrizeSchema>;

const InviteConfigSchema = z
  .object({
    reward_to: str("inviter"),
    tickets: num(1),
    daily_limit: num(),
    ip_daily_limit: num(),
  })
  .transform((config) => ({
    /** 达标后奖励给谁：只给邀请人，还是邀请人和受邀人都给 */
    rewardTo: config.reward_to === "both" ? ("both" as const) : "inviter",
    /** 每邀请到一位赠送几次 */
    tickets: config.tickets > 0 ? config.tickets : 1,
    /** 每个奖池每天最多接受几位好友（网关限定 1..1000） */
    dailyLimit: config.daily_limit,
    ipDailyLimit: config.ip_daily_limit,
  }));

const PoolSchema = z
  .object({
    id: num(),
    name: str(),
    mode: ModeSchema,
    threshold: num(),
    grant_enabled: bool(true),
    draw_enabled: bool(true),
    sort_order: num(),
    available: num(),
    debt: num(),
    progress: num(),
    prizes: list(PrizeSchema),
    invite_config: InviteConfigSchema.nullish(),
  })
  .transform((pool) => ({
    id: pool.id,
    name: pool.name,
    mode: pool.mode,
    /** 充值门槛（USD）：单笔满多少、累计每满多少、受邀人累计到账满多少 */
    threshold: pool.threshold,
    /** 还在不在赠送次数 */
    grantEnabled: pool.grant_enabled,
    /** 开没开放抽奖（false：暂停，次数保留） */
    drawEnabled: pool.draw_enabled,
    sortOrder: pool.sort_order,
    /** 还能抽几次 */
    available: Math.max(0, Math.floor(pool.available)),
    /** 退款扣回、待从后续赠送里抵扣的次数 */
    debt: pool.debt,
    /** 累计方式：离下一次还差的进度（USD） */
    progress: pool.progress,
    prizes: pool.prizes,
    inviteConfig: pool.invite_config ?? null,
  }));

export type LotteryPool = z.output<typeof PoolSchema>;

const DrawSchema = z
  .object({
    id: num(),
    pool_id: num(),
    created_at: str(),
    prize: PrizeSchema,
  })
  .transform((draw) => ({
    id: draw.id,
    poolId: draw.pool_id,
    createdAt: draw.created_at,
    prize: draw.prize,
  }));

export type LotteryDraw = z.output<typeof DrawSchema>;

const InviteSchema = z
  .object({
    path: str(),
    visits: num(),
    registered: num(),
    qualified: num(),
    incoming_progress: num(),
    invited: bool(),
  })
  .transform((invite) => ({
    /** 相对路径（`/register?lottery_invite=…`），要拼上站点地址 */
    path: invite.path,
    visits: invite.visits,
    registered: invite.registered,
    qualified: invite.qualified,
    /** 自己是被邀请来的：受邀充值的进度（USD） */
    incomingProgress: invite.incoming_progress,
    invited: invite.invited,
  }));

export type LotteryInvite = z.output<typeof InviteSchema>;

const PoolsSchema = list(PoolSchema).transform((pools) =>
  [...pools].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id),
);

const RecordsSchema = page(DrawSchema);

/** 中奖记录每页几条（和网页一样） */
const LOTTERY_RECORDS_PAGE_SIZE = 10;

export function isInvitePool(pool: Pick<LotteryPool, "mode">): boolean {
  return pool.mode.startsWith("invite_");
}

/**
 * 邀请链接：网关给的是相对路径，拼上站点地址。不是以 `/` 开头的（不该出现）不拼，
 * 免得拼出指向别的站点的链接。
 */
export function lotteryInviteLink(path: string, origin: string): string {
  const trimmed = path.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return "";
  return `${origin.replace(/\/+$/, "")}${trimmed}`;
}

/** 所有奖池加起来还能抽几次（暂停的奖池不算：现在抽不了） */
export function totalDrawsAvailable(pools: readonly LotteryPool[]): number {
  return pools.reduce(
    (sum, pool) => sum + (pool.drawEnabled ? pool.available : 0),
    0,
  );
}

export const lotteryApi = {
  /** 能看到的奖池（抽奖没开时网关回空列表），按网关的排序 */
  pools: (): Promise<LotteryPool[]> => relayCall("lottery.pools", PoolsSchema),

  /**
   * 抽一次。`idempotencyKey` 是这一次抽奖的 UUID：断网、超时后重试用同一个，网关回原来的
   * 结果、不会多扣一次；成功了或网关明确拒绝了再抽要换新的。
   */
  draw: (poolId: number, idempotencyKey: string): Promise<LotteryDraw> =>
    relayCall("lottery.draw", DrawSchema, {
      path: { id: String(poolId) },
      idempotencyKey,
    }),

  /** 中奖记录（新的在前）；`poolId` 为 null 时是全部奖池 */
  records: (
    pageNumber: number,
    poolId: number | null,
  ): Promise<Page<LotteryDraw>> =>
    relayCall("lottery.records", RecordsSchema, {
      query: {
        page: String(Math.max(1, Math.floor(pageNumber))),
        page_size: String(LOTTERY_RECORDS_PAGE_SIZE),
        ...(poolId ? { pool_id: String(poolId) } : {}),
      },
    }),

  /** 邀请链接和邀请数字（第一次调用时网关才生成链接） */
  invite: (poolId: number): Promise<LotteryInvite> =>
    relayCall("lottery.invite", InviteSchema, {
      path: { id: String(poolId) },
    }),
};
