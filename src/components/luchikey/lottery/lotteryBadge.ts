import { totalDrawsAvailable } from "@/lib/api/relayLottery";
import { useLotteryEnabled, useLotteryPools } from "./lotteryQueries";

/**
 * 还能抽几次（所有开放的奖池加起来）：全部功能、钱包栏导航上的小红点用。
 * 只在已登录、网关开了抽奖时查（和抽奖页共用奖池的缓存）；其余情况、还没取到、取失败都是 0。
 */
export function useLotteryDrawsAvailable(): number {
  const { enabled } = useLotteryEnabled();
  const pools = useLotteryPools(enabled);
  if (!enabled || !pools.data) return 0;
  return totalDrawsAvailable(pools.data);
}
