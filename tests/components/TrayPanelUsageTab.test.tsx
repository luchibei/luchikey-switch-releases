import type { ComponentProps, ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { UsageTab } from "@/tray-panel/UsageTab";
import type { Settings } from "@/types";
import { createTestQueryClient } from "../utils/testQueryClient";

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
          expiresAt: "2027-01-01T00:00:00Z",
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

    // 未选中的分段按钮使用 text-foreground/75 确保浅色与深色对比度均 >= 4.5:1
    const unselectedTabs = screen
      .getAllByRole("tab")
      .filter((tab) => tab.getAttribute("aria-selected") === "false");
    expect(unselectedTabs.length).toBeGreaterThan(0);
    for (const tab of unselectedTabs) {
      expect(tab.className).toContain("text-foreground/75");
    }
  });
});
