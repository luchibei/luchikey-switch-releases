import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { RelayDashboardStats } from "@/lib/api/relayAccount";
import type { UsageLog } from "@/lib/api/relayUsage";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const usageApi = vi.hoisted(() => ({ list: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  dashboard: vi.fn(),
}));

vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));

import { RecentUsage } from "@/components/luchikey/home/RecentUsage";

function makeStats(todayRequests = 10): RelayDashboardStats {
  return {
    balance: 100,
    availableBalance: 100,
    activeTemporaryBalance: 0,
    temporaryBalanceExpiresAt: null,
    totalApiKeys: 1,
    activeApiKeys: 1,
    todayRequests,
    todayActualCost: 1,
    totalActualCost: 10,
  };
}

function makeLog(partial: Partial<UsageLog> = {}): UsageLog {
  return {
    id: 1,
    createdAt: "2026-12-05T11:57:00Z",
    model: "claude-sonnet-4-5",
    inputTokens: 1200,
    outputTokens: 345,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    totalCost: 0.015,
    actualCost: 0.0123,
    netActualCost: null,
    refundedAmount: null,
    refundStatus: null,
    durationMs: 420,
    firstTokenMs: 120,
    imageCount: 0,
    billingType: 0,
    billingMode: null,
    apiKeyId: 1,
    apiKeyName: "主力 Key",
    groupId: 1,
    groupName: "标准",
    ...partial,
  } as unknown as UsageLog;
}

function renderRecent(client = createTestQueryClient(), onOpenAll = vi.fn()) {
  const view = render(
    <QueryClientProvider client={client}>
      <RecentUsage onOpenAll={onOpenAll} />
    </QueryClientProvider>,
  );
  return { client, onOpenAll, ...view };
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
  relayAccountApi.dashboard.mockReset().mockResolvedValue(makeStats(10));
  usageApi.list.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("RecentUsage", () => {
  it("calls usageApi.list with 7d span, local timezone, page 1, size 5, desc", async () => {
    usageApi.list.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 5,
      pages: 0,
    });
    renderRecent();
    expect(await screen.findByText("近 7 天没有使用记录")).toBeInTheDocument();
    expect(usageApi.list).toHaveBeenCalledTimes(1);
    const [query, page, pageSize, sortOrder] = usageApi.list.mock.calls[0];
    expect(query).toMatchObject({
      apiKeyId: null,
      groupId: null,
      model: null,
      nativeCompaction: false,
    });
    expect(typeof query.startDate).toBe("string");
    expect(typeof query.endDate).toBe("string");
    expect(typeof query.timezone).toBe("string");
    expect(page).toBe(1);
    expect(pageSize).toBe(5);
    expect(sortOrder).toEqual({ by: "created_at", order: "desc" });
  });

  it("renders model chain, relative time, key fallback, partial refund, tiny cost, image and subscription", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
    usageApi.list.mockResolvedValue({
      items: [
        makeLog({
          id: 1,
          model: "a→b",
          createdAt: "2026-12-05T11:57:00Z",
          apiKeyName: null,
          netActualCost: 0.005,
          refundStatus: "reconciled",
        }),
        makeLog({
          id: 2,
          createdAt: "2026-12-05T11:50:00Z",
          actualCost: 0.0000123,
          imageCount: 2,
          billingType: 1,
        }),
      ],
      total: 2,
      page: 1,
      pageSize: 5,
      pages: 1,
    });

    renderRecent();
    expect(await screen.findByText("a → b")).toBeInTheDocument();
    expect(screen.getByText(/3\s*分钟前/)).toBeInTheDocument();
    expect(screen.getByText("（Key 已删除）")).toBeInTheDocument();
    expect(screen.getByText("$0.0050")).toBeInTheDocument();
    expect(screen.getByText("部分退款")).toBeInTheDocument();
    expect(screen.getByText("$0.000012")).toBeInTheDocument();
    expect(screen.getByText("2 张图")).toBeInTheDocument();
    expect(screen.getByText("订阅")).toBeInTheDocument();
  });

  it("handles initial error, retry, rateLimited without auto-retry, and keeps stale rows on error", async () => {
    const user = userEvent.setup();
    usageApi.list
      .mockRejectedValueOnce({ kind: "unknown", message: "offline" })
      .mockResolvedValueOnce({
        items: [makeLog({ id: 9, model: "gpt-5" })],
        total: 1,
        page: 1,
        pageSize: 5,
        pages: 1,
      })
      .mockRejectedValueOnce({
        kind: "rateLimited",
        message: "slow down",
        retryAfterSeconds: 30,
      });

    const { client } = renderRecent();
    expect(await screen.findByText(/最近使用没加载出来：/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("gpt-5")).toBeInTheDocument();

    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() => expect(usageApi.list).toHaveBeenCalledTimes(3));
    expect(screen.getByText("gpt-5")).toBeInTheDocument();
  });

  it("calls onOpenAll and syncs with todayRequests after 10s gap", async () => {
    const user = userEvent.setup();
    usageApi.list.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 5,
      pages: 0,
    });
    const { client, onOpenAll } = renderRecent();
    await screen.findByText("近 7 天没有使用记录");
    await user.click(screen.getByRole("button", { name: "查看全部" }));
    expect(onOpenAll).toHaveBeenCalledTimes(1);

    // 刚取完数据不到 10s：todayRequests 变大不触发 refetch
    act(() => {
      client.setQueryData(["luchikey-relay", "dashboard"], makeStats(11));
    });
    expect(usageApi.list).toHaveBeenCalledTimes(1);

    // 超过 10s 后再变大：触发 refetch
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 15_000);
    act(() => {
      client.setQueryData(["luchikey-relay", "dashboard"], makeStats(12));
    });
    await waitFor(() => expect(usageApi.list).toHaveBeenCalledTimes(2));
  });

  it("rolls query date window forward on window focus after midnight", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 5, 23, 59, 0));
    usageApi.list.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 5,
      pages: 0,
    });

    renderRecent();
    await waitFor(() => expect(usageApi.list).toHaveBeenCalledTimes(1));
    const firstQuery = usageApi.list.mock.calls[0][0];
    expect(firstQuery.endDate).toBe("2026-12-05");

    vi.setSystemTime(new Date(2026, 11, 6, 0, 1, 0));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(usageApi.list).toHaveBeenCalledTimes(2));
    const secondQuery = usageApi.list.mock.calls[1][0];
    expect(secondQuery.endDate).toBe("2026-12-06");
  });
});
