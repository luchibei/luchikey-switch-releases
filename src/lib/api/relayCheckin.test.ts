import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { checkinApi } from "./relayCheckin";

const BASE = {
  current_date: "2026-11-24T00:00:00+08:00",
  wheel: [{ reward: 0.1, weight: 100 }],
  today: null,
  total_days: 5,
  next_milestone_days: 7,
  week_records: [],
  temporary_expires_at: "2026-11-30T16:00:00Z",
};

beforeEach(() => invoke.mockReset());

describe("checkinApi.status inactivity fields", () => {
  it("reads the gateway's inactivity warning fields", async () => {
    invoke.mockResolvedValue({
      ...BASE,
      consecutive_days: 5,
      has_recent_api_usage: false,
      days_until_inactivity_reset: 2,
      inactivity_locked: false,
      inactivity_streak_limit: 7,
    });
    const status = await checkinApi.status();
    expect(invoke).toHaveBeenCalledWith("relay_call", {
      endpoint: "checkin.status",
      args: null,
    });
    expect(status.currentDate).toBe("2026-11-24");
    expect(status.inactivity).toEqual({
      consecutiveDays: 5,
      hasRecentApiUsage: false,
      daysUntilReset: 2,
      locked: false,
      streakLimit: 7,
    });
  });

  it("treats an old gateway without the fields as active and unlocked", async () => {
    invoke.mockResolvedValue(BASE);
    const status = await checkinApi.status();
    expect(status.inactivity).toEqual({
      consecutiveDays: 0,
      hasRecentApiUsage: true,
      daysUntilReset: 0,
      locked: false,
      streakLimit: 7,
    });
  });

  it("accepts nulls and numeric strings, and keeps a sane streak limit", async () => {
    invoke.mockResolvedValue({
      ...BASE,
      consecutive_days: "6",
      has_recent_api_usage: null,
      days_until_inactivity_reset: "1",
      inactivity_locked: true,
      inactivity_streak_limit: 0,
    });
    const status = await checkinApi.status();
    expect(status.inactivity).toEqual({
      consecutiveDays: 6,
      hasRecentApiUsage: true,
      daysUntilReset: 1,
      locked: true,
      streakLimit: 7,
    });
  });

  it("parses month_dates, claimed_milestones and result.temporary_balance loosely", async () => {
    invoke.mockResolvedValueOnce({
      current_date: "2026-12-03",
      wheel: [],
      today: null,
      total_days: 3,
      next_milestone_days: 15,
      week_records: [],
      month_dates: ["2026-12-01T08:00:00Z", 123, "bad", "2026-12-03"],
      claimed_milestones: [7, "x", -1, 15],
      temporary_expires_at: "2026-12-10T00:00:00Z",
      result: {
        record: null,
        total_days: 4,
        temporary_balance: 5.2,
      },
      consecutive_days: 1,
      has_recent_api_usage: true,
      days_until_inactivity_reset: 0,
      inactivity_locked: false,
      inactivity_streak_limit: 7,
    });

    const parsed = await checkinApi.status();
    expect(parsed.monthDates).toEqual(["2026-12-01", "2026-12-03"]);
    expect(parsed.claimedMilestones).toEqual([7, 15]);
    expect(parsed.temporaryBalance).toBe(5.2);

    invoke.mockResolvedValueOnce({
      current_date: "2026-12-03",
      wheel: [],
      today: null,
      total_days: 3,
      next_milestone_days: 7,
      week_records: [],
      temporary_expires_at: "2026-12-10T00:00:00Z",
      consecutive_days: 1,
      has_recent_api_usage: true,
      days_until_inactivity_reset: 0,
      inactivity_locked: false,
      inactivity_streak_limit: 7,
    });

    const minimal = await checkinApi.status();
    expect(minimal.monthDates).toBeUndefined();
    expect(minimal.claimedMilestones).toBeUndefined();
    expect(minimal.temporaryBalance).toBeUndefined();
  });
});
