import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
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
import {
  formatProbability,
  lotteryErrorMessage,
} from "@/components/luchikey/lottery/lotteryText";
import {
  markPendingDrawSent,
  readPendingDraw,
  savePendingDrawBatch,
} from "@/lib/luchikey/lotteryDrawStore";

const KEY_1 = "11111111-1111-4111-8111-111111111111";
const KEY_2 = "22222222-2222-4222-8222-222222222222";
const KEY_3 = "33333333-3333-4333-8333-333333333333";
const LOTTERY_ALL = ["luchikey-relay", "lottery"];
const randomUUID = vi.fn();

function renderPage(client: QueryClient = createTestQueryClient()) {
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const view = render(
    <QueryClientProvider client={client}>
      <LotteryPage onNavigate={vi.fn()} />
    </QueryClientProvider>,
  );
  return { client, invalidate, unmount: view.unmount };
}

async function drawButton(name: string | RegExp = "抽奖") {
  const card = await screen.findByRole("region", { name: "充值好礼" });
  return within(card).getByRole("button", { name });
}

/** 这个奖池（账号 42、奖池 3）在本机记着的待确认键 */
function stored() {
  return readPendingDraw(42, 3);
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  preferReducedMotion();
  localStorage.clear();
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
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("drawing", () => {
  it("saves the key before sending and replays it after a network error", async () => {
    let storedWhenSent: readonly string[] | null = null;
    lotteryApi.draw
      .mockImplementationOnce(async () => {
        storedWhenSent = stored();
        throw { kind: "network", message: "offline" };
      })
      .mockResolvedValueOnce(draw())
      .mockResolvedValueOnce(draw({ id: 502 }));
    const { invalidate } = renderPage();

    await userEvent.click(await drawButton());
    expect(await screen.findByText(/结果还没确认/)).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalled();
    // 请求发出时键已经在本机了
    expect(storedWhenSent).toEqual([KEY_1]);
    expect(stored()).toEqual([KEY_1]);

    // 「查询上次抽奖结果」用同一个键：网关回原来那一次，不多扣
    await userEvent.click(await drawButton("查询上次抽奖结果"));
    expect(lotteryApi.draw).toHaveBeenNthCalledWith(1, 3, KEY_1);
    expect(lotteryApi.draw).toHaveBeenNthCalledWith(2, 3, KEY_1);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("+$1.50")).toBeTruthy();
    expect(within(dialog).getByText("已到账，可直接使用")).toBeTruthy();
    // 结果显示出来以后才删键
    await waitFor(() => expect(stored()).toBeNull());
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.status,
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: relayQueryKeys.dashboard,
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: LOTTERY_ALL });

    await userEvent.click(within(dialog).getByRole("button", { name: "好的" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(await drawButton());
    await waitFor(() => expect(lotteryApi.draw).toHaveBeenCalledTimes(3));
    expect(lotteryApi.draw).toHaveBeenNthCalledWith(3, 3, KEY_2);
  });

  it("still offers the same key after the app restarts", async () => {
    lotteryApi.draw.mockRejectedValueOnce({ kind: "timeout", message: "slow" });
    const first = renderPage();
    await userEvent.click(await drawButton());
    await screen.findByText(/结果还没确认/);
    first.unmount();

    // 重启：新的查询缓存、新挂载的页面，只有 localStorage 留着（存储模块不在内存里记键）
    lotteryApi.pools.mockResolvedValue([
      pool({ available: 0, drawEnabled: false }),
    ]);
    lotteryApi.draw.mockResolvedValueOnce(draw());
    renderPage();
    const retry = await drawButton("查询上次抽奖结果");
    // 次数是 0、奖池暂停了也能查（网关先按键找原来那一次）
    expect(retry).toBeEnabled();
    await userEvent.click(retry);
    expect(lotteryApi.draw).toHaveBeenLastCalledWith(3, KEY_1);
    await screen.findByRole("dialog");
    await waitFor(() => expect(stored()).toBeNull());
  });

  it.each([
    ["a 500", { kind: "server", status: 500, message: "boom" }],
    ["a 429", { kind: "rateLimited", status: 429, message: "slow down" }],
    ["an unreadable answer", { kind: "unexpectedResponse", message: "zod" }],
  ])("keeps the key after %s", async (_name, error) => {
    lotteryApi.draw.mockRejectedValueOnce(error);
    renderPage();
    await userEvent.click(await drawButton());
    expect(await drawButton("查询上次抽奖结果")).toBeInTheDocument();
    expect(stored()).toEqual([KEY_1]);
  });

  it.each([
    [
      "no tickets",
      {
        kind: "conflict",
        status: 409,
        reason: "LOTTERY_NO_TICKETS",
        message: "no tickets",
      },
      "这个奖池没有可抽次数了。",
    ],
    [
      "lottery off",
      {
        kind: "forbidden",
        status: 403,
        reason: "LOTTERY_DISABLED",
        message: "off",
      },
      "站点暂未开启抽奖。",
    ],
  ])(
    "drops the key and refreshes when the gateway says %s",
    async (_n, error, text) => {
      lotteryApi.draw
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce(draw());
      const { invalidate } = renderPage();

      await userEvent.click(await drawButton());
      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(stored()).toBeNull();
      expect(invalidate).toHaveBeenCalledWith({ queryKey: LOTTERY_ALL });
      // 下一次是新的抽奖、新的键
      await userEvent.click(await drawButton("抽奖"));
      await waitFor(() => expect(lotteryApi.draw).toHaveBeenCalledTimes(2));
      expect(lotteryApi.draw).toHaveBeenNthCalledWith(2, 3, KEY_2);
    },
  );

  it("does not send the draw when the key cannot be saved", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    renderPage();
    await userEvent.click(await drawButton());
    const text = /没能在本机记下这次抽奖/;
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(text));
    expect(lotteryApi.draw).not.toHaveBeenCalled();
  });

  it("drops a first key on a lost session but keeps a replayed one", async () => {
    const expired = { kind: "sessionExpired", message: "expired" };
    lotteryApi.draw.mockRejectedValueOnce(expired);
    renderPage();
    await userEvent.click(await drawButton());
    await waitFor(() =>
      expect(account.reportError).toHaveBeenCalledWith(expired),
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(stored()).toBeNull();
  });

  it("keeps a replayed key on a lost session", async () => {
    savePendingDrawBatch(42, 3, [KEY_3]);
    markPendingDrawSent(42, 3, KEY_3);
    const expired = { kind: "notSignedIn", message: "signed out" };
    lotteryApi.draw.mockRejectedValueOnce(expired);
    renderPage();
    await userEvent.click(await drawButton("查询上次抽奖结果"));
    await waitFor(() =>
      expect(account.reportError).toHaveBeenCalledWith(expired),
    );
    expect(lotteryApi.draw).toHaveBeenCalledWith(3, KEY_3);
    expect(stored()).toEqual([KEY_3]);
  });

  it("leaves the store alone when the account changed during the draw", async () => {
    const client = createTestQueryClient();
    lotteryApi.draw.mockImplementationOnce(async () => {
      client.setQueryData(relayQueryKeys.status, {
        ...SIGNED_IN,
        user: { ...SIGNED_IN.user, id: 43 },
      });
      return draw();
    });
    renderPage(client);
    await userEvent.click(await drawButton());
    await waitFor(() => expect(lotteryApi.draw).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    // 键留在原账号名下：换回来还能查
    expect(stored()).toEqual([KEY_1]);
  });
});

describe("formatProbability", () => {
  it("shows up to four decimals and a floor for tiny odds", () => {
    expect(formatProbability(0.123456, "en")).toBe("12.3456%");
    expect(formatProbability(0.125, "zh")).toBe("12.5%");
    expect(formatProbability(0.0000001, "en")).toBe("<0.0001%");
    expect(formatProbability(0, "en")).toBe("0%");
  });
});

describe("lotteryErrorMessage", () => {
  const t = i18n.getFixedT("zh");
  it.each([
    ["LOTTERY_NO_TICKETS", "这个奖池没有可抽次数了。"],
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
        <DrawResultDialog draws={[drawn]} variant={variant} onClose={vi.fn()} />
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

describe("LotteryPage account switch isolation", () => {
  it("clears previous account draw result and does not settle prior account pending keys", async () => {
    account.status = { signedIn: true, user: { id: 42 } };
    try {
      lotteryApi.pools.mockResolvedValue([pool()]);
      lotteryApi.draw.mockResolvedValue(draw());
      const user = userEvent.setup();
      const client = createTestQueryClient();
      const { rerender } = render(
        <QueryClientProvider client={client}>
          <LotteryPage onNavigate={vi.fn()} />
        </QueryClientProvider>,
      );

      await user.click(await drawButton());
      expect(await screen.findByRole("dialog")).toBeInTheDocument();

      // Switch to account 99: prior account's draw result dialog must close
      account.status = { signedIn: true, user: { id: 99 } };
      rerender(
        <QueryClientProvider client={client}>
          <LotteryPage onNavigate={vi.fn()} />
        </QueryClientProvider>,
      );

      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );

      // Switching back to account 42 must not resurrect the cleared result dialog
      account.status = { signedIn: true, user: { id: 42 } };
      rerender(
        <QueryClientProvider client={client}>
          <LotteryPage onNavigate={vi.fn()} />
        </QueryClientProvider>,
      );
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    } finally {
      account.status = { signedIn: true, user: { id: 42 } };
    }
  });
});
