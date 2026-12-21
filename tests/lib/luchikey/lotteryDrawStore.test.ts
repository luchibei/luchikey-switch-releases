import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  dropPendingDraw,
  markPendingDrawSent,
  readPendingDraw,
  readPendingDrawBatch,
  savePendingDrawBatch,
  subscribePendingDraws,
  usePendingDrawKeys,
} from "@/lib/luchikey/lotteryDrawStore";

const STORAGE_KEY = "luchikey-lottery-pending-draws";
const K1 = "11111111-1111-4111-8111-111111111111";
const K2 = "22222222-2222-4222-8222-222222222222";
const K3 = "33333333-3333-4333-8333-333333333333";
const DAY_MS = 24 * 60 * 60_000;

function key(index: number): string {
  return `${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`;
}

function writeRaw(value: unknown): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("lotteryDrawStore", () => {
  it("saves, reads back and drops a batch", () => {
    expect(savePendingDrawBatch(42, 3, [K1, K2, K3])).toBe(true);
    expect(readPendingDraw(42, 3)).toEqual([K1, K2, K3]);
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    expect(stored[0]).toMatchObject({ v: 2, userId: 42, poolId: 3 });
    expect(stored[0].items).toEqual([
      { key: K1, state: "unsent" },
      { key: K2, state: "unsent" },
      { key: K3, state: "unsent" },
    ]);
    dropPendingDraw(42, 3);
    expect(readPendingDraw(42, 3)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("migrates legacy v1 entries conservatively as sent", () => {
    writeRaw([
      { v: 1, userId: 42, poolId: 3, keys: [K1, K2, K3], savedAt: Date.now() },
    ]);
    expect(readPendingDraw(42, 3)).toEqual([K1, K2, K3]);
  });

  it("keeps one entry per user and pool, and accounts cannot see each other", () => {
    savePendingDrawBatch(42, 3, [K1]);
    savePendingDrawBatch(42, 3, [K2]);
    savePendingDrawBatch(7, 3, [K3]);
    savePendingDrawBatch(42, 4, [K3]);
    expect(readPendingDraw(42, 3)).toEqual([K2]);
    expect(readPendingDraw(7, 3)).toEqual([K3]);
    expect(readPendingDraw(7, 4)).toBeNull();
    dropPendingDraw(42, 3);
    expect(readPendingDraw(7, 3)).toEqual([K3]);
    expect(readPendingDraw(42, 4)).toEqual([K3]);
  });

  it.each([
    ["broken JSON", "{not json"],
    ["a non-array", JSON.stringify({ v: 1 })],
  ])("treats %s as nothing", (_name, raw) => {
    localStorage.setItem(STORAGE_KEY, raw);
    expect(readPendingDraw(42, 3)).toBeNull();
  });

  it("drops malformed and expired entries", () => {
    const now = Date.now();
    const base = { v: 1, userId: 42, savedAt: now };
    writeRaw([
      { ...base, poolId: 1, keys: ["not-a-uuid"] },
      { ...base, poolId: 2, keys: [K1, K1, K2] },
      { ...base, poolId: 3, keys: [K1, K2] },
      { ...base, poolId: 4, keys: [K1], savedAt: now - 31 * DAY_MS },
      { ...base, poolId: 5, keys: ["AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA"] },
      { ...base, poolId: 0, keys: [K1] },
      { ...base, userId: 1.5, poolId: 6, keys: [K1] },
      { ...base, v: 99, poolId: 7, keys: [K1] },
      { ...base, poolId: 8, keys: [K1, K2, K3] },
    ]);
    for (const poolId of [1, 2, 3, 4, 5, 6, 7]) {
      expect(readPendingDraw(42, poolId)).toBeNull();
    }
    expect(readPendingDraw(42, 8)).toEqual([K1, K2, K3]);
  });

  it("refuses keys it could never replay", () => {
    expect(savePendingDrawBatch(42, 3, [K1, K2])).toBe(false);
    expect(savePendingDrawBatch(42, 3, ["abc"])).toBe(false);
    expect(savePendingDrawBatch(0, 3, [K1])).toBe(false);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("keeps the newest 50 entries", () => {
    for (let poolId = 1; poolId <= 55; poolId += 1) {
      expect(savePendingDrawBatch(42, poolId, [key(poolId)])).toBe(true);
    }
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    expect(stored).toHaveLength(50);
    expect(stored[0].poolId).toBe(55);
    expect(readPendingDraw(42, 5)).toBeNull();
    expect(readPendingDraw(42, 6)).toEqual([key(6)]);
  });

  it("returns false when the storage is full", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(savePendingDrawBatch(42, 3, [K1])).toBe(false);
    expect(readPendingDraw(42, 3)).toBeNull();
  });

  it("returns false when the value does not read back", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {});
    expect(savePendingDrawBatch(42, 3, [K1])).toBe(false);
  });

  it("markPendingDrawSent returns false on storage write failure and leaves key unsent", () => {
    expect(savePendingDrawBatch(42, 3, [K1, K2, K3])).toBe(true);
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
    expect(markPendingDrawSent(42, 3, K1)).toBe(false);
    expect(readPendingDrawBatch(42, 3)?.items[0]?.state).toBe("unsent");

    // 静默写入失败（回读仍是 unsent）也返回 false
    setItem.mockImplementation(() => {});
    expect(markPendingDrawSent(42, 3, K1)).toBe(false);
    expect(readPendingDrawBatch(42, 3)?.items[0]?.state).toBe("unsent");

    setItem.mockRestore();
    expect(markPendingDrawSent(42, 3, K1)).toBe(true);
    expect(readPendingDrawBatch(42, 3)?.items[0]?.state).toBe("sent");
    // 已经标记过的幂等调用返回 true；不存在的键返回 false
    expect(markPendingDrawSent(42, 3, K1)).toBe(true);
    expect(
      markPendingDrawSent(42, 3, "00000000-0000-4000-8000-000000000000"),
    ).toBe(false);
  });

  it("notifies subscribers on save, drop and storage events", () => {
    const listener = vi.fn();
    const unsubscribe = subscribePendingDraws(listener);
    savePendingDrawBatch(42, 3, [K1]);
    expect(listener).toHaveBeenCalledTimes(1);
    dropPendingDraw(42, 3);
    expect(listener).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEY }));
    expect(listener).toHaveBeenCalledTimes(3);
    window.dispatchEvent(new StorageEvent("storage", { key: "other" }));
    expect(listener).toHaveBeenCalledTimes(3);
    unsubscribe();
    savePendingDrawBatch(42, 3, [K1]);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("usePendingDrawKeys follows the store and ignores a missing user", () => {
    const { result } = renderHook(() => usePendingDrawKeys(42, 3));
    const anonymous = renderHook(() => usePendingDrawKeys(null, 3));
    expect(result.current).toBeNull();
    act(() => {
      savePendingDrawBatch(42, 3, [K1, K2, K3]);
    });
    expect(result.current).toEqual([K1, K2, K3]);
    expect(anonymous.result.current).toBeNull();
    act(() => dropPendingDraw(42, 3));
    expect(result.current).toBeNull();
  });
});
