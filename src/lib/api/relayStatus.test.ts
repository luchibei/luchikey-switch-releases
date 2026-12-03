import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { statusApi } from "./relayStatus";

beforeEach(() => invoke.mockReset());

/** 网关 GET /pelican-showcase 的真实形状（334db3191 PelicanShowcaseView） */
const PELICAN_VIEW = {
  enabled: true,
  api_enabled: true,
  max_items: 20,
  retention_days: 7,
  groups: [
    {
      id: 3,
      name: "示例分组",
      platform: "openai",
      items: [
        {
          id: 7,
          group_id: 3,
          model_id: "gpt-5.2",
          reasoning_effort: "high",
          latency_ms: 1200,
          generated_at: "2026-11-30T12:00:00Z",
        },
      ],
    },
    { id: 4, name: "空分组", platform: "anthropic", items: [] },
  ],
};

const COVERAGE = {
  requested_start: "2026-11-30T00:00:00Z",
  requested_end: "2026-12-01T00:00:00Z",
  coverage_start: "2026-11-30T00:00:00Z",
  data_through: "2026-11-30T23:55:00Z",
  computed_at: "2026-11-30T23:56:00Z",
  aggregation_lag_seconds: 60,
  coverage_complete: true,
  bucket_seconds: 3600,
};

const METRIC = {
  has_samples: true,
  success_requests: 0,
  error_requests: 0,
  request_count: 0,
  rpm: 0,
  tpm: 0,
  error_rate: 0.02,
  success_rate: 0.98,
  cache_rate: 0.61,
  ttft: {
    sample_count: 0,
    p50_ms: 900,
    p90_ms: 2100,
    p95_ms: 2600,
    avg_ms: 1000,
  },
};

const HEALTH = {
  overall: "healthy",
  error_rate: "healthy",
  ttft: "warning",
  cache: "healthy",
  minimum_sample: 20,
};

describe("statusApi.pelicanList", () => {
  it("reads the gateway's grouped showcase shape", async () => {
    invoke.mockResolvedValueOnce(PELICAN_VIEW);
    const data = await statusApi.pelicanList();
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "pelican.list",
      args: null,
    });
    expect(data).toEqual({
      enabled: true,
      maxItems: 20,
      retentionDays: 7,
      groups: [
        {
          id: 3,
          name: "示例分组",
          platform: "openai",
          items: [
            {
              id: 7,
              groupId: 3,
              model: "gpt-5.2",
              reasoningEffort: "high",
              latencyMs: 1200,
              generatedAt: "2026-11-30T12:00:00Z",
            },
          ],
        },
        { id: 4, name: "空分组", platform: "anthropic", items: [] },
      ],
    });
  });

  it("reads a closed gallery (enabled=false, groups null)", async () => {
    invoke.mockResolvedValueOnce({
      enabled: false,
      max_items: 0,
      retention_days: 0,
      groups: null,
    });
    const data = await statusApi.pelicanList();
    expect(data.enabled).toBe(false);
    expect(data.groups).toEqual([]);
  });
});

describe("statusApi V2 range endpoints", () => {
  it("asks the snapshot for the chosen range and keeps cache rate and latency", async () => {
    invoke.mockResolvedValueOnce({
      config: { enabled: true },
      coverage: COVERAGE,
      metrics: METRIC,
      health: HEALTH,
      trend: [],
    });
    const data = await statusApi.v2Snapshot("24h");
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "monitor.v2Snapshot",
      args: { query: { range: "24h" } },
    });
    expect(data.metrics.cacheRate).toBe(0.61);
    expect(data.metrics.ttft).toEqual({ p50Ms: 900, p90Ms: 2100, avgMs: 1000 });
    expect(data.health.ttftHealth).toBe("degraded");
    expect(data.coverage.bucketSeconds).toBe(3600);
  });

  it("reads per-model rows for the range", async () => {
    invoke.mockResolvedValueOnce({
      coverage: COVERAGE,
      items: [
        {
          platform: "openai",
          model: "gpt-5.2",
          metrics: METRIC,
          health: HEALTH,
        },
      ],
    });
    const data = await statusApi.v2Models("7d");
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "monitor.v2Models",
      args: { query: { range: "7d" } },
    });
    expect(data.items).toHaveLength(1);
    expect(data.items[0]).toMatchObject({
      platform: "openai",
      model: "gpt-5.2",
      metrics: { cacheRate: 0.61, errorRate: 0.02 },
      health: { health: "ok" },
    });
  });

  it("reads the error mix for the range", async () => {
    invoke.mockResolvedValueOnce({
      coverage: COVERAGE,
      items: [
        { category: "timeout", count: 0, rate: 0.4, ignored: false },
        { category: "client_cancelled", count: 0, rate: 0.1, ignored: true },
      ],
    });
    const data = await statusApi.v2Errors("30d");
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "monitor.v2Errors",
      args: { query: { range: "30d" } },
    });
    expect(data.items).toEqual([
      { category: "timeout", rate: 0.4, ignored: false },
      { category: "client_cancelled", rate: 0.1, ignored: true },
    ]);
  });
});
