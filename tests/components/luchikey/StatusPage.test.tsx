import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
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
          return { items: [] };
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
      expect(screen.getByText("Claude 标准")).toBeInTheDocument();
    });
    expect(screen.getByText("×1")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Open showcase|在浏览器中查看作品/ }),
    ).toBeInTheDocument();
  });
});
