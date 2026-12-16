import { describe, expect, it } from "vitest";
import {
  formatBytes,
  rangeLabel,
  shiftPeriodDate,
  siteDate,
} from "@/lib/luchikey/trafficFormat";

describe("trafficFormat", () => {
  it("formats bytes using binary IEC units", () => {
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1536)).toBe("1.50 KiB");
    expect(formatBytes(2 * 1024 ** 3)).toBe("2.00 GiB");
  });

  it("formats siteDate in site timezone", () => {
    expect(siteDate("2026-12-01T20:00:00Z", "Asia/Shanghai")).toBe(
      "2026-12-02",
    );
  });

  it("shifts period dates across month ends and years", () => {
    expect(shiftPeriodDate("2026-01-31T00:00:00Z", "UTC", "month", 1)).toBe(
      "2026-02-28",
    );
    expect(shiftPeriodDate("2026-01-01T00:00:00Z", "UTC", "year", -1)).toBe(
      "2025-01-01",
    );
    expect(shiftPeriodDate("2026-12-07T00:00:00Z", "UTC", "week", -1)).toBe(
      "2026-11-30",
    );
  });

  it("computes inclusive rangeLabel using end - 1ms", () => {
    expect(
      rangeLabel({
        start: "2026-12-01T00:00:00Z",
        end: "2026-12-08T00:00:00Z",
        timezone: "UTC",
      }),
    ).toBe("2026-12-01 — 2026-12-07");
  });
});
