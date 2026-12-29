import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const visibilityState = vi.hoisted(() => {
  let visible = true;
  const listeners = new Set<(v: boolean) => void>();
  return {
    get visible() {
      return visible;
    },
    setVisible(next: boolean) {
      if (next === visible) return;
      visible = next;
      listeners.forEach((fn) => fn(next));
    },
    reset() {
      visible = true;
      listeners.clear();
    },
    subscribe(fn: (v: boolean) => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
});

vi.mock("@/lib/windowActivity", () => ({
  isWindowVisible: () => visibilityState.visible,
  subscribeWindowVisibility: (fn: (v: boolean) => void) =>
    visibilityState.subscribe(fn),
}));

import { usePeakClockSelector } from "@/components/luchikey/prices/usePeakClock";
import { useSharedMinuteClock } from "@/components/luchikey/wallet/useSharedMinuteClock";

describe("A8 shared clocks pause on native windowActivity visibility hide", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-29T10:00:00Z"));
    visibilityState.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("pauses useSharedMinuteClock timer when window hides to tray and resumes with immediate refresh", () => {
    const { result, unmount } = renderHook(() => useSharedMinuteClock(true));
    const initial = result.current;
    expect(vi.getTimerCount()).toBe(1);

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe(initial + 60_000);

    // Native hide to tray (document.hidden stays false): timer must stop completely
    act(() => {
      visibilityState.setVisible(false);
    });
    expect(vi.getTimerCount()).toBe(0);

    const hiddenAt = result.current;
    act(() => {
      vi.advanceTimersByTime(5 * 60_000);
    });
    expect(result.current).toBe(hiddenAt);

    // Restoring from tray immediately refreshes snapshot and restarts 60s interval
    act(() => {
      visibilityState.setVisible(true);
    });
    expect(result.current).toBe(hiddenAt + 5 * 60_000);
    expect(vi.getTimerCount()).toBe(1);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("pauses usePeakClockSelector timer when window hides to tray and resumes cleanly", () => {
    const { result, unmount } = renderHook(() =>
      usePeakClockSelector(true, (ms) => Math.floor(ms / 60_000)),
    );
    const initialMin = result.current;
    expect(vi.getTimerCount()).toBe(1);

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe(initialMin + 1);

    act(() => {
      visibilityState.setVisible(false);
    });
    expect(vi.getTimerCount()).toBe(0);

    act(() => {
      vi.advanceTimersByTime(3 * 60_000);
    });
    expect(result.current).toBe(initialMin + 1);

    act(() => {
      visibilityState.setVisible(true);
    });
    expect(result.current).toBe(initialMin + 4);
    expect(vi.getTimerCount()).toBe(1);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
