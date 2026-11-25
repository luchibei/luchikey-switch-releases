import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  dashboard: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/lib/toast", () => ({ toast }));

import {
  RelayAccountProvider,
  useRelayAccount,
} from "@/components/luchikey/account/RelayAccountProvider";
import { relayQueryKeys } from "@/components/luchikey/account/queries";

/** 盯余额每 15 秒看一次（RelayAccountProvider 的 RECHARGE_POLL_MS） */
const RECHARGE_POLL_MS = 15_000;

/** 打开充值页的那个按钮：登录后点一下，开始盯余额 */
function WatchButton() {
  const { signedIn, watchRecharge } = useRelayAccount();
  return (
    <button type="button" disabled={!signedIn} onClick={watchRecharge}>
      watch
    </button>
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  });
  relayAccountApi.dashboard.mockReset();
  toast.success.mockReset();
  // 只假装 setInterval（盯余额的轮询）：React、查询库和 waitFor 用的 setTimeout 照常走
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("RelayAccountProvider recharge watch", () => {
  it("says the top-up arrived and refreshes the redeem history", async () => {
    const client = createTestQueryClient();
    // 打开充值页时的余额，和钱包页上已经取过的兑换记录
    client.setQueryData(relayQueryKeys.dashboard, { availableBalance: 5 });
    client.setQueryData(relayQueryKeys.redeemHistory, {
      pages: [],
      pageParams: [1],
    });
    relayAccountApi.dashboard.mockResolvedValue({ availableBalance: 15 });
    render(
      <QueryClientProvider client={client}>
        <RelayAccountProvider>
          <WatchButton />
        </RelayAccountProvider>
      </QueryClientProvider>,
    );
    const watch = screen.getByRole("button", { name: "watch" });
    await vi.waitFor(() => expect(watch).toBeEnabled());
    fireEvent.click(watch);
    expect(
      client.getQueryState(relayQueryKeys.redeemHistory)?.isInvalidated,
    ).toBe(false);

    // 15 秒后看一次：余额多了 $10，是在网关那边兑换了一张兑换码加上的
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECHARGE_POLL_MS);
    });
    await vi.waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("到账 $10.00", {
        duration: 8000,
      }),
    );
    expect(relayAccountApi.dashboard).toHaveBeenCalledTimes(1);
    expect(
      client.getQueryState(relayQueryKeys.redeemHistory)?.isInvalidated,
    ).toBe(true);
  });
});
