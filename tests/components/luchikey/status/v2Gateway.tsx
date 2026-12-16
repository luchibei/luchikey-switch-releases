import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { Mock } from "vitest";
import { StatusPage } from "@/components/luchikey/status/StatusPage";

/**
 * V2 分析视图测试共用的假网关：按 relay_call 的 endpoint 分支，形状照网关 334db3191
 * （普通用户视角：请求量清零）。各用例用 `overrides` 换掉某个接口的回应。
 */

export type CallArgs = {
  endpoint?: string;
  args?: { query?: Record<string, string> };
};

type Handler = (query: Record<string, string>) => unknown;

export const metric = (overrides: Record<string, unknown> = {}) => ({
  has_samples: true,
  request_count: 0,
  rpm: 30,
  tpm: 600,
  error_rate: 0.01,
  success_rate: 0.99,
  cache_rate: 0.4,
  ttft: { p50_ms: 820, p90_ms: 2400, p95_ms: 3100, avg_ms: 1200 },
  duration: { p50_ms: 3000, p90_ms: 6000, p95_ms: 7000, avg_ms: 3500 },
  ...overrides,
});

export const health = (overrides: Record<string, unknown> = {}) => ({
  overall: "healthy",
  error_rate: "healthy",
  ttft: "healthy",
  cache: "healthy",
  score: 92,
  error_rate_score: 95,
  ttft_score: 88,
  cache_score: 80,
  minimum_sample: 1,
  ...overrides,
});

export const coverage = (
  bucketSeconds = 300,
  overrides: Record<string, unknown> = {},
) => ({
  requested_start: "2026-12-03T08:30:00Z",
  requested_end: "2026-12-03T10:00:00Z",
  coverage_start: "2026-12-03T08:30:00Z",
  data_through: "2026-12-03T10:05:00Z",
  coverage_complete: true,
  bucket_seconds: bucketSeconds,
  ...overrides,
});

export const bucket = (
  start: string,
  metricOverrides: Record<string, unknown> = {},
  healthOverrides: Record<string, unknown> = {},
) => ({
  bucket_start: start,
  metrics: metric(metricOverrides),
  health: health(healthOverrides),
});

export const matrixRow = (overrides: Record<string, unknown> = {}) => ({
  platform: "anthropic",
  group_id: 3,
  group_name: "实时分组",
  group_rate_multiplier: 1,
  metrics: metric(),
  health: health(),
  buckets: [],
  candy_checks: [],
  ...overrides,
});

export const snapshot = (overrides: Record<string, unknown> = {}) => ({
  config: { refresh_interval_seconds: 300 },
  coverage: coverage(300),
  metrics: metric({ cache_rate: 0.55 }),
  health: health(),
  trend: [],
  ...overrides,
});

export const DIMENSIONS = {
  platforms: [
    { value: "anthropic", label: "Anthropic", request_count: 0 },
    { value: "openai", label: "OpenAI", request_count: 0 },
  ],
  groups: [
    { id: 3, name: "Claude 默认", platform: "anthropic", request_count: 0 },
    { id: 5, name: "GPT 默认", platform: "openai", request_count: 0 },
  ],
  models: [
    {
      value: "gpt-5.2-codex",
      label: "gpt-5.2-codex",
      platform: "openai",
      request_count: 0,
    },
    {
      value: "claude-sonnet-4-5",
      label: "claude-sonnet-4-5",
      platform: "anthropic",
      request_count: 0,
    },
    {
      value: "__other__",
      label: "Other models",
      platform: "openai",
      request_count: 0,
    },
  ],
};

export interface GatewayOptions {
  settings?: Record<string, unknown>;
  overrides?: Partial<Record<string, Handler>>;
}

const DEFAULTS: Record<string, Handler> = {
  "monitor.v2Matrix": () => ({
    group_by: "platform_group",
    coverage: coverage(300),
    items: [matrixRow()],
  }),
  "monitor.v2Snapshot": () => snapshot(),
  "monitor.v2Dimensions": () => DIMENSIONS,
  "monitor.v2Models": () => ({
    coverage: coverage(300),
    items: [
      {
        platform: "openai",
        model: "gpt-5.2-codex",
        metrics: metric({ cache_rate: 0.731 }),
        health: health(),
      },
    ],
  }),
  "monitor.v2Errors": () => ({ coverage: coverage(300), items: [] }),
  // 普通用户视角：别人匿名成 Other user #N，本人是 Me（没上榜时 rank=0、附在末尾）
  "monitor.v2Users": () => ({
    coverage: coverage(300),
    items: [
      {
        rank: 1,
        display_label: "Other user #1",
        is_self: false,
        can_drilldown: false,
        metrics: metric(),
      },
      {
        rank: 2,
        display_label: "Other user #2",
        is_self: false,
        can_drilldown: false,
        metrics: metric({ error_rate: 0.05 }),
      },
      {
        user_id: 1,
        rank: 0,
        display_label: "Me",
        is_self: true,
        can_drilldown: true,
        metrics: metric({ has_samples: false }),
      },
    ],
  }),
  "pelican.list": () => ({ enabled: false, groups: [] }),
};

export function createGateway({
  settings = {},
  overrides = {},
}: GatewayOptions = {}) {
  return async (cmd: string, args?: CallArgs) => {
    if (cmd === "relay_account_status") {
      return {
        signedIn: true,
        remembered: true,
        twoFactorPending: false,
        host: "sub2api.luchikey.com",
        user: { id: 1, email: "user@example.com", username: "" },
      };
    }
    if (cmd !== "relay_call") return null;
    const endpoint = args?.endpoint ?? "";
    if (endpoint === "settings.public") {
      return {
        channel_monitor_enabled: true,
        channel_monitor_mode: "v2",
        pelican_showcase_enabled: false,
        ...settings,
      };
    }
    const handler = overrides[endpoint] ?? DEFAULTS[endpoint];
    return handler ? handler(args?.args?.query ?? {}) : null;
  };
}

export function renderStatusPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <StatusPage />
    </QueryClientProvider>,
  );
  return { ...view, client };
}

export function queriesTo(mockInvoke: Mock, endpoint: string) {
  return mockInvoke.mock.calls
    .filter(
      ([cmd, args]) =>
        cmd === "relay_call" && (args as CallArgs)?.endpoint === endpoint,
    )
    .map(([, args]) => (args as CallArgs).args?.query ?? {});
}
