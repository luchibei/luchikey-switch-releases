import { describe, expect, it } from "vitest";
import {
  formatLatencyDetail,
  formatMonitorPercent,
  formatRate,
  formatTps,
} from "@/components/luchikey/status/statusFormat";
import { trendScale } from "@/components/luchikey/status/v2TrendScale";

describe("V2 formatters", () => {
  it("uses two decimals below 1% and one above", () => {
    expect(formatMonitorPercent(0.0035)).toBe("0.35%");
    expect(formatMonitorPercent(0.5)).toBe("50.0%");
    expect(formatMonitorPercent(Number.NaN)).toBe("—");
    expect(formatMonitorPercent(null)).toBe("—");
  });

  it("writes AVG · P50 · P90 and falls back to P95 when P90 is missing", () => {
    expect(formatLatencyDetail(1200, 820, 2400)).toBe(
      "AVG 1.2 s · P50 820 ms · P90 2.4 s",
    );
    expect(formatLatencyDetail(1200, null, null, 3100)).toBe(
      "AVG 1.2 s · P95 3.1 s",
    );
    expect(formatLatencyDetail(null, null, null, null)).toBe("");
  });

  it("converts TPM to tokens per second with compact units", () => {
    expect(formatTps(600)).toBe("10");
    expect(formatTps(1200)).toBe("20");
    expect(formatTps(90)).toBe("1.5");
    expect(formatTps(120_000)).toBe("2K");
    expect(formatRate(1_500_000)).toBe("1.5M");
  });
});

describe("trendScale", () => {
  it("keeps at least 5% on the percent axis", () => {
    expect(trendScale("errorRate", [0.001]).top).toBeCloseTo(0.05);
    expect(trendScale("errorRate", []).ticks).toHaveLength(3);
  });

  it("rounds the millisecond axis up", () => {
    expect(trendScale("ttft", [820]).top).toBe(1000);
    expect(trendScale("ttft", [2400]).top).toBe(3000);
  });
});
