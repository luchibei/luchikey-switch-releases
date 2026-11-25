import { describe, expect, it } from "vitest";
import {
  bucketLabel,
  fillDays,
  formatMetric,
  metricValue,
  topShares,
} from "@/lib/luchikey/usageChart";

const item = (
  name: string,
  actualCost: number,
  totalTokens = 0,
  requests = 0,
) => ({
  name,
  actualCost,
  totalTokens,
  requests,
});

describe("usage charts", () => {
  it("reads and formats the chosen metric", () => {
    const point = item("x", 1.5, 2400, 7);
    expect(metricValue(point, "cost")).toBe(1.5);
    expect(metricValue(point, "tokens")).toBe(2400);
    expect(metricValue(point, "requests")).toBe(7);
    expect(metricValue(item("x", -1), "cost")).toBe(0);
    expect(formatMetric(0.25, "cost", "en")).toBe("$0.2500");
    expect(formatMetric(12, "cost", "en")).toBe("$12.00");
    expect(formatMetric(2400, "tokens", "en")).toBe("2.4K");
    expect(formatMetric(7, "requests", "en")).toBe("7");
  });

  it("labels buckets by hour or by day", () => {
    expect(bucketLabel("2026-11-24 13:00", "hour")).toBe("13:00");
    expect(bucketLabel("2026-11-24", "day")).toBe("11/24");
    expect(bucketLabel("2026-11-24 13:00", "day")).toBe("11/24");
    expect(bucketLabel("week 47", "day")).toBe("week 47");
  });

  it("keeps the top rows and folds the rest", () => {
    const { rows, others } = topShares(
      [item("a", 5), item("b", 3), item("c", 1), item("d", 1), item("zero", 0)],
      "cost",
      2,
    );
    expect(rows.map((row) => row.name)).toEqual(["a", "b"]);
    expect(rows[0].share).toBe(0.5);
    expect(others).toEqual({ count: 2, value: 2, share: 0.2 });
    expect(topShares([item("a", 1)], "cost", 5).others).toBeNull();
  });

  it("fills the days the gateway left out", () => {
    const days = fillDays(
      [{ date: "2026-11-23", value: 2 }],
      "2026-11-22",
      3,
      (date) => ({ date, value: 0 }),
    );
    expect(days).toEqual([
      { date: "2026-11-22", value: 0 },
      { date: "2026-11-23", value: 2 },
      { date: "2026-11-24", value: 0 },
    ]);
    const raw = [{ date: "x", value: 1 }];
    expect(fillDays(raw, "bad", 3, (date) => ({ date, value: 0 }))).toEqual(
      raw,
    );
  });
});
