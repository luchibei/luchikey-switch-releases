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
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";
import { lotteryPool } from "./lotteryPools";
import { signedIn } from "./noticeFixtures";

const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));
const usageApi = vi.hoisted(() => ({ publicSettings: vi.fn() }));
const lotteryApi = vi.hoisted(() => ({ pools: vi.fn() }));
const lotteryIntent = vi.hoisted(() => ({ openLotteryPage: vi.fn() }));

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
vi.mock("@/components/luchikey/lottery/lotteryIntent", () => lotteryIntent);

import { LotteryPendingSection } from "@/components/luchikey/notices/LotteryPendingSection";

function renderSection(onBeforeOpen = vi.fn()) {
  const view = render(
    <QueryClientProvider client={createTestQueryClient()}>
      <LotteryPendingSection onBeforeOpen={onBeforeOpen} />
    </QueryClientProvider>,
  );
  return { onBeforeOpen, ...view };
}

async function flush() {
  await act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue(signedIn());
  usageApi.publicSettings
    .mockReset()
    .mockResolvedValue({ lotteryEnabled: true });
  lotteryApi.pools.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("LotteryPendingSection", () => {
  it("lists the pools with draws and marks paused ones", async () => {
    lotteryApi.pools.mockResolvedValue([
      lotteryPool({ id: 1, name: "单笔池", available: 2 }),
      lotteryPool({ id: 2, name: "空池", available: 0 }),
      lotteryPool({ id: 3, name: "暂停池", available: 4, drawEnabled: false }),
    ]);
    renderSection();
    const section = await screen.findByRole("region", { name: "待抽奖" });
    // 右上角只算现在能抽的
    expect(
      within(section).getByRole("heading", { name: "待抽奖" }).parentElement,
    ).toHaveTextContent("可抽 2 次");
    const rows = within(section).getAllByRole("button");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("单笔池可抽 2 次");
    expect(rows[1]).toHaveTextContent("暂停池4 次已保留 · 抽奖暂停中");
    expect(within(section).queryByText("空池")).toBeNull();
  });

  it("closes the dialog first and opens the lottery at that pool", async () => {
    lotteryApi.pools.mockResolvedValue([
      lotteryPool({ id: 7, name: "七号池" }),
    ]);
    const { onBeforeOpen } = renderSection();
    await userEvent.click(
      await screen.findByRole("button", { name: /七号池/ }),
    );
    expect(onBeforeOpen).toHaveBeenCalledTimes(1);
    expect(lotteryIntent.openLotteryPage).toHaveBeenCalledWith(7);
    expect(onBeforeOpen.mock.invocationCallOrder[0]).toBeLessThan(
      lotteryIntent.openLotteryPage.mock.invocationCallOrder[0],
    );
  });

  it("renders nothing while loading, after a failure or without draws", async () => {
    lotteryApi.pools.mockReturnValueOnce(new Promise(() => {}));
    const loading = renderSection();
    await waitFor(() => expect(lotteryApi.pools).toHaveBeenCalled());
    await flush();
    expect(loading.container).toBeEmptyDOMElement();
    loading.unmount();

    lotteryApi.pools.mockRejectedValueOnce({ kind: "local", message: "x" });
    const failed = renderSection();
    await waitFor(() => expect(lotteryApi.pools).toHaveBeenCalledTimes(2));
    await flush();
    expect(failed.container).toBeEmptyDOMElement();
    failed.unmount();

    lotteryApi.pools.mockResolvedValueOnce([lotteryPool({ available: 0 })]);
    const none = renderSection();
    await waitFor(() => expect(lotteryApi.pools).toHaveBeenCalledTimes(3));
    await flush();
    expect(none.container).toBeEmptyDOMElement();
  });
});
