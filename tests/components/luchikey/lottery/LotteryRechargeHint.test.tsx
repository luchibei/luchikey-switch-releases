import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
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

import { LotteryRechargeHint } from "@/components/luchikey/lottery/LotteryRechargeHint";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  usageApi.publicSettings
    .mockReset()
    .mockResolvedValue({ lotteryEnabled: true });
  lotteryApi.pools.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

async function settle() {
  await waitFor(() => expect(lotteryApi.pools).toHaveBeenCalled());
  await act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
}

describe("LotteryRechargeHint", () => {
  it("lists only granting single and cumulative pools with their notes", async () => {
    lotteryApi.pools.mockResolvedValue([
      pool({ id: 1, name: "单笔池", available: 2 }),
      pool({
        id: 2,
        name: "累计池",
        mode: "cumulative",
        threshold: 20,
        progress: 5,
        available: 0,
        debt: 1,
        drawEnabled: false,
        prizes: [],
      }),
      pool({ id: 3, name: "停送池", grantEnabled: false }),
      pool({ id: 4, name: "邀请池", mode: "invite_signup" }),
    ]);
    const onBeforeOpen = vi.fn();
    renderWithClient(
      <LotteryRechargeHint source="recharge" onBeforeOpen={onBeforeOpen} />,
    );
    const hint = await screen.findByRole("region", { name: "充值赠送抽奖" });
    expect(
      within(hint).getByText(/包含充值活动赠金；购买订阅不参与/),
    ).toBeInTheDocument();
    const rows = within(hint).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent(
      "单笔池 · 每笔到账满 $10.00，赠送 1 次；可抽 2 次",
    );
    expect(rows[1]).toHaveTextContent(
      "累计池 · 累计到账每满 $20.00，赠送 1 次；仍可获得次数，抽奖暂时关闭；暂无可抽的奖品；后续赠送先抵扣 1 次，再增加可抽次数；累计进度 $5.00 / $20.00",
    );
    expect(within(hint).queryByText(/停送池|邀请池/)).toBeNull();
    expect(
      within(hint).getByText(/同一笔到账可同时参与以上奖池/),
    ).toBeInTheDocument();

    await userEvent.click(
      within(hint).getByRole("button", { name: "查看奖池" }),
    );
    expect(onBeforeOpen).toHaveBeenCalledTimes(1);
    expect(intent.openLotteryPage).toHaveBeenCalledWith();
    expect(onBeforeOpen.mock.invocationCallOrder[0]).toBeLessThan(
      intent.openLotteryPage.mock.invocationCallOrder[0],
    );
  });

  it("shows at most three pools and counts the rest", async () => {
    lotteryApi.pools.mockResolvedValue(
      [1, 2, 3, 4, 5].map((id) => pool({ id, name: `池${id}` })),
    );
    renderWithClient(<LotteryRechargeHint source="redeem" />);
    const hint = await screen.findByRole("region", {
      name: "兑换余额也能得抽奖次数",
    });
    expect(within(hint).getAllByRole("listitem")).toHaveLength(3);
    expect(within(hint).getByText("还有 2 个奖池")).toBeInTheDocument();
    expect(
      within(hint).getByText(/仅余额兑换码实际增加的 USD 余额参与/),
    ).toBeInTheDocument();
  });

  it("leaves out the multi-pool note for a single pool", async () => {
    lotteryApi.pools.mockResolvedValue([pool()]);
    renderWithClient(<LotteryRechargeHint source="recharge" />);
    const hint = await screen.findByRole("region", { name: "充值赠送抽奖" });
    expect(within(hint).queryByText(/同一笔到账/)).toBeNull();
    expect(within(hint).queryByText(/还有/)).toBeNull();
  });

  it.each([
    [
      "no pool grants on credit",
      () => {
        lotteryApi.pools.mockResolvedValue([
          pool({ grantEnabled: false }),
          pool({ id: 4, mode: "invite_visit" }),
        ]);
      },
    ],
    [
      "the pools fail to load",
      () => {
        lotteryApi.pools.mockRejectedValue({ kind: "local", message: "x" });
      },
    ],
  ])("renders nothing when %s", async (_name, arrange) => {
    arrange();
    const { container } = renderWithClient(
      <LotteryRechargeHint source="recharge" />,
    );
    await settle();
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing while loading or with the lottery off", async () => {
    lotteryApi.pools.mockReturnValue(new Promise(() => {}));
    const loading = renderWithClient(<LotteryRechargeHint source="recharge" />);
    await settle();
    expect(loading.container).toBeEmptyDOMElement();
    loading.unmount();

    usageApi.publicSettings.mockResolvedValue({ lotteryEnabled: false });
    lotteryApi.pools.mockClear();
    const off = renderWithClient(<LotteryRechargeHint source="recharge" />);
    await waitFor(() => expect(usageApi.publicSettings).toHaveBeenCalled());
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(off.container).toBeEmptyDOMElement();
    expect(lotteryApi.pools).not.toHaveBeenCalled();
  });
});
