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
  keys: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: true,
    status: {
      signedIn: true,
      remembered: false,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "smoke@example.com", username: "" },
    },
    openLogin: vi.fn(),
    reportError: vi.fn(),
  }),
  useRelayTransientState: () => ({
    loginOpen: false,
    loginNotice: null,
    gatewayError: null,
  }),
}));

import { TodayStrip } from "@/components/luchikey/home/TodayStrip";

function makeStats(
  partial: Partial<RelayDashboardStats> = {},
): RelayDashboardStats {
  return {
    balance: 100,
    availableBalance: 100,
    activeTemporaryBalance: 0,
    temporaryBalanceExpiresAt: null,
    totalApiKeys: 2,
    activeApiKeys: 1,
    todayRequests: 5,
    todayActualCost: 0.0567,
    todayCost: 0.081,
    totalActualCost: 10,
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
  relayAccountApi.keys.mockReset().mockResolvedValue([
    {
      id: 1,
      key: "sk-1",
      name: "k1",
      groupId: 1,
      status: "quota_exhausted",
      quota: 0,
      quotaUsed: 0,
      expiresAt: null,
      createdAt: "2026-12-01T00:00:00Z",
      group: null,
    },
  ]);
});

describe("TodayStripCost", () => {
  it("shows 4-decimal spend and muted standard cost hint with title", async () => {
    relayAccountApi.dashboard.mockResolvedValue(makeStats());
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <TodayStrip onShowOverview={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("$0.0567")).toBeInTheDocument();
    const hint = screen.getByText("标准价 $0.0810");
    expect(hint).toHaveAttribute("title", "标准价 $0.0810");
    // 金额提示允许换行完整展示，不强加 truncate 拦腰截断数字（C3-P2-4）
    expect(hint.className).not.toContain("truncate");
    expect(hint.parentElement?.className).toContain("flex-wrap");
    expect(screen.getByText("1 张已用完")).toHaveClass(
      "text-[var(--lk-status-exhausted-fg)]",
    );
  });

  it("hides standard cost hint when equal or undefined", async () => {
    relayAccountApi.dashboard.mockResolvedValue(
      makeStats({ todayActualCost: 1.5, todayCost: 1.5 }),
    );
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <TodayStrip onShowOverview={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("$1.50")).toBeInTheDocument();
    expect(screen.queryByText(/标准价/)).toBeNull();
  });
});
