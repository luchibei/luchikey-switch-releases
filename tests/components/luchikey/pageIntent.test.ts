import { describe, expect, it, vi } from "vitest";
import {
  createPageIntent,
  createPayloadIntent,
} from "@/components/luchikey/pageIntent";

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

describe("createPayloadIntent", () => {
  it("hands the payload over once within the TTL", () => {
    let clock = 0;
    const intent = createPayloadIntent<{ poolId: number | null }>(() => clock);

    intent.request({ poolId: 3 });
    clock = 4_999;
    expect(intent.take()).toEqual({ poolId: 3 });
    // 读过就清掉
    expect(intent.take()).toBeUndefined();

    intent.request({ poolId: 4 });
    clock += 5_001;
    expect(intent.take()).toBeUndefined();
  });

  it("lets a newer request replace an unread one, and clear drops it", () => {
    const intent = createPayloadIntent<number>(() => 0);
    intent.request(1);
    intent.request(2);
    expect(intent.take()).toBe(2);

    intent.request(3);
    intent.clear();
    expect(intent.take()).toBeUndefined();
  });

  it("notifies subscribers until they leave", () => {
    const intent = createPayloadIntent<string>(() => 0);
    const seen: (string | undefined)[] = [];
    const unsubscribe = intent.subscribe(() => seen.push(intent.take()));
    intent.request("a");
    unsubscribe();
    intent.request("b");
    expect(seen).toEqual(["a"]);
    expect(intent.take()).toBe("b");
  });
});
