import type {
  LotteryDraw,
  LotteryPool,
  LotteryPrize,
} from "@/lib/api/relayLottery";

/** 抽奖测试用的假数据（解析后的形状，`lotteryApi` 被替换成假的时直接回这些） */

export const SIGNED_IN = {
  signedIn: true,
  user: { id: 42, email: "user@example.com", username: "lk" },
  remembered: true,
  twoFactorPending: false,
  host: "sub2api.luchikey.com",
};

export const SIGNED_OUT = { ...SIGNED_IN, signedIn: false, user: null };

export function prize(overrides: Partial<LotteryPrize> = {}): LotteryPrize {
  return {
    id: 11,
    poolId: 3,
    name: "1.5 美元余额",
    kind: "balance",
    stock: -1,
    enabled: true,
    available: true,
    sortOrder: 1,
    amount: 1.5,
    planId: 0,
    planName: "",
    validityDays: 0,
    probability: 0.125,
    weight: 1,
    text: null,
    poolName: "",
    ...overrides,
  };
}

export function pool(overrides: Partial<LotteryPool> = {}): LotteryPool {
  return {
    id: 3,
    name: "充值好礼",
    mode: "single",
    threshold: 10,
    grantEnabled: true,
    drawEnabled: true,
    sortOrder: 1,
    available: 2,
    debt: 0,
    progress: 0,
    prizes: [prize()],
    inviteConfig: null,
    ...overrides,
  };
}

export function draw(overrides: Partial<LotteryDraw> = {}): LotteryDraw {
  return {
    id: 501,
    poolId: 3,
    createdAt: "2026-12-02T10:00:00Z",
    prize: prize({ poolName: "充值好礼" }),
    ...overrides,
  };
}

export const EMPTY_RECORDS = {
  items: [] as LotteryDraw[],
  total: 0,
  page: 1,
  pageSize: 10,
  pages: 0,
};

/** 「减少动态效果」：揭晓动画直接到终点，测试不用等 */
export function preferReducedMotion(): void {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("prefers-reduced-motion"),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
