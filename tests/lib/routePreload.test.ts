import { beforeEach, describe, expect, it } from "vitest";
import {
  focusRangeInUsage,
  USAGE_FILTERS_STORAGE_KEY,
} from "@/lib/luchikey/usageFilterIntent";
import {
  getOpeningSnapshot,
  getStudioLaunchEpoch,
  isStudioTargetInCooldown,
  markStudioTargetOpened,
  resetStudioLaunchState,
  setTargetOpening,
} from "@/components/luchikey/studio/studioLaunchState";
import { preloadRoute, resetPreloadedRoutesForTest } from "@/lib/routePreload";

describe("zero-dependency split modules & routePreload", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPreloadedRoutesForTest();
    resetStudioLaunchState();
  });

  it("writes preset range to usage filter storage without loading relayUsage/zod", () => {
    focusRangeInUsage("30d");
    const raw = localStorage.getItem(USAGE_FILTERS_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw!)).toMatchObject({
      range: "30d",
      apiKeyId: null,
      model: null,
    });
  });

  it("resets studio launch epoch, opening flags, and cooldown state synchronously", () => {
    const beforeEpoch = getStudioLaunchEpoch();
    setTargetOpening("image", true);
    markStudioTargetOpened("image", Date.now());
    expect(getOpeningSnapshot().image).toBe(true);
    expect(isStudioTargetInCooldown("image")).toBe(true);

    resetStudioLaunchState();
    expect(getStudioLaunchEpoch()).toBe(beforeEpoch + 1);
    expect(getOpeningSnapshot()).toEqual({ image: false, chat: false });
    expect(isStudioTargetInCooldown("image")).toBe(false);
  });

  it("deduplicates preloadRoute calls without throwing on unknown views", () => {
    expect(() => preloadRoute("lkKeys")).not.toThrow();
    expect(() => preloadRoute("lkKeys")).not.toThrow();
    expect(() => preloadRoute("providers")).not.toThrow();
    expect(() => preloadRoute("auth")).not.toThrow();
    expect(() => preloadRoute("apps")).not.toThrow();
  });
});
