import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const drawMock = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
  }),
}));

vi.mock("@/lib/toast", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/api/relayLottery", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/relayLottery")>(
    "@/lib/api/relayLottery",
  );
  return {
    ...actual,
    lotteryApi: {
      ...actual.lotteryApi,
      draw: drawMock,
    },
  };
});

vi.mock("../account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    status: { user: { id: 101 } },
    reportError: vi.fn(),
  }),
}));

vi.mock("../account/accountQueries", () => ({
  captureProfileTarget: () => ({ userId: 101 }),
  isSameSessionTarget: () => true,
}));

import type { LotteryDraw } from "@/lib/api/relayLottery";
import {
  dropPendingDraw,
  markPendingDrawConfirmed,
  markPendingDrawSent,
  readPendingDrawBatch,
  savePendingDrawBatch,
} from "@/lib/luchikey/lotteryDrawStore";
import { useLotteryDraw } from "./useLotteryDraw";

function makeDraw(id: number, poolId = 7): LotteryDraw {
  return {
    id,
    poolId,
    createdAt: "2026-12-06T12:00:00Z",
    prize: {
      id: 10 + id,
      poolId,
      name: `Prize-${id}`,
      kind: "balance",
      stock: -1,
      enabled: true,
      available: true,
      sortOrder: 1,
      amount: 1,
      planId: 0,
      planName: "",
      validityDays: 0,
      probability: 0.5,
      weight: 10,
      text: null,
      poolName: "Pool",
    },
  };
}

function makeWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

beforeEach(() => {
  localStorage.clear();
  drawMock.mockReset();
});

