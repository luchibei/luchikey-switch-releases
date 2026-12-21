import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatCount,
  formatDate,
  formatDateTime,
  formatUsd,
} from "@/lib/luchikey/format";
import {
  formatModelAmount,
  formatSiteAmount,
  formatSiteCnyAmount,
  resolvePeakMultiplier,
} from "@/lib/luchikey/modelPrice";
import { serverOffsetMinutes } from "@/lib/luchikey/serverDay";
import { formatTick } from "@/lib/luchikey/spendWeek";
import { siteDate } from "@/lib/luchikey/trafficFormat";
import {
  formatCost,
  formatDuration,
  formatPercent,
  formatTokens,
} from "@/lib/luchikey/usageFormat";

describe("Intl formatter caching (HV-P1-6) & formatSiteAmount", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reuses cached Intl.NumberFormat instances across repeated hot calls", () => {
    const spy = vi.spyOn(Intl, "NumberFormat");

    // Warm unique locale keys so prior tests cannot mask hits
    formatUsd(12.34, "de-DE");
    formatUsd(56.78, "de-DE");
    formatUsd(99.01, "de-DE");

    formatCount(1000, "de-DE");
    formatCount(2000, "de-DE");

    formatTokens(1500, "de-DE");
    formatTokens(2500, "de-DE");

    formatDuration(1500, "de-DE");
    formatDuration(2500, "de-DE");

    formatCost(0.0012, 5, "de-DE");
    formatCost(0.0034, 5, "de-DE");

    formatPercent(0.25, "de-DE");
    formatPercent(0.75, "de-DE");

    formatTick(5.5, "de-DE");
    formatTick(10, "de-DE");

    formatSiteCnyAmount(3.2);
    formatSiteCnyAmount(4.5);

    // Each distinct formatter config above was called 2-3 times, so total
    // constructions must equal the 8 unique configurations (<= 8).
    expect(spy.mock.calls.length).toBeLessThanOrEqual(8);

    // Calling every formatter again must construct 0 new instances.
    const afterWarm = spy.mock.calls.length;
    formatUsd(1.23, "de-DE");
    formatCount(3000, "de-DE");
    formatTokens(3500, "de-DE");
    formatDuration(3500, "de-DE");
    formatCost(0.0056, 5, "de-DE");
    formatPercent(0.5, "de-DE");
    formatTick(2.5, "de-DE");
    formatSiteCnyAmount(5.8);
    formatModelAmount(1.5, "USD", 7.2);
    formatModelAmount(2.5, "USD", 7.2);
    expect(spy.mock.calls.length).toBe(afterWarm);
  });

  it("reuses cached Intl.DateTimeFormat instances across repeated hot calls", () => {
    const spy = vi.spyOn(Intl, "DateTimeFormat");
    const now = new Date("2026-12-20T10:00:00Z");
    const peakGroup = {
      subscriptionType: "subscription" as const,
      peakRateEnabled: true,
      peakStart: "14:00",
      peakEnd: "20:00",
      peakRateMultiplier: 2,
    };

    formatDate("2026-12-20T10:00:00Z", "fr-FR");
    formatDateTime("2026-12-20T10:00:00Z", "fr-FR");
    resolvePeakMultiplier(peakGroup, "Asia/Tokyo", "+09:00", now);
    serverOffsetMinutes("Asia/Tokyo", "+09:00", now);
    siteDate("2026-12-20T10:00:00Z", "Asia/Tokyo");

    const afterWarm = spy.mock.calls.length;
    formatDate("2026-12-21T10:00:00Z", "fr-FR");
    formatDateTime("2026-12-21T10:00:00Z", "fr-FR");
    resolvePeakMultiplier(peakGroup, "Asia/Tokyo", "+09:00", now);
    serverOffsetMinutes("Asia/Tokyo", "+09:00", now);
    siteDate("2026-12-21T10:00:00Z", "Asia/Tokyo");

    expect(spy.mock.calls.length).toBe(afterWarm);
  });

  it("formats site amounts respecting USD default and dynamic wallet currency metadata", () => {
    // Default (no currencyMeta) aligns with live plaza USD wallet currency
    expect(formatSiteAmount(1, "USD", 7.2)).toBe("$1.00");
    expect(formatSiteAmount(1, "CNY", 7.2)).toBe("¥7.20");
    // Without a valid FX rate, CNY falls back safely to source USD without multiplying by 0
    expect(formatSiteAmount(2.4, "CNY", 0)).toBe("$2.40");

    // Explicit CNY wallet currency metadata preserves 1:1 CNY and converts to USD via usdToCnyRate
    const cnyMeta = {
      walletCurrency: "CNY" as const,
      walletUnitValue: 1,
      customerCurrency: "CNY" as const,
      officialCurrency: "USD" as const,
      officialPlatformCurrencies: {},
      officialModelCurrencies: {},
    };
    expect(formatSiteAmount(7.2, "CNY", 7.2, cnyMeta)).toBe("¥7.20");
    expect(formatSiteAmount(7.2, "USD", 7.2, cnyMeta)).toBe("$1.00");
    expect(formatSiteAmount(2.4, "CNY", 7.2, cnyMeta)).toBe("¥2.40");
    expect(formatSiteAmount(2.4, "USD", 7.2, cnyMeta)).toBe("$0.3333");
    // Without a valid FX rate, USD falls back safely to CNY without dividing by 0
    expect(formatSiteAmount(2.4, "USD", 0, cnyMeta)).toBe("¥2.40");
  });
});
