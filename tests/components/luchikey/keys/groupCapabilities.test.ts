import { beforeAll, describe, expect, it } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayGroup } from "@/lib/api/relayAccount";
import { groupCapabilities } from "@/components/luchikey/keys/groupCapabilities";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

function group(overrides: Partial<RelayGroup>): RelayGroup {
  return {
    id: 1,
    name: "Group",
    description: "",
    platform: "anthropic",
    rateMultiplier: 1,
    subscriptionType: "standard",
    claudeCodeOnly: false,
    allowMessagesDispatch: false,
    peakRateEnabled: false,
    allowImageGeneration: false,
    ...overrides,
  };
}

describe("groupCapabilities", () => {
  const t = i18n.t.bind(i18n);

  it("lists only the capabilities a group really has", () => {
    const caps = groupCapabilities(
      t,
      group({
        claudeCodeOnly: true,
        allowImageGeneration: true,
        fastMultiplier: 2,
        rpmLimit: 60,
        maxReasoningEffort: "high",
      }),
    );
    expect(caps.map((c) => c.id)).toEqual([
      "claudeCodeOnly",
      "image",
      "fast",
      "rpm",
      "effort",
    ]);
    expect(caps.map((c) => c.label)).toEqual([
      "仅 Claude Code",
      "支持生图",
      "Fast ×2",
      "60 RPM",
      "思考上限 high",
    ]);
  });

  it("shows the peak window only for subscription groups with a valid window, with the server offset", () => {
    const sub = group({
      subscriptionType: "subscription",
      peakRateEnabled: true,
      peakRateMultiplier: 1.5,
      peakStart: "18:00",
      peakEnd: "23:00",
    });
    const caps = groupCapabilities(t, sub, "+8");
    expect(caps).toEqual([
      expect.objectContaining({
        id: "peak",
        label: "高峰 18:00–23:00 ×1.5",
        title: "18:00–23:00（UTC+08:00）按 ×1.5 计费",
      }),
    ]);

    const nonSub = group({
      subscriptionType: "standard",
      peakRateEnabled: true,
      peakRateMultiplier: 1.5,
      peakStart: "18:00",
      peakEnd: "23:00",
    });
    expect(groupCapabilities(t, nonSub, "+8")).toEqual([]);
  });

  it("hides Fast at ×1 and RPM at 0", () => {
    expect(
      groupCapabilities(
        t,
        group({ fastMultiplier: 1, rpmLimit: 0, maxReasoningEffort: " " }),
      ),
    ).toEqual([]);
  });

  it("accepts 24:00 and HH:mm:ss peak windows and rejects zero-width or out-of-range times", () => {
    const sub24 = group({
      subscriptionType: "subscription",
      peakRateEnabled: true,
      peakRateMultiplier: 1.5,
      peakStart: "18:00:00",
      peakEnd: "24:00",
    });
    expect(groupCapabilities(t, sub24)).toEqual([
      expect.objectContaining({
        id: "peak",
        label: "高峰 18:00:00–24:00 ×1.5",
      }),
    ]);

    expect(
      groupCapabilities(
        t,
        group({
          subscriptionType: "subscription",
          peakRateEnabled: true,
          peakRateMultiplier: 1.5,
          peakStart: "18:00",
          peakEnd: "18:00:00",
        }),
      ),
    ).toEqual([]);

    expect(
      groupCapabilities(
        t,
        group({
          subscriptionType: "subscription",
          peakRateEnabled: true,
          peakRateMultiplier: 1.5,
          peakStart: "18:00",
          peakEnd: "24:01",
        }),
      ),
    ).toEqual([]);
  });
});
