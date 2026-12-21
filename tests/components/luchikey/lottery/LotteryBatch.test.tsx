import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import {
  EMPTY_RECORDS,
  SIGNED_IN,
  draw,
  pool,
  preferReducedMotion,
  prize,
} from "./lotteryFixtures";

const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const lotteryApi = vi.hoisted(() => ({
  pools: vi.fn(),
  draw: vi.fn(),
  records: vi.fn(),
  invite: vi.fn(),
}));
const account = vi.hoisted(() => ({
  signedIn: true,
  loading: false,
  status: { signedIn: true, user: { id: 42 } },
  reportError: vi.fn(),
  openLogin: vi.fn(),
}));
const payment = vi.hoisted(() => ({ openTopUp: vi.fn(), openOrders: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
const copyText = vi.hoisted(() => vi.fn(async () => {}));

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
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => account,
}));
vi.mock("@/components/luchikey/wallet/payment/PaymentCenter", () => ({
  usePaymentCenter: () => payment,
}));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("@/lib/clipboard", () => ({ copyText }));

import { LotteryPage } from "@/components/luchikey/lottery/LotteryPage";
import {
  markPendingDrawConfirmed,
  markPendingDrawSent,
  readPendingDraw,
  savePendingDrawBatch,
} from "@/lib/luchikey/lotteryDrawStore";

const KEYS = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
  "44444444-4444-4444-8444-444444444444",
  "55555555-5555-4555-8555-555555555555",
];
const LOTTERY_ALL = ["luchikey-relay", "lottery"];
const randomUUID = vi.fn();

function renderPage() {
  const client = createTestQueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const view = render(
    <QueryClientProvider client={client}>
      <LotteryPage onNavigate={vi.fn()} />
    </QueryClientProvider>,
  );
  return { invalidate, unmount: view.unmount };
}

async function card() {
  return screen.findByRole("region", { name: "充值好礼" });
}

async function pickCount(label: string) {
  const group = within(await card()).getByRole("group", { name: "一次抽几次" });
  await userEvent.click(within(group).getByRole("button", { name: label }));
}

function stored() {
  return readPendingDraw(42, 3);
}

