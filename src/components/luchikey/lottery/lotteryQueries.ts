import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  lazyModule,
  retryTransient,
  usePublicSettings,
  useRelayStatus,
} from "../account/queries";

const loadLotteryApi = lazyModule(() => import("@/lib/api/relayLottery"));

/**
 * 抽奖页的查询。键都以 `luchikey-relay` 开头：退出登录、换账号时整组清掉。
 * 抽完一次把 `lotteryQueryKeys.all` 整组作废（奖池次数、库存、记录一起刷新）。
 */
export const lotteryQueryKeys = {
  all: ["luchikey-relay", "lottery"] as const,
  pools: ["luchikey-relay", "lottery", "pools"] as const,
  records: (page: number, poolId: number | null) =>
    ["luchikey-relay", "lottery", "records", page, poolId ?? 0] as const,
  invite: (poolId: number) =>
    ["luchikey-relay", "lottery", "invite", poolId] as const,
};

/**
 * 奖池里的次数只在充值、邀请、抽奖时变：几分钟算新鲜，切回窗口时再看一眼；另外由一直挂着的
 * 铃铛每 5 分钟轮询一次（窗口隐藏时不轮询）
 */
const POOLS_STALE_MS = 3 * 60_000;
const POOLS_REFETCH_MS = 5 * 60_000;
const RECORDS_STALE_MS = 60_000;
const INVITE_STALE_MS = 2 * 60_000;

/**
 * 抽奖开没开（网关公开设置；没取到时当没开）。`settled`：登录状态和设置都有了答案——之前
 * 先画占位，不先闪一下「抽奖暂未开启」。
 */
export function useLotteryEnabled(): { enabled: boolean; settled: boolean } {
  const status = useRelayStatus();
  const signedIn = status.data?.signedIn === true;
  const settings = usePublicSettings();
  const statusKnown = status.isSuccess || status.isError;
  return {
    enabled: signedIn && settings.data?.lotteryEnabled === true,
    settled:
      statusKnown && (!signedIn || settings.isSuccess || settings.isError),
  };
}

export interface LotteryPoolsOptions {
  /**
   * 定时轮询：react-query 每个观察者各跑各的定时器，不看 staleTime。只让一直挂着的那一个
   * （标题条的铃铛）开，别的地方读缓存，过期或切回窗口时再取，免得几处错开各轮询一遍
   */
  poll?: boolean;
}

export function useLotteryPools(
  enabled: boolean,
  { poll = false }: LotteryPoolsOptions = {},
) {
  return useQuery({
    queryKey: lotteryQueryKeys.pools,
    queryFn: async () => (await loadLotteryApi()).lotteryApi.pools(),
    enabled,
    staleTime: POOLS_STALE_MS,
    refetchOnWindowFocus: true,
    refetchInterval: poll ? POOLS_REFETCH_MS : false,
    refetchIntervalInBackground: false,
    retry: retryTransient,
  });
}

export function useLotteryRecords(
  page: number,
  poolId: number | null,
  enabled: boolean,
) {
  return useQuery({
    queryKey: lotteryQueryKeys.records(page, poolId),
    queryFn: async () =>
      (await loadLotteryApi()).lotteryApi.records(page, poolId),
    enabled,
    staleTime: RECORDS_STALE_MS,
    retry: retryTransient,
    placeholderData: keepPreviousData,
  });
}

/** 邀请链接（第一次查时网关才生成链接，所以只在邀请奖池上查） */
export function useLotteryInvite(poolId: number, enabled: boolean) {
  return useQuery({
    queryKey: lotteryQueryKeys.invite(poolId),
    queryFn: async () => (await loadLotteryApi()).lotteryApi.invite(poolId),
    enabled,
    staleTime: INVITE_STALE_MS,
    retry: retryTransient,
  });
}
