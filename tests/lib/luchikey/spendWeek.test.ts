import { describe, expect, it } from "vitest";
import {
  SPEND_WEEK_DAYS,
  buildSpendWeek,
  formatTick,
  niceScale,
} from "@/lib/luchikey/spendWeek";

const point = (date: string, actualCost: number) => ({ date, actualCost });

describe("buildSpendWeek", () => {
  it("ends on the gateway's today and fills days without usage with zero", () => {
    const week = buildSpendWeek(
      [
        point("2026-11-17", 2.1), // eighth day back: outside the week
        point("2026-11-18", 4.8),
        point("2026-11-19", 7.15),
        point("2026-11-20", 5.32),
        point("2026-11-21", 8.9),
        // 11-22 had no usage: the gateway leaves the day out
        point("2026-11-23", 5.1),
        point("2026-11-24", 6.4218),
      ],
      "2026-11-24",
    );

    expect(week).not.toBeNull();
    expect(week?.days.map((day) => day.date)).toEqual([
      "2026-11-18",
      "2026-11-19",
      "2026-11-20",
      "2026-11-21",
      "2026-11-22",
      "2026-11-23",
      "2026-11-24",
    ]);
    expect(week?.days.map((day) => day.cost)).toEqual([
      4.8, 7.15, 5.32, 8.9, 0, 5.1, 6.4218,
    ]);
    expect(week?.days.map((day) => day.isToday)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
    expect(week?.total).toBeCloseTo(37.6918, 6);
    expect(week?.days).toHaveLength(SPEND_WEEK_DAYS);
  });

  it("crosses month and year ends by calendar date", () => {
    const week = buildSpendWeek([point("2026-12-31", 1)], "2027-01-03");
    expect(week?.days.map((day) => day.date)).toEqual([
      "2026-12-28",
      "2026-12-29",
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
      "2027-01-03",
    ]);
    expect(week?.days[3].cost).toBe(1);
  });

  it("adds up repeated days and ignores unusable amounts", () => {
    const week = buildSpendWeek(
      [
        point("2026-11-24", 1.5),
        point("2026-11-24", 0.5),
        point("2026-11-23", Number.NaN),
        point("2026-11-22", -3),
        point("not-a-date", 9),
      ],
      "2026-11-24",
    );
    expect(week?.days.map((day) => day.cost)).toEqual([0, 0, 0, 0, 0, 0, 2]);
    expect(week?.total).toBe(2);
  });

  it("gives up when the gateway's end date cannot be read", () => {
    expect(buildSpendWeek([point("2026-11-24", 1)], "")).toBeNull();
    expect(buildSpendWeek([point("2026-11-24", 1)], "2026-13-01")).toBeNull();
    expect(buildSpendWeek([point("2026-11-24", 1)], "2026-02-30")).toBeNull();
    expect(buildSpendWeek([point("2026-11-24", 1)], "24/11/2026")).toBeNull();
  });

  it("keeps a week without any usage", () => {
    const week = buildSpendWeek([], "2026-11-24");
    expect(week?.days.every((day) => day.cost === 0)).toBe(true);
    expect(week?.total).toBe(0);
  });
});

describe("niceScale", () => {
  it("puts the largest bar under a round top with one line halfway", () => {
    expect(niceScale(8.9)).toEqual({ top: 10, ticks: [0, 5, 10] });
    expect(niceScale(6.42)).toEqual({ top: 10, ticks: [0, 5, 10] });
    expect(niceScale(10)).toEqual({ top: 10, ticks: [0, 5, 10] });
    expect(niceScale(12)).toEqual({ top: 20, ticks: [0, 10, 20] });
    expect(niceScale(3)).toEqual({ top: 4, ticks: [0, 2, 4] });
    expect(niceScale(4.8)).toEqual({ top: 5, ticks: [0, 2.5, 5] });
    expect(niceScale(0.37)).toEqual({ top: 0.4, ticks: [0, 0.2, 0.4] });
    expect(niceScale(1234)).toEqual({ top: 2000, ticks: [0, 1000, 2000] });
  });

  it("draws an empty week on a $0 to $1 scale", () => {
    expect(niceScale(0)).toEqual({ top: 1, ticks: [0, 0.5, 1] });
    expect(niceScale(Number.NaN)).toEqual({ top: 1, ticks: [0, 0.5, 1] });
  });

  it("keeps at least one cent on top, so the axis labels stay readable", () => {
    for (const max of [0.00003, 0.00005, 0.0001, 0.0042, 0.01]) {
      expect(niceScale(max)).toEqual({ top: 0.01, ticks: [0, 0.005, 0.01] });
    }
    const labels = niceScale(0.00005).ticks.map((tick) =>
      formatTick(tick, "en"),
    );
    expect(labels).toEqual(["$0", "$0.005", "$0.01"]);
  });

  it("never puts the top below the largest bar", () => {
    for (const max of [0.0042, 0.019, 0.99, 1.01, 2.6, 49.99, 50.01, 99.9]) {
      const { top, ticks } = niceScale(max);
      expect(top).toBeGreaterThanOrEqual(max);
      expect(ticks).toEqual([0, top / 2, top]);
    }
  });
});

describe("formatTick", () => {
  it("writes axis amounts short", () => {
    expect(formatTick(0, "zh-CN")).toBe("$0");
    expect(formatTick(5, "zh-CN")).toBe("$5");
    expect(formatTick(2.5, "en")).toBe("$2.5");
    expect(formatTick(0.25, "en")).toBe("$0.25");
    expect(formatTick(1000, "en")).toBe("$1,000");
    expect(formatTick(0.002, "en")).toBe("$0.002");
  });
});
