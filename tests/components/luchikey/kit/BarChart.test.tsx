import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BarChart } from "@/components/luchikey/kit";
import type { BarPoint } from "@/components/luchikey/kit/BarChart";

const POINTS: readonly BarPoint[] = [
  { key: "d1", label: "11/26", detailLabel: "11月26日", value: 1 },
  { key: "d2", label: "11/27", detailLabel: "11月27日", value: 0 },
  { key: "d3", label: "今天", value: 2.5 },
];

function renderChart(points: readonly BarPoint[] = POINTS) {
  const view = render(
    <BarChart
      points={points}
      formatValue={(value) => `$${value.toFixed(2)}`}
      ariaLabel="近 3 天的花费"
      highlightLast
    />,
  );
  const chart = screen.getByRole("img", { name: "近 3 天的花费" });
  const detailId = chart.getAttribute("aria-describedby");
  const detail = detailId ? document.getElementById(detailId) : null;
  const bars = () =>
    screen
      .getAllByTestId("lk-bar-column")
      .map((column) => column.firstElementChild as HTMLElement);
  return { ...view, chart, detail, bars };
}

/** 现在描了圈的是第几根（没有时 -1） */
function activeIndex(bars: readonly HTMLElement[]): number {
  return bars.findIndex((bar) => bar.hasAttribute("data-active"));
}

describe("BarChart", () => {
  it("can be focused and is described by a live detail row", () => {
    const { chart, detail } = renderChart();
    expect(chart).toHaveAttribute("tabindex", "0");
    expect(detail).not.toBeNull();
    expect(detail).toHaveAttribute("aria-live", "polite");
    expect(detail).toHaveAttribute("aria-atomic", "true");
    // 空闲时只有一个不换行空格：不会念出旧的数
    expect(detail?.textContent).toBe("\u00a0");
  });

  it("walks the bars with the arrow keys, Home and End", () => {
    const { chart, detail, bars } = renderChart();
    chart.focus();
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    expect(detail).toHaveTextContent("11月26日 · $1.00");
    expect(activeIndex(bars())).toBe(0);

    fireEvent.keyDown(chart, { key: "ArrowRight" });
    expect(detail).toHaveTextContent("11月27日 · $0.00");

    fireEvent.keyDown(chart, { key: "End" });
    // 没给 detailLabel 时用横轴上的字
    expect(detail).toHaveTextContent("今天 · $2.50");
    expect(activeIndex(bars())).toBe(2);

    fireEvent.keyDown(chart, { key: "ArrowRight" });
    expect(activeIndex(bars())).toBe(2);

    fireEvent.keyDown(chart, { key: "Home" });
    expect(activeIndex(bars())).toBe(0);
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    expect(activeIndex(bars())).toBe(0);
  });

  it("starts from the last bar when the first key is the left arrow", () => {
    const { chart, detail } = renderChart();
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    expect(detail).toHaveTextContent("今天 · $2.50");
  });

  it("keeps the selection inside the chart for every key sequence", () => {
    const keys = ["ArrowRight", "ArrowLeft", "Home", "End", "Enter"] as const;
    const { chart, bars } = renderChart();
    // 伪随机但可复现的按键序列：选中的一根永远在 0..count-1 之内，且最多一根
    let seed = 7;
    for (let step = 0; step < 60; step += 1) {
      seed = (seed * 31 + 17) % 101;
      fireEvent.keyDown(chart, { key: keys[seed % keys.length] });
      const marked = bars().filter((bar) => bar.hasAttribute("data-active"));
      expect(marked.length).toBeLessThanOrEqual(1);
    }
    expect(activeIndex(bars())).toBeGreaterThanOrEqual(0);
  });

  it("follows the pointer and clears when the pointer leaves or focus moves away", () => {
    const { chart, detail, bars } = renderChart();
    fireEvent.mouseEnter(screen.getAllByTestId("lk-bar-column")[1]);
    expect(detail).toHaveTextContent("11月27日 · $0.00");
    expect(activeIndex(bars())).toBe(1);

    fireEvent.mouseLeave(chart);
    expect(detail?.textContent).toBe("\u00a0");
    expect(activeIndex(bars())).toBe(-1);

    fireEvent.keyDown(chart, { key: "End" });
    fireEvent.blur(chart);
    expect(detail?.textContent).toBe("\u00a0");
  });

  it("highlights only the last bar and uses no title tooltips", () => {
    const { container, bars } = renderChart();
    expect(bars().map((bar) => bar.hasAttribute("data-highlight"))).toEqual([
      false,
      false,
      true,
    ]);
    expect(container.querySelector("[title]")).toBeNull();
  });

  it("ignores keys on an empty chart", () => {
    const { chart, detail } = renderChart([]);
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    expect(detail?.textContent).toBe("\u00a0");
  });
});
