import { navigateInApp } from "../appNavigation";
import { createPayloadIntent } from "../pageIntent";

/** 打开抽奖页时要滚到哪个奖池；null：第一个开着且有次数的奖池（没有就停在页顶） */
export interface LotteryIntent {
  poolId: number | null;
}

/**
 * 「去抽奖」「查看奖池」（付款对话框、兑换码框、通知铃铛……）要求抽奖页滚到某个奖池。
 * 抽奖页还没打开时先记下，页面挂载时读取；已经开着就马上通知它（见 pageIntent.ts）。
 * 请求几秒后自己作废；退出或换账号时清掉（RelayAccountProvider）。
 */
const lotteryIntent = createPayloadIntent<LotteryIntent>();

/** 打开抽奖页（经过 App 的跳页保护）；App 不在时返回 false */
export function openLotteryPage(poolId?: number): boolean {
  lotteryIntent.request({ poolId: poolId ?? null });
  return navigateInApp("lkLottery");
}

export const takeLotteryIntent = lotteryIntent.take;
/** 开着的抽奖页订阅请求；返回退订函数（给 useEffect 的清理用） */
export const subscribeLotteryIntent = lotteryIntent.subscribe;
export const clearLotteryIntent = lotteryIntent.clear;
