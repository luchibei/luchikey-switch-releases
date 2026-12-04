import type { LotteryPool } from "@/lib/api/relayLottery";

/** 公告里「待抽奖」测试用的奖池（解析后的形状） */
export function lotteryPool(overrides: Partial<LotteryPool> = {}): LotteryPool {
  return {
    id: 1,
    name: "充值好礼",
    mode: "single",
    threshold: 10,
    grantEnabled: true,
    drawEnabled: true,
    sortOrder: 1,
    available: 2,
    debt: 0,
    progress: 0,
    prizes: [],
    inviteConfig: null,
    ...overrides,
  };
}
