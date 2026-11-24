import { describe, expect, it, vi } from "vitest";
import { createPageIntent } from "@/components/luchikey/pageIntent";

describe("createPageIntent", () => {
  it("counts a request only for a few seconds", () => {
    let clock = 0;
    const intent = createPageIntent(() => clock);

    intent.request();
    clock = 4_000;
    expect(intent.take()).toBe(true);

    // 跳转被拦下、过了好一阵才进这一页：不能再突然弹出来
    intent.request();
    clock = 9_500;
    expect(intent.take()).toBe(false);
    expect(intent.take()).toBe(false);
  });

  it("tells an open page at once and forgets listeners that left", () => {
    const intent = createPageIntent(() => 0);
    const listener = vi.fn(() => {
      expect(intent.take()).toBe(true);
    });
    const unsubscribe = intent.subscribe(listener);
    intent.request();
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    intent.request();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(intent.take()).toBe(true);
  });
});
