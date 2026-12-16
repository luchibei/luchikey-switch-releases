import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import i18n from "i18next";
import type { UseQueryResult } from "@tanstack/react-query";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { UsageStats } from "@/lib/api/relayUsage";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  dashboard: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));

import { UsageStatTiles } from "@/components/luchikey/usage/UsageStatTiles";

const statsQuery = {
  data: {
    requests: 10,
    inputTokens: 100,
    outputTokens: 50,
    cacheCreationTokens: 20,
    cacheReadTokens: 30,
    totalTokens: 200,
    standardCost: 1,
    actualCost: 1,
    averageDurationMs: 500,
    endpoints: [],
  },
  isError: false,
  isFetching: false,
  refetch: vi.fn(),
} as unknown as UseQueryResult<UsageStats, unknown>;

beforeAll(async () => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  await i18n.changeLanguage("zh");
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue({ signedIn: true });
  relayAccountApi.dashboard.mockReset();
});

describe("UsageStatTiles current rate tile", () => {
  it("shows RPM and TPM when dashboard returns rate", async () => {
    relayAccountApi.dashboard.mockResolvedValue({ rpm: 12, tpm: 34567 });
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <UsageStatTiles query={statsQuery} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("当前速率")).toBeInTheDocument();
    expect(screen.getByText("12 RPM")).toBeInTheDocument();
    expect(
      screen.getByText("34.57K TPM · 近 5 分钟，全部 Key"),
    ).toBeInTheDocument();
  });

  it("hides rate tile when rpm and tpm are undefined or dashboard errors", async () => {
    relayAccountApi.dashboard.mockResolvedValue({});
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <UsageStatTiles query={statsQuery} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("请求")).toBeInTheDocument();
    expect(screen.queryByText("当前速率")).not.toBeInTheDocument();
  });
});
