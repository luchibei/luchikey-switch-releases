import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import { SIGNED_IN, SIGNED_OUT, pool } from "./lotteryFixtures";

const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const lotteryApi = vi.hoisted(() => ({ pools: vi.fn() }));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/lib/api/relayLottery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayLottery")>()),
  lotteryApi,
}));

import { useLotteryDrawsAvailable } from "@/components/luchikey/lottery/lotteryBadge";

function Probe({ poll = false }: { poll?: boolean }) {
  return (
    <span data-testid={poll ? "polled" : "draws"}>
      {useLotteryDrawsAvailable({ poll })}
    </span>
  );
}

function renderProbe() {
  const client = createTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <Probe />
    </QueryClientProvider>,
  );
  return client;
}

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  usageApi.publicSettings
    .mockReset()
    .mockResolvedValue({ lotteryEnabled: true });
  lotteryApi.pools
    .mockReset()
    .mockResolvedValue([
      pool({ id: 1, available: 2 }),
      pool({ id: 2, available: 5, drawEnabled: false }),
      pool({ id: 3, available: 1 }),
    ]);
});

describe("useLotteryDrawsAvailable", () => {
  it("sums the draws left in open pools", async () => {
    const client = renderProbe();
    await waitFor(() =>
      expect(screen.getByTestId("draws")).toHaveTextContent("3"),
    );
    // 查询键在 luchikey-relay 下：退出登录时一起清掉
    expect(
      client.getQueryData(["luchikey-relay", "lottery", "pools"]),
    ).toBeTruthy();
  });

  it("is 0 and does not ask when the lottery is off", async () => {
    usageApi.publicSettings.mockResolvedValue({ lotteryEnabled: false });
    renderProbe();
    await waitFor(() => expect(usageApi.publicSettings).toHaveBeenCalled());
    expect(screen.getByTestId("draws")).toHaveTextContent("0");
    expect(lotteryApi.pools).not.toHaveBeenCalled();
  });

  it("is 0 and does not ask when signed out", async () => {
    relayAccountApi.status.mockResolvedValue(SIGNED_OUT);
    renderProbe();
    await waitFor(() => expect(relayAccountApi.status).toHaveBeenCalled());
    expect(screen.getByTestId("draws")).toHaveTextContent("0");
    expect(usageApi.publicSettings).not.toHaveBeenCalled();
    expect(lotteryApi.pools).not.toHaveBeenCalled();
  });

  it("is 0 when the pools cannot be loaded", async () => {
    lotteryApi.pools.mockRejectedValue({
      kind: "unexpectedResponse",
      message: "bad",
    });
    renderProbe();
    await waitFor(() => expect(lotteryApi.pools).toHaveBeenCalled());
    expect(screen.getByTestId("draws")).toHaveTextContent("0");
  });

  it("polls only from the observer that asks for it", async () => {
    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <Probe poll />
        <Probe />
        <Probe />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("polled")).toHaveTextContent("3"),
    );
    const query = client
      .getQueryCache()
      .find({ queryKey: ["luchikey-relay", "lottery", "pools"] });
    const intervals = (query?.observers ?? []).map(
      (observer) => observer.options.refetchInterval,
    );
    // 三个观察者里只有铃铛那一个带定时器（react-query 每个观察者各跑各的）
    expect(intervals).toHaveLength(3);
    expect(intervals.filter((interval) => interval !== false)).toEqual([
      5 * 60_000,
    ]);
  });
});
