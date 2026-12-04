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
        coverageStart: null,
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
            rpm: 0,
            tpm: 0,
            ttft: { p50Ms: 1200, p90Ms: 2500, p95Ms: null, avgMs: 1400 },
            duration: null,
          },
          health: {
            health: "down",
            errorRateHealth: "down",
            ttftHealth: "ok",
            cacheHealth: "unknown",
            errorRateScore: null,
            ttftScore: null,
            cacheScore: null,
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
      downErrorRate: 0.2,
      degradedErrorRate: 0.05,
      degradedTtftMs: 10000,
      minRequests: 1,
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
              models: ["claude-sonnet-4"],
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

  it("keeps overallHealth as unknown when all entries are unknown across modes", () => {
    expect(
      buildOverviewFromV2({
        groupBy: "platform_group",
        coverage: {
          requestedStart: "2026-11-26T00:00:00Z",
          requestedEnd: null,
          coverageStart: null,
          dataThrough: "",
          coverageComplete: true,
          bucketSeconds: 300,
          bootstrap: null,
        },
        items: [
          {
            platform: "anthropic",
            groupId: 1,
            groupName: "G1",
            model: null,
            groupRateMultiplier: 1,
            metrics: {
              hasSamples: false,
              errorRate: 0,
              successRate: 0,
              cacheRate: 0,
              rpm: 0,
              tpm: 0,
              ttft: null,
              duration: null,
            },
            health: {
              health: "unknown",
              errorRateHealth: "unknown",
              ttftHealth: "unknown",
              cacheHealth: "unknown",
              errorRateScore: null,
              ttftScore: null,
              cacheScore: null,
              score: 0,
              minimumSample: 1,
            },
            buckets: [],
            sampleBuckets: [],
            candyChecks: [],
          },
        ],
      }).overallHealth,
    ).toBe("unknown");

    expect(
      buildOverviewFromV3({
        generatedAt: "2026-11-26T01:30:00Z",
        intervalMinutes: 5,
        cellCount: 10,
        availabilityRange: "7d",
        availabilitySince: null,
        downErrorRate: 0.2,
        degradedErrorRate: 0.05,
        degradedTtftMs: 10000,
        minRequests: 1,
        dataThrough: "",
        footerNote: "",
        window: { start: "", end: "", latest: true, hasOlder: false },
        featured: null,
        openIncidents: 0,
        idleProbe: false,
        categories: [
          {
            id: 1,
            name: "Cat",
            description: null,
            availability: null,
            components: [
              {
                id: 1,
                name: "Unknown Comp",
                description: null,
                model: null,
                models: [],
                multiplier: null,
                health: "unknown",
                availability: null,
                lastDataAt: null,
                cells: [],
                groupId: 1,
              },
            ],
          },
        ],
      }).overallHealth,
    ).toBe("unknown");

    expect(
      buildOverviewFromV1({
        items: [
          {
            id: 1,
            name: "Unknown V1",
            provider: "anthropic",
            groupName: "G1",
            primaryModel: "",
            health: "unknown",
            primaryLatencyMs: null,
            primaryPingLatencyMs: null,
            availability7d: 0,
            healthReason: null,
            extraModels: [],
            timeline: [],
            todayCacheRate: null,
            degradationCheckEnabled: false,
            degradationLastCheckedAt: null,
          },
        ],
      }).overallHealth,
    ).toBe("unknown");
  });

  it("merges duplicate group health by severity, deduplicates V3 featured, and sorts V1 timeline by timestamp", () => {
    const v2 = buildOverviewFromV2({
      groupBy: "platform_group",
      coverage: {
        requestedStart: "2026-11-26T00:00:00Z",
        requestedEnd: null,
        coverageStart: null,
        dataThrough: "2026-11-26T01:30:00Z",
        coverageComplete: true,
        bucketSeconds: 300,
        bootstrap: null,
      },
      items: [
        {
          platform: "anthropic",
          groupId: 3,
          groupName: "Claude",
          model: null,
          groupRateMultiplier: 1,
          metrics: {
            hasSamples: true,
            errorRate: 0,
            successRate: 1,
            cacheRate: 0,
            rpm: 0,
            tpm: 0,
            ttft: null,
            duration: null,
          },
          health: {
            health: "ok",
            errorRateHealth: "ok",
            ttftHealth: "ok",
            cacheHealth: "unknown",
            errorRateScore: null,
            ttftScore: null,
            cacheScore: null,
            score: 100,
            minimumSample: 1,
          },
          buckets: [],
          sampleBuckets: [],
          candyChecks: [],
        },
        {
          platform: "openai",
          groupId: 3,
          groupName: "Claude",
          model: null,
          groupRateMultiplier: 1,
          metrics: {
            hasSamples: true,
            errorRate: 0.5,
            successRate: 0.5,
            cacheRate: 0,
            rpm: 0,
            tpm: 0,
            ttft: null,
            duration: null,
          },
          health: {
            health: "down",
            errorRateHealth: "down",
            ttftHealth: "ok",
            cacheHealth: "unknown",
            errorRateScore: null,
            ttftScore: null,
            cacheScore: null,
            score: 20,
            minimumSample: 1,
          },
          buckets: [],
          sampleBuckets: [],
          candyChecks: [],
        },
      ],
    });
    expect(v2.byGroupId.get(3)).toBe("down");
    expect(v2.byGroupName.get("claude")).toBe("down");

    const sharedComp = {
      id: 10,
      name: "Shared API",
      description: null,
      model: "claude-sonnet-4",
      models: ["claude-sonnet-4"],
      multiplier: 1,
      health: "degraded" as const,
      availability: 98,
      lastDataAt: null,
      cells: [],
      groupId: 10,
    };
    const featuredOnly = {
      ...sharedComp,
      id: 11,
      name: "Featured Only",
      health: "ok" as const,
      groupId: 11,
    };
    const v3Dup = buildOverviewFromV3({
      generatedAt: "2026-11-26T01:30:00Z",
      intervalMinutes: 5,
      cellCount: 10,
      availabilityRange: "7d",
      availabilitySince: null,
      downErrorRate: 0.2,
      degradedErrorRate: 0.05,
      degradedTtftMs: 10000,
      minRequests: 1,
      dataThrough: "2026-11-26T01:30:00Z",
      footerNote: "",
      window: { start: "", end: "", latest: true, hasOlder: false },
      featured: sharedComp,
      openIncidents: 0,
      idleProbe: false,
      categories: [
        {
          id: 1,
          name: "Cat",
          description: null,
          availability: 99,
          components: [sharedComp],
        },
      ],
    });
    expect(v3Dup.totalCount).toBe(1);

    const v3WithExtra = buildOverviewFromV3({
      generatedAt: "2026-11-26T01:30:00Z",
      intervalMinutes: 5,
      cellCount: 10,
      availabilityRange: "7d",
      availabilitySince: null,
      downErrorRate: 0.2,
      degradedErrorRate: 0.05,
      degradedTtftMs: 10000,
      minRequests: 1,
      dataThrough: "2026-11-26T01:30:00Z",
      footerNote: "",
      window: { start: "", end: "", latest: true, hasOlder: false },
      featured: featuredOnly,
      openIncidents: 0,
      idleProbe: false,
      categories: [
        {
          id: 1,
          name: "Cat",
          description: null,
          availability: 99,
          components: [sharedComp],
        },
      ],
    });
    expect(v3WithExtra.totalCount).toBe(2);
    expect(v3WithExtra.byGroupId.get(11)).toBe("ok");

    // "12:00:00-05:00" = 17:00Z，晚于 "16:00:00Z"（字典序相反）
    const v1 = buildOverviewFromV1({
      items: [
        {
          id: 1,
          name: "TZ Test",
          provider: "anthropic",
          groupName: "Main",
          primaryModel: "",
          health: "ok",
          primaryLatencyMs: 100,
          primaryPingLatencyMs: null,
          availability7d: 100,
          healthReason: null,
          extraModels: [],
          timeline: [
            {
              status: "operational",
              checkedAt: "2026-11-26T16:00:00Z",
              health: "ok",
              rawStatus: "operational",
              healthReason: null,
              latencyMs: 100,
              pingLatencyMs: null,
            },
            {
              status: "operational",
              checkedAt: "2026-11-26T12:00:00-05:00",
              health: "ok",
              rawStatus: "operational",
              healthReason: null,
              latencyMs: 120,
              pingLatencyMs: null,
            },
          ],
          todayCacheRate: null,
          degradationCheckEnabled: false,
          degradationLastCheckedAt: null,
        },
      ],
    });
    expect(v1.dataThrough).toBe("2026-11-26T12:00:00-05:00");
  });
});
