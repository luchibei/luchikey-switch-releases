import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useBonusClock } from "@/components/luchikey/account/useBonusClock";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import type { RelayDashboardStats } from "@/lib/api/relayAccount";

function makeStats(
  expiresAt: string | null,
  activeTemporaryBalance = 3.5,
): RelayDashboardStats {
  return {
    balance: 100,
    availableBalance: 103.5,
    activeTemporaryBalance,
    temporaryBalanceExpiresAt: expiresAt,
    totalApiKeys: 1,
    activeApiKeys: 1,
    todayRequests: 0,
    todayActualCost: 0,
    totalActualCost: 0,
  };
}

function createWrapper(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe("useBonusClock", () => {
  it("invalidates dashboard once 11s after expiration and re-triggers when expiresAt changes", async () => {
    vi.useFakeTimers();
    const base = Date.parse("2026-12-05T12:00:00Z");
    vi.setSystemTime(base);

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidateSpy = vi
      .spyOn(client, "invalidateQueries")
      .mockResolvedValue(undefined);

    const expires1 = "2026-12-05T12:00:10Z";
    const { rerender } = renderHook(({ stats }) => useBonusClock(stats), {
      initialProps: { stats: makeStats(expires1) },
      wrapper: createWrapper(client),
    });

    // 到期前不失效
    await act(async () => {
      vi.advanceTimersByTime(9_000);
    });
    expect(invalidateSpy).not.toHaveBeenCalled();

    // 到期触发 useNow 或定时后再等 11s（共 10s + 30s tick + 11s 内）
    await act(async () => {
      vi.advanceTimersByTime(35_000);
    });
    await act(async () => {
      vi.advanceTimersByTime(0);
    });
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledWith(
      { queryKey: relayQueryKeys.dashboard },
      { cancelRefetch: false },
    );

    // 同一个 expiresAt 重渲染不再触发
    rerender({ stats: makeStats(expires1) });
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(invalidateSpy).toHaveBeenCalledTimes(1);

    // expiresAt 变化后重新触发
    const expires2 = "2026-12-05T12:01:00Z";
    rerender({ stats: makeStats(expires2) });
    await act(async () => {
      vi.advanceTimersByTime(35_000);
    });
    await act(async () => {
      vi.advanceTimersByTime(0);
    });
    expect(invalidateSpy).toHaveBeenCalledTimes(2);
  });

  it("recomputes immediately on visibilitychange back to visible", async () => {
    vi.useFakeTimers();
    const base = Date.parse("2026-12-05T12:00:00Z");
    vi.setSystemTime(base);

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const expires1 = "2026-12-05T12:05:00Z";
    const { result } = renderHook(() => useBonusClock(makeStats(expires1)), {
      wrapper: createWrapper(client),
    });

    const prevVisibilityState = Object.getOwnPropertyDescriptor(
      document,
      "visibilityState",
    );
    const prevHidden = Object.getOwnPropertyDescriptor(document, "hidden");
    const setVisibility = (hidden: boolean) => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: hidden ? "hidden" : "visible",
      });
      Object.defineProperty(document, "hidden", {
        configurable: true,
        value: hidden,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    };

    try {
      await act(async () => {
        setVisibility(true);
      });
      vi.setSystemTime(base + 120_000);
      await act(async () => {
        setVisibility(false);
      });
      expect(result.current).toBeGreaterThanOrEqual(base + 120_000);
    } finally {
      if (prevVisibilityState) {
        Object.defineProperty(document, "visibilityState", prevVisibilityState);
      } else {
        delete (document as { visibilityState?: DocumentVisibilityState })
          .visibilityState;
      }
      if (prevHidden) {
        Object.defineProperty(document, "hidden", prevHidden);
      } else {
        delete (document as { hidden?: boolean }).hidden;
      }
    }
  });
});
