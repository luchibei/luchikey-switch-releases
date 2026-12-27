import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { lotteryApi, type LotteryDraw } from "@/lib/api/relayLottery";
import {
  dropPendingDraw,
  dropPendingDrawKeys,
  markPendingDrawConfirmed,
  markPendingDrawSent,
  readPendingDrawBatch,
  savePendingDrawBatch,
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
  /** 是否播放揭晓滚轮动画；本地查看已确认结果时为 false */
  animate?: boolean;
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
 * 抽奖（单抽 / 3 连 / 5 连）。整批键在发请求之前记进本机存储（lotteryDrawStore），
 * 并逐项跟踪 `unsent` → `sent` → `confirmed`：
 * - `draw`：发起新一批；
 * - `queryPending`：只重放已发出未确认（`sent`）的键，绝不发送 `unsent` 键（不消耗新次数）；
 * - `continueRemaining`：显式继续剩余 `unsent` 键；
 * - `viewConfirmed`：纯本地查看已确认结果，不发网络请求；
 * - `discardPending`：在无 `sent` 项时放弃未开始的 `unsent` 键。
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
  const prevUserIdRef = useRef<number | null>(userId);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Clear previous account's draw result/failure on account switch or sign-out
  useEffect(() => {
    if (prevUserIdRef.current === userId) return;
    prevUserIdRef.current = userId;
    setFailure(null);
    setResult(null);
    if (!inFlightRef.current) setProgress(null);
  }, [userId]);

  const finish = useCallback(
    (
      owner: number,
      poolId: number,
      replay: boolean,
      outcome: DrawBatchOutcome,
      remainingUnsent = 0,
      newlyCompleted = outcome.completed.length,
      hasSentOrConfirmed = outcome.completed.length > 0,
      replayedSentKeys: readonly string[] = [],
    ) => {
      const { completed, total, error, errorClass } = outcome;
      const needsRetry =
        errorClass === "keep" ||
        (errorClass === "signedOut" && (replay || hasSentOrConfirmed));
      if (errorClass !== null && !needsRetry) {
        if (replay && replayedSentKeys.length > 0) {
          // 重放遇确定性失败：仅剔除本次重放且未确认的 sent 键，保留已确认结果与未发送项
          dropPendingDrawKeys(owner, poolId, replayedSentKeys);
        } else {
          // 首发明确失败（或没有保留项）：剩下的键作废；已确认的结果照样显示
          dropPendingDraw(owner, poolId);
        }
      }
      if (
        (newlyCompleted > 0 && errorClass !== "signedOut") ||
        errorClass === "definitive"
      ) {
        refreshAfterBatch(queryClient, newlyCompleted > 0 ? completed : []);
      }
      const displayTotal =
        replay &&
        errorClass !== null &&
        !needsRetry &&
        replayedSentKeys.length > 0
          ? Math.max(completed.length, total - replayedSentKeys.length)
          : total;
      const partial =
        errorClass !== null && completed.length > 0
          ? { done: completed.length, total: displayTotal }
          : undefined;
      if (errorClass === "signedOut") {
        reportError(error);
      } else if (errorClass !== null) {
        const message = lotteryErrorMessage(t, error);
        toast.error(t("luchikey.lottery.drawFailed", { error: message }));
        setFailure({ poolId, message, retryable: needsRetry, partial });
      }
      const shouldShowResults =
        errorClass !== "signedOut" &&
        (newlyCompleted > 0 ||
          ((replay || errorClass === "definitive") &&
            !needsRetry &&
            completed.length > 0));
      if (!shouldShowResults) return;
      const hasRemainingUnsent = errorClass === null && remainingUnsent > 0;
      const shouldSettle =
        (errorClass === null && !hasRemainingUnsent) ||
        (replay &&
          errorClass === "definitive" &&
          remainingUnsent === 0 &&
          completed.length > 0);
      const notice = partial
        ? t("luchikey.lottery.batchPartial", partial)
        : hasRemainingUnsent
          ? t("luchikey.lottery.batchPartialRemaining", {
              done: completed.length,
              total,
              remaining: remainingUnsent,
            })
          : undefined;
      setResult({
        draws: completed,
        notice,
        // 全部确认且无剩余未抽项（或重放遇确定性失败仅剩已确认项）：显示出来以后再删键
        settle: shouldSettle ? { userId: owner, poolId } : null,
        animate: newlyCompleted > 0,
      });
    },
    [queryClient, reportError, t],
  );

  /** 发起新一批抽奖（仅当该奖池没有未结束批次时） */
  const draw = useCallback(
    async (poolId: number, count: DrawCount) => {
      if (inFlightRef.current || userId === null) return;
      if (readPendingDrawBatch(userId, poolId) !== null) return;
      const keys = Array.from({ length: count }, () => crypto.randomUUID());
      setFailure(null);
      if (!savePendingDrawBatch(userId, poolId, keys)) {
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
          onBeforeItem: (key) => markPendingDrawSent(userId, poolId, key),
          onItemConfirmed: (key, drawn) =>
            markPendingDrawConfirmed(userId, poolId, key, drawn),
          onProgress: (done) => {
            if (alive()) setProgress({ poolId, done, total: keys.length });
          },
        });
        // 页面关了、账号换了：键留在原账号名下，界面不动；同一账号在卸载前已确认的奖品仍刷新缓存
        if (outcome.stopped || !alive()) {
          if (
            outcome.completed.length > 0 &&
            isSameSessionTarget(queryClient, target)
          ) {
            refreshAfterBatch(queryClient, outcome.completed);
          }
          return;
        }
        finish(
          userId,
          poolId,
          false,
          outcome,
          0,
          outcome.completed.length,
          outcome.completed.length > 0,
        );
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current) setProgress(null);
      }
    },
    [finish, queryClient, t, userId],
  );

  /** 查询上次结果：只重放 `sent` 状态的键，绝不发送 `unsent` 键 */
  const queryPending = useCallback(
    async (poolId: number) => {
      if (inFlightRef.current || userId === null) return;
      const batch = readPendingDrawBatch(userId, poolId);
      if (!batch) return;
      const sentKeys = batch.items
        .filter((item) => item.state === "sent")
        .map((item) => item.key);
      const alreadyConfirmed = batch.items
        .filter(
          (item): item is typeof item & { draw: LotteryDraw } =>
            item.state === "confirmed" && item.draw !== undefined,
        )
        .map((item) => item.draw);
      const unsentCount = batch.items.filter(
        (item) => item.state === "unsent",
      ).length;
      if (sentKeys.length === 0) {
        if (alreadyConfirmed.length > 0) {
          const allConfirmed = unsentCount === 0;
          setResult({
            draws: alreadyConfirmed,
            notice: allConfirmed
              ? undefined
              : t("luchikey.lottery.batchPartialRemaining", {
                  done: alreadyConfirmed.length,
                  total: batch.items.length,
                  remaining: unsentCount,
                }),
            settle: allConfirmed ? { userId, poolId } : null,
            animate: false,
          });
        }
        return;
      }
      setFailure(null);
      inFlightRef.current = true;
      const target = captureProfileTarget(queryClient);
      const alive = () =>
        mountedRef.current && isSameSessionTarget(queryClient, target);
      setProgress({ poolId, done: 0, total: sentKeys.length });
      try {
        const outcome = await runDrawBatch({
          poolId,
          keys: sentKeys,
          draw: lotteryApi.draw,
          shouldContinue: alive,
          onItemConfirmed: (key, drawn) =>
            markPendingDrawConfirmed(userId, poolId, key, drawn),
          onProgress: (done) => {
            if (alive()) setProgress({ poolId, done, total: sentKeys.length });
          },
        });
        if (outcome.stopped || !alive()) {
          if (
            outcome.completed.length > 0 &&
            isSameSessionTarget(queryClient, target)
          ) {
            refreshAfterBatch(queryClient, outcome.completed);
          }
          return;
        }
        const combined: DrawBatchOutcome = {
          ...outcome,
          completed: [...alreadyConfirmed, ...outcome.completed],
          total: batch.items.length,
        };
        const unresolvedSentKeys = sentKeys.slice(outcome.completed.length);
        finish(
          userId,
          poolId,
          true,
          combined,
          unsentCount,
          outcome.completed.length,
          true,
          unresolvedSentKeys,
        );
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current) setProgress(null);
      }
    },
    [finish, queryClient, t, userId],
  );

  /** 显式继续执行剩余尚未发出的 `unsent` 次数（仅当没有 `sent` 项时允许） */
  const continueRemaining = useCallback(
    async (poolId: number) => {
      if (inFlightRef.current || userId === null) return;
      const batch = readPendingDrawBatch(userId, poolId);
      if (!batch) return;
      if (batch.items.some((item) => item.state === "sent")) return;
      const unsentKeys = batch.items
        .filter((item) => item.state === "unsent")
        .map((item) => item.key);
      if (unsentKeys.length === 0) return;
      const alreadyConfirmed = batch.items
        .filter(
          (item): item is typeof item & { draw: LotteryDraw } =>
            item.state === "confirmed" && item.draw !== undefined,
        )
        .map((item) => item.draw);
      setFailure(null);
      inFlightRef.current = true;
      const target = captureProfileTarget(queryClient);
      const alive = () =>
        mountedRef.current && isSameSessionTarget(queryClient, target);
      setProgress({
        poolId,
        done: alreadyConfirmed.length,
        total: batch.items.length,
      });
      try {
        const outcome = await runDrawBatch({
          poolId,
          keys: unsentKeys,
          draw: lotteryApi.draw,
          shouldContinue: alive,
          onBeforeItem: (key) => markPendingDrawSent(userId, poolId, key),
          onItemConfirmed: (key, drawn) =>
            markPendingDrawConfirmed(userId, poolId, key, drawn),
          onProgress: (done) => {
            if (alive()) {
              setProgress({
                poolId,
                done: alreadyConfirmed.length + done,
                total: batch.items.length,
              });
            }
          },
        });
        if (outcome.stopped || !alive()) {
          if (
            outcome.completed.length > 0 &&
            isSameSessionTarget(queryClient, target)
          ) {
            refreshAfterBatch(queryClient, outcome.completed);
          }
          return;
        }
        const combined: DrawBatchOutcome = {
          ...outcome,
          completed: [...alreadyConfirmed, ...outcome.completed],
          total: batch.items.length,
        };
        finish(
          userId,
          poolId,
          false,
          combined,
          0,
          outcome.completed.length,
          true,
        );
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current) setProgress(null);
      }
    },
    [finish, queryClient, userId],
  );

  /** 纯本地查看已确认结果，不发任何请求 */
  const viewConfirmed = useCallback(
    (poolId: number) => {
      if (userId === null) return;
      const batch = readPendingDrawBatch(userId, poolId);
      if (!batch) return;
      const confirmed = batch.items
        .filter(
          (item): item is typeof item & { draw: LotteryDraw } =>
            item.state === "confirmed" && item.draw !== undefined,
        )
        .map((item) => item.draw);
      if (confirmed.length === 0) return;
      const unsentCount = batch.items.filter(
        (item) => item.state === "unsent",
      ).length;
      const sentCount = batch.items.filter(
        (item) => item.state === "sent",
      ).length;
      const allConfirmed = unsentCount === 0 && sentCount === 0;
      setResult({
        draws: confirmed,
        notice: allConfirmed
          ? undefined
          : unsentCount > 0 && sentCount === 0
            ? t("luchikey.lottery.batchPartialRemaining", {
                done: confirmed.length,
                total: batch.items.length,
                remaining: unsentCount,
              })
            : t("luchikey.lottery.batchPartial", {
                done: confirmed.length,
                total: batch.items.length,
              }),
        settle: allConfirmed ? { userId, poolId } : null,
        animate: false,
      });
    },
    [t, userId],
  );

  /** 放弃尚未发出的剩余次数（有未确认 `sent` 项时不允许丢弃） */
  const discardPending = useCallback(
    (poolId: number) => {
      if (inFlightRef.current || userId === null) return;
      const batch = readPendingDrawBatch(userId, poolId);
      if (!batch || batch.items.some((item) => item.state === "sent")) return;
      dropPendingDraw(userId, poolId);
      setFailure((current) => (current?.poolId === poolId ? null : current));
    },
    [userId],
  );

  /** 结果显示完了（揭晓动画播完、跳过，或关掉弹窗）：这一批的键可以删了 */
  const settleResult = useCallback(() => {
    const settle = result?.settle;
    if (!settle || settle.userId !== userId) return;
    dropPendingDraw(settle.userId, settle.poolId);
    setResult((current) =>
      current && current.settle ? { ...current, settle: null } : current,
    );
  }, [result, userId]);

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
    queryPending,
    continueRemaining,
    viewConfirmed,
    discardPending,
    settleResult,
    closeResult,
  };
}