describe("lotteryDrawStore & useLotteryDraw split recovery", () => {
  it("tracks unsent/sent/confirmed per item and migrates v1 entries conservatively as sent", () => {
    const k1 = "11111111-1111-4111-8111-111111111111";
    const k2 = "22222222-2222-4222-8222-222222222222";
    const k3 = "33333333-3333-4333-8333-333333333333";

    expect(savePendingDrawBatch(101, 7, [k1, k2, k3])).toBe(true);
    let batch = readPendingDrawBatch(101, 7);
    expect(batch?.items.map((i) => i.state)).toEqual([
      "unsent",
      "unsent",
      "unsent",
    ]);

    markPendingDrawSent(101, 7, k1);
    markPendingDrawConfirmed(101, 7, k1, makeDraw(1));
    markPendingDrawSent(101, 7, k2);

    batch = readPendingDrawBatch(101, 7);
    expect(batch?.items.map((i) => i.state)).toEqual([
      "confirmed",
      "sent",
      "unsent",
    ]);

    // Legacy v1 entry
    localStorage.setItem(
      "luchikey-lottery-pending-draws",
      JSON.stringify([
        { v: 1, userId: 101, poolId: 8, keys: [k1], savedAt: Date.now() },
      ]),
    );
    const v1 = readPendingDrawBatch(101, 8);
    expect(v1?.items).toEqual([{ key: k1, state: "sent" }]);
  });

  it("queryPending only replays sent keys and never executes unsent keys", async () => {
    const k1 = "11111111-1111-4111-8111-111111111111";
    const k2 = "22222222-2222-4222-8222-222222222222";
    const k3 = "33333333-3333-4333-8333-333333333333";
    const uuids = [k1, k2, k3];
    const uuidSpy = vi
      .spyOn(crypto, "randomUUID")
      .mockImplementation(
        () =>
          uuids.shift() as `${string}-${string}-${string}-${string}-${string}`,
      );

    // First draw succeeds, second draw times out, third draw is never sent
    drawMock
      .mockResolvedValueOnce(makeDraw(1))
      .mockRejectedValueOnce({ kind: "timeout", message: "timeout" });

    const { result } = renderHook(() => useLotteryDraw(), {
      wrapper: makeWrapper(),
    });

    await act(async () => {
      await result.current.draw(7, 3);
    });
    uuidSpy.mockRestore();

    expect(drawMock).toHaveBeenCalledTimes(2);
    expect(drawMock).toHaveBeenNthCalledWith(1, 7, k1);
    expect(drawMock).toHaveBeenNthCalledWith(2, 7, k2);

    let batch = readPendingDrawBatch(101, 7);
    expect(batch?.items.map((i) => i.state)).toEqual([
      "confirmed",
      "sent",
      "unsent",
    ]);

    // Close result dialog, then click "查询上次抽奖结果" (queryPending)
    act(() => result.current.closeResult());
    drawMock.mockReset();
    drawMock.mockResolvedValueOnce(makeDraw(2));

    await act(async () => {
      await result.current.queryPending(7);
    });

    // CRITICAL: Only k2 (sent) was queried; k3 (unsent) was NOT executed!
    expect(drawMock).toHaveBeenCalledTimes(1);
    expect(drawMock).toHaveBeenCalledWith(7, k2);
    expect(result.current.result?.draws.map((d) => d.id)).toEqual([1, 2]);
    expect(result.current.result?.settle).toBeNull();

    batch = readPendingDrawBatch(101, 7);
    expect(batch?.items.map((i) => i.state)).toEqual([
      "confirmed",
      "confirmed",
      "unsent",
    ]);

    // viewConfirmed is purely local (0 network calls)
    drawMock.mockReset();
    act(() => result.current.closeResult());
    act(() => result.current.viewConfirmed(7));
    expect(drawMock).not.toHaveBeenCalled();
    expect(result.current.result?.draws.map((d) => d.id)).toEqual([1, 2]);

    // continueRemaining explicitly executes k3
    drawMock.mockResolvedValueOnce(makeDraw(3));
    await act(async () => {
      await result.current.continueRemaining(7);
    });
    expect(drawMock).toHaveBeenCalledTimes(1);
    expect(drawMock).toHaveBeenCalledWith(7, k3);
    expect(result.current.result?.draws.map((d) => d.id)).toEqual([1, 2, 3]);
    expect(result.current.result?.settle).toEqual({ userId: 101, poolId: 7 });

    act(() => result.current.closeResult());
    expect(readPendingDrawBatch(101, 7)).toBeNull();
  });

  it("discardPending refuses to drop when sent items exist, and drops when only unsent/confirmed remain", async () => {
    const k1 = "11111111-1111-4111-8111-111111111111";
    const k2 = "22222222-2222-4222-8222-222222222222";
    const k3 = "33333333-3333-4333-8333-333333333333";
    savePendingDrawBatch(101, 7, [k1, k2, k3]);
    markPendingDrawSent(101, 7, k1);

    const { result } = renderHook(() => useLotteryDraw(), {
      wrapper: makeWrapper(),
    });

    // Cannot discard while k1 is still sent/unconfirmed
    act(() => result.current.discardPending(7));
    expect(readPendingDrawBatch(101, 7)).not.toBeNull();

    // Once k1 is confirmed, remaining unsent k2/k3 can be discarded
    markPendingDrawConfirmed(101, 7, k1, makeDraw(1));
    act(() => result.current.discardPending(7));
    expect(readPendingDrawBatch(101, 7)).toBeNull();
    dropPendingDraw(101, 7);
  });

  it("keeps pending batch on signedOut in continueRemaining and skips result/refresh when 0 newly completed", async () => {
    const k1 = "11111111-1111-4111-8111-111111111111";
    const k2 = "22222222-2222-4222-8222-222222222222";
    const k3 = "33333333-3333-4333-8333-333333333333";
    savePendingDrawBatch(101, 7, [k1, k2, k3]);
    markPendingDrawSent(101, 7, k1);
    markPendingDrawConfirmed(101, 7, k1, makeDraw(1));

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);

    const { result } = renderHook(() => useLotteryDraw(), { wrapper });

    // continueRemaining encounters sessionExpired (signedOut) -> must keep pending batch, skip result & refresh
    drawMock.mockRejectedValueOnce({ kind: "sessionExpired", message: "401" });
    await act(async () => {
      await result.current.continueRemaining(7);
    });
    expect(readPendingDrawBatch(101, 7)).not.toBeNull();
    expect(readPendingDrawBatch(101, 7)?.items.map((i) => i.state)).toEqual([
      "confirmed",
      "sent",
      "unsent",
    ]);
    expect(result.current.result).toBeNull();
    expect(invalidateSpy).not.toHaveBeenCalled();

    // queryPending fails with network error (0 newly completed) -> must NOT re-open result modal or refresh
    drawMock.mockRejectedValueOnce({ kind: "network", message: "offline" });
    await act(async () => {
      await result.current.queryPending(7);
    });
    expect(readPendingDrawBatch(101, 7)).not.toBeNull();
    expect(result.current.result).toBeNull();
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(result.current.failure).toMatchObject({
      poolId: 7,
      retryable: true,
      partial: { done: 1, total: 3 },
    });
  });

  it("sets animate=false in viewConfirmed so cached results do not replay the reel", () => {
    const k1 = "11111111-1111-4111-8111-111111111111";
    const k2 = "22222222-2222-4222-8222-222222222222";
    const k3 = "33333333-3333-4333-8333-333333333333";
    savePendingDrawBatch(101, 7, [k1, k2, k3]);
    markPendingDrawSent(101, 7, k1);
    markPendingDrawConfirmed(101, 7, k1, makeDraw(1));

    const { result } = renderHook(() => useLotteryDraw(), {
      wrapper: makeWrapper(),
    });
    act(() => result.current.viewConfirmed(7));
    expect(result.current.result?.draws.map((d) => d.id)).toEqual([1]);
    expect(result.current.result?.animate).toBe(false);
  });
});
