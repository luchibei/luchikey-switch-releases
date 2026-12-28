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
import { createTestQueryClient } from "../../../utils/testQueryClient";
import { EMPTY_RECORDS, SIGNED_IN, draw, pool, prize } from "./lotteryFixtures";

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
// 动画不减速（这个文件只测揭晓动画）
const reduced = vi.hoisted(() => ({ value: false }));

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
vi.mock("framer-motion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("framer-motion")>()),
  useReducedMotion: () => reduced.value,
}));
vi.mock("@/hooks/usePrefersReducedMotion", () => ({
  usePrefersReducedMotion: () => reduced.value,
}));

import { DrawReel } from "@/components/luchikey/lottery/DrawReel";
import { LotteryPage } from "@/components/luchikey/lottery/LotteryPage";
import {
  markPendingDrawConfirmed,
  markPendingDrawSent,
  readPendingDraw,
  savePendingDrawBatch,
} from "@/lib/luchikey/lotteryDrawStore";

const KEY = "11111111-1111-4111-8111-111111111111";

function renderPage() {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <LotteryPage onNavigate={vi.fn()} />
    </QueryClientProvider>,
  );
}

async function startDraw() {
  renderPage();
  const card = await screen.findByRole("region", { name: "充值好礼" });
  await userEvent.click(within(card).getByRole("button", { name: "抽奖" }));
  return screen.findByRole("dialog");
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  reduced.value = false;
  localStorage.clear();
  vi.stubGlobal("crypto", {
    randomUUID: () => KEY,
    getRandomValues: <T extends ArrayBufferView>(array: T) => array,
  });
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  usageApi.publicSettings
    .mockReset()
    .mockResolvedValue({ lotteryEnabled: true });
  lotteryApi.pools.mockReset().mockResolvedValue([
    pool({
      prizes: [
        prize({ id: 11, weight: 3 }),
        prize({ id: 12, name: "五美元", amount: 5, weight: 1 }),
      ],
    }),
  ]);
  lotteryApi.draw.mockReset().mockResolvedValue(draw());
  lotteryApi.records.mockReset().mockResolvedValue(EMPTY_RECORDS);
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("DrawReel", () => {
  it("rolls first and keeps the key until the reveal is skipped", async () => {
    const dialog = await startDraw();
    const reel = within(dialog).getByRole("group", {
      name: "正在揭晓抽奖结果",
    });
    expect(reel).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).queryByText("已到账，可直接使用")).toBeNull();
    expect(
      within(dialog).getByText(/滚动排列和停靠位置仅为动画效果/),
    ).toBeInTheDocument();
    // 还没揭晓：键留着（这时关掉应用，下次查询会重放出同一个结果）
    expect(readPendingDraw(42, 3)).toEqual([KEY]);

    await userEvent.click(
      within(dialog).getByRole("button", { name: "跳过动画" }),
    );
    expect(within(dialog).getByText("已到账，可直接使用")).toBeInTheDocument();
    expect(within(dialog).queryByTestId("lk-lottery-reel")).toBeNull();
    await waitFor(() => expect(readPendingDraw(42, 3)).toBeNull());
  });

  it("shows the result at once with reduced motion", async () => {
    reduced.value = true;
    const dialog = await startDraw();
    expect(within(dialog).queryByTestId("lk-lottery-reel")).toBeNull();
    expect(within(dialog).getByText("已到账，可直接使用")).toBeInTheDocument();
    await waitFor(() => expect(readPendingDraw(42, 3)).toBeNull());
  });

  it("does not roll when opening a past win", async () => {
    lotteryApi.records.mockResolvedValue({
      ...EMPTY_RECORDS,
      items: [draw()],
      total: 1,
      pages: 1,
    });
    renderPage();
    await userEvent.click(
      await screen.findByRole("button", { name: /1\.5 美元余额/ }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByTestId("lk-lottery-reel")).toBeNull();
    expect(within(dialog).getByText("中奖详情")).toBeInTheDocument();
  });

  it("does not replay the reel when viewing already-confirmed local results", async () => {
    const keys = [
      KEY,
      "22222222-2222-4222-8222-222222222222",
      "33333333-3333-4333-8333-333333333333",
    ];
    savePendingDrawBatch(42, 3, keys);
    markPendingDrawSent(42, 3, keys[0]);
    markPendingDrawConfirmed(42, 3, keys[0], draw());
    renderPage();
    const card = await screen.findByRole("region", { name: "充值好礼" });
    await userEvent.click(
      within(card).getByRole("button", { name: "查看已完成结果 (1)" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByTestId("lk-lottery-reel")).toBeNull();
    expect(within(dialog).getByText("已到账，可直接使用")).toBeInTheDocument();
  });
});

describe("DrawReel rows", () => {
  it("keeps the cards when the pools refresh mid-roll", () => {
    const draws = [draw()];
    const onDone = vi.fn();
    const { rerender } = render(
      <DrawReel draws={draws} prizes={[prize()]} onDone={onDone} />,
    );
    const reel = screen.getByTestId("lk-lottery-reel");
    const before = reel.textContent;
    // 抽完刷新奖池：同一批结果，奖品换了一份新数组（多了一个 20 美元的奖品）
    rerender(
      <DrawReel
        draws={draws}
        prizes={[prize(), prize({ id: 13, name: "二十美元", amount: 20 })]}
        onDone={onDone}
      />,
    );
    expect(screen.getByTestId("lk-lottery-reel").textContent).toBe(before);
    expect(before).not.toMatch(/20/);
    expect(onDone).not.toHaveBeenCalled();
  });
});
