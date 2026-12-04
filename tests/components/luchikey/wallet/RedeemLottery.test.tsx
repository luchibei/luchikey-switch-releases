import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { lotteryQueryKeys } from "@/components/luchikey/lottery/lotteryQueries";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const relayAccountApi = vi.hoisted(() => ({
  status: vi.fn(),
  redeem: vi.fn(),
}));
const account = vi.hoisted(() => ({ reportError: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
// 抽奖的两个组件由抽奖负责人实现：这里换成假的，只看放没放、放在哪
const lottery = vi.hoisted(() => ({ afterCredit: vi.fn(), hint: vi.fn() }));

vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/components/luchikey/lottery/LotteryAfterCredit", () => ({
  LotteryAfterCredit: (props: { variant: string }) => {
    lottery.afterCredit(props);
    return <span>{`fake-after-credit-${props.variant}`}</span>;
  },
}));
vi.mock("@/components/luchikey/lottery/LotteryRechargeHint", () => ({
  LotteryRechargeHint: (props: { source: string }) => {
    lottery.hint(props);
    return <span>{`fake-recharge-hint-${props.source}`}</span>;
  },
}));

import { RedeemBox } from "@/components/luchikey/wallet/RedeemBox";

function renderBox(client: QueryClient = createTestQueryClient()) {
  render(
    <QueryClientProvider client={client}>
      <RedeemBox />
    </QueryClientProvider>,
  );
  return client;
}

async function redeem(code: string) {
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox", { name: "兑换码" }), code);
  await user.click(screen.getByRole("button", { name: "兑换" }));
  return user;
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockResolvedValue({
    signedIn: true,
    remembered: true,
    twoFactorPending: false,
    host: "sub2api.luchikey.com",
    user: { id: 1, email: "user@example.com", username: "" },
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("RedeemBox lottery hooks", () => {
  it("puts the lottery hint for redeems under the box", () => {
    renderBox();
    expect(screen.getByText("fake-recharge-hint-redeem")).toBeInTheDocument();
  });

  it("offers the lottery after a balance redeem and hides it on new input", async () => {
    relayAccountApi.redeem.mockResolvedValue({
      type: "balance",
      value: 5,
      validityDays: 0,
      group: null,
    });
    const client = createTestQueryClient();
    client.setQueryData(lotteryQueryKeys.pools, []);
    renderBox(client);
    const user = await redeem("CODE-1");
    // 抽奖那一行自己是 role="status"：兑换框不再包一层（读屏不念两遍）
    const line = await screen.findByText("fake-after-credit-redeem");
    expect(line.closest('[role="status"]')).toBeNull();
    // 兑换的余额也计入抽奖赠送：次数一起刷新
    await waitFor(() =>
      expect(client.getQueryState(lotteryQueryKeys.pools)?.isInvalidated).toBe(
        true,
      ),
    );

    await user.type(screen.getByRole("textbox", { name: "兑换码" }), "X");
    expect(
      screen.queryByText("fake-after-credit-redeem"),
    ).not.toBeInTheDocument();
  });

  it.each([
    ["subscription", { type: "subscription", value: 0 }],
    ["concurrency", { type: "concurrency", value: 2 }],
    ["zero balance", { type: "balance", value: 0 }],
  ])("does not offer the lottery after a %s redeem", async (_what, result) => {
    relayAccountApi.redeem.mockResolvedValue({
      validityDays: 30,
      group: { name: "Claude" },
      ...result,
    });
    const client = createTestQueryClient();
    client.setQueryData(lotteryQueryKeys.pools, []);
    renderBox(client);
    await redeem("CODE-2");
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(lottery.afterCredit).not.toHaveBeenCalled();
    expect(client.getQueryState(lotteryQueryKeys.pools)?.isInvalidated).toBe(
      false,
    );
  });
});
