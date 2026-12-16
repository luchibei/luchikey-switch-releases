import { describe, expect, it } from "vitest";
import {
  milestoneStates,
  monthCalendar,
  weekSlots,
  weekTotal,
} from "@/components/luchikey/checkin/checkinBoard";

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
});
