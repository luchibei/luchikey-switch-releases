import type { TFunction } from "i18next";
import { isRelayError } from "@/lib/api/relayAccount";
import type { LotteryPool, LotteryPrize } from "@/lib/api/relayLottery";
import { formatUsd } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";

/** 抽奖的网关原因码 → 提示（`luchikey.lottery.errors.*`） */
const LOTTERY_REASON_KEYS: Record<string, string> = {
  LOTTERY_NO_TICKETS: "luchikey.lottery.errors.noTickets",
  LOTTERY_PAUSED: "luchikey.lottery.errors.paused",
  LOTTERY_EMPTY: "luchikey.lottery.errors.empty",
  LOTTERY_DISABLED: "luchikey.lottery.errors.disabled",
  LOTTERY_USER_INACTIVE: "luchikey.lottery.errors.userInactive",
  LOTTERY_POOL_NOT_FOUND: "luchikey.lottery.errors.poolNotFound",
  LOTTERY_KEY_REUSED: "luchikey.lottery.errors.keyReused",
  LOTTERY_INVALID_INVITE_RULE: "luchikey.lottery.errors.inviteRule",
};

/** 抽奖相关的出错提示：抽奖自己的原因码先认，其余按通用的说 */
export function lotteryErrorMessage(t: TFunction, error: unknown): string {
  if (
    isRelayError(error) &&
    error.reason &&
    Object.prototype.hasOwnProperty.call(LOTTERY_REASON_KEYS, error.reason)
  ) {
    return t(LOTTERY_REASON_KEYS[error.reason]);
  }
  return relayErrorMessage(t, error);
}

/** 连接断在半路（网关可能已经抽了）：用同一个幂等键重试，网关回原来那一次 */
export function isAmbiguousDrawError(error: unknown): boolean {
  return (
    isRelayError(error) &&
    (error.kind === "network" || error.kind === "timeout")
  );
}

/** 怎么得到次数：单笔满多少、累计每满多少、邀请好友访问 / 注册 / 充值 */
export function poolRuleText(
  t: TFunction,
  pool: LotteryPool,
  locale: string,
): string {
  const amount = formatUsd(pool.threshold, locale);
  const count = pool.inviteConfig?.tickets ?? 1;
  switch (pool.mode) {
    case "cumulative":
      return t("luchikey.lottery.rule.cumulative", { amount });
    case "invite_visit":
      return t("luchikey.lottery.rule.inviteVisit", { count });
    case "invite_signup":
      return t("luchikey.lottery.rule.inviteSignup", { count });
    case "invite_recharge":
      return t("luchikey.lottery.rule.inviteRecharge", { amount, count });
    default:
      return t("luchikey.lottery.rule.single", { amount });
  }
}

/** 概率：0.125 → 12.5%（最多两位小数，太小的写成 <0.01%） */
export function formatProbability(value: number, locale: string): string {
  if (value > 0 && value < 0.0001) {
    return `<${new Intl.NumberFormat(locale, {
      style: "percent",
      maximumFractionDigits: 2,
    }).format(0.0001)}`;
  }
  return new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 2,
  }).format(value);
}

/** 奖品的主值：余额是金额，订阅是天数，文字奖品是「心意好礼」 */
export function prizeValueText(
  t: TFunction,
  prize: LotteryPrize,
  locale: string,
): string {
  if (prize.kind === "balance") return formatUsd(prize.amount, locale);
  if (prize.kind === "subscription") {
    return t("luchikey.lottery.days", { count: prize.validityDays });
  }
  return t("luchikey.lottery.kind.text");
}

/** 库存：已抽完、暂不可用、不限、剩 N 份 */
export function prizeStockText(t: TFunction, prize: LotteryPrize): string {
  if (prize.stock === 0) return t("luchikey.lottery.soldOut");
  if (!prize.available) return t("luchikey.lottery.unavailable");
  if (prize.stock < 0) return t("luchikey.lottery.unlimited");
  return t("luchikey.lottery.stockLeft", { count: prize.stock });
}
