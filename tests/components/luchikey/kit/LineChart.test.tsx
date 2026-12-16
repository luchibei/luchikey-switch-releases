import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LineChart, type LinePoint } from "@/components/luchikey/kit";
import { lineSegments } from "@/components/luchikey/kit/LineChart";

const point = (i: number, value: number | null): LinePoint => ({
  key: `p${i}`,
  label: `T${i}`,
  value,
});

function renderChart(points: LinePoint[]) {
  return render(
    <LineChart
      points={points}
      yMax={1}
      ticks={[0, 0.5, 1]}
      formatTick={(v) => `${v * 100}%`}
      describe={(i) => `详情 ${points[i].label} ${points[i].value ?? "无流量"}`}
      ariaLabel="错误率趋势，最高 90%，最低 10%"
    />,
  );
}

describe("LineChart", () => {
  it("splits the line at empty buckets and draws lone points as dots", () => {
    const points = [
      point(0, 0.1),
      point(1, 0.2),
      point(2, null),
      point(3, 0.9),
      point(4, null),
      point(5, 0.3),
      point(6, 0.4),
    ];
    expect(lineSegments(points)).toEqual([[0, 1], [3], [5, 6]]);
    const { container } = renderChart(points);
    expect(
      container.querySelectorAll("[data-testid='lk-line-segment']"),
    ).toHaveLength(2);
    expect(
      container.querySelectorAll("[data-testid='lk-line-dot']"),
    ).toHaveLength(1);
  });

  it("moves the detail row with the arrow keys, Home and End", () => {
    const points = [point(0, 0.1), point(1, null), point(2, 0.5)];
    renderChart(points);
    const chart = screen.getByRole("img", {
      name: "错误率趋势，最高 90%，最低 10%",
    });
    chart.focus();
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    expect(screen.getByText("详情 T0 0.1")).toBeInTheDocument();
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    expect(screen.getByText("详情 T1 无流量")).toBeInTheDocument();
    fireEvent.keyDown(chart, { key: "End" });
    expect(screen.getByText("详情 T2 0.5")).toBeInTheDocument();
    fireEvent.keyDown(chart, { key: "Home" });
    expect(screen.getByText("详情 T0 0.1")).toBeInTheDocument();
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    expect(screen.getByText("详情 T0 0.1")).toBeInTheDocument();
  });

  it("announces the point picked with the keys through a live detail row", () => {
    const points = [point(0, 0.1), point(1, 0.5)];
    renderChart(points);
    const chart = screen.getByRole("img");
    const detailId = chart.getAttribute("aria-describedby");
    const detail = detailId ? document.getElementById(detailId) : null;
    expect(detail).toHaveAttribute("aria-live", "polite");
    expect(detail).toHaveAttribute("aria-atomic", "true");
    expect(detail?.textContent).toBe("\u00a0");
    fireEvent.keyDown(chart, { key: "End" });
    expect(detail).toHaveTextContent("详情 T1 0.5");
  });

  it("names the chart with its high and low values for screen readers", () => {
    renderChart([point(0, 0.1), point(1, 0.9)]);
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain(
      "最高 90%",
    );
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain(
      "最低 10%",
    );
  });
});
