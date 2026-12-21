import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { DASHBOARD_MESSAGES } from "@/i18n/luchikeyDashboard";
import type { RelayDashboardStats } from "@/lib/api/relayAccount";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  dashboard: vi.fn(),
  usageTrend: vi.fn(),
  groups: vi.fn(),
}));
const platformQuotasApi = vi.hoisted(() => ({ list: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayPlatformQuotas", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayPlatformQuotas")>()),
  platformQuotasApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));

import { UsageOverview } from "@/components/luchikey/home/UsageOverview";

function makeStats(
  partial: Partial<RelayDashboardStats> = {},
): RelayDashboardStats {
  return {
    balance: 100,
    availableBalance: 100,
    activeTemporaryBalance: 0,
    temporaryBalanceExpiresAt: null,
    totalApiKeys: 1,
    activeApiKeys: 1,
    todayRequests: 10,
    todayActualCost: 1,
    totalActualCost: 300,
    totalCost: 320,
    todayTokens: 1_234_567,
    todayInputTokens: 1200,
    todayOutputTokens: 345,
    todayCacheCreationTokens: 200_000,
    todayCacheReadTokens: 1_000_000,
    totalTokens: 2_500_000,
    totalInputTokens: 5000,
    totalOutputTokens: 1200,
    totalCacheCreationTokens: 0,
    totalCacheReadTokens: 2_400_000,
    ...partial,
  };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: false,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "smoke@example.com", username: "" },
  });
  relayAccountApi.usageTrend.mockReset().mockResolvedValue([]);
  relayAccountApi.groups.mockReset().mockResolvedValue([
    {
      id: 12,
      name: "OpenAI-Codex",
      description: "",
      platform: "openai",
      rateMultiplier: 1,
      subscriptionType: "",
      claudeCodeOnly: false,
      allowMessagesDispatch: false,
    },
  ]);
  platformQuotasApi.list.mockReset().mockResolvedValue([]);
  usageApi.publicSettings.mockReset().mockResolvedValue({
    serverTimezone: "Asia/Shanghai",
  });
});

describe("UsageOverviewHints", () => {
  it("shows token split hints and total standard cost hint", async () => {
    relayAccountApi.dashboard.mockResolvedValue(makeStats());
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <UsageOverview onOpenDetails={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(
      await screen.findByText("输入 1.2K · 输出 345 · 缓存 1.2M"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("输入 5K · 输出 1.2K · 缓存 2.4M"),
    ).toBeInTheDocument();
    expect(screen.getByText("标准价 $320.00")).toBeInTheDocument();
  });

  it("hides hints when token split is undefined or zero, or standard equals actual", async () => {
    relayAccountApi.dashboard.mockResolvedValue(
      makeStats({
        totalCost: 300,
        todayInputTokens: undefined,
        todayOutputTokens: undefined,
        todayCacheCreationTokens: undefined,
        todayCacheReadTokens: undefined,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        totalCacheCreationTokens: 0,
        totalCacheReadTokens: 0,
      }),
    );
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <UsageOverview onOpenDetails={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("$300.00")).toBeInTheDocument();
    expect(screen.queryByText(/输入/)).toBeNull();
    expect(screen.queryByText(/标准价/)).toBeNull();
    expect(screen.queryByTestId("lk-home-live-rate")).toBeNull();
    expect(screen.queryByTestId("lk-home-usage-ranks")).toBeNull();
  });

  it("renders rpm, tpm, averageDurationMs, yesterdaySiteRank, and toggleable usageDiscountRanks (P1-18)", async () => {
    const user = userEvent.setup();
    relayAccountApi.dashboard.mockResolvedValue(
      makeStats({
        rpm: 14,
        tpm: 48_500,
        averageDurationMs: 1680,
        yesterdaySiteRank: { day: "2026-12-20", rank: 7 },
        usageDiscountRanks: [
          {
            groupId: 12,
            day: "2026-12-20",
            rank: 3,
            chart: {
              topPercent: 10,
              ownBin: 2,
              bars: [2, 5, 8],
              points: [1, 2, 3],
            },
          },
        ],
      }),
    );

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <UsageOverview onOpenDetails={vi.fn()} />
      </QueryClientProvider>,
    );

    const rateStrip = await screen.findByTestId("lk-home-live-rate");
    expect(rateStrip).toHaveTextContent("14 RPM");
    expect(rateStrip).toHaveTextContent("48.5K TPM");
    expect(rateStrip).toHaveTextContent("1.7s");

    const rankStrip = await screen.findByTestId("lk-home-usage-ranks");
    expect(rankStrip).toHaveTextContent("昨日全站排名第 7 名");
    expect(rankStrip).toHaveTextContent(
      "昨日「OpenAI-Codex」用量折扣排名第 3 名",
    );
    expect(rankStrip).toHaveTextContent("前 10%");

    // Mini distribution chart starts collapsed and expands cleanly on toggle
    expect(screen.queryByRole("img")).toBeNull();
    await user.click(screen.getByTestId("lk-home-rank-chart-toggle"));
    expect(screen.getByRole("img")).toBeInTheDocument();
  });

  it("uses hybrid principal-matching copy instead of contradictory spent-first copy across all 3 locales (UX-10)", () => {
    for (const locale of ["zh", "zh-TW", "en"] as const) {
      const dashboard = DASHBOARD_MESSAGES[locale].dashboard as Record<
        string,
        string
      >;
      for (const key of ["bonusHint", "bonusHintNoDate"]) {
        expect(dashboard[key]).not.toContain("先扣");
        expect(dashboard[key].toLowerCase()).not.toContain("spent first");
      }
    }
  });
});
