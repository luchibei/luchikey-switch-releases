import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  StatusLegend,
  StatusStrip,
  type ChannelHealthState,
  type StatusStripCell,
} from "@/components/luchikey/kit/StatusStrip";

const STATES: readonly ChannelHealthState[] = [
  "ok",
  "degraded",
  "down",
  "unknown",
];

/** 色条的高度类（h-full / h-4 / h-2 / h-0.5 …）：从类名里取出来比较 */
function heightClass(el: Element | null): string | undefined {
  return el?.className.split(/\s+/).find((name) => /^h-/.test(name));
}

const CELLS: StatusStripCell[] = [
  { key: "a", state: "ok", label: "10:00", detail: "正常" },
  { key: "b", state: "down", label: "10:05", detail: "服务异常" },
  { key: "c", state: "unknown", label: "10:10", pulse: true },
];

describe("StatusStrip", () => {
  it("pulses only the marked cells", () => {
    render(<StatusStrip cells={CELLS} ariaLabel="strip" />);
    const [first, second, third] = screen.getAllByRole("button");
    expect(third.className).toMatch(/animate-pulse/);
    expect(first.className).not.toMatch(/animate-pulse/);
    expect(second.className).not.toMatch(/animate-pulse/);
  });

  it("moves focus with arrows, Home and End", () => {
    render(<StatusStrip cells={CELLS} ariaLabel="strip" />);
    const buttons = screen.getAllByRole("button");
    buttons[0].focus();
    fireEvent.keyDown(buttons[0], { key: "ArrowRight" });
    expect(document.activeElement).toBe(buttons[1]);
    fireEvent.keyDown(buttons[1], { key: "End" });
    expect(document.activeElement).toBe(buttons[2]);
    fireEvent.keyDown(buttons[2], { key: "ArrowRight" });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(buttons[0], { key: "ArrowLeft" });
    expect(document.activeElement).toBe(buttons[2]);
    fireEvent.keyDown(buttons[2], { key: "Home" });
    expect(document.activeElement).toBe(buttons[0]);
  });

  it("shows label · detail for the active cell and names cells with it", () => {
    render(<StatusStrip cells={CELLS} ariaLabel="strip" />);
    expect(
      screen.getByRole("button", { name: "10:05 · 服务异常" }),
    ).toBeInTheDocument();
    fireEvent.mouseEnter(
      screen.getByRole("button", { name: "10:05 · 服务异常" }),
    );
    expect(screen.getByText("10:05 · 服务异常")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "10:10" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "10:00 · 正常" }).className,
    ).toContain("opacity-80");
    expect(
      screen.getByRole("button", { name: "10:00 · 正常" }).className,
    ).not.toContain("opacity-65");
  });

  it("tells every state apart by height as well as colour (not colour alone)", () => {
    render(
      <StatusStrip
        cells={STATES.map((state) => ({ key: state, state, label: state }))}
        ariaLabel="strip"
      />,
    );
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((button) => button.dataset.state)).toEqual(STATES);
    const shapes = buttons.map((button) =>
      button.querySelector(".lk-status-shape"),
    );
    const heights = shapes.map(heightClass);
    // 四种状态四种高度：正常满格，越差越矮，「没有请求」是贴底的细线
    expect(heights).toEqual(["h-full", "h-4", "h-2", "h-0.5"]);
    expect(new Set(heights).size).toBe(STATES.length);
    // 「没有请求」不再用 45% 透明（对行底只有 1.6:1），「性能下降」用加深的格子色
    expect(shapes[3]?.className).not.toMatch(/opacity-/);
    expect(shapes[1]?.className).toContain("--lk-status-warn-cell");
    // 色条只是装饰：读屏读按钮的名字
    shapes.forEach((shape) =>
      expect(shape).toHaveAttribute("aria-hidden", "true"),
    );
  });

  it("shows emptyText without cells", () => {
    render(
      <StatusStrip cells={[]} ariaLabel="strip" emptyText="暂无状态记录" />,
    );
    expect(screen.getByText("暂无状态记录")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("StatusLegend", () => {
  it("lists each state with a swatch shaped like its strip cell", () => {
    render(
      <StatusLegend
        ariaLabel="图例"
        items={STATES.map((state) => ({ state, label: `标签 ${state}` }))}
      />,
    );
    const legend = screen.getByRole("list", { name: "图例" });
    const items = within(legend).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual(
      STATES.map((state) => `标签 ${state}`),
    );
    const swatches = items.map((item) =>
      item.querySelector("[data-state] > .lk-status-shape"),
    );
    // 和状态条同样的顺序：一个比一个矮，四种都分得开
    expect(swatches.map(heightClass)).toEqual(["h-3", "h-2", "h-1", "h-0.5"]);
    expect(
      items.map((item) =>
        item.querySelector("[data-state]")?.getAttribute("data-state"),
      ),
    ).toEqual(STATES);
  });
});
