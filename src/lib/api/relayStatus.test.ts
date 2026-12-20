import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { statusApi } from "./relayStatus";

beforeEach(() => invoke.mockReset());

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
    expect(data.metrics.ttft).toEqual({
      p50Ms: 900,
      p90Ms: 2100,
      p95Ms: 2600,
      avgMs: 1000,
    });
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

  it("reads the user ranking with filters and drops identities", async () => {
    invoke.mockResolvedValueOnce({
      coverage: COVERAGE,
      items: [
        {
          rank: 1,
          display_label: "Other user #1",
          is_self: false,
          can_drilldown: false,
          metrics: METRIC,
        },
        {
          user_id: 42,
          email: "me@example.com",
          username: "me",
          rank: 0,
          display_label: "Me",
          is_self: true,
          can_drilldown: true,
          metrics: { ...METRIC, has_samples: false },
        },
      ],
    });
    const data = await statusApi.v2Users("24h", {
      platforms: ["openai"],
      groupIds: [5],
      models: [],
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "monitor.v2Users",
      args: { query: { range: "24h", platform: "openai", group_id: "5" } },
    });
    expect(data.items.map((u) => [u.rank, u.displayLabel, u.isSelf])).toEqual([
      [1, "Other user #1", false],
      [0, "Me", true],
    ]);
    expect(data.items[1].metrics.hasSamples).toBe(false);
    const serialized = JSON.stringify(data);
    expect(serialized).not.toContain("me@example.com");
    expect(serialized).not.toContain("user_id");
    expect(serialized).not.toContain("drilldown");
  });

  it("reads a hidden ranking (zero coverage, no items) as an empty list", async () => {
    invoke.mockResolvedValueOnce({
      coverage: {
        requested_start: "0001-01-01T00:00:00Z",
        requested_end: "0001-01-01T00:00:00Z",
        coverage_start: "0001-01-01T00:00:00Z",
        data_through: "0001-01-01T00:00:00Z",
        coverage_complete: false,
        bucket_seconds: 0,
      },
      items: [],
    });
    const data = await statusApi.v2Users("90m");
    expect(data.items).toEqual([]);
  });
});

describe("statusApi V2 analysis fields and filters", () => {
  it("keeps trend, refresh interval, throughput, p95, duration and the four health scores", async () => {
    invoke.mockResolvedValueOnce({
      config: { refresh_interval_seconds: 60, group_ids: [1, 2] },
      coverage: {
        ...COVERAGE,
        bootstrap: { active: true, progress_percent: 41 },
      },
      metrics: {
        ...METRIC,
        rpm: 12.5,
        tpm: 600,
        duration: { p50_ms: 3000, p90_ms: 9000, p95_ms: null, avg_ms: 4000 },
      },
      health: {
        ...HEALTH,
        cache: "critical",
        score: 85,
        error_rate_score: 90,
        ttft_score: 60,
        cache_score: 30,
      },
      trend: [
        {
          bucket_start: "2026-11-30T00:00:00Z",
          metrics: METRIC,
          health: HEALTH,
        },
      ],
    });
    const data = await statusApi.v2Snapshot("24h");
    expect(data.config).toEqual({ refreshIntervalSeconds: 60 });
    expect(data.coverage.coverageStart).toBe("2026-11-30T00:00:00Z");
    expect(data.coverage.bootstrap).toEqual({
      active: true,
      progressPercent: 41,
    });
    expect(data.metrics).toMatchObject({ rpm: 12.5, tpm: 600 });
    expect(data.metrics.duration).toEqual({
      p50Ms: 3000,
      p90Ms: 9000,
      p95Ms: null,
      avgMs: 4000,
    });
    expect(data.health).toMatchObject({
      cacheHealth: "down",
      score: 85,
      errorRateScore: 90,
      ttftScore: 60,
      cacheScore: 30,
    });
    expect(data.trend).toHaveLength(1);
    expect(data.trend[0].bucketStart).toBe("2026-11-30T00:00:00Z");
  });

  it("falls back to defaults when the new fields are missing or null", async () => {
    invoke.mockResolvedValueOnce({
      config: null,
      coverage: COVERAGE,
      metrics: {
        has_samples: true,
        error_rate: 0.1,
        ttft: null,
        duration: null,
      },
      health: { overall: "healthy" },
      trend: null,
    });
    const data = await statusApi.v2Snapshot("90m");
    expect(data.config).toEqual({ refreshIntervalSeconds: null });
    expect(data.trend).toEqual([]);
    expect(data.metrics).toMatchObject({
      rpm: 0,
      tpm: 0,
      ttft: null,
      duration: null,
    });
    expect(data.health).toMatchObject({
      cacheHealth: "unknown",
      score: null,
      errorRateScore: null,
      ttftScore: null,
      cacheScore: null,
    });
  });

  it("sends each filter dimension once, de-duplicated, sorted and comma-joined", async () => {
    invoke.mockResolvedValueOnce({
      coverage: COVERAGE,
      metrics: METRIC,
      health: HEALTH,
    });
    await statusApi.v2Snapshot("24h", {
      platforms: ["openai", "anthropic", "openai"],
      groupIds: [5, 3],
      models: [],
    });
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "monitor.v2Snapshot",
      args: {
        query: { range: "24h", platform: "anthropic,openai", group_id: "3,5" },
      },
    });
  });

  it("reads the filter catalog and turns null lists into empty ones", async () => {
    invoke.mockResolvedValueOnce({
      platforms: [{ value: "openai", label: "OpenAI", request_count: 0 }],
      groups: [
        { id: 3, name: "默认分组", platform: "openai", request_count: 0 },
      ],
      models: null,
    });
    const data = await statusApi.v2Dimensions("7d");
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "monitor.v2Dimensions",
      args: { query: { range: "7d" } },
    });
    expect(data).toEqual({
      platforms: [{ value: "openai", label: "OpenAI" }],
      groups: [{ id: 3, name: "默认分组", platform: "openai" }],
      models: [],
    });
  });

  it("parses live V1 degradation checks with summary=1, succeeded->ok, and error_message (P1-2)", async () => {
    invoke.mockResolvedValueOnce({
      items: [
        {
          id: 101,
          model: "claude-sonnet-4-6",
          status: "succeeded",
          latency_ms: 820,
          checked_at: "2026-12-20T10:00:00Z",
          response_bytes: 2048,
          question: { id: 7, title: "Pelican SVG" },
        },
        {
          id: 102,
          model: "gpt-5.2",
          status: "failed",
          error_message: "upstream 502 bad gateway",
          latency_ms: 3100,
          checked_at: "2026-12-20T09:50:00Z",
        },
      ],
    });
    const data = await statusApi.v1DegradationChecks(12);
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "monitor.v1DegradationChecks",
      args: { path: { id: "12" }, query: { summary: "1" } },
    });
    expect(data.items).toHaveLength(2);
    expect(data.items[0]).toMatchObject({
      id: 101,
      status: "succeeded",
      health: "ok",
      questionTitle: "Pelican SVG",
      responseBytes: 2048,
    });
    expect(data.items[1]).toMatchObject({
      id: 102,
      status: "failed",
      health: "down",
      errorMessage: "upstream 502 bad gateway",
      message: "upstream 502 bad gateway",
    });
  });
});
