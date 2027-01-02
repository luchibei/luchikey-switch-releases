import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ComponentProps, ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { render as rtlRender, screen } from "@testing-library/react";
import {
  createTestQueryClient,
  renderWithQueryClient as render,
} from "../utils/testQueryClient";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { UsageTrendChart } from "@/components/usage/UsageTrendChart";

const defaultTrendData = [
  {
    date: "2026-09-30T00:00:00Z",
    requestCount: 12,
    totalInputTokens: 100,
    totalOutputTokens: 50,
    totalCacheCreationTokens: 0,
    totalCacheReadTokens: 0,
    totalCost: "0.01",
  },
];

const useUsageTrendsMock = vi.hoisted(() =>
  vi.fn(() => ({
    data: [
      {
        date: "2026-09-30T00:00:00Z",
        requestCount: 12,
        totalInputTokens: 100,
        totalOutputTokens: 50,
        totalCacheCreationTokens: 0,
        totalCacheReadTokens: 0,
        totalCost: "0.01",
      },
    ] as Array<{
      date: string;
      requestCount: number;
      totalInputTokens: number;
      totalOutputTokens: number;
      totalCacheCreationTokens: number;
      totalCacheReadTokens: number;
      totalCost: string;
      archivedDailyFallback?: boolean;
    }>,
    isLoading: false,
  })),
);

const observedChartProps = vi.hoisted(() => ({
  barDataRefs: [] as unknown[],
  xAxisFormatters: [] as unknown[],
}));

vi.mock("recharts", async (importOriginal) => {
  const recharts = await importOriginal<typeof import("recharts")>();
  return {
    ...recharts,
    // jsdom has no layout; keep the actual charts with fixed dimensions.
    AreaChart: (props: ComponentProps<typeof recharts.AreaChart>) => (
      <recharts.AreaChart
        {...props}
        responsive={false}
        width={640}
        height={132}
      />
    ),
    BarChart: (props: ComponentProps<typeof recharts.BarChart>) => {
      observedChartProps.barDataRefs.push(props.data);
      return (
        <recharts.BarChart
          {...props}
          responsive={false}
          width={640}
          height={132}
        />
      );
    },
    XAxis: (props: ComponentProps<typeof recharts.XAxis>) => {
      observedChartProps.xAxisFormatters.push(props.tickFormatter);
      return <recharts.XAxis {...props} />;
    },
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { resolvedLanguage: "en", language: "en" },
  }),
}));

vi.mock("@/lib/query/usage", () => ({
  useUsageTrends: () => useUsageTrendsMock(),
}));

