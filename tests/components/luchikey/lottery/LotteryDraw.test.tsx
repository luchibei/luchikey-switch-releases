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
import { DrawResultDialog } from "@/components/luchikey/lottery/DrawResultDialog";
import { resetDrawKeys } from "@/components/luchikey/lottery/drawKeys";
import { lotteryErrorMessage } from "@/components/luchikey/lottery/lotteryText";

const KEY_1 = "11111111-1111-4111-8111-111111111111";
const KEY_2 = "22222222-2222-4222-8222-222222222222";
const KEY_3 = "33333333-3333-4333-8333-333333333333";
const randomUUID = vi.fn();

function renderPage() {
  const client = createTestQueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  render(
    <QueryClientProvider client={client}>
      <LotteryPage onNavigate={vi.fn()} />
    </QueryClientProvider>,
  );
  return { client, invalidate };
}

async function drawButton(name = "抽奖") {
  const card = await screen.findByRole("region", { name: "充值好礼" });
  return within(card).getByRole("button", { name });
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  preferReducedMotion();
  resetDrawKeys();
  randomUUID
    .mockReset()
    .mockReturnValueOnce(KEY_1)
    .mockReturnValueOnce(KEY_2)
    .mockReturnValueOnce(KEY_3);
  vi.stubGlobal("crypto", {
    randomUUID,
    getRandomValues: <T extends ArrayBufferView>(array: T) => array,
  });
  toast.error.mockClear();
  account.reportError.mockClear();
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  usageApi.publicSettings
    .mockReset()
    .mockResolvedValue({ lotteryEnabled: true });
  lotteryApi.pools.mockReset().mockResolvedValue([pool()]);
  lotteryApi.draw.mockReset();
  lotteryApi.records.mockReset().mockResolvedValue(EMPTY_RECORDS);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("drawing", () => {
  it("reuses the key after a network error and takes a fresh one after success", async () => {
    lotteryApi.draw
      .mockRejectedValueOnce({ kind: "network", message: "offline" })
      .mockResolvedValueOnce(draw())
      .mockResolvedValueOnce(draw({ id: 502 }));
    const { invalidate } = renderPage();

    await userEvent.click(await drawButton());
    expect(await screen.findByText(/结果还没确认/)).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalled();

    // 「重试」用同一个键：网关回原来那一次，不多扣
    await userEvent.click(await drawButton("重试"));
    expect(lotteryApi.draw).toHaveBeenNthCalledWith(1, 3, KEY_1);
    expect(lotteryApi.draw).toHaveBeenNthCalledWith(2, 3, KEY_1);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("+$1.50")).toBeTruthy();
    expect(within(dialog).getByText("已到账，可直接使用")).toBeTruthy();
    // 余额奖品：会员卡上的余额跟着刷新，奖池和记录也刷新
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.status,
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.dashboard,
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["luchikey-relay", "lottery"],
    });

    await userEvent.click(within(dialog).getByRole("button", { name: "好的" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(await drawButton());
    await waitFor(() => expect(lotteryApi.draw).toHaveBeenCalledTimes(3));
    expect(lotteryApi.draw).toHaveBeenNthCalledWith(3, 3, KEY_2);
  });

  it("drops the key when the gateway refuses the draw", async () => {
    lotteryApi.draw
      .mockRejectedValueOnce({
        kind: "conflict",
        status: 409,
        reason: "LOTTERY_NO_TICKETS",
        message: "no tickets",
      })
      .mockResolvedValueOnce(draw());
    renderPage();

    await userEvent.click(await drawButton());
    expect(
      await screen.findByText("这个奖池没有可用的抽奖次数了。"),
    ).toBeInTheDocument();
    // 不是「重试」：下一次是新的抽奖、新的键
    await userEvent.click(await drawButton("抽奖"));
    await waitFor(() => expect(lotteryApi.draw).toHaveBeenCalledTimes(2));
    expect(lotteryApi.draw).toHaveBeenNthCalledWith(1, 3, KEY_1);
    expect(lotteryApi.draw).toHaveBeenNthCalledWith(2, 3, KEY_2);
  });

  it("hands a lost session to the account provider", async () => {
    const expired = { kind: "sessionExpired", message: "expired" };
    lotteryApi.draw.mockRejectedValueOnce(expired);
    renderPage();
    await userEvent.click(await drawButton());
    await waitFor(() =>
      expect(account.reportError).toHaveBeenCalledWith(expired),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("lotteryErrorMessage", () => {
  const t = i18n.getFixedT("zh");
  it.each([
    ["LOTTERY_NO_TICKETS", "这个奖池没有可用的抽奖次数了。"],
    ["LOTTERY_PAUSED", "这个奖池暂停抽奖了，次数会保留。"],
    ["LOTTERY_EMPTY", "这个奖池的奖品已经抽完了。"],
    ["LOTTERY_DISABLED", "站点暂未开启抽奖。"],
    ["LOTTERY_USER_INACTIVE", "账号暂时不能参加抽奖，请联系客服。"],
    ["LOTTERY_POOL_NOT_FOUND", "奖池已下线或不存在，请刷新。"],
    ["LOTTERY_KEY_REUSED", "这次抽奖的请求和别的奖池冲突了，请再点一次抽奖。"],
  ])("maps %s", (reason, text) => {
    expect(
      lotteryErrorMessage(t, { kind: "conflict", reason, message: "x" }),
    ).toBe(text);
  });

  it("falls back to the shared relay messages", () => {
    expect(
      lotteryErrorMessage(t, {
        kind: "conflict",
        reason: "constructor",
        message: "x",
      }),
    ).not.toContain("function");
  });
});

describe("DrawResultDialog", () => {
  function renderResult(
    drawn: ReturnType<typeof draw>,
    variant: "fresh" | "record" = "fresh",
  ) {
    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <DrawResultDialog draw={drawn} variant={variant} onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    return screen.getByRole("dialog");
  }

  it("shows a balance prize as credited", () => {
    const dialog = renderResult(draw());
    expect(within(dialog).getByText("恭喜中奖")).toBeTruthy();
    expect(within(dialog).getByText("+$1.50")).toBeTruthy();
    expect(within(dialog).getByText("已到账，可直接使用")).toBeTruthy();
  });

  it("shows the plan and validity of a subscription prize", () => {
    const dialog = renderResult(
      draw({
        prize: prize({
          kind: "subscription",
          name: "月卡",
          planName: "Pro 月卡",
          validityDays: 30,
          poolName: "充值好礼",
        }),
      }),
    );
    expect(within(dialog).getByText("Pro 月卡")).toBeTruthy();
    expect(within(dialog).getByText("有效期 30 天")).toBeTruthy();
  });

  it("shows a text prize with a copy button", async () => {
    const dialog = renderResult(
      draw({
        prize: prize({ kind: "text", name: "口令", text: "LUCKY-2026" }),
      }),
      "record",
    );
    expect(within(dialog).getByText("中奖详情")).toBeTruthy();
    expect(within(dialog).getByText("LUCKY-2026")).toBeTruthy();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "复制内容" }),
    );
    expect(copyText).toHaveBeenCalledWith("LUCKY-2026");
  });
});