/** 第 n 次请求才返回的 Promise（测进行中的状态） */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  preferReducedMotion();
  localStorage.clear();
  randomUUID.mockReset();
  KEYS.forEach((key) => randomUUID.mockReturnValueOnce(key));
  vi.stubGlobal("crypto", {
    randomUUID,
    getRandomValues: <T extends ArrayBufferView>(array: T) => array,
  });
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  usageApi.publicSettings
    .mockReset()
    .mockResolvedValue({ lotteryEnabled: true });
  lotteryApi.pools.mockReset().mockResolvedValue([pool({ available: 5 })]);
  lotteryApi.draw.mockReset();
  lotteryApi.records.mockReset().mockResolvedValue(EMPTY_RECORDS);
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("multi draws", () => {
  it("sends three different keys one after another", async () => {
    lotteryApi.draw
      .mockResolvedValueOnce(draw({ id: 1 }))
      .mockResolvedValueOnce(draw({ id: 2 }))
      .mockResolvedValueOnce(draw({ id: 3 }));
    renderPage();
    await pickCount("3 连");
    await userEvent.click(
      within(await card()).getByRole("button", { name: "抽奖 3 次" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(lotteryApi.draw.mock.calls).toEqual([
      [3, KEYS[0]],
      [3, KEYS[1]],
      [3, KEYS[2]],
    ]);
    expect(within(dialog).getByText("已确认 3 项奖品")).toBeInTheDocument();
    await waitFor(() => expect(stored()).toBeNull());
  });

  it("disables 5 in a row when only 3 draws are left", async () => {
    lotteryApi.pools.mockResolvedValue([pool({ available: 3 })]);
    renderPage();
    const group = within(await card()).getByRole("group", {
      name: "一次抽几次",
    });
    // 原因并进读屏念的名字（禁用的按钮键盘走不到），悬停另有提示
    const five = within(group).getByRole("button", {
      name: "5 连，可抽次数不足 5 次",
    });
    expect(five).toBeDisabled();
    expect(five).toHaveAttribute("title", "可抽次数不足 5 次");
    expect(within(group).getByRole("button", { name: "3 连" })).toBeEnabled();
  });

  it("keeps the whole batch when the second key gets lost, replays only sent key, and requires explicit continue for unsent", async () => {
    lotteryApi.draw
      .mockResolvedValueOnce(draw({ id: 1 }))
      .mockRejectedValueOnce({ kind: "network", message: "offline" });
    const first = renderPage();
    await pickCount("3 连");
    await userEvent.click(
      within(await card()).getByRole("button", { name: "抽奖 3 次" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("本轮已确认 1 / 3 个结果，已发奖品保留。"),
    ).toBeInTheDocument();
    expect(lotteryApi.draw).toHaveBeenCalledTimes(2);
    expect(stored()).toEqual(KEYS.slice(0, 3));
    first.unmount();

    // 重新打开：点「查询上次抽奖结果」只重放已发出的第 2 个键，绝不自动消耗第 3 个未发出键
    lotteryApi.pools.mockResolvedValue([pool({ available: 1 })]);
    lotteryApi.draw.mockReset();
    lotteryApi.draw
      .mockResolvedValueOnce(draw({ id: 2 }))
      .mockResolvedValueOnce(draw({ id: 3 }));
    renderPage();
    await userEvent.click(
      within(await card()).getByRole("button", { name: "查询上次抽奖结果" }),
    );
    const replay = await screen.findByRole("dialog");
    expect(lotteryApi.draw.mock.calls.map((call) => call[1])).toEqual([
      KEYS[1],
    ]);
    expect(within(replay).getByText("已确认 2 项奖品")).toBeInTheDocument();
    expect(
      within(replay).getByText("本轮已确认 2 / 3 个结果，剩余 1 次尚未抽取。"),
    ).toBeInTheDocument();
    await userEvent.click(within(replay).getByRole("button", { name: "好的" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // 显式点击「继续剩余 1 次」才发出第 3 个键并最终结清
    await userEvent.click(
      within(await card()).getByRole("button", { name: "继续剩余 1 次" }),
    );
    const finalDialog = await screen.findByRole("dialog");
    expect(lotteryApi.draw.mock.calls.map((call) => call[1])).toEqual([
      KEYS[1],
      KEYS[2],
    ]);
    expect(
      within(finalDialog).getByText("已确认 3 项奖品"),
    ).toBeInTheDocument();
    await waitFor(() => expect(stored()).toBeNull());
  });

  it("stops after a definitive refusal and keeps what was confirmed", async () => {
    lotteryApi.draw
      .mockResolvedValueOnce(draw({ id: 1 }))
      .mockRejectedValueOnce({
        kind: "conflict",
        status: 409,
        reason: "LOTTERY_NO_TICKETS",
        message: "no tickets",
      });
    renderPage();
    await pickCount("3 连");
    await userEvent.click(
      within(await card()).getByRole("button", { name: "抽奖 3 次" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("+$1.50")).toBeInTheDocument();
    expect(lotteryApi.draw).toHaveBeenCalledTimes(2);
    expect(stored()).toBeNull();
    expect(screen.getByText("这个奖池没有可抽次数了。")).toBeInTheDocument();
  });

  it("locks the controls while drawing and stops after unmounting", async () => {
    const second = deferred<ReturnType<typeof draw>>();
    lotteryApi.draw
      .mockResolvedValueOnce(draw({ id: 1 }))
      .mockReturnValueOnce(second.promise);
    const view = renderPage();
    await pickCount("3 连");
    await userEvent.click(
      within(await card()).getByRole("button", { name: "抽奖 3 次" }),
    );
    const busy = await within(await card()).findByRole("button", {
      name: /抽奖中 1\/3…/,
    });
    expect(busy).toBeDisabled();
    const group = within(await card()).getByRole("group", {
      name: "一次抽几次",
    });
    within(group)
      .getAllByRole("button")
      .forEach((button) => expect(button).toBeDisabled());

    view.unmount();
    second.resolve(draw({ id: 2 }));
    await new Promise((done) => setTimeout(done, 0));
    // 卸载后不再发第 3 个请求，键都还在，但已经确认的 2 次仍刷新余额与奖池缓存
    expect(lotteryApi.draw).toHaveBeenCalledTimes(2);
    expect(stored()).toEqual(KEYS.slice(0, 3));
    expect(view.invalidate).toHaveBeenCalledWith({ queryKey: LOTTERY_ALL });
    expect(view.invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.status,
    });
  });

  it("explains shortage when continuing remaining draws requires more tickets than available", async () => {
    savePendingDrawBatch(42, 3, KEYS.slice(0, 3));
    markPendingDrawSent(42, 3, KEYS[0]);
    markPendingDrawConfirmed(42, 3, KEYS[0], draw({ id: 1 }));
    // 剩余 2 次未发出，但奖池只剩 1 次可用
    lotteryApi.pools.mockResolvedValue([pool({ available: 1 })]);
    renderPage();
    const poolCard = await card();
    const cont = within(poolCard).getByRole("button", {
      name: "继续剩余 2 次",
    });
    expect(cont).toBeDisabled();
    expect(within(poolCard).getByText("可抽次数不足 2 次")).toBeInTheDocument();
  });

  it("totals only the balance prizes and shows text prizes in full", async () => {
    lotteryApi.draw
      .mockResolvedValueOnce(draw({ id: 1 }))
      .mockResolvedValueOnce(
        draw({ id: 2, prize: prize({ id: 12, name: "大红包", amount: 2.25 }) }),
      )
      .mockResolvedValueOnce(
        draw({
          id: 3,
          prize: prize({
            id: 13,
            kind: "text",
            name: "口令",
            amount: 0,
            text: "LUCKY-2026",
          }),
        }),
      );
    renderPage();
    await pickCount("3 连");
    await userEvent.click(
      within(await card()).getByRole("button", { name: "抽奖 3 次" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByTestId("lk-lottery-balance-total"),
    ).toHaveTextContent("+$3.75");
    expect(within(dialog).getByText("LUCKY-2026")).toBeInTheDocument();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "复制内容" }),
    );
    expect(copyText).toHaveBeenCalledWith("LUCKY-2026");
    expect(
      within(dialog).getByText("抽中了 3 项奖品：1.5 美元余额、大红包、口令"),
    ).toBeInTheDocument();
  });

  it("refreshes subscription data and the lottery once per batch", async () => {
    const plan = prize({
      id: 14,
      kind: "subscription",
      name: "月卡",
      planName: "Pro",
      validityDays: 30,
      amount: 0,
    });
    lotteryApi.draw
      .mockResolvedValueOnce(draw({ id: 1, prize: plan }))
      .mockResolvedValueOnce(draw({ id: 2, prize: plan }))
      .mockResolvedValueOnce(draw({ id: 3, prize: plan }));
    const { invalidate } = renderPage();
    await pickCount("3 连");
    await userEvent.click(
      within(await card()).getByRole("button", { name: "抽奖 3 次" }),
    );
    await screen.findByRole("dialog");
    for (const queryKey of [
      relayQueryKeys.subscriptions,
      relayQueryKeys.platformQuotas,
      relayQueryKeys.groups,
      relayQueryKeys.pricing,
      relayQueryKeys.dashboard,
    ]) {
      expect(invalidate).toHaveBeenCalledWith({ queryKey });
    }
    const lotteryCalls = invalidate.mock.calls.filter(
      ([filters]) =>
        JSON.stringify(filters?.queryKey) === JSON.stringify(LOTTERY_ALL),
    );
    expect(lotteryCalls).toHaveLength(1);
  });
});
