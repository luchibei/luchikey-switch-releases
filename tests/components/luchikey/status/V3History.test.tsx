import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const { mockInvoke, account, support } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  account: { userId: 1 },
  support: { enabled: false, openTickets: () => undefined },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: true,
    loading: false,
    status: { user: { id: account.userId } },
    openLogin: vi.fn(),
    reportError: vi.fn(),
  }),
}));
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => support,
}));

import { formatDayClock } from "@/components/luchikey/status/statusFormat";
import {
  callsTo,
  category,
  cellsFrom,
  component,
  createV3Gateway,
  endCalls,
  renderV3Page,
  rerenderV3Page,
  v3Status,
  win,
} from "./v3Gateway";

afterEach(() => {
  account.userId = 1;
  support.enabled = false;
  vi.useRealTimers();
  vi.clearAllMocks();
});

const LIVE_LAST_SLOT = 1795656300; // 01:25
const iso = (sec: number) => new Date(sec * 1000).toISOString();

/** 网关的截断：end 是最后一格的开始；window.end = end + 1 格，共 6 格 */
function historyFor(end: number, overrides: Record<string, unknown> = {}) {
  const windowEnd = end + 300;
  const windowStart = windowEnd - 1800;
  return v3Status({
    window: win(iso(windowStart), iso(windowEnd), end >= LIVE_LAST_SLOT),
    categories: [
      category({
        components: [
          component({ cells: cellsFrom(iso(windowStart), 6, "degraded") }),
        ],
      }),
    ],
    ...overrides,
  });
}

function setup(
  history: (end: number) => unknown = (end) => historyFor(end),
  live: () => unknown = () => v3Status(),
) {
  mockInvoke.mockImplementation(
    createV3Gateway({
      status: (q) => (q.end ? history(Number(q.end)) : live()),
    }),
  );
  return renderV3Page();
}

const rangeText = (start: string, end: string) =>
  `${formatDayClock(start, i18n.language)} – ${formatDayClock(end, i18n.language)}`;

async function clickOlder() {
  const older = await screen.findByRole("button", { name: "更早的时段" });
  await waitFor(() => expect(older).toBeEnabled());
  fireEvent.click(older);
}

