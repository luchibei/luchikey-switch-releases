import { describe, expect, it } from "vitest";
import {
  buildOverviewFromV1,
  buildOverviewFromV2,
  buildOverviewFromV3,
  normalizeMonitorMode,
} from "@/components/luchikey/account/statusQueries";
import {
  normalizeV1Health,
  normalizeV2Health,
  normalizeV3Health,
} from "@/lib/api/relayStatus";

describe("status monitor normalization", () => {
  it("normalizes V1, V2, and V3 health strings uniformly", () => {
    expect(normalizeV1Health("operational")).toBe("ok");
    expect(normalizeV1Health("degraded")).toBe("degraded");
    expect(normalizeV1Health("failed")).toBe("down");
    expect(normalizeV1Health("error")).toBe("down");
    expect(normalizeV1Health("")).toBe("unknown");

    expect(normalizeV2Health("healthy")).toBe("ok");
    expect(normalizeV2Health("warning")).toBe("degraded");
    expect(normalizeV2Health("critical")).toBe("down");
    expect(normalizeV2Health("new_value")).toBe("unknown");

    expect(normalizeV3Health("operational")).toBe("ok");
    expect(normalizeV3Health("degraded")).toBe("degraded");
    expect(normalizeV3Health("down")).toBe("down");
    expect(normalizeV3Health("insufficient")).toBe("unknown");

    expect(normalizeMonitorMode("v2")).toBe("v2");
    expect(normalizeMonitorMode("V3")).toBe("v3");
    expect(normalizeMonitorMode("unknown_future")).toBe("v1");
  });

  it("builds consistent overviews for V2, V3, and V1", () => {
    const v2 = buildOverviewFromV2({
      groupBy: "platform_group",
      coverage: {
        requestedStart: "2026-11-26T00:00:00Z",
        requestedEnd: null,
        dataThrough: "2026-11-26T01:30:00Z",
        coverageComplete: true,
        bucketSeconds: 300,
        bootstrap: null,
      },
      items: [
        {
          platform: "anthropic",
          groupId: 3,
          groupName: "Claude Standard",
          model: null,
          groupRateMultiplier: 1,
          metrics: {
            hasSamples: true,
            errorRate: 0.25,
            successRate: 0.75,
            cacheRate: 0.3,
            ttft: { p50Ms: 1200, p90Ms: 2500, avgMs: 1400 },
          },
          health: {
            health: "down",
            errorRateHealth: "down",
            ttftHealth: "ok",
            score: 40,
            minimumSample: 1,
          },
          buckets: [],
          sampleBuckets: [],
          candyChecks: [],
        },
      ],
    });
    expect(v2.overallHealth).toBe("down");
    expect(v2.downCount).toBe(1);
    expect(v2.byGroupId.get(3)).toBe("down");

    const v3 = buildOverviewFromV3({
      generatedAt: "2026-11-26T01:30:00Z",
      intervalMinutes: 5,
      cellCount: 90,
      availabilityRange: "7d",
      availabilitySince: null,
      dataThrough: "2026-11-26T01:30:00Z",
      footerNote: "",
      window: { start: "", end: "", latest: true, hasOlder: false },
      featured: null,
      openIncidents: 0,
      idleProbe: false,
      categories: [
        {
          id: 1,
          name: "Claude",
          description: null,
          availability: 99.5,
          components: [
            {
              id: 10,
              name: "Claude API",
              description: null,
              model: "claude-sonnet-4",
              multiplier: 1,
              health: "degraded",
              availability: 99.5,
              lastDataAt: null,
              cells: [],
              groupId: 3,
            },
          ],
        },
      ],
    });
    expect(v3.overallHealth).toBe("degraded");
    expect(v3.degradedCount).toBe(1);

    const v1 = buildOverviewFromV1({
      items: [
        {
          id: 1,
          name: "Main",
          provider: "anthropic",
          groupName: "Claude Standard",
          primaryModel: "claude-sonnet-4",
          health: "ok",
          primaryLatencyMs: 520,
          primaryPingLatencyMs: null,
          availability7d: 99.9,
          healthReason: null,
          extraModels: [],
          timeline: [],
          todayCacheRate: null,
          degradationCheckEnabled: false,
          degradationLastCheckedAt: null,
        },
      ],
    });
    expect(v1.overallHealth).toBe("ok");
  });
});
