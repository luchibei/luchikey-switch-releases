import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { lotteryApi, type LotteryDraw } from "@/lib/api/relayLottery";
import { isSignedOutError } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { useRelayAccount } from "../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../account/accountQueries";
import { relayQueryKeys } from "../account/queries";
import {
  dropDrawKey,
  drawKeyFor,
  hasPendingDrawKey,
  keepDrawKey,
} from "./drawKeys";
import { lotteryQueryKeys } from "./lotteryQueries";
import { isAmbiguousDrawError, lotteryErrorMessage } from "./lotteryText";

/** 某个奖池上一次抽奖的出错：`retryable` 时按钮变成「重试」（用同一个键） */
export interface DrawFailure {
  poolId: number;
  message: string;
  retryable: boolean;
}

/** 抽到了什么，刷新哪些数据：奖池、记录总要刷；余额、订阅奖品还要刷会员卡 */
function refreshAfterDraw(queryClient: QueryClient, draw: LotteryDraw | null) {
  void queryClient.invalidateQueries({ queryKey: lotteryQueryKeys.all });
  if (draw?.prize.kind === "balance") {
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.status });
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.dashboard });
  }
  if (draw?.prize.kind === "subscription") {
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.subscriptions,
    });
    void queryClient.invalidateQueries({
      queryKey: relayQueryKeys.platformQuotas,
    });
    void queryClient.invalidateQueries({ queryKey: relayQueryKeys.dashboard });
  }
}

/**
 * 抽奖：每次开始时生成一个幂等键（UUID）。断网、超时时结果不明，键留着，「重试」用同一个
 * （网关回原来那一次，不多扣次数）；抽到了、网关明确拒绝了都丢掉键，下次换新的。
 * 同一时间只抽一次。
 */
export function useLotteryDraw() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { status, reportError } = useRelayAccount();
  const scope = String(status?.user?.id ?? "anonymous");
  const [drawingPoolId, setDrawingPoolId] = useState<number | null>(null);
  const [failure, setFailure] = useState<DrawFailure | null>(null);
  const [result, setResult] = useState<LotteryDraw | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleError = useCallback(
    (poolId: number, key: string, error: unknown) => {
      if (isSignedOutError(error)) {
        dropDrawKey(scope, poolId);
        reportError(error);
        return;
      }
      const retryable = isAmbiguousDrawError(error);
      if (retryable) keepDrawKey(scope, poolId, key);
      else dropDrawKey(scope, poolId);
      const message = lotteryErrorMessage(t, error);
      toast.error(t("luchikey.lottery.drawFailed", { error: message }));
      if (!mountedRef.current) return;
      setFailure({ poolId, message, retryable });
      // 没抽成也刷新一下：次数、暂停、库存可能已经变了
      if (!retryable) refreshAfterDraw(queryClient, null);
    },
    [queryClient, reportError, scope, t],
  );

  const draw = useCallback(
    async (poolId: number) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      const key = drawKeyFor(scope, poolId);
      const target = captureProfileTarget(queryClient);
      setDrawingPoolId(poolId);
      setFailure(null);
      try {
        const drawn = await lotteryApi.draw(poolId, key);
        if (!isSameSessionTarget(queryClient, target)) return;
        dropDrawKey(scope, poolId);
        refreshAfterDraw(queryClient, drawn);
        if (mountedRef.current) setResult(drawn);
      } catch (error) {
        if (!isSameSessionTarget(queryClient, target)) return;
        handleError(poolId, key, error);
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current) setDrawingPoolId(null);
      }
    },
    [handleError, queryClient, scope],
  );

  return {
    drawingPoolId,
    failure,
    result,
    draw,
    closeResult: () => setResult(null),
    /** 这个奖池有没有结果没确认的抽奖（按钮显示「重试」） */
    hasPending: (poolId: number) => hasPendingDrawKey(scope, poolId),
  };
}
