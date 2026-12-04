import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { SIGNED_IN, pool } from "./lotteryFixtures";
import { renderWithClient } from "./creditTestSetup";

const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const lotteryApi = vi.hoisted(() => ({
  pools: vi.fn(),
  draw: vi.fn(),
  records: vi.fn(),
  invite: vi.fn(),
}));
const intent = vi.hoisted(() => ({ openLotteryPage: vi.fn(() => true) }));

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
vi.mock("@/components/luchikey/lottery/lotteryIntent", () => intent);

import { LotteryAfterCredit } from "@/components/luchikey/lottery/LotteryAfterCredit";
import { lotteryQueryKeys } from "@/components/luchikey/lottery/lotteryQueries";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  usageApi.publicSettings
    .mockReset()
    .mockResolvedValue({ lotteryEnabled: true });
  lotteryApi.pools.mockReset().mockResolvedValue([pool({ available: 2 })]);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("LotteryAfterCredit (recharge)", () => {
  it("shows the draws and closes the dialog before opening the lottery", async () => {
    const onBeforeOpen = vi.fn();
    renderWithClient(
      <LotteryAfterCredit variant="recharge" onBeforeOpen={onBeforeOpen} />,
    );
    expect(await screen.findByText("现在可抽 2 次")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "去抽奖" }));
    expect(onBeforeOpen).toHaveBeenCalledTimes(1);
    expect(intent.openLotteryPage).toHaveBeenCalledWith();
    expect(onBeforeOpen.mock.invocationCallOrder[0]).toBeLessThan(
      intent.openLotteryPage.mock.invocationCallOrder[0],
    );
  });

  it("hides the number while the pools refresh", async () => {
    const { client } = renderWithClient(
      <LotteryAfterCredit variant="recharge" />,
    );
    await screen.findByText("现在可抽 2 次");
    let finish: (value: unknown) => void = () => {};
    lotteryApi.pools.mockReturnValueOnce(
      new Promise((done) => {
        finish = done;
      }),
    );
    act(() => {
      void client.invalidateQueries({ queryKey: lotteryQueryKeys.all });
    });
    await waitFor(() =>
      expect(screen.queryByText(/现在可抽/)).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "去抽奖" })).toBeInTheDocument();
    await act(async () => finish([pool({ available: 3 })]));
    expect(await screen.findByText("现在可抽 3 次")).toBeInTheDocument();
  });

  it("shows only the button with no draws left or after a failed refresh", async () => {
    lotteryApi.pools.mockResolvedValue([pool({ available: 0 })]);
    const { client } = renderWithClient(
      <LotteryAfterCredit variant="recharge" />,
    );
    expect(
      await screen.findByRole("button", { name: "去抽奖" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/现在可抽/)).toBeNull();

    lotteryApi.pools.mockRejectedValue({ kind: "local", message: "x" });
    await act(() =>
      client.invalidateQueries({ queryKey: lotteryQueryKeys.pools }),
    );
    expect(screen.getByRole("button", { name: "去抽奖" })).toBeInTheDocument();
    expect(screen.queryByText(/现在可抽/)).toBeNull();
  });

  it.each([
    [
      "the lottery is off",
      () => {
        usageApi.publicSettings.mockResolvedValue({ lotteryEnabled: false });
      },
    ],
    [
      "there is no pool",
      () => {
        lotteryApi.pools.mockResolvedValue([]);
      },
    ],
  ])("renders nothing when %s", async (_name, arrange) => {
    arrange();
    const { container } = renderWithClient(
      <LotteryAfterCredit variant="recharge" />,
    );
    await waitFor(() => expect(usageApi.publicSettings).toHaveBeenCalled());
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(container).toBeEmptyDOMElement();
  });
});

describe("LotteryAfterCredit (redeem)", () => {
  it("says redeemed balance counts when no draws are waiting", async () => {
    lotteryApi.pools.mockResolvedValue([pool({ available: 0 })]);
    renderWithClient(<LotteryAfterCredit variant="redeem" />);
    const line = await screen.findByRole("status");
    expect(line).toHaveTextContent("兑换的余额也计入抽奖赠送");
    await userEvent.click(screen.getByRole("button", { name: "去抽奖" }));
    expect(intent.openLotteryPage).toHaveBeenCalledTimes(1);
  });

  it("shows the waiting draws", async () => {
    renderWithClient(<LotteryAfterCredit variant="redeem" />);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "现在可抽 2 次",
    );
  });

  it("writes nothing while the pools refresh after a redeem (no zero-text flash)", async () => {
    const { client } = renderWithClient(
      <LotteryAfterCredit variant="redeem" />,
    );
    await screen.findByText("现在可抽 2 次");
    let finish: (value: unknown) => void = () => {};
    lotteryApi.pools.mockReturnValueOnce(
      new Promise((done) => {
        finish = done;
      }),
    );
    act(() => {
      void client.invalidateQueries({ queryKey: lotteryQueryKeys.all });
    });
    await waitFor(() =>
      expect(screen.queryByText(/现在可抽/)).not.toBeInTheDocument(),
    );
    expect(
      screen.queryByText("兑换的余额也计入抽奖赠送", { exact: false }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "去抽奖" })).toBeInTheDocument();
    await act(async () => finish([pool({ available: 3 })]));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "现在可抽 3 次",
    );
  });
});
