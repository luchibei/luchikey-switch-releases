import {
  useLotteryEnabled,
  useLotteryPools,
  type LotteryPoolsOptions,
} from "./lotteryQueries";

/**
 * 还能抽几次（所有开放的奖池加起来）：全部功能、钱包栏导航上的小红点用。
 * 只在已登录、网关开了抽奖时查（和抽奖页共用奖池的缓存）；其余情况、还没取到、取失败都是 0。
 * `poll` 只由一直挂着的铃铛传（见 useLotteryPools）。
 */
export function useLotteryDrawsAvailable(
  options: LotteryPoolsOptions = {},
): number {
  const { enabled } = useLotteryEnabled();
  const pools = useLotteryPools(enabled, options);
  if (!enabled || !pools.data) return 0;
  return pools.data.reduce(
    (sum, pool) => sum + (pool.drawEnabled ? pool.available : 0),
    0,
  );
}
