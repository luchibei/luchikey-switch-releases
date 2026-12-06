import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayDashboardStats } from "@/lib/api/relayAccount";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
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

import { PlatformBreakdown } from "@/components/luchikey/home/PlatformBreakdown";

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
    todayActualCost: 2,
    totalActualCost: 15,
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
  usageApi.publicSettings.mockReset().mockResolvedValue({});
  platformQuotasApi.list.mockReset().mockResolvedValue([]);
});

describe("PlatformBreakdown", () => {
  it("renders platform cards, count, Other card with title, and disabled quota bar", async () => {
    platformQuotasApi.list.mockResolvedValue([
      {
        platform: "openai",
        dailyUsageUsd: 0,
        dailyLimitUsd: 0,
        weeklyUsageUsd: 0,
        weeklyLimitUsd: null,
        monthlyUsageUsd: 0,
        monthlyLimitUsd: null,
      },
    ]);

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <PlatformBreakdown
          stats={makeStats({
            totalActualCost: 15,
            todayActualCost: 2,
            byPlatform: [
              {
                platform: "anthropic",
                totalRequests: 0,
                totalTokens: 0,
                totalActualCost: 10,
                todayRequests: 1,
                todayTokens: 100,
                todayActualCost: 1.2,
              },
              {
                platform: "openai",
                totalRequests: 5,
                totalTokens: 1200,
                totalActualCost: 4,
                todayRequests: 1,
                todayTokens: 100,
                todayActualCost: 0.8,
              },
            ],
          })}
        />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByRole("heading", { name: "按平台" }),
    ).toBeInTheDocument();
    expect(screen.getByText("2 个平台")).toBeInTheDocument();

    const anthropicCard = screen.getByTestId("lk-home-platform-anthropic");
    expect(within(anthropicCard).getByText("$1.20")).toBeInTheDocument();
    expect(within(anthropicCard).getAllByText("—")).toHaveLength(2);

    const openaiCard = screen.getByTestId("lk-home-platform-openai");
    expect(await within(openaiCard).findByText("已禁用")).toBeInTheDocument();

    const otherCard = screen.getByTestId("lk-home-platform-other");
    expect(otherCard).toHaveAttribute(
      "title",
      "没有归到任何平台的用量（如分组已删除），所以各平台加起来比合计少",
    );
  });

  it("does not render when only one platform has no quota or difference", async () => {
    const { container } = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <PlatformBreakdown
          stats={makeStats({
            totalActualCost: 10,
            todayActualCost: 1,
            byPlatform: [
              {
                platform: "anthropic",
                totalRequests: 5,
                totalTokens: 100,
                totalActualCost: 10,
                todayRequests: 1,
                todayTokens: 10,
                todayActualCost: 1,
              },
            ],
          })}
        />
      </QueryClientProvider>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
