import type { ComponentProps, ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UsageTab } from "@/tray-panel/UsageTab";
import type { Settings } from "@/types";
import { createTestQueryClient } from "../utils/testQueryClient";

const relayMocks = vi.hoisted(() => ({
  dashboard: vi.fn(),
  subscriptions: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi: {
    dashboard: relayMocks.dashboard,
  },
}));

vi.mock("@/tray-panel/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tray-panel/api")>()),
  trayPanelApi: {
    relaySubscriptionsSummary: relayMocks.subscriptions,
  },
}));

vi.mock("recharts", async (importOriginal) => {
  const recharts = await importOriginal<typeof import("recharts")>();
  return {
    ...recharts,
    // jsdom 不排版：给图表固定尺寸，才会真的画出柱子 / 面积
    ResponsiveContainer: (
      props: ComponentProps<typeof recharts.ResponsiveContainer>,
    ) => <recharts.ResponsiveContainer {...props} width={300} height={128} />,
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { resolvedLanguage: "en", language: "en" },
  }),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  usageApi: {
    getUsageFirstDate: vi.fn().mockResolvedValue(null),
    getUsageSummary: vi.fn().mockResolvedValue({
      totalRequests: 3,
      totalCost: "1.5",
      totalInputTokens: 100,
      totalOutputTokens: 50,
      totalCacheCreationTokens: 0,
      totalCacheReadTokens: 0,
      successRate: 1,
      realTotalTokens: 150,
      cacheHitRate: 0,
    }),
    getUsageTrends: vi.fn().mockImplementation(async (start: number) => [
      {
        date: new Date((start + 60) * 1000).toISOString(),
        requestCount: 3,
        totalCost: "1.5",
        totalTokens: 150,
        totalInputTokens: 100,
        totalOutputTokens: 50,
        totalCacheCreationTokens: 0,
        totalCacheReadTokens: 0,
      },
    ]),
  },
}));

