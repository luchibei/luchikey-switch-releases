import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppTooltipProvider, HoverTip } from "@/components/ui/hover-tip";

function renderTip({ inApp = false }: { inApp?: boolean } = {}) {
  const tip = (
    <HoverTip content="更多操作">
      <button type="button" aria-label="更多">
        ⋯
      </button>
    </HoverTip>
  );
  render(inApp ? <AppTooltipProvider>{tip}</AppTooltipProvider> : tip);
  return screen.getByRole("button", { name: "更多" });
}

describe("HoverTip", () => {
  afterEach(() => {
    delete document.documentElement.dataset.keyboard;
  });

  it("stays closed when focus returns to the trigger without the keyboard (menu closed by click)", () => {
    const button = renderTip();
    act(() => button.focus());
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("opens on keyboard focus", () => {
    const button = renderTip();
    document.documentElement.dataset.keyboard = "";
    act(() => button.focus());
    expect(screen.getByRole("tooltip")).toHaveTextContent("更多操作");
  });
});

describe("HoverTip inside AppTooltipProvider", () => {
  afterEach(() => {
    delete document.documentElement.dataset.keyboard;
    vi.useRealTimers();
  });

  it("waits for the pointer to rest before showing", () => {
    vi.useFakeTimers();
    const button = renderTip({ inApp: true });

    fireEvent.pointerMove(button);
    act(() => vi.advanceTimersByTime(399));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole("tooltip")).toHaveTextContent("更多操作");
  });

  it("still opens at once on keyboard focus", () => {
    const button = renderTip({ inApp: true });
    document.documentElement.dataset.keyboard = "";
    act(() => button.focus());
    expect(screen.getByRole("tooltip")).toHaveTextContent("更多操作");
  });
});
