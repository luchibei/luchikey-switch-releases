import { describe, expect, it, vi } from "vitest";
import { runBulk } from "@/components/luchikey/keys/bulkKeyActions";

describe("runBulk", () => {
  it("runs at most five requests at a time", async () => {
    let active = 0;
    let maxActive = 0;
    const items = Array.from({ length: 12 }, (_, i) => i + 1);
    const result = await runBulk(items, async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      active -= 1;
    });
    expect(maxActive).toBeLessThanOrEqual(5);
    expect(result.succeeded).toHaveLength(12);
    expect(result.failed).toEqual([]);
    expect(result.skipped).toEqual([]);
  });

  it("collects successes and failures by id without mutating input", async () => {
    const items = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const snapshot = [...items];
    const result = await runBulk(items, async (item) => {
      if (item.id === 2) throw new Error("bad");
    });
    expect(items).toEqual(snapshot);
    expect(result.succeeded).toEqual([{ id: 1 }, { id: 3 }]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.item).toEqual({ id: 2 });
  });

  it("stops after the session expires and marks the rest skipped", async () => {
    const items = Array.from({ length: 8 }, (_, i) => ({ id: i + 1 }));
    const onAuthError = vi.fn();
    const result = await runBulk(
      items,
      async (item) => {
        if (item.id === 2) {
          throw { kind: "sessionExpired", message: "expired" };
        }
      },
      onAuthError,
    );
    expect(onAuthError).toHaveBeenCalledTimes(1);
    expect(result.authAborted).toBe(true);
    expect(result.skipped).toEqual([{ id: 6 }, { id: 7 }, { id: 8 }]);
  });
});
