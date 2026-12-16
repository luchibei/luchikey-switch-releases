import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { Mock } from "vitest";
import { StatusPage } from "@/components/luchikey/status/StatusPage";

/**
 * V3 测试共用的假网关：形状照网关 334db3191（普通用户视角：不给 group_id 和请求量）。
 * 最新窗口 01:00–01:30（6 格 × 5 分钟）；各用例用 `status` / `incidents` 换掉回应。
 */

export type CallArgs = {
  endpoint?: string;
  args?: { query?: Record<string, string> };
};

type Handler = (query: Record<string, string>) => unknown;

export const LIVE_START = "2026-11-26T01:00:00Z";
export const LIVE_END = "2026-11-26T01:30:00Z";

export const cell = (
  start: string,
  status = "operational",
  overrides: Record<string, unknown> = {},
) => ({
  start,
  status,
  success_rate: 0.99,
  ttft_p50_ms: 2000,
  top_error: null,
  probed: false,
  ...overrides,
});

/** 从 start 起连续 n 格（5 分钟一格），都给同一状态 */
export const cellsFrom = (start: string, n: number, status = "operational") =>
  Array.from({ length: n }, (_, idx) =>
    cell(new Date(Date.parse(start) + idx * 300_000).toISOString(), status),
  );

export const component = (overrides: Record<string, unknown> = {}) => ({
  id: 10,
  name: "Claude 标准",
  description: null,
  model: "claude-sonnet-4-5",
  multiplier: 1,
  status: "operational",
  availability: 99.5,
  last_data_at: null,
  cells: cellsFrom(LIVE_START, 6),
  ...overrides,
});

export const category = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  name: "Claude",
  description: null,
  availability: 99.5,
  components: [component()],
  ...overrides,
});

export const win = (
  start: string,
  end: string,
  latest = false,
  hasOlder = true,
) => ({ start, end, latest, has_older: hasOlder });

export const v3Status = (overrides: Record<string, unknown> = {}) => ({
  generated_at: "2026-11-26T01:29:00Z",
  interval_minutes: 5,
  cells: 6,
  availability_range: "7d",
  availability_since: "2026-11-19T01:30:00Z",
  down_error_rate: 0.2,
  degraded_error_rate: 0.05,
  degraded_ttft_ms: 10000,
  min_requests: 3,
  data_through: "2026-11-26T01:29:00Z",
  footer_note: "",
  window: win(LIVE_START, LIVE_END, true, true),
  featured: null,
  open_incidents: 0,
  idle_probe: false,
  categories: [category()],
  ...overrides,
});

export interface V3GatewayOptions {
  settings?: Record<string, unknown>;
  status?: Handler;
  incidents?: Handler;
}

export function createV3Gateway({
  settings = {},
  status = () => v3Status(),
  incidents = () => ({ total: 0, page: 1, page_size: 20, items: [] }),
}: V3GatewayOptions = {}) {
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
    const query = args?.args?.query ?? {};
    if (endpoint === "settings.public") {
      return {
        channel_monitor_enabled: true,
        channel_monitor_mode: "v3",
        pelican_showcase_enabled: false,
        ...settings,
      };
    }
    if (endpoint === "monitor.v3Status") return status(query);
    if (endpoint === "monitor.v3Incidents") return incidents(query);
    return null;
  };
}

export function renderV3Page() {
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

/** 换号等外部状态变了以后，用同一个 QueryClient 重新渲染 */
export function rerenderV3Page(view: ReturnType<typeof renderV3Page>) {
  view.rerender(
    <QueryClientProvider client={view.client}>
      <StatusPage />
    </QueryClientProvider>,
  );
}

export function callsTo(mockInvoke: Mock, endpoint: string) {
  return mockInvoke.mock.calls
    .filter(
      ([cmd, args]) =>
        cmd === "relay_call" && (args as CallArgs)?.endpoint === endpoint,
    )
    .map(([, args]) => (args as CallArgs).args?.query ?? {});
}

/** 带 end 的 monitor.v3Status 调用（不含 live 的无参轮询） */
export function endCalls(mockInvoke: Mock): string[] {
  return callsTo(mockInvoke, "monitor.v3Status")
    .map((q) => q.end)
    .filter((end): end is string => Boolean(end));
}
