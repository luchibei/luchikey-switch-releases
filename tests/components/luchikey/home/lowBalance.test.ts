import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_LOW_BALANCE_USD,
  LOW_BALANCE_DISMISS_KEY,
  appWarningThreshold,
  dismissLowBalance,
  isLowBalanceDismissed,
  lowBalanceLevel,
  resolveLowBalanceThreshold,
} from "@/components/luchikey/home/lowBalance";

const fixed = (threshold: number | null) => ({
  enabled: true,
  thresholdType: "fixed" as const,
  threshold,
  extraEmails: [],
});

afterEach(() => {
  sessionStorage.removeItem(LOW_BALANCE_DISMISS_KEY);
});

describe("resolveLowBalanceThreshold", () => {
  it("prefers the user's own amount while the site and the user's emails are on", () => {
    expect(
      resolveLowBalanceThreshold({
        notify: fixed(5),
        siteEnabled: true,
        siteThreshold: 2,
      }),
    ).toEqual({ value: 5, source: "user" });
  });

  it("uses the site default when the user set none and the site alert is on", () => {
    expect(
      resolveLowBalanceThreshold({
        notify: fixed(null),
        siteEnabled: true,
        siteThreshold: 2,
      }),
    ).toEqual({ value: 2, source: "site" });
  });

  it("ignores the user's own amount once their alert emails are off", () => {
    expect(
      resolveLowBalanceThreshold({
        notify: { ...fixed(5), enabled: false },
        siteEnabled: true,
        siteThreshold: 2,
      }),
    ).toEqual({ value: 2, source: "site" });
    expect(
      resolveLowBalanceThreshold({
        notify: { ...fixed(5), enabled: false },
        siteEnabled: true,
        siteThreshold: 0,
      }),
    ).toEqual({ value: DEFAULT_LOW_BALANCE_USD, source: "default" });
  });

  it("ignores the user's own amount while the site alert is off, but keeps the site amount", () => {
    expect(
      resolveLowBalanceThreshold({
        notify: fixed(5),
        siteEnabled: false,
        siteThreshold: 2,
      }),
    ).toEqual({ value: 2, source: "site" });
    // 和网页顶栏一样：站点开关关着也用站点默认金额
    expect(
      resolveLowBalanceThreshold({ siteEnabled: false, siteThreshold: 2 }),
    ).toEqual({ value: 2, source: "site" });
  });

  it("falls back to 1 USD when there is no site amount", () => {
    const fallback = { value: DEFAULT_LOW_BALANCE_USD, source: "default" };
    expect(DEFAULT_LOW_BALANCE_USD).toBe(1);
    expect(
      resolveLowBalanceThreshold({ siteEnabled: true, siteThreshold: 0 }),
    ).toEqual(fallback);
    expect(
      resolveLowBalanceThreshold({ notify: fixed(0), siteEnabled: true }),
    ).toEqual(fallback);
    expect(resolveLowBalanceThreshold({ notify: fixed(7) })).toEqual(fallback);
  });

  it("turns a percentage alert into dollars only while the user's settings apply", () => {
    const percentage = { ...fixed(10), thresholdType: "percentage" as const };
    expect(
      resolveLowBalanceThreshold({
        notify: percentage,
        totalRecharged: 200,
        siteEnabled: true,
      }),
    ).toEqual({ value: 20, source: "user" });
    // 还没充过值：网关直接把这个数当美元用
    expect(
      resolveLowBalanceThreshold({
        notify: percentage,
        totalRecharged: 0,
        siteEnabled: true,
      }),
    ).toEqual({ value: 10, source: "user" });
    // 邮件关着：站点默认金额按美元算，不再折算
    expect(
      resolveLowBalanceThreshold({
        notify: { ...percentage, enabled: false },
        totalRecharged: 200,
        siteEnabled: true,
        siteThreshold: 3,
      }),
    ).toEqual({ value: 3, source: "site" });
  });
});

describe("appWarningThreshold", () => {
  it("is the site amount when positive, else 1 USD", () => {
    expect(appWarningThreshold(2.5)).toBe(2.5);
    expect(appWarningThreshold(0)).toBe(DEFAULT_LOW_BALANCE_USD);
    expect(appWarningThreshold(undefined)).toBe(DEFAULT_LOW_BALANCE_USD);
  });
});

describe("lowBalanceLevel", () => {
  it("is empty at zero or below, low under the threshold, else nothing", () => {
    expect(lowBalanceLevel(0, 1)).toBe("empty");
    expect(lowBalanceLevel(-0.3, 1)).toBe("empty");
    expect(lowBalanceLevel(0.99, 1)).toBe("low");
    expect(lowBalanceLevel(1, 1)).toBeNull();
    expect(lowBalanceLevel(Number.NaN, 1)).toBeNull();
  });
});

describe("low balance dismissal", () => {
  it("stays dismissed for the same user and balance only", () => {
    expect(isLowBalanceDismissed(1, 0.5)).toBe(false);
    expect(dismissLowBalance(1, 0.5)).toBe(true);
    expect(isLowBalanceDismissed(1, 0.5)).toBe(true);
    expect(isLowBalanceDismissed(1, 0.4)).toBe(false);
    expect(isLowBalanceDismissed(2, 0.5)).toBe(false);
  });

  it("ignores a broken stored value", () => {
    sessionStorage.setItem(LOW_BALANCE_DISMISS_KEY, "{not json");
    expect(isLowBalanceDismissed(1, 0.5)).toBe(false);
  });
});
