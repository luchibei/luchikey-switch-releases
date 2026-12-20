import type { ReactNode } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import type { UseQueryResult } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { UsageSnapshot } from "@/lib/api/relayUsage";

vi.mock("recharts", async () => {
  const actual = await vi.importActual<typeof import("recharts")>("recharts");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactNode }) => (
      <div style={{ width: 600, height: 200 }}>{children}</div>
    ),
  };
});

import { UsageTrend } from "@/components/luchikey/usage/UsageTrend";

beforeAll(async () => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  await i18n.changeLanguage("zh");
});

function makeSnapshotQuery(
  trend: UsageSnapshot["trend"],
  overrides: Partial<UseQueryResult<UsageSnapshot, unknown>> = {},
): UseQueryResult<UsageSnapshot, unknown> {
  return {
    data: { trend, models: [], groups: [] },
    isError: false,
    isFetching: false,
    isPlaceholderData: false,
    error: null,
    refetch: vi.fn(),
    ...overrides,
  } as unknown as UseQueryResult<UsageSnapshot, unknown>;
}

describe("UsageTrend", () => {
  it("keeps zero-filled buckets during placeholder refetch instead of collapsing gap days", () => {
    const trend: UsageSnapshot["trend"] = [
      {
        bucket: "2026-12-01",
        requests: 2,
        inputTokens: 100,
        outputTokens: 50,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 150,
        standardCost: 1,
        actualCost: 1,
      },
      {
        bucket: "2026-12-03",
        requests: 3,
        inputTokens: 200,
        outputTokens: 100,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 300,
        standardCost: 2,
        actualCost: 2,
      },
    ];

    const { rerender } = render(
      <UsageTrend
        query={makeSnapshotQuery(trend, { isPlaceholderData: false })}
        granularity="day"
        onGranularityChange={vi.fn()}
        span={{ startDate: "2026-12-01", endDate: "2026-12-03" }}
      />,
    );

    // Zero-filled gap day 2026-12-02 is present in the sr-only table
    expect(screen.getAllByRole("row")).toHaveLength(4); // 1 header + 3 days

    // During placeholder refetch for a new span, previous span's zero-filled buckets are preserved
    rerender(
      <UsageTrend
        query={makeSnapshotQuery(trend, {
          isPlaceholderData: true,
          isFetching: true,
        })}
        granularity="day"
        onGranularityChange={vi.fn()}
        span={{ startDate: "2026-11-01", endDate: "2026-11-30" }}
      />,
    );
    expect(screen.getAllByRole("row")).toHaveLength(4);
  });

  it("explains $0 free-model traffic on Cost tab instead of misleading empty state and lets user switch to Tokens", async () => {
    const user = userEvent.setup();
    const freeTrend: UsageSnapshot["trend"] = [
      {
        bucket: "2026-12-01",
        requests: 12,
        inputTokens: 5000,
        outputTokens: 1000,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 6000,
        standardCost: 0,
        actualCost: 0,
      },
    ];

    render(
      <UsageTrend
        query={makeSnapshotQuery(freeTrend)}
        granularity="day"
        onGranularityChange={vi.fn()}
        span={{ startDate: "2026-12-01", endDate: "2026-12-01" }}
      />,
    );

    expect(screen.queryByText("这段时间没有用量")).toBeNull();
    expect(
      screen.getByText(/实际花费为 \$0/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "查看Tokens" }));
    expect(
      screen.getByRole("img", { name: /^Tokens趋势：/ }),
    ).toBeInTheDocument();
  });

  it("still renders empty state when there is genuinely no usage", () => {
    render(
      <UsageTrend
        query={makeSnapshotQuery([])}
        granularity="day"
        onGranularityChange={vi.fn()}
        span={{ startDate: "2026-12-01", endDate: "2026-12-01" }}
      />,
    );

    expect(screen.getByText("这段时间没有用量")).toBeInTheDocument();
  });
});
