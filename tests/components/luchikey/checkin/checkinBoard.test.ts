import { describe, expect, it, vi } from "vitest";
import {
  milestoneStates,
  monthCalendar,
  weekSlots,
  weekTotal,
} from "@/components/luchikey/checkin/checkinBoard";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { checkinApi } from "@/lib/api/relayCheckin";

describe("checkinBoard", () => {
  it("computes milestone states with claimedMilestones and fallback", () => {
    const resetStates = milestoneStates({
      totalDays: 3,
      claimedMilestones: [7],
      nextMilestoneDays: 15,
    });
    expect(resetStates[0]).toMatchObject({
      days: 7,
      claimed: true,
      isNext: false,
    });
    expect(resetStates[1]).toMatchObject({
      days: 15,
      claimed: false,
      isNext: true,
      progress: 3,
    });

    const fallback = milestoneStates({
      totalDays: 16,
      claimedMilestones: undefined,
      nextMilestoneDays: 26,
    });
    expect(fallback[0].claimed).toBe(true);
    expect(fallback[1].claimed).toBe(true);
    expect(fallback[2]).toMatchObject({ claimed: false, isNext: true });
  });

  it("computes Monday-Sunday weekSlots across month boundary", () => {
    const slots = weekSlots("2026-12-03", []);
    expect(slots).toHaveLength(7);
    expect(slots[0].date).toBe("2026-11-30");
    expect(slots[3]).toMatchObject({
      date: "2026-12-03",
      isToday: true,
      isFuture: false,
    });
    expect(slots[4]).toMatchObject({
      date: "2026-12-04",
      isToday: false,
      isFuture: true,
    });

    const dec1 = weekSlots("2026-12-01", []);
    expect(dec1[0].date).toBe("2026-11-30");
    expect(dec1[1]).toMatchObject({ date: "2026-12-01", isToday: true });
  });

  it("sums weekTotal and deduplicates month signed days", () => {
    const records = [
      {
        id: 1,
        signedDate: "2026-11-30",
        dailyReward: 0.3,
        milestoneDays: null,
        milestoneReward: null,
        totalReward: 0.3,
        expiresAt: "2026-12-07T00:00:00Z",
      },
      {
        id: 2,
        signedDate: "2026-12-01",
        dailyReward: 0.5,
        milestoneDays: null,
        milestoneReward: null,
        totalReward: 0.5,
        expiresAt: "2026-12-08T00:00:00Z",
      },
    ];
    expect(weekTotal(records)).toBeCloseTo(0.8);

    const cal = monthCalendar(
      "2026-12-03",
      ["2026-12-01", "2026-12-02", "2026-11-29"],
      records,
    );
    expect(cal.signedCount).toBe(2);
  });

  it("parses reward_eligible, reward_blocked_reason, qualifying_principal_balance, and spendable_checkin_balance in relayCheckin", async () => {
    invokeMock.mockResolvedValueOnce({
      current_date: "2026-12-20",
      wheel: [{ reward: 0.5, weight: 100 }],
      total_days: 7,
      next_milestone_days: 15,
      week_records: [],
      temporary_expires_at: "2026-12-27T16:00:00Z",
      result: {
        record: {
          id: 10,
          signed_date: "2026-12-20",
          daily_reward: 0,
          drawn_daily_reward: 0.5,
          total_reward: 0,
          expires_at: "2026-12-27T16:00:00Z",
        },
        total_days: 7,
        temporary_balance: 0.5,
        reward_eligible: false,
        reward_blocked_reason: "device_already_bound",
      },
      policy: {
        enforced: true,
        hybrid_enabled: true,
        match_percent: 50,
        hybrid_remaining_cap_usd: 10,
        qualifying_principal_balance: 0,
        spendable_checkin_balance: 0,
        net_paid_cny: 0,
        min_net_paid_cny: 50,
        lifetime_cap_percent: 50,
        lifetime_cap_usd: 0,
        lifetime_granted_usd: 0,
        remaining_lifetime_usd: 0,
        recent_usage_usd: 0,
        recent_usage_min_usd: 1,
        recent_usage_window_days: 30,
        recent_usage_qualifies: false,
        milestones: [],
      },
    });
    const parsed = await checkinApi.checkIn();
    expect(parsed.rewardEligible).toBe(false);
    expect(parsed.rewardBlockedReason).toBe("device_already_bound");
    expect(parsed.policy?.qualifyingPrincipalBalance).toBe(0);
    expect(parsed.policy?.spendableCheckinBalance).toBe(0);
  });
});
