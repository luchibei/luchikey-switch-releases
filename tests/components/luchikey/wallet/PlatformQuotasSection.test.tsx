import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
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

import { PlatformQuotasSection } from "@/components/luchikey/wallet/PlatformQuotasSection";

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
  platformQuotasApi.list.mockReset();
});

describe("PlatformQuotasSection", () => {
  it("shows disabled state for limit=0 and normal bar for limit>0", async () => {
    platformQuotasApi.list.mockResolvedValue([
      {
        platform: "anthropic",
        dailyUsageUsd: 3,
        dailyLimitUsd: 10,
        weeklyUsageUsd: 0,
        weeklyLimitUsd: 0,
        monthlyUsageUsd: 0,
        monthlyLimitUsd: null,
      },
    ]);

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <PlatformQuotasSection />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText("日额度 $3.00 / $10.00"),
    ).toBeInTheDocument();
    expect(screen.getByText("30%")).toBeInTheDocument();
    expect(screen.getByText("已禁用")).toBeInTheDocument();
    expect(
      screen.getByText("额度为 0，这个平台的请求会被拒绝"),
    ).toBeInTheDocument();
  });

  it("renders nothing when all limits are null or when request fails", async () => {
    platformQuotasApi.list.mockResolvedValueOnce([
      {
        platform: "anthropic",
        dailyUsageUsd: 0,
        dailyLimitUsd: null,
        weeklyUsageUsd: 0,
        weeklyLimitUsd: null,
        monthlyUsageUsd: 0,
        monthlyLimitUsd: null,
      },
    ]);
    const nullView = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <PlatformQuotasSection />
      </QueryClientProvider>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(nullView.container).toBeEmptyDOMElement();
    nullView.unmount();

    platformQuotasApi.list.mockRejectedValueOnce(new Error("404"));
    const errView = render(
      <QueryClientProvider client={createTestQueryClient()}>
        <PlatformQuotasSection />
      </QueryClientProvider>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(errView.container).toBeEmptyDOMElement();
  });
});
