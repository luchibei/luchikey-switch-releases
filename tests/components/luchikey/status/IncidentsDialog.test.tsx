import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  i18n.addResourceBundle(
    "zh",
    "translation",
    { common: { close: "关闭" } },
    true,
    true,
  );
});

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

import { IncidentsDialog } from "@/components/luchikey/status/IncidentsDialog";
import { formatDateTime } from "@/lib/luchikey/format";
import { callsTo, createV3Gateway } from "./v3Gateway";

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const NOW = "2026-11-26T01:30:00Z";
const SINCE = "2026-11-19T01:30:00Z";

const incident = (overrides: Record<string, unknown> = {}) => ({
  component_id: 10,
  component_name: "Claude 标准",
  started_at: "2026-11-26T01:05:00Z",
  ended_at: null,
  down_slots: 3,
  top_error: "timeout",
  ...overrides,
});

function setup(
  incidents: (q: Record<string, string>) => unknown,
  onJump = vi.fn(),
) {
  mockInvoke.mockImplementation(createV3Gateway({ incidents }));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <IncidentsDialog
        open
        onOpenChange={() => undefined}
        jump={{ resolve: () => 1795650000, onJump }}
      />
    </QueryClientProvider>,
  );
  return onJump;
}

const page = (items: unknown[], overrides: Record<string, unknown> = {}) => ({
  total: items.length,
  page: 1,
  page_size: 20,
  since: SINCE,
  items,
  ...overrides,
});

describe("V3 incidents dialog", () => {
  it("states the covered range from since, or — without it", async () => {
    setup(() => page([]));
    expect(
      await screen.findByText(
        new RegExp(`统计范围：${formatDateTime(SINCE, i18n.language)} 至今`),
      ),
    ).toBeInTheDocument();
  });

  it("falls back to — when since is missing", async () => {
    setup(() => page([], { since: null }));
    expect(await screen.findByText(/统计范围：— 至今/)).toBeInTheDocument();
  });

  it("shows status, duration, reason and range for each incident", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(NOW));
    setup(() =>
      page([
        incident(),
        incident({
          component_name: "Codex",
          started_at: "2026-11-26T00:00:00Z",
          ended_at: "2026-11-26T01:05:00Z",
          top_error: "mystery_code",
        }),
        incident({ component_name: "GPT", top_error: null }),
      ]),
    );
    expect(await screen.findByText("Claude 标准")).toBeInTheDocument();
    expect(screen.getAllByText("进行中")).toHaveLength(2);
    expect(screen.getByText("已恢复")).toBeInTheDocument();
    expect(screen.getAllByText("持续 25 分钟")).toHaveLength(2);
    expect(screen.getByText("持续 1 小时 5 分钟")).toBeInTheDocument();
    expect(screen.getByText("超时 · 共 3 个时段异常")).toBeInTheDocument();
    expect(screen.getAllByText("其他 · 共 3 个时段异常")).toHaveLength(2);
    expect(document.body.innerHTML).not.toContain("mystery_code");
    const locale = i18n.language;
    expect(
      screen.getByText(
        `${formatDateTime("2026-11-26T00:00:00Z", locale)} → ${formatDateTime("2026-11-26T01:05:00Z", locale)}`,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText(
        `${formatDateTime("2026-11-26T01:05:00Z", locale)} → 至今`,
      ),
    ).toHaveLength(2);
  });

  it("pages with totals and the gateway page size", async () => {
    setup((q) =>
      page([incident({ component_name: `第 ${q.page} 页` })], {
        total: 45,
        page: Number(q.page),
      }),
    );
    expect(await screen.findByText("共 45 条")).toBeInTheDocument();
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    await waitFor(() =>
      expect(callsTo(mockInvoke, "monitor.v3Incidents")).toContainEqual({
        page: "2",
        page_size: "20",
      }),
    );
    expect(await screen.findByText("2 / 3")).toBeInTheDocument();
  });

  it("shows only the total when it fits one page", async () => {
    setup(() => page([incident()], { total: 5 }));
    expect(await screen.findByText("共 5 条")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "下一页" })).toBeNull();
  });

  it("shows load errors with retry and the empty state", async () => {
    let fail = true;
    setup(() => {
      if (fail) throw { kind: "forbidden", status: 403, message: "nope" };
      return page([]);
    });
    expect(await screen.findByText(/读取事件记录失败：/)).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("最近没有事件记录。")).toBeInTheDocument();
  });

  it("jumps to the bars from an incident with component info", async () => {
    const onJump = setup(() => page([incident()]));
    fireEvent.click(
      await screen.findByRole("button", { name: "在状态条中查看" }),
    );
    expect(onJump).toHaveBeenCalledWith(1795650000, {
      id: 10,
      name: "Claude 标准",
    });
  });

  it("resets page on external close and clamps page when total shrinks (P1-40)", async () => {
    let total = 45;
    mockInvoke.mockImplementation(
      createV3Gateway({
        incidents: (q) =>
          page([incident({ component_name: `第 ${q.page} 页` })], {
            total,
            page: Number(q.page),
          }),
      }),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <IncidentsDialog open onOpenChange={() => undefined} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("1 / 3")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(await screen.findByText("2 / 3")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(await screen.findByText("3 / 3")).toBeInTheDocument();

    // 总条数缩小到仅 1 页时自动回退到第 1 页
    total = 5;
    await client.invalidateQueries();
    await waitFor(() =>
      expect(screen.getByText("共 5 条")).toBeInTheDocument(),
    );
    expect(screen.queryByText("3 / 1")).toBeNull();

    // 切到第 2 页后由外部直接把 open 置为 false，重新打开时必须回到第 1 页
    total = 45;
    await client.invalidateQueries();
    expect(await screen.findByText("1 / 3")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(await screen.findByText("2 / 3")).toBeInTheDocument();

    rerender(
      <QueryClientProvider client={client}>
        <IncidentsDialog open={false} onOpenChange={() => undefined} />
      </QueryClientProvider>,
    );
    rerender(
      <QueryClientProvider client={client}>
        <IncidentsDialog open onOpenChange={() => undefined} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("1 / 3")).toBeInTheDocument();
  });

  it("shows a clickable close button in DialogActions that closes the dialog (A1)", async () => {
    const onOpenChange = vi.fn();
    mockInvoke.mockImplementation(
      createV3Gateway({ incidents: () => page([]) }),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <IncidentsDialog open onOpenChange={onOpenChange} />
      </QueryClientProvider>,
    );
    const closeBtn = await screen.findByRole("button", { name: "关闭" });
    fireEvent.click(closeBtn);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
