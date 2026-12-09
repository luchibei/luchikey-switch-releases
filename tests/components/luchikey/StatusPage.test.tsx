import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { StatusPage } from "@/components/luchikey/status/StatusPage";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke,
}));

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

describe("StatusPage V2 mode", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_account_status") {
          return {
            signedIn: true,
            remembered: true,
            twoFactorPending: false,
            host: "sub2api.luchikey.com",
            user: { id: 1, email: "user@example.com", username: "" },
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "settings.public") {
          return {
            channel_monitor_enabled: true,
            channel_monitor_mode: "v2",
            pelican_showcase_enabled: true,
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "monitor.v2Matrix") {
          return {
            group_by: "platform_group",
            coverage: {
              requested_start: "2026-11-26T00:00:00Z",
              data_through: "2026-11-26T01:30:00Z",
              coverage_complete: true,
              bucket_seconds: 300,
            },
            items: [
              {
                platform: "anthropic",
                group_id: 3,
                group_name: "Claude 标准",
                group_rate_multiplier: 1,
                metrics: {
                  has_samples: true,
                  error_rate: 0.01,
                  success_rate: 0.99,
                  cache_rate: 0.4,
                  ttft: { p50_ms: 820 },
                },
                health: {
                  overall: "healthy",
                  error_rate: "healthy",
                  ttft: "healthy",
                  minimum_sample: 1,
                },
                buckets: [
                  {
                    bucket_start: "2026-11-26T01:25:00Z",
                    metrics: {
                      has_samples: true,
                      error_rate: 0,
                      success_rate: 1,
                      cache_rate: 0.4,
                      ttft: { p50_ms: 800 },
                    },
                    health: {
                      overall: "healthy",
                      error_rate: "healthy",
                      ttft: "healthy",
                      minimum_sample: 1,
                    },
                  },
                ],
                candy_checks: [],
              },
            ],
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "pelican.list") {
          return {
            enabled: true,
            max_items: 20,
            retention_days: 7,
            groups: [],
          };
        }
        return null;
      },
    );
  });

  it("renders V2 platform groups and Pelican browser link without embedding HTML", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={client}>
        <StatusPage />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Claude 标准")).toHaveAttribute(
        "title",
        "Claude 标准",
      );
    });
    expect(screen.getByText("倍率 1×")).toBeInTheDocument();
    expect(
      // 作品改在应用的鹈鹕测智页里看（Pelican 页），摘要只给入口
      screen.getByRole("button", { name: /View all works|查看全部作品/ }),
    ).toBeInTheDocument();
  });

  it("renders V2 candyChecks latest correct verdict as passing", async () => {
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_account_status") {
          return {
            signedIn: true,
            remembered: true,
            twoFactorPending: false,
            host: "sub2api.luchikey.com",
            user: { id: 1, email: "user@example.com", username: "" },
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "settings.public") {
          return {
            channel_monitor_enabled: true,
            channel_monitor_mode: "v2",
            pelican_showcase_enabled: false,
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "monitor.v2Matrix") {
          return {
            group_by: "platform_group",
            coverage: {
              requested_start: "2026-11-26T00:00:00Z",
              data_through: "2026-11-26T01:30:00Z",
              coverage_complete: true,
              bucket_seconds: 300,
            },
            items: [
              {
                platform: "anthropic",
                group_id: 3,
                group_name: "Claude 标准",
                group_rate_multiplier: 1,
                metrics: {
                  has_samples: true,
                  error_rate: 0.01,
                  success_rate: 0.99,
                  cache_rate: 0.4,
                  ttft: { p50_ms: 820 },
                },
                health: {
                  overall: "healthy",
                  error_rate: "healthy",
                  ttft: "healthy",
                  minimum_sample: 1,
                },
                buckets: [],
                candy_checks: [
                  {
                    model: "claude-sonnet-4-5",
                    reasoning_effort: "medium",
                    interval_minutes: 30,
                    history_limit: 5,
                    results: [
                      {
                        checked_at: "2026-11-26T01:00:00Z",
                        verdict: "incorrect",
                        latency_ms: 900,
                      },
                      {
                        checked_at: "2026-11-26T01:25:00Z",
                        verdict: "correct",
                        latency_ms: 750,
                      },
                    ],
                  },
                ],
              },
            ],
          };
        }
        return null;
      },
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <StatusPage />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByText("测智 claude-sonnet-4-5 正常"),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText(/未通过/)).toBeNull();
  });

  it("formats V3 cell successRate as percentage and retries V1 load errors", async () => {
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_account_status") {
          return {
            signedIn: true,
            remembered: true,
            twoFactorPending: false,
            host: "sub2api.luchikey.com",
            user: { id: 1, email: "user@example.com", username: "" },
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "settings.public") {
          return {
            channel_monitor_enabled: true,
            channel_monitor_mode: "v3",
            pelican_showcase_enabled: false,
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "monitor.v3Status") {
          return {
            generated_at: "2026-11-26T01:30:00Z",
            interval_minutes: 5,
            cells: 1,
            availability_range: "7d",
            down_error_rate: 0.2,
            degraded_error_rate: 0.05,
            degraded_ttft_ms: 10000,
            min_requests: 1,
            data_through: "2026-11-26T01:30:00Z",
            footer_note: "",
            window: { start: "", end: "", latest: true, has_older: false },
            featured: null,
            open_incidents: 0,
            idle_probe: false,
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
                    status: "operational",
                    availability: 99.5,
                    last_data_at: null,
                    group_id: 3,
                    cells: [
                      {
                        start: "2026-11-26T01:25:00Z",
                        status: "operational",
                        success_rate: 0.995,
                        ttft_p50_ms: 320,
                        probed: false,
                      },
                    ],
                  },
                ],
              },
            ],
          };
        }
        return null;
      },
    );

    const v3Client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { unmount } = render(
      <QueryClientProvider client={v3Client}>
        <StatusPage />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByRole("button", {
        name: /成功率 99\.5% · 首 Token 中位数 ≤ 0\.32s/,
      }),
    ).toBeInTheDocument();
    unmount();

    let v1Attempts = 0;
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_account_status") {
          return {
            signedIn: true,
            remembered: true,
            twoFactorPending: false,
            host: "sub2api.luchikey.com",
            user: { id: 1, email: "user@example.com", username: "" },
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "settings.public") {
          return {
            channel_monitor_enabled: true,
            channel_monitor_mode: "v1",
            pelican_showcase_enabled: false,
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "monitor.v1List") {
          v1Attempts += 1;
          if (v1Attempts === 1) {
            throw new Error("gateway temporarily unreachable");
          }
          return {
            items: [
              {
                id: 7,
                name: "Claude V1",
                provider: "anthropic",
                group_name: "Claude",
                primary_model: "claude-sonnet-4",
                primary_status: "operational",
                availability_7d: 99.8,
                extra_models: [],
                timeline: [],
              },
            ],
          };
        }
        return null;
      },
    );

    const v1Client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={v1Client}>
        <StatusPage />
      </QueryClientProvider>,
    );

    const retry = await screen.findByRole("button", { name: /重试|Retry/ });
    fireEvent.click(retry);

    await waitFor(() => {
      expect(screen.getByText("Claude V1")).toBeInTheDocument();
    });
  });

  it("renders featured V3 component and falls back empty V2 group name to platform name", async () => {
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_account_status") {
          return {
            signedIn: true,
            remembered: true,
            twoFactorPending: false,
            host: "sub2api.luchikey.com",
            user: { id: 1, email: "user@example.com", username: "" },
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "settings.public") {
          return {
            channel_monitor_enabled: true,
            channel_monitor_mode: "v3",
            pelican_showcase_enabled: false,
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "monitor.v3Status") {
          return {
            generated_at: "2026-11-26T01:30:00Z",
            interval_minutes: 5,
            cells: 1,
            availability_range: "7d",
            data_through: "2026-11-26T01:30:00Z",
            footer_note: "",
            window: {
              start: "2026-11-26T00:00:00Z",
              end: "2026-11-26T01:30:00Z",
              latest: true,
              has_older: false,
            },
            featured: {
              id: 99,
              name: "核心主链路",
              status: "operational",
              availability: 99.9,
              cells: [],
            },
            open_incidents: 0,
            idle_probe: false,
            categories: [],
          };
        }
        return null;
      },
    );

    const v3Client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { unmount } = render(
      <QueryClientProvider client={v3Client}>
        <StatusPage />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("核心主链路")).toBeInTheDocument();
    unmount();

    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_account_status") {
          return {
            signedIn: true,
            remembered: true,
            twoFactorPending: false,
            host: "sub2api.luchikey.com",
            user: { id: 1, email: "user@example.com", username: "" },
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "settings.public") {
          return {
            channel_monitor_enabled: true,
            channel_monitor_mode: "v2",
            pelican_showcase_enabled: false,
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "monitor.v2Matrix") {
          return {
            group_by: "platform_group",
            coverage: {
              requested_start: "2026-11-26T00:00:00Z",
              data_through: "2026-11-26T01:30:00Z",
              coverage_complete: true,
              bucket_seconds: 300,
            },
            items: [
              {
                platform: "anthropic",
                // 分组没有名字时卡片用平台名（没有分组 id 的行会被丢掉，同网页）
                group_id: 7,
                group_name: "",
                group_rate_multiplier: null,
                metrics: {
                  has_samples: true,
                  error_rate: 0.5,
                  success_rate: 0.5,
                  cache_rate: 0,
                },
                health: {
                  overall: "down",
                  error_rate: "down",
                  ttft: "healthy",
                  minimum_sample: 1,
                },
                buckets: [],
                candy_checks: [],
              },
            ],
          };
        }
        return null;
      },
    );

    const v2Client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={v2Client}>
        <StatusPage />
      </QueryClientProvider>,
    );

    expect(
      (await screen.findAllByText("Anthropic")).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("renders settings load error with retry action when settings.public fails", async () => {
    let shouldFail = true;
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_account_status") {
          return {
            signedIn: true,
            remembered: true,
            twoFactorPending: false,
            host: "sub2api.luchikey.com",
            user: { id: 1, email: "user@example.com", username: "" },
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "settings.public") {
          if (shouldFail) {
            throw new Error("settings unavailable");
          }
          return {
            channel_monitor_enabled: false,
            channel_monitor_mode: "v2",
            pelican_showcase_enabled: false,
          };
        }
        return null;
      },
    );

    const errClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={errClient}>
        <StatusPage />
      </QueryClientProvider>,
    );

    const retryBtn = await screen.findByRole("button", { name: "重试" });
    shouldFail = false;
    fireEvent.click(retryBtn);

    expect(
      await screen.findByText("站点当前未开启服务状态监控"),
    ).toBeInTheDocument();
  });

  it("shows stale warning badge and retry alert when cached overview refetch fails", async () => {
    let failMatrix = false;
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { endpoint?: string }) => {
        if (cmd === "relay_account_status") {
          return {
            signedIn: true,
            remembered: true,
            twoFactorPending: false,
            host: "sub2api.luchikey.com",
            user: { id: 1, email: "user@example.com", username: "" },
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "settings.public") {
          return {
            channel_monitor_enabled: true,
            channel_monitor_mode: "v2",
            pelican_showcase_enabled: false,
          };
        }
        if (cmd === "relay_call" && args?.endpoint === "monitor.v2Matrix") {
          if (failMatrix) {
            throw new Error("gateway timeout");
          }
          return {
            group_by: "platform_group",
            coverage: {
              requested_start: "2026-11-26T00:00:00Z",
              data_through: "2026-11-26T01:30:00Z",
              coverage_complete: true,
              bucket_seconds: 300,
            },
            items: [
              {
                platform: "anthropic",
                group_id: 3,
                group_name: "Claude 标准",
                group_rate_multiplier: 1,
                metrics: {
                  has_samples: true,
                  error_rate: 0,
                  success_rate: 1,
                  cache_rate: 0.4,
                  ttft: { p50_ms: 500 },
                },
                health: {
                  overall: "healthy",
                  error_rate: "healthy",
                  ttft: "healthy",
                  minimum_sample: 1,
                },
                buckets: [],
                candy_checks: [],
              },
            ],
          };
        }
        return null;
      },
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <StatusPage />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("全部渠道运行正常")).toBeInTheDocument();

    failMatrix = true;
    await client.invalidateQueries({
      queryKey: ["luchikey-relay", "channel-status"],
    });

    expect(
      await screen.findByText("刷新失败 · 数据可能已过期"),
    ).toBeInTheDocument();
    expect(screen.getByText(/暂时连不上 LuchiKey/)).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: "重试" }).length,
    ).toBeGreaterThan(0);
  });
});
