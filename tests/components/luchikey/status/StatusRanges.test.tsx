import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { StatusPage } from "@/components/luchikey/status/StatusPage";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: true,
    openLogin: vi.fn(),
    reportError: vi.fn(),
  }),
  useOptionalRelayAccount: () => ({
    signedIn: true,
    status: {
      signedIn: true,
      host: "sub2api.luchikey.com",
      effectiveOrigin: "https://sub2api.luchikey.com",
    },
  }),
}));

type CallArgs = {
  endpoint?: string;
  args?: { query?: Record<string, string> };
};

const metric = (cacheRate: number) => ({
  has_samples: true,
  error_rate: 0.01,
  success_rate: 0.99,
  cache_rate: cacheRate,
  ttft: { p50_ms: 820, p90_ms: 1900 },
});

const HEALTH = {
  overall: "healthy",
  error_rate: "healthy",
  ttft: "healthy",
  minimum_sample: 1,
};

const coverage = (bucketSeconds: number) => ({
  requested_start: "2026-11-26T00:00:00Z",
  data_through: "2026-11-26T01:30:00Z",
  coverage_complete: true,
  bucket_seconds: bucketSeconds,
});

const matrix = (
  groupName: string,
  cacheRate: number,
  bucketSeconds: number,
) => ({
  group_by: "platform_group",
  coverage: coverage(bucketSeconds),
  items: [
    {
      platform: "anthropic",
      group_id: 3,
      group_name: groupName,
      group_rate_multiplier: 1,
      metrics: metric(cacheRate),
      health: HEALTH,
      buckets: [],
      candy_checks: [],
    },
  ],
});

/** 网关 /pelican-showcase 的真实形状 */
const PELICAN = {
  enabled: true,
  max_items: 20,
  retention_days: 7,
  groups: [
    {
      id: 3,
      name: "鹈鹕分组",
      platform: "openai",
      items: [
        {
          id: 7,
          group_id: 3,
          model_id: "gpt-5.2",
          reasoning_effort: "high",
          latency_ms: 1500,
          generated_at: "2026-11-26T01:00:00Z",
        },
      ],
    },
  ],
};

function gateway(mode: "v1" | "v2") {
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
    const range = args?.args?.query?.range ?? "90m";
    switch (args?.endpoint) {
      case "settings.public":
        return {
          channel_monitor_enabled: true,
          channel_monitor_mode: mode,
          pelican_showcase_enabled: true,
        };
      case "monitor.v2Matrix":
        return range === "90m"
          ? matrix("实时分组", 0.4, 300)
          : matrix(`范围分组 ${range}`, 0.25, 3600);
      case "monitor.v2Snapshot":
        return {
          coverage: coverage(300),
          metrics: metric(0.55),
          health: HEALTH,
        };
      case "monitor.v2Dimensions":
        return { platforms: [], groups: [], models: [] };
      case "monitor.v2Models":
        return {
          coverage: coverage(300),
          items: [
            {
              platform: "openai",
              model: "gpt-5.2-codex",
              metrics: metric(0.731),
              health: HEALTH,
            },
          ],
        };
      case "monitor.v1List":
        return {
          items: [
            {
              id: 9,
              name: "Claude V1",
              provider: "anthropic",
              group_name: "Claude",
              primary_model: "claude-sonnet-4-5",
              primary_status: "operational",
              availability_7d: 99.1,
              extra_models: [],
              timeline: [],
            },
          ],
        };
      case "monitor.v1Detail":
        return {
          id: 9,
          name: "Claude V1",
          provider: "anthropic",
          group_name: "Claude",
          models: [
            {
              model: "claude-sonnet-4-5",
              latest_status: "operational",
              availability_7d: 99.1,
              availability_15d: 97.5,
              availability_30d: 95.2,
            },
          ],
        };
      case "pelican.list":
        return PELICAN;
      default:
        return null;
    }
  };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <StatusPage />
    </QueryClientProvider>,
  );
}

const callsTo = (endpoint: string) =>
  mockInvoke.mock.calls.filter(
    ([cmd, args]) =>
      cmd === "relay_call" && (args as CallArgs)?.endpoint === endpoint,
  );

describe("StatusPage time ranges (V2)", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(gateway("v2"));
  });

  it("shows cache rate and switches the matrix and snapshot to the chosen range", async () => {
    renderPage();
    expect(await screen.findByText("实时分组")).toBeInTheDocument();
    expect(screen.getByText("缓存 40.0%")).toBeInTheDocument();
    expect(await screen.findByText("55.0%")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "24 小时" }));

    expect(await screen.findByText("范围分组 24h")).toBeInTheDocument();
    expect(screen.getByText("缓存 25.0%")).toBeInTheDocument();
    const matrixQueries = callsTo("monitor.v2Matrix").map(
      ([, args]) => (args as CallArgs).args?.query,
    );
    expect(matrixQueries).toContainEqual({
      range: "24h",
      group_by: "platform_group",
    });
    // 应用不画「最近样本」小格，任何矩阵请求都不带 recent_samples
    expect(matrixQueries.some((q) => q && "recent_samples" in q)).toBe(false);
    const snapshotRanges = callsTo("monitor.v2Snapshot").map(
      ([, args]) => (args as CallArgs).args?.query?.range,
    );
    expect(snapshotRanges).toEqual(expect.arrayContaining(["90m", "24h"]));
  });

  it("loads the per-model table only when that view is opened", async () => {
    renderPage();
    await screen.findByText("实时分组");
    expect(callsTo("monitor.v2Models")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "30 天" }));
    fireEvent.click(screen.getByRole("tab", { name: "按模型" }));

    expect(await screen.findByText("gpt-5.2-codex")).toBeInTheDocument();
    expect(screen.getByText("73.1%")).toBeInTheDocument();
    expect(
      callsTo("monitor.v2Models").map(([, args]) => (args as CallArgs).args),
    ).toEqual([{ query: { range: "30d" } }]);
  });

  it("lists Pelican works from the grouped gateway shape without loading HTML", async () => {
    renderPage();
    expect(await screen.findByText("鹈鹕分组")).toBeInTheDocument();
    expect(screen.getByText(/gpt-5\.2 · 高推理/)).toBeInTheDocument();
    expect(screen.getByText(/共 1 个作品/)).toBeInTheDocument();
    expect(document.querySelector("iframe")).toBeNull();
  });
});

describe("StatusPage availability window (V1)", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(gateway("v1"));
  });

  it("reads the 30-day availability from the monitor detail", async () => {
    renderPage();
    expect(await screen.findByText("可用率 99.1%")).toBeInTheDocument();
    expect(callsTo("monitor.v1Detail")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "30 天" }));

    expect(await screen.findByText("可用率 95.2%")).toBeInTheDocument();
    expect(callsTo("monitor.v1Detail")).toHaveLength(1);
  });
});
