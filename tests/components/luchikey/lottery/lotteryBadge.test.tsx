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

function Probe() {
  return <span data-testid="draws">{useLotteryDrawsAvailable()}</span>;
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
});
