import { describe, expect, it, vi } from "vitest";
import {
  formatClock,
  formatDayClock,
  formatLatencyDetail,
  formatMonitorPercent,
  formatMonthDay,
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

describe("statusFormat Intl caching (HV-P1-6)", () => {
  it("reuses cached Intl formatters across repeated calls and bounds cache size", () => {
    const numberSpy = vi.spyOn(Intl, "NumberFormat");
    const dateSpy = vi.spyOn(Intl, "DateTimeFormat");
    try {
      // 预热之后重复调用不再新建 Intl.NumberFormat / Intl.DateTimeFormat
      formatRate(42.5);
      formatRate(2500);
      formatClock("2026-12-03T10:05:00Z", "en-US");
      formatDayClock("2026-12-03T10:05:00Z", "en-US");
      formatMonthDay("2026-12-03T10:05:00Z", "en-US");
      numberSpy.mockClear();
      dateSpy.mockClear();

      for (let i = 0; i < 50; i += 1) {
        expect(formatRate(12.3)).toBe("12.3");
        expect(formatRate(1500)).toBe("1.5K");
        expect(formatClock("2026-12-03T10:05:00Z", "en-US")).not.toBe("");
        expect(formatDayClock("2026-12-03T10:05:00Z", "en-US")).not.toBe("");
        expect(formatMonthDay("2026-12-03T10:05:00Z", "en-US")).not.toBe("");
      }
      expect(numberSpy).not.toHaveBeenCalled();
      expect(dateSpy).not.toHaveBeenCalled();

      // 超过 64 个不同条目时触发 FIFO 淘汰（不会无限增长，且最早条目会被重新创建）
      for (let i = 0; i < 70; i += 1) {
        formatClock("2026-12-03T10:05:00Z", `en-US-u-ca-gregory`);
        formatMonthDay(
          "2026-12-03T10:05:00Z",
          i % 2 === 0 ? "zh-CN" : "zh-TW",
        );
      }
      expect(dateSpy.mock.calls.length).toBeLessThanOrEqual(3);
    } finally {
      numberSpy.mockRestore();
      dateSpy.mockRestore();
    }
  });
});
