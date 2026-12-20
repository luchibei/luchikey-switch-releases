import { describe, expect, it, vi } from "vitest";
import {
  clampDrawCount,
  classifyDrawError,
  runDrawBatch,
  type DrawCount,
} from "@/components/luchikey/lottery/drawBatch";
import { draw } from "./lotteryFixtures";

describe("clampDrawCount", () => {
  it.each<[DrawCount, number, DrawCount]>([
    [1, 0, 1],
    [1, 5, 1],
    [3, 3, 3],
    [3, 2, 1],
    [5, 4, 3],
    [5, 3, 3],
    [5, 2, 1],
    [5, 0, 1],
    [5, 9, 5],
  ])("keeps %s with %s draws left as %s", (selected, available, expected) => {
    expect(clampDrawCount(selected, available)).toBe(expected);
  });
});

describe("classifyDrawError", () => {
  it.each([
    [{ kind: "network", message: "x" }, "keep"],
    [{ kind: "timeout", message: "x" }, "keep"],
    [{ kind: "rateLimited", status: 429, message: "x" }, "keep"],
    [{ kind: "server", status: 502, message: "x" }, "keep"],
    [{ kind: "unexpectedResponse", message: "zod" }, "keep"],
    [{ kind: "invalidRequest", status: 408, message: "x" }, "keep"],
    [{ kind: "conflict", status: 503, message: "x" }, "keep"],
    ["boom", "keep"],
    [{ kind: "sessionExpired", status: 401, message: "x" }, "signedOut"],
    [{ kind: "notSignedIn", message: "x" }, "signedOut"],
    [
      {
        kind: "conflict",
        status: 409,
        reason: "LOTTERY_NO_TICKETS",
        message: "x",
      },
      "definitive",
    ],
    [
      {
        kind: "conflict",
        status: 409,
        reason: "LOTTERY_KEY_REUSED",
        message: "x",
      },
      "definitive",
    ],
    [
      {
        kind: "forbidden",
        status: 403,
        reason: "LOTTERY_DISABLED",
        message: "x",
      },
      "definitive",
    ],
    [{ kind: "accountDisabled", status: 403, message: "x" }, "definitive"],
    [{ kind: "notFound", status: 404, message: "x" }, "definitive"],
    [{ kind: "invalidRequest", status: 400, message: "x" }, "definitive"],
    [{ kind: "local", message: "x" }, "definitive"],
  ])("classifies %j as %s", (error, expected) => {
    expect(classifyDrawError(error)).toBe(expected);
  });
});

describe("runDrawBatch", () => {
  const KEYS = ["a", "b", "c"];

  it("draws the keys one after another", async () => {
    const order: string[] = [];
    const progress = vi.fn();
    const outcome = await runDrawBatch({
      poolId: 3,
      keys: KEYS,
      draw: async (_poolId, key) => {
        order.push(key);
        return draw({ id: order.length });
      },
      shouldContinue: () => true,
      onProgress: progress,
    });
    expect(order).toEqual(KEYS);
    expect(outcome).toMatchObject({ total: 3, error: null, stopped: false });
    expect(outcome.completed.map((item) => item.id)).toEqual([1, 2, 3]);
    expect(progress.mock.calls).toEqual([[1], [2], [3]]);
  });

  it("stops at the first error and reports its class", async () => {
    const error = { kind: "network", message: "offline" };
    const send = vi
      .fn()
      .mockResolvedValueOnce(draw())
      .mockRejectedValueOnce(error);
    const outcome = await runDrawBatch({
      poolId: 3,
      keys: KEYS,
      draw: send,
      shouldContinue: () => true,
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(outcome).toMatchObject({ error, errorClass: "keep" });
    expect(outcome.completed).toHaveLength(1);
  });

  it("stops without sending more once told to", async () => {
    let alive = true;
    const send = vi.fn(async () => {
      alive = false;
      return draw();
    });
    const outcome = await runDrawBatch({
      poolId: 3,
      keys: KEYS,
      draw: send,
      shouldContinue: () => alive,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(outcome.stopped).toBe(true);
  });

  it("aborts before calling draw when onBeforeItem returns false", async () => {
    const send = vi.fn(async () => draw({ id: 1 }));
    const outcome = await runDrawBatch({
      poolId: 3,
      keys: KEYS,
      draw: send,
      shouldContinue: () => true,
      onBeforeItem: (key) => key !== KEYS[1],
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(3, KEYS[0]);
    expect(outcome.completed).toHaveLength(1);
    expect(outcome.stopped).toBe(false);
    expect(outcome.errorClass).toBe("definitive");
    expect(outcome.error).toMatchObject({
      kind: "local",
      reason: "LOTTERY_SAVE_KEY_FAILED",
    });
  });
});