describe("UsageTrendChart (single metric)", () => {
  beforeEach(() => {
    useUsageTrendsMock.mockReturnValue({
      data: defaultTrendData,
      isLoading: false,
    });
  });

  it("titles the chart with the metric picked on the metric strip", () => {
    const { rerender } = render(
      <UsageTrendChart
        range={{ preset: "7d" }}
        metric="tokens"
        refreshIntervalMs={0}
      />,
    );
    // 图表自己不再有指标切换和单系列图例：指标由上方指标条选
    expect(
      screen.getByRole("heading", { name: "usage.trend.titleMetric" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("usage-trend-legend")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "usage.trend.cost" }),
    ).not.toBeInTheDocument();

    rerender(
      <UsageTrendChart
        range={{ preset: "7d" }}
        metric="hitRate"
        refreshIntervalMs={0}
      />,
    );
    expect(
      screen.getByRole("heading", { name: "usage.trend.titleMetric" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("usage-trend-archived-fallback"),
    ).not.toBeInTheDocument();
  });

  it("renders a subtle archived-rollup indicator when archivedDailyFallback is true", () => {
    useUsageTrendsMock.mockReturnValue({
      data: [
        {
          date: "2026-09-30",
          requestCount: 42,
          totalInputTokens: 1000,
          totalOutputTokens: 500,
          totalCacheCreationTokens: 0,
          totalCacheReadTokens: 0,
          totalCost: "0.25",
          archivedDailyFallback: true,
        },
      ],
      isLoading: false,
    });

    render(
      <UsageTrendChart
        range={{ preset: "1d" }}
        metric="requests"
        refreshIntervalMs={0}
      />,
    );

    const indicator = screen.getByTestId("usage-trend-archived-fallback");
    expect(indicator).toBeInTheDocument();
    expect(indicator).toHaveTextContent(
      "luchikey.dashboard.archivedDailyFallbackHint",
    );
  });
});

describe("UsageTrendChart styles", () => {
  beforeEach(() => {
    useUsageTrendsMock.mockReturnValue({
      data: defaultTrendData,
      isLoading: false,
    });
  });
  // 样式在用量「设置」里选，存在 settings.usageDisplay.trendChartType
  const renderWithChartType = (
    trendChartType?: string,
    metric: "cost" | "requests" | "tokens" | "hitRate" = "tokens",
  ) => {
    const props = {
      range: { preset: "7d" as const },
      metric,
      refreshIntervalMs: 0,
    };
    const client = createTestQueryClient();
    // 不让挂载时的重新拉取用 mock 后端的默认设置覆盖掉这里给的值
    client.setDefaultOptions({
      queries: { retry: false, staleTime: Infinity },
    });
    client.setQueryData(["settings"], { usageDisplay: { trendChartType } });
    return rtlRender(<UsageTrendChart {...props} />, {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
  };

  it("draws a bar chart by default without a style switch on the chart", () => {
    const { container } = renderWithChartType(undefined);
    expect(container.querySelector(".recharts-bar-rectangle")).not.toBeNull();
    expect(container.querySelector(".recharts-area")).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "usage.display.trendChartTypes.area",
      }),
    ).not.toBeInTheDocument();
  });

  it.each(["tokens", "requests", "cost", "hitRate"] as const)(
    "draws the saved area style for the %s metric",
    (metric) => {
      const { container } = renderWithChartType("area", metric);
      expect(container.querySelector(".recharts-area")).not.toBeNull();
      // A one-bucket range must still show a point in area mode.
      expect(container.querySelector(".recharts-area-dot")).not.toBeNull();
      expect(container.querySelector(".recharts-bar-rectangle")).toBeNull();
    },
  );

  it("falls back to a bar chart for an unknown saved style", () => {
    const { container } = renderWithChartType("unknown");
    expect(container.querySelector(".recharts-bar-rectangle")).not.toBeNull();
    expect(container.querySelector(".recharts-area")).toBeNull();
  });

  it("B-04: stabilizes chartData & formatXTick across parent rerenders as clock advances and keeps flushSync ResizeObserver", () => {
    observedChartProps.barDataRefs.length = 0;
    observedChartProps.xAxisFormatters.length = 0;

    let fakeNow = Date.parse("2026-09-30T12:00:00Z");
    const dateNowSpy = vi.spyOn(Date, "now").mockImplementation(() => fakeNow);

    try {
      const { rerender } = render(
        <UsageTrendChart
          range={{ preset: "7d" }}
          metric="tokens"
          refreshIntervalMs={0}
        />,
      );
      const firstData = observedChartProps.barDataRefs.at(-1);
      const firstFormatter = observedChartProps.xAxisFormatters.at(-1);
      expect(firstData).toBeDefined();
      expect(typeof firstFormatter).toBe("function");

      // 时钟前进 5 秒后同 range/trends 重渲染，不应因 resolveUsageRange 每秒漂移重建 chartData 或 formatXTick
      fakeNow += 5_000;
      rerender(
        <UsageTrendChart
          range={{ preset: "7d" }}
          metric="tokens"
          refreshIntervalMs={0}
        />,
      );
      expect(observedChartProps.barDataRefs.at(-1)).toBe(firstData);
      expect(observedChartProps.xAxisFormatters.at(-1)).toBe(firstFormatter);
    } finally {
      dateNowSpy.mockRestore();
    }

    // 硬护栏：ResizeObserver 内必须保留 flushSync（防止侧栏开合 1 帧右缘错位）
    const source = readFileSync(
      resolve(process.cwd(), "src/components/usage/UsageTrendChart.tsx"),
      "utf8",
    );
    expect(source).toContain("flushSync(() => setWidth(next))");
    expect(source).toContain("xTickLabelMap");
  });
});