describe("V3 history paging", () => {
  it("loads the older window and shows the history notice", async () => {
    setup();
    await clickOlder();
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("relay_call", {
        endpoint: "monitor.v3Status",
        args: { query: { end: "1795654500" } },
      }),
    );
    expect(
      await screen.findByText(
        rangeText("2026-11-26T00:30:00.000Z", "2026-11-26T01:00:00.000Z"),
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText("正在查看历史时段，不会自动刷新"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "回到最新" }),
    ).toBeInTheDocument();
  });

  it("pages from the returned window and returns to latest without a request", async () => {
    setup();
    await clickOlder();
    await screen.findByText("正在查看历史时段，不会自动刷新");
    await clickOlder();
    await waitFor(() => expect(endCalls(mockInvoke)).toContain("1795652700"));
    await screen.findByText(
      rangeText("2026-11-26T00:00:00.000Z", "2026-11-26T00:30:00.000Z"),
    );

    fireEvent.click(screen.getByRole("button", { name: "更新的时段" }));
    await screen.findByText(
      rangeText("2026-11-26T00:30:00.000Z", "2026-11-26T01:00:00.000Z"),
    );
    expect(endCalls(mockInvoke).every((end) => end !== "0")).toBe(true);

    const before = endCalls(mockInvoke).length;
    fireEvent.click(screen.getByRole("button", { name: "更新的时段" }));
    await waitFor(() =>
      expect(
        screen.queryByText("正在查看历史时段，不会自动刷新"),
      ).not.toBeInTheDocument(),
    );
    expect(endCalls(mockInvoke)).toHaveLength(before);
  });

  it("goes back to latest when the gateway says the window is latest", async () => {
    setup((end) =>
      historyFor(end, { window: win(iso(end - 1500), iso(end + 300), true) }),
    );
    await clickOlder();
    await waitFor(() => expect(endCalls(mockInvoke)).toContain("1795654500"));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "回到最新" })).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "更新的时段" })).toBeDisabled();
  });

  it("returns to latest immediately without calling the gateway", async () => {
    setup();
    await clickOlder();
    const back = await screen.findByRole("button", { name: "回到最新" });
    const calls = callsTo(mockInvoke, "monitor.v3Status").length;
    fireEvent.click(back);
    expect(
      screen.queryByText("正在查看历史时段，不会自动刷新"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(
        rangeText("2026-11-26T01:00:00Z", "2026-11-26T01:29:00Z"),
      ),
    ).toBeInTheDocument();
    expect(callsTo(mockInvoke, "monitor.v3Status")).toHaveLength(calls);
  });

  it("does not poll a history window", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setup();
    await clickOlder();
    await screen.findByText("正在查看历史时段，不会自动刷新");
    await waitFor(() => expect(endCalls(mockInvoke)).toHaveLength(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    expect(endCalls(mockInvoke)).toHaveLength(1);
  });

  it("keeps featured card and incident count live; hides tickets in history", async () => {
    support.enabled = true;
    const live = () =>
      v3Status({
        open_incidents: 2,
        featured: component({ id: 99, name: "核心主链路", availability: 99.9 }),
        categories: [category({ components: [component({ status: "down" })] })],
      });
    setup(
      (end) =>
        historyFor(end, {
          open_incidents: 0,
          featured: component({ id: 98, name: "历史置顶" }),
          categories: [
            category({ components: [component({ status: "down" })] }),
          ],
        }),
      live,
    );
    expect(
      await screen.findByRole("button", { name: "提交状态工单" }),
    ).toBeInTheDocument();
    await clickOlder();
    await screen.findByText("正在查看历史时段，不会自动刷新");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "提交状态工单" })).toBeNull(),
    );
    expect(screen.getByText("核心主链路")).toBeInTheDocument();
    expect(screen.queryByText("历史置顶")).toBeNull();
    expect(
      screen.getByRole("button", { name: /事件记录 \(2\)/ }),
    ).toBeInTheDocument();
  });

  it("shows a retryable error row when the window fails", async () => {
    setup(() => {
      throw { kind: "server", status: 500, message: "boom" };
    });
    await clickOlder();
    expect(
      await screen.findByText(/读取这个时段失败：/, {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    const before = endCalls(mockInvoke).length;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() =>
      expect(endCalls(mockInvoke).length).toBeGreaterThan(before),
    );
    expect(endCalls(mockInvoke).every((end) => end === "1795654500")).toBe(
      true,
    );
    expect(
      screen.getByRole("button", { name: "回到最新" }),
    ).toBeInTheDocument();
  });

  it("returns to latest and re-reads settings on a mode mismatch", async () => {
    setup(() => {
      throw {
        kind: "forbidden",
        status: 403,
        reason: "CHANNEL_MONITOR_MODE_MISMATCH",
        message: "mode mismatch",
      };
    });
    await screen.findByRole("button", { name: "更早的时段" });
    const settingsCalls = callsTo(mockInvoke, "settings.public").length;
    await clickOlder();
    await waitFor(() => expect(endCalls(mockInvoke)).toHaveLength(1));
    await waitFor(() =>
      expect(callsTo(mockInvoke, "settings.public").length).toBeGreaterThan(
        settingsCalls,
      ),
    );
    await waitFor(() =>
      expect(
        screen.queryByText("正在查看历史时段，不会自动刷新"),
      ).not.toBeInTheDocument(),
    );
  });

  it("disables older at the 7-day limit and hides paging for empty windows", async () => {
    const { unmount } = setup(undefined, () =>
      v3Status({
        window: win(
          "2026-11-26T01:00:00Z",
          "2026-11-26T01:30:00Z",
          true,
          false,
        ),
      }),
    );
    expect(
      await screen.findByRole("button", { name: "更早的时段" }),
    ).toBeDisabled();
    expect(screen.getByText("只能查看最近 7 天")).toBeInTheDocument();
    unmount();

    setup(undefined, () => v3Status({ window: win("", "", true, false) }));
    await screen.findByText("系统状态");
    expect(screen.queryByRole("button", { name: "更早的时段" })).toBeNull();
    expect(endCalls(mockInvoke)).toEqual([]);
  });

  it("refreshes the shown window from the header and resets on account switch", async () => {
    const view = setup();
    await clickOlder();
    await screen.findByText("正在查看历史时段，不会自动刷新");
    await waitFor(() => expect(endCalls(mockInvoke)).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() =>
      expect(endCalls(mockInvoke)).toEqual(["1795654500", "1795654500"]),
    );

    account.userId = 2;
    rerenderV3Page(view);
    await waitFor(() =>
      expect(
        screen.queryByText("正在查看历史时段，不会自动刷新"),
      ).not.toBeInTheDocument(),
    );
  });

  it("shows spinner on Newer (not Older) when paging forward into an uncached window (P2)", async () => {
    let pendingResolve: ((v: unknown) => void) | null = null;
    const seen = new Set<string>();
    const view = setup((end) => {
      const key = String(end);
      if (seen.has(key)) {
        return new Promise((resolve) => {
          pendingResolve = resolve;
        });
      }
      seen.add(key);
      return historyFor(end);
    });
    await clickOlder();
    await screen.findByText("正在查看历史时段，不会自动刷新");
    await clickOlder();
    await screen.findByText(
      rangeText("2026-11-26T00:00:00.000Z", "2026-11-26T00:30:00.000Z"),
    );
    await view.client.invalidateQueries({
      queryKey: ["luchikey-relay", "channel-status", "v3-window", 1795654500],
      refetchType: "none",
    });

    const olderBtn = screen.getByRole("button", { name: "更早的时段" });
    const newerBtn = screen.getByRole("button", { name: "更新的时段" });
    fireEvent.click(newerBtn);

    await waitFor(() => {
      expect(newerBtn).toHaveAttribute("aria-busy", "true");
      expect(olderBtn).not.toHaveAttribute("aria-busy", "true");
    });

    await act(async () => {
      pendingResolve?.(historyFor(1795654500));
    });
    await waitFor(() =>
      expect(newerBtn).not.toHaveAttribute("aria-busy", "true"),
    );
  });

  it("reveals, scrolls to, and highlights target component when jumping from IncidentsDialog even on latest window (P1-40)", async () => {
    const scrollIntoView = vi.fn();
    const origScroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      mockInvoke.mockImplementation(
        createV3Gateway({
          status: () =>
            v3Status({
              open_incidents: 1,
              categories: [
                category({
                  id: 1,
                  name: "Claude",
                  components: [component({ id: 10, name: "Claude 标准" })],
                }),
                category({
                  id: 2,
                  name: "OpenAI",
                  components: [component({ id: 20, name: "Codex" })],
                }),
              ],
            }),
          incidents: () => ({
            total: 1,
            page: 1,
            page_size: 20,
            since: "2026-11-19T01:30:00Z",
            items: [
              {
                component_id: 10,
                component_name: "Claude 标准",
                started_at: "2026-11-26T01:20:00Z",
                ended_at: null,
                down_slots: 2,
                top_error: "timeout",
              },
            ],
          }),
        }),
      );
      renderV3Page();
      await screen.findByText("Claude 标准");

      // 折叠 Claude 分类，并输入只命中 OpenAI 的搜索词
      const collapseButtons = screen.getAllByRole("button", {
        name: /1 个组件/,
      });
      fireEvent.click(collapseButtons[0]!);
      expect(screen.queryByText("Claude 标准")).toBeNull();
      const searchInput = screen.getByRole("searchbox", { name: "搜索组件" });
      fireEvent.change(searchInput, { target: { value: "Codex" } });
      expect(screen.queryByText("Claude 标准")).toBeNull();

      // 在最新窗口打开事件记录并点击「在状态条中查看」
      fireEvent.click(screen.getByRole("button", { name: /事件记录 \(1\)/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: "在状态条中查看" }),
      );

      // 必须清空搜索、展开被折叠的分类、滚动并高亮目标组件
      await waitFor(() => expect(searchInput).toHaveValue(""));
      const compEl = await screen.findByText("Claude 标准");
      const section = compEl.closest("[data-v3-component-id='10']");
      expect(section).not.toBeNull();
      await waitFor(() =>
        expect(section).toHaveAttribute("data-highlighted", "true"),
      );
      expect(scrollIntoView).toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = origScroll;
    }
  });
});
