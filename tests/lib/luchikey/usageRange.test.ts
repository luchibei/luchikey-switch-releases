import { describe, expect, it } from "vitest";
import {
  MAX_SPAN_DAYS,
  granularityFor,
  isRfc3339Timestamp,
  localDay,
  localDaySpan,
  parseDay,
  spanDays,
  spanFor,
  spanProblem,
} from "@/lib/luchikey/usageRange";

// 本机时间 2026-11-24 15:30
const NOW = new Date(2026, 10, 24, 15, 30);

describe("usage ranges", () => {
  it("turns presets into local dates, ending today", () => {
    expect(spanFor("today", NOW)).toEqual({
      startDate: "2026-11-24",
      endDate: "2026-11-24",
    });
    expect(spanFor("yesterday", NOW)).toEqual({
      startDate: "2026-11-23",
      endDate: "2026-11-23",
    });
    expect(spanFor("7d", NOW)).toEqual({
      startDate: "2026-11-18",
      endDate: "2026-11-24",
    });
    expect(spanFor("30d", NOW)).toEqual({
      startDate: "2026-10-26",
      endDate: "2026-11-24",
    });
    expect(spanFor("thisMonth", NOW)).toEqual({
      startDate: "2026-11-01",
      endDate: "2026-11-24",
    });
    expect(spanFor("lastMonth", NOW)).toEqual({
      startDate: "2026-10-01",
      endDate: "2026-10-31",
    });
    // 一月的「上月」是去年十二月
    expect(spanFor("lastMonth", new Date(2027, 0, 5))).toEqual({
      startDate: "2026-12-01",
      endDate: "2026-12-31",
    });
  });

  it("counts days including both ends and picks hourly for one day", () => {
    expect(spanDays({ startDate: "2026-11-18", endDate: "2026-11-24" })).toBe(
      7,
    );
    expect(spanDays({ startDate: "2026-11-24", endDate: "2026-11-24" })).toBe(
      1,
    );
    // 夏令时那天不多算也不少算
    expect(spanDays({ startDate: "2026-03-01", endDate: "2026-03-31" })).toBe(
      31,
    );
    expect(spanDays({ startDate: "bad", endDate: "2026-11-24" })).toBe(0);
    const rollingAnchor = new Date("2026-12-04T00:30:15.000Z");
    const span24h = spanFor("24h", rollingAnchor);
    expect(span24h).toEqual({
      startDate: "2026-12-03T00:30:15.000Z",
      endDate: "2026-12-04T00:30:15.000Z",
    });
    expect(isRfc3339Timestamp(span24h.startDate)).toBe(true);
    expect(isRfc3339Timestamp(span24h.endDate)).toBe(true);
    expect(Date.parse(span24h.endDate) - Date.parse(span24h.startDate)).toBe(
      24 * 60 * 60 * 1000,
    );
    expect(spanDays(span24h)).toBe(1);
    expect(granularityFor(span24h)).toBe("hour");
    const daySpan = localDaySpan(span24h);
    expect(parseDay(daySpan.startDate)).not.toBeNull();
    expect(parseDay(daySpan.endDate)).not.toBeNull();
    expect(
      granularityFor({ startDate: "2026-11-24", endDate: "2026-11-24" }),
    ).toBe("hour");
    expect(
      granularityFor({ startDate: "2026-11-23", endDate: "2026-11-24" }),
    ).toBe("hour");
    expect(
      granularityFor({ startDate: "2026-11-22", endDate: "2026-11-24" }),
    ).toBe("day");
  });

  it("checks custom spans", () => {
    expect(
      spanProblem({ startDate: "2026-11-01", endDate: "2026-11-24" }, NOW),
    ).toBeNull();
    expect(
      spanProblem({ startDate: "2026-02-30", endDate: "2026-11-24" }, NOW),
    ).toBe("badDate");
    expect(
      spanProblem({ startDate: "2026-11-24", endDate: "2026-11-01" }, NOW),
    ).toBe("endBeforeStart");
    expect(
      spanProblem({ startDate: "2026-11-24", endDate: "2026-11-25" }, NOW),
    ).toBe("future");
    expect(
      spanProblem({ startDate: "2025-01-01", endDate: "2026-11-24" }, NOW),
    ).toBe("tooLong");
    expect(MAX_SPAN_DAYS).toBe(366);
  });

  it("formats and parses local days", () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
    expect(parseDay("2026-01-05")?.getDate()).toBe(5);
    expect(parseDay("2026-13-01")).toBeNull();
  });
});
