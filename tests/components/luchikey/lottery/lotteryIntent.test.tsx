import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import {
  EMPTY_RECORDS,
  SIGNED_IN,
  pool,
  preferReducedMotion,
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
  clearLotteryIntent,
  openLotteryPage,
} from "@/components/luchikey/lottery/lotteryIntent";
import { provideAppNavigation } from "@/components/luchikey/appNavigation";

const scrollIntoView = vi.fn();
const navigate = vi.fn();
let dropNavigation: () => void = () => {};

function renderPage() {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <LotteryPage onNavigate={vi.fn()} />
    </QueryClientProvider>,
  );
}

function heading(name: string): HTMLElement {
  return screen.getByRole("heading", { level: 2, name });
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  preferReducedMotion();
  clearLotteryIntent();
  Element.prototype.scrollIntoView = scrollIntoView;
  scrollIntoView.mockReset();
  dropNavigation = provideAppNavigation(navigate);
  relayAccountApi.status.mockReset().mockResolvedValue(SIGNED_IN);
  usageApi.publicSettings
    .mockReset()
    .mockResolvedValue({ lotteryEnabled: true });
  lotteryApi.pools
    .mockReset()
    .mockResolvedValue([
      pool({ id: 1, name: "暂停池", available: 4, drawEnabled: false }),
      pool({ id: 2, name: "空池", available: 0 }),
      pool({ id: 3, name: "目标池", available: 2 }),
    ]);
  lotteryApi.records.mockReset().mockResolvedValue(EMPTY_RECORDS);
});

afterEach(() => {
  dropNavigation();
  clearLotteryIntent();
});

describe("openLotteryPage", () => {
  it("navigates and lands on the requested pool once the pools load", async () => {
    expect(openLotteryPage(3)).toBe(true);
    expect(navigate).toHaveBeenCalledWith("lkLottery");
    renderPage();
    await waitFor(() => expect(heading("目标池")).toHaveFocus());
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledWith({
      block: "start",
      behavior: "auto",
    });
    expect(screen.getByTestId("lk-lottery-pool-3")).toHaveAttribute(
      "data-highlighted",
      "true",
    );
  });

  it("stays at the top without errors when the pool is gone", async () => {
    openLotteryPage(99);
    renderPage();
    await screen.findByRole("region", { name: "目标池" });
    await act(async () => {
      await Promise.resolve();
    });
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("reaches a page that is already open through the subscription", async () => {
    renderPage();
    await screen.findByRole("region", { name: "目标池" });
    expect(scrollIntoView).not.toHaveBeenCalled();
    act(() => {
      openLotteryPage(2);
    });
    await waitFor(() => expect(heading("空池")).toHaveFocus());
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("picks the first open pool with draws when no pool is named", async () => {
    openLotteryPage();
    renderPage();
    // 暂停的、没次数的都跳过
    await waitFor(() => expect(heading("目标池")).toHaveFocus());
  });

  it("ignores the request when the lottery is off", async () => {
    usageApi.publicSettings.mockResolvedValue({ lotteryEnabled: false });
    openLotteryPage(3);
    renderPage();
    expect(await screen.findByText("抽奖暂未开启")).toBeInTheDocument();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});
