import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { lotteryApi, type LotteryDraw } from "@/lib/api/relayLottery";
import {
  dropPendingDraw,
  readPendingDraw,
  savePendingDraw,
} from "@/lib/luchikey/lotteryDrawStore";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys } from "../account/queries";
import {
  runDrawBatch,
  type DrawBatchOutcome,
  type DrawCount,
} from "./drawBatch";
import { lotteryQueryKeys } from "./lotteryQueries";
import { lotteryErrorMessage } from "./lotteryText";

/** 某个奖池上一批抽奖的出错：`retryable` 时按钮是「查询上次抽奖结果」（用原来的键） */
export interface DrawFailure {
  poolId: number;
  message: string;
  retryable: boolean;
  /** 本批已确认几个（连抽半路出错时才有） */
  partial?: { done: number; total: number };
}

/** 正在抽：哪个奖池，已确认几个 / 一共几个 */
export interface DrawProgress {
  poolId: number;
  done: number;
  total: number;
}

/** 刚抽到的一批：结果弹窗显示它们；`settle` 是显示完以后要删掉的待确认键 */
export interface DrawBatchResult {
  draws: readonly LotteryDraw[];
  notice?: string;
  settle: { userId: number; poolId: number } | null;
}

/** 一批抽完只刷新一次：奖池、记录总要刷；余额、订阅奖品再刷会员卡和套餐相关的数据 */
function refreshAfterBatch(
  queryClient: QueryClient,
  draws: readonly LotteryDraw[],
) {
  const balance = draws.some((item) => item.prize.kind === "balance");
  const subscription = draws.some((item) => item.prize.kind === "subscription");
  const keys: readonly (readonly unknown[])[] = [
    lotteryQueryKeys.all,
    ...(balance ? [relayQueryKeys.status] : []),
    ...(balance || subscription ? [relayQueryKeys.dashboard] : []),
    ...(subscription
      ? [
          relayQueryKeys.subscriptions,
          relayQueryKeys.platformQuotas,
          relayQueryKeys.groups,
          relayQueryKeys.pricing,
        ]
      : []),
  ];
  keys.forEach((queryKey) => {
    void queryClient.invalidateQueries({ queryKey });
  });
}

function validUserId(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : null;
}

/**
 * 抽奖（单抽 / 3 连 / 5 连）。键在发请求之前记进本机存储（lotteryDrawStore）：结果不明时
 * 整批保留，下次「查询上次抽奖结果」原样重放（网关回原来那几次，不多扣次数），重启应用也在。
 * 全部确认后、结果显示出来以后才删。全页同一时间只跑一批。
 */
export function useLotteryDraw() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { status, reportError } = useRelayAccount();
  const userId = validUserId(status?.user?.id);
  const [progress, setProgress] = useState<DrawProgress | null>(null);
  const [failure, setFailure] = useState<DrawFailure | null>(null);
  const [result, setResult] = useState<DrawBatchResult | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const finish = useCallback(
    (
      owner: number,
      poolId: number,
      replay: boolean,
      outcome: DrawBatchOutcome,
    ) => {
      const { completed, total, error, errorClass } = outcome;
      const needsRetry =
        errorClass === "keep" || (errorClass === "signedOut" && replay);
      if (errorClass !== null && !needsRetry) {
        // 明确失败（或首发就没登录）：剩下的键作废；已确认的结果照样显示
        dropPendingDraw(owner, poolId);
      }
      if (completed.length > 0 || errorClass === "definitive") {
        refreshAfterBatch(queryClient, completed);
      }
      const partial =
        errorClass !== null && completed.length > 0
          ? { done: completed.length, total }
          : undefined;
      if (errorClass === "signedOut") {
        reportError(error);
      } else if (errorClass !== null) {
        const message = lotteryErrorMessage(t, error);
        toast.error(t("luchikey.lottery.drawFailed", { error: message }));
        setFailure({ poolId, message, retryable: needsRetry, partial });
      }
      if (completed.length === 0) return;
      setResult({
        draws: completed,
        notice: partial
          ? t("luchikey.lottery.batchPartial", partial)
          : undefined,
        // 全部确认了：显示出来以后再删键（中途关掉应用，下次重放出同样的结果）
        settle: errorClass === null ? { userId: owner, poolId } : null,
      });
    },
    [queryClient, reportError, t],
  );

  const draw = useCallback(
    async (poolId: number, count: DrawCount) => {
      if (inFlightRef.current || userId === null) return;
      const pending = readPendingDraw(userId, poolId);
      const keys =
        pending ?? Array.from({ length: count }, () => crypto.randomUUID());
      setFailure(null);
      if (pending === null && !savePendingDraw(userId, poolId, keys)) {
        const message = t("luchikey.lottery.saveKeyFailed");
        toast.error(message);
        setFailure({ poolId, message, retryable: false });
        return;
      }
      inFlightRef.current = true;
      const target = captureProfileTarget(queryClient);
      const alive = () =>
        mountedRef.current && isSameSessionTarget(queryClient, target);
      setProgress({ poolId, done: 0, total: keys.length });
      try {
        const outcome = await runDrawBatch({
          poolId,
          keys,
          draw: lotteryApi.draw,
          shouldContinue: alive,
          onProgress: (done) => {
            if (alive()) setProgress({ poolId, done, total: keys.length });
          },
        });
        // 页面关了、账号换了：键留在原账号名下，界面不动
        if (outcome.stopped || !alive()) return;
        finish(userId, poolId, pending !== null, outcome);
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current) setProgress(null);
      }
    },
    [finish, queryClient, t, userId],
  );

  /** 结果显示完了（揭晓动画播完、跳过，或关掉弹窗）：这一批的键可以删了 */
  const settleResult = useCallback(() => {
    const settle = result?.settle;
    if (!settle) return;
    dropPendingDraw(settle.userId, settle.poolId);
    setResult((current) =>
      current && current.settle ? { ...current, settle: null } : current,
    );
  }, [result]);

  const closeResult = useCallback(() => {
    settleResult();
    setResult(null);
  }, [settleResult]);

  return {
    /** 当前账号 id；取不到时 null（按钮禁用） */
    userId,
    progress,
    drawingPoolId: progress?.poolId ?? null,
    failure,
    result,
    draw,
    settleResult,
    closeResult,
  };
}
