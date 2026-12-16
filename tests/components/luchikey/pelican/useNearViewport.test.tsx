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
});