function renderTab(settings: Partial<Settings>) {
  const client = createTestQueryClient();
  // 不让挂载时的重新拉取用 mock 后端的默认设置覆盖掉这里给的值
  client.setDefaultOptions({ queries: { retry: false, staleTime: Infinity } });
  client.setQueryData(["settings"], settings);
  return render(<UsageTab refreshKey={1} visible />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

describe("tray panel UsageTab", () => {
  beforeEach(() => {
    relayMocks.dashboard.mockReset();
    relayMocks.subscriptions.mockReset().mockResolvedValue([]);
  });

  it("draws bars when no chart style is saved", async () => {
    const { container } = renderTab({});
    await screen.findByText("usage.totalCost");
    expect(container.querySelector(".recharts-bar-rectangle")).not.toBeNull();
    expect(container.querySelector(".recharts-area")).toBeNull();
  });

  it("follows the area style picked in the main window's usage settings", async () => {
    const { container } = renderTab({
      usageDisplay: { trendChartType: "area" },
    });
    await screen.findByText("usage.totalCost");
    expect(container.querySelector(".recharts-area")).not.toBeNull();
    expect(container.querySelector(".recharts-bar-rectangle")).toBeNull();
  });

  it("shows amounts in the currency picked in the main window", async () => {
    renderTab({
      usageDisplay: { currency: "CNY", exchangeRates: { CNY: 7 } },
    });
    expect(await screen.findByText("¥10.50")).toBeInTheDocument();
  });

  it("renders a visible exhausted red track/fill when subscription remainingPercent is 0% (P2-6)", async () => {
    const client = createTestQueryClient();
    client.setDefaultOptions({
      queries: { retry: false, staleTime: Infinity },
    });
    client.setQueryData(["settings"], {});
    client.setQueryData(
      ["tray-panel-relay-dashboard", "u:1", "https://sub2api.luchikey.com"],
      {
        balance: 10,
        availableBalance: 10,
        activeTemporaryBalance: 0,
        temporaryBalanceExpiresAt: null,
        totalApiKeys: 1,
        activeApiKeys: 1,
        todayRequests: 5,
        todayActualCost: 1.2,
        totalActualCost: 12,
      },
    );
    client.setQueryData(
      ["tray-panel-relay-subscriptions", "u:1", "https://sub2api.luchikey.com"],
      [
        {
          id: 1,
          status: "active",
          groupId: 2,
          dailyUsageUsd: 10,
          weeklyUsageUsd: 10,
          monthlyUsageUsd: 10,
          dailyWindowStart: null,
          weeklyWindowStart: null,
          monthlyWindowStart: null,
          expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
          group: {
            id: 2,
            name: "Claude Pro",
            platform: "anthropic",
            dailyLimitUsd: 10,
            weeklyLimitUsd: 50,
            monthlyLimitUsd: 100,
          },
        },
      ],
    );
    render(
      <UsageTab
        refreshKey={1}
        visible
        luchikeySignedIn
        luchikeyUserId={1}
        luchikeyOrigin="https://sub2api.luchikey.com"
      />,
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    const bar = await screen.findByTestId("tray-relay-usage-sub-bar");
    expect(bar).toHaveAttribute("data-exhausted", "true");
    expect(bar.style.width).toBe("100%");
    expect(bar.className).toContain("bg-red-600");
    expect(bar.className).toContain("dark:bg-red-400");
    expect(screen.getByTestId("tray-relay-usage-sub-meter")).toHaveTextContent(
      "luchikey.shell.tray.subscriptionExhausted",
    );
  });

  it("surfaces inline error with Retry/Re-login on relayDashboard error and sessionExpired instead of hiding Relay card (TP-M3-14 / TP-M3-15 / UX-11)", async () => {
    relayMocks.dashboard.mockRejectedValueOnce(new Error("relay unreachable"));
    const client = createTestQueryClient();
    client.setQueryData(["settings"], {});
    const onAction = vi.fn();

    const { rerender } = render(
      <QueryClientProvider client={client}>
        <UsageTab
          refreshKey={1}
          visible
          luchikeySignedIn
          luchikeyUserId={1}
          luchikeyOrigin="https://sub2api.luchikey.com"
          onAction={onAction}
        />
      </QueryClientProvider>,
    );

    const genericErr = await screen.findByTestId("tray-usage-relay-error");
    expect(genericErr).toHaveAttribute("data-error-kind", "generic");
    expect(screen.getByTestId("tray-usage-relay-retry")).toBeInTheDocument();

    // Clicking retry triggers refetch and recovers with data
    relayMocks.dashboard.mockResolvedValueOnce({
      balance: 25,
      availableBalance: 25,
      activeTemporaryBalance: 0,
      temporaryBalanceExpiresAt: null,
      totalApiKeys: 1,
      activeApiKeys: 1,
      todayRequests: 4,
      todayActualCost: 2.5,
      totalActualCost: 12,
    });
    fireEvent.click(screen.getByTestId("tray-usage-relay-retry"));
    expect(
      await screen.findByTestId("tray-relay-today-cost"),
    ).toHaveTextContent("$2.50");

    // Refresh key increment also refreshes Relay queries (TP-M3-16)
    relayMocks.dashboard.mockResolvedValueOnce({
      balance: 25,
      availableBalance: 25,
      activeTemporaryBalance: 0,
      temporaryBalanceExpiresAt: null,
      totalApiKeys: 1,
      activeApiKeys: 1,
      todayRequests: 6,
      todayActualCost: 3.75,
      totalActualCost: 13.25,
    });
    fireEvent.click(screen.getByTestId("tray-relay-refresh"));
    await waitFor(() => {
      expect(screen.getByTestId("tray-relay-today-cost")).toHaveTextContent(
        "$3.75",
      );
    });

    // Soft-auth 401 sessionExpired shows Re-login button and invokes nav:page:lkHome
    rerender(
      <QueryClientProvider client={client}>
        <UsageTab
          refreshKey={2}
          visible
          luchikeySignedIn
          luchikeyUserId={1}
          luchikeyOrigin="https://sub2api.luchikey.com"
          relaySessionExpired
          onAction={onAction}
        />
      </QueryClientProvider>,
    );
    const expiredErr = await screen.findByTestId("tray-usage-relay-error");
    expect(expiredErr).toHaveAttribute("data-error-kind", "sessionExpired");
    fireEvent.click(screen.getByTestId("tray-usage-relay-relogin"));
    expect(onAction).toHaveBeenCalledWith("nav:page:lkHome");
  });

  it("renders -- instead of NaN% for non-finite cacheHitRate and uses accessible unselected tab contrast (C3-P2-3)", async () => {
    const { usageApi } = await import("@/lib/api");
    vi.mocked(usageApi.getUsageSummary).mockResolvedValueOnce({
      totalRequests: 3,
      totalCost: "1.5",
      totalInputTokens: 100,
      totalOutputTokens: 50,
      totalCacheCreationTokens: 0,
      totalCacheReadTokens: 0,
      successRate: 1,
      realTotalTokens: 150,
      cacheHitRate: Number.NaN,
    });

    const { container } = renderTab({});
    await screen.findByText("usage.cacheHitRate");
    expect(container.textContent).not.toContain("NaN%");
    expect(screen.getByText("--")).toBeInTheDocument();

    // Segmented controls use role="group" + aria-pressed (no orphaned tablist) with >=4.5:1 inactive contrast
    expect(screen.queryByRole("tablist")).toBeNull();
    const groups = screen.getAllByRole("group");
    expect(groups.length).toBeGreaterThanOrEqual(2);
    const unselectedButtons = groups
      .flatMap((group) =>
        Array.from(group.querySelectorAll<HTMLButtonElement>("button")),
      )
      .filter((btn) => btn.getAttribute("aria-pressed") === "false");
    expect(unselectedButtons.length).toBeGreaterThan(0);
    for (const btn of unselectedButtons) {
      expect(btn.className).toContain("text-foreground/75");
    }
  });

  it("clears local sessionExpired state and refetches when switching signed-in account", async () => {
    relayMocks.dashboard
      .mockRejectedValueOnce({
        kind: "sessionExpired",
        status: 401,
        message: "expired",
      })
      .mockResolvedValueOnce({
        balance: 50,
        availableBalance: 50,
        activeTemporaryBalance: 0,
        temporaryBalanceExpiresAt: null,
        totalApiKeys: 1,
        activeApiKeys: 1,
        todayRequests: 2,
        todayActualCost: 0.9,
        totalActualCost: 5,
      });
    const client = createTestQueryClient();
    client.setQueryData(["settings"], {});
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <UsageTab
          refreshKey={1}
          visible
          luchikeySignedIn
          luchikeyUserId={1}
          luchikeyOrigin="https://sub2api.luchikey.com"
        />
      </QueryClientProvider>,
    );

    const expiredErr = await screen.findByTestId("tray-usage-relay-error");
    expect(expiredErr).toHaveAttribute("data-error-kind", "sessionExpired");

    rerender(
      <QueryClientProvider client={client}>
        <UsageTab
          refreshKey={1}
          visible
          luchikeySignedIn
          luchikeyUserId={2}
          luchikeyOrigin="https://sub2api.luchikey.com"
        />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByTestId("tray-relay-today-cost"),
    ).toHaveTextContent("$0.90");
    expect(screen.queryByTestId("tray-usage-relay-error")).toBeNull();
  });
});
