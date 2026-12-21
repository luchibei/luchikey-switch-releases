import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sonner = vi.hoisted(() => {
  let next = 0;
  const make = () =>
    vi.fn(
      (_message: unknown, options?: { id?: number }) => options?.id ?? ++next,
    );
  return { success: make(), error: make(), info: make(), warning: make() };
});

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), sonner) }));

import { TOAST_DURATIONS, toast } from "@/lib/toast";

describe("toast", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    for (const fn of Object.values(sonner)) fn.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("refreshes the visible toast instead of stacking the same message", () => {
    const first = toast.success("所有技能已是最新版本");
    toast.success("所有技能已是最新版本");

    expect(sonner.success).toHaveBeenCalledTimes(2);
    expect(sonner.success.mock.calls[0]).toEqual([
      "所有技能已是最新版本",
      { duration: 3000 },
    ]);
    expect(sonner.success.mock.calls[1][1]).toEqual({
      duration: 3000,
      id: first,
    });
  });

  it("applies semantic durations and closeButton for error and warning (UX-01)", () => {
    expect(TOAST_DURATIONS).toEqual({
      success: 3000,
      info: 3000,
      warning: 5000,
      error: 6000,
    });

    toast.error("请求失败");
    expect(sonner.error.mock.calls[0]).toEqual([
      "请求失败",
      { duration: 6000, closeButton: true },
    ]);

    toast.warning("额度偏低");
    expect(sonner.warning.mock.calls[0]).toEqual([
      "额度偏低",
      { duration: 5000, closeButton: true },
    ]);

    // Caller override is respected
    toast.error("自定义时长", { duration: 10_000, closeButton: false });
    expect(sonner.error.mock.calls[1]).toEqual([
      "自定义时长",
      { duration: 10_000, closeButton: false },
    ]);
  });

  it("includes description in dedupe key so distinct error details are never swallowed (UX-01)", () => {
    const first = toast.error("操作失败", { description: "错误码 A" });
    toast.error("操作失败", { description: "错误码 B" });
    toast.error("操作失败", { description: "错误码 A" });

    expect(sonner.error).toHaveBeenCalledTimes(3);
    // Second call has a distinct description -> must NOT reuse first id
    expect(sonner.error.mock.calls[1][1]).not.toHaveProperty("id");
    expect(sonner.error.mock.calls[1][1]).toMatchObject({
      description: "错误码 B",
      duration: 6000,
      closeButton: true,
    });
    // Third call matches first message + description -> refreshes in place
    expect(sonner.error.mock.calls[2][1]).toMatchObject({
      description: "错误码 A",
      id: first,
    });
  });

  it("shows a new toast once the previous one has gone", () => {
    toast.info("已复制");
    vi.advanceTimersByTime(3100);
    toast.info("已复制");

    expect(sonner.info.mock.calls[1]).toEqual(["已复制", { duration: 3000 }]);
  });

  it("keeps different messages and kinds separate", () => {
    toast.error("保存失败");
    toast.success("保存失败");
    toast.error("另一个错误");

    expect(sonner.error.mock.calls[1]).toEqual([
      "另一个错误",
      { duration: 6000, closeButton: true },
    ]);
    expect(sonner.success.mock.calls[0]).toEqual([
      "保存失败",
      { duration: 3000 },
    ]);
  });

  it("enables closeButton and 3000ms baseline duration on Sonner Toaster (UX-01)", () => {
    const sonnerSrc = readFileSync(
      resolve(__dirname, "../../src/components/ui/sonner.tsx"),
      "utf8",
    );
    expect(sonnerSrc).toMatch(/<SonnerToaster[\s\S]*\bcloseButton\b/);
    expect(sonnerSrc).toContain("duration: 3000");
  });
});
