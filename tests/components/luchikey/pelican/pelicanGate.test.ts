import { describe, expect, it } from "vitest";
import { createConcurrencyGate } from "@/components/luchikey/pelican/pelicanGate";

/** 一个手动结束的任务 */
function deferred() {
  let finish: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("createConcurrencyGate", () => {
  it("never runs more than the limit, also when new work arrives as a slot frees", async () => {
    const gate = createConcurrencyGate(2);
    const tasks = Array.from({ length: 5 }, () => deferred());
    let running = 0;
    let peak = 0;
    const started: number[] = [];
    const runs = tasks.map((task, index) =>
      gate.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        started.push(index);
        await task.promise;
        running -= 1;
        return index;
      }),
    );
    await tick();
    expect(started).toEqual([0, 1]);

    tasks[0].finish();
    // 名额空出来的同一刻又来一个：排队最久的先拿到
    const late = gate.run(async () => {
      started.push(99);
      return 99;
    });
    await tick();
    expect(started).toEqual([0, 1, 2]);
    expect(gate.active()).toBe(2);

    tasks.slice(1).forEach((task) => task.finish());
    expect(await Promise.all(runs)).toEqual([0, 1, 2, 3, 4]);
    expect(await late).toBe(99);
    expect(peak).toBe(2);
    expect(gate.active()).toBe(0);
  });

  it("frees the slot when a task fails", async () => {
    const gate = createConcurrencyGate(1);
    await expect(
      gate.run(async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(gate.active()).toBe(0);
    expect(await gate.run(async () => "next")).toBe("next");
  });

  it("drops a waiting task when its query is cancelled", async () => {
    const gate = createConcurrencyGate(1);
    const first = deferred();
    const running = gate.run(() => first.promise);
    const controller = new AbortController();
    let ran = false;
    const waiting = gate.run(async () => {
      ran = true;
    }, controller.signal);
    controller.abort();
    await expect(waiting).rejects.toBeDefined();
    first.finish();
    await running;
    expect(ran).toBe(false);
    expect(gate.active()).toBe(0);
  });

  it("refuses an already cancelled task without taking a slot", async () => {
    const gate = createConcurrencyGate(1);
    const controller = new AbortController();
    controller.abort();
    await expect(
      gate.run(async () => "never", controller.signal),
    ).rejects.toBeDefined();
    expect(gate.active()).toBe(0);
  });
});
