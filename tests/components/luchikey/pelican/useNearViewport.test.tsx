import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNearViewport } from "@/components/luchikey/pelican/useNearViewport";

let callbacks: IntersectionObserverCallback[] = [];
let disconnects = 0;

function Probe() {
  const [ref, near] = useNearViewport<HTMLDivElement>();
  return (
    <div ref={ref} data-testid="probe">
      {`reached=${near.reached} visible=${near.visible}`}
    </div>
  );
}

/** 模拟卡片进出视口附近 */
function intersect(isIntersecting: boolean) {
  act(() => {
    callbacks.forEach((callback) =>
      callback(
        [{ isIntersecting } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      ),
    );
  });
}

describe("useNearViewport", () => {
  beforeEach(() => {
    callbacks = [];
    disconnects = 0;
    vi.useFakeTimers();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: IntersectionObserverCallback) {
          callbacks.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {
          disconnects += 1;
        }
      },
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("loads after a dwell and follows visibility afterwards", () => {
    const { unmount } = render(<Probe />);
    const probe = screen.getByTestId("probe");
    expect(probe).toHaveTextContent("reached=false visible=false");

    intersect(true);
    expect(probe).toHaveTextContent("reached=false visible=true");
    act(() => vi.advanceTimersByTime(150));
    expect(probe).toHaveTextContent("reached=true visible=true");

    // 滚远了：仍算拉过（缓存留着），但不再在眼前（框卸掉）
    intersect(false);
    expect(probe).toHaveTextContent("reached=true visible=false");
    intersect(true);
    expect(probe).toHaveTextContent("reached=true visible=true");

    unmount();
    expect(disconnects).toBe(1);
  });

  it("does not load cards that are only scrolled past", () => {
    render(<Probe />);
    intersect(true);
    act(() => vi.advanceTimersByTime(100));
    intersect(false);
    act(() => vi.advanceTimersByTime(500));
    expect(screen.getByTestId("probe")).toHaveTextContent(
      "reached=false visible=false",
    );
  });

  it("uses the latest IntersectionObserver entry in a batch and avoids redundant timers once reached", () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    render(<Probe />);
    const probe = screen.getByTestId("probe");

    // 同一批回调里先进入再离开：应以最后一条 isIntersecting=false 为准，不滞留 visible=true 或启动计时器
    act(() => {
      callbacks.forEach((callback) =>
        callback(
          [
            { isIntersecting: true } as IntersectionObserverEntry,
            { isIntersecting: false } as IntersectionObserverEntry,
          ],
          {} as IntersectionObserver,
        ),
      );
    });
    expect(probe).toHaveTextContent("reached=false visible=false");
    act(() => vi.advanceTimersByTime(200));
    expect(probe).toHaveTextContent("reached=false visible=false");
    expect(setTimeoutSpy).not.toHaveBeenCalled();

    // 正常停留进入后 reached=true，之后再次滚出再滚入不应再创建冗余定时器
    intersect(true);
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(150));
    expect(probe).toHaveTextContent("reached=true visible=true");

    intersect(false);
    intersect(true);
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
    setTimeoutSpy.mockRestore();
  });
});
