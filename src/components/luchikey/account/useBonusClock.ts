import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNow } from "@/components/quota/QuotaLines";
import type { RelayDashboardStats } from "@/lib/api/relayAccount";
import { bonusStatus } from "./bonusText";
import { relayQueryKeys } from "./queries";

/** 网关首页统计按用户缓存约 10s，到期后再多等 1s 后失效刷新 */
const EXPIRED_REFRESH_DELAY_MS = 11_000;

/**
 * 签到赠送时钟：有有效赠送且有到期时间时每 30s 重算一次；
 * 到期后等待 11s 触发一次 dashboard 失效刷新（同一到期时间只触发一次）。
 */
export function useBonusClock(stats?: RelayDashboardStats): number {
  const queryClient = useQueryClient();
  const hasExpiringBonus = Boolean(
    stats &&
      stats.activeTemporaryBalance > 0 &&
      stats.temporaryBalanceExpiresAt &&
      Number.isFinite(Date.parse(stats.temporaryBalanceExpiresAt)),
  );
  const tick = useNow(hasExpiringBonus);
  const nowMs = Math.max(tick, Date.now());

  const expiresAt = stats?.temporaryBalanceExpiresAt ?? null;
  const status = stats ? bonusStatus(stats, nowMs) : "none";
  const handledExpiresAtRef = useRef<string | null>(null);

  useEffect(() => {
    if (!hasExpiringBonus || !expiresAt) {
      handledExpiresAtRef.current = null;
      return;
    }
    if (status !== "expired") return;
    if (handledExpiresAtRef.current === expiresAt) return;

    const expiresMs = Date.parse(expiresAt);
    const delay = Math.max(
      0,
      expiresMs + EXPIRED_REFRESH_DELAY_MS - Date.now(),
    );
    const timer = window.setTimeout(() => {
      handledExpiresAtRef.current = expiresAt;
      void queryClient.invalidateQueries(
        { queryKey: relayQueryKeys.dashboard },
        { cancelRefetch: false },
      );
    }, delay);
    return () => window.clearTimeout(timer);
  }, [hasExpiringBonus, expiresAt, status, queryClient]);

  return nowMs;
}
