import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayDashboardStats } from "@/lib/api/relayAccount";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  dashboard: vi.fn(),
  usageTrend: vi.fn(),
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
  });
});
