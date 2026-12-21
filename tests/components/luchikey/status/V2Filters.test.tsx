import {
  act,
  fireEvent,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  FILTER_DEBOUNCE_MS,
  useV2Filters,
} from "@/components/luchikey/status/useV2Filters";
import { createGateway, queriesTo, renderStatusPage } from "./v2Gateway";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: true,
    openLogin: vi.fn(),
    reportError: vi.fn(),
  }),
  useOptionalRelayAccount: () => ({
    signedIn: true,
    status: {
      signedIn: true,
      host: "sub2api.luchikey.com",
      effectiveOrigin: "https://sub2api.luchikey.com",
    },
  }),
}));

beforeEach(() => {
  mockInvoke.mockImplementation(createGateway());
});
afterEach(() => {
  vi.clearAllMocks();
});

async function openFilter(name: RegExp) {
  const trigger = await screen.findByRole("button", { name });
  await waitFor(() => expect(trigger).not.toBeDisabled());
  fireEvent.click(trigger);
  return screen.findByRole("dialog");
}

/** Esc 关掉弹层；弹层开关后 200 ms 内不理会触发器（动画保护），等它过去 */
async function closeFilter() {
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: "Escape",
  });
  await act(() => new Promise((resolve) => window.setTimeout(resolve, 250)));
}

describe("V2 platform / group / model filters", () => {
  it("sends the chosen platform to the snapshot and the 90-minute matrix after the debounce", async () => {
    renderStatusPage();
    await screen.findByText("实时分组");
    const before = queriesTo(mockInvoke, "monitor.v2Matrix").length;
    const popover = await openFilter(/^平台：全部$/);
    fireEvent.click(
      within(popover).getByRole("checkbox", { name: "Anthropic" }),
    );
    expect(
      screen.getByRole("button", { name: /^平台：Anthropic$/ }),
    ).toBeInTheDocument();

    await waitFor(() =>
      expect(queriesTo(mockInvoke, "monitor.v2Snapshot")).toContainEqual({
        range: "90m",
        platform: "anthropic",
      }),
    );
    await waitFor(() =>
      expect(
        queriesTo(mockInvoke, "monitor.v2Matrix").slice(before),
      ).toContainEqual({
        range: "90m",
        platform: "anthropic",
        group_by: "platform_group",
      }),
    );
  });

  it("lists only the chosen platform's groups and prunes groups of another platform", async () => {
    renderStatusPage();
    await screen.findByText("实时分组");
    let popover = await openFilter(/^分组：全部$/);
    fireEvent.click(
      within(popover).getByRole("checkbox", { name: "OpenAI / GPT 默认" }),
    );
    await closeFilter();

    popover = await openFilter(/^平台：全部$/);
    fireEvent.click(
      within(popover).getByRole("checkbox", { name: "Anthropic" }),
    );
    await closeFilter();

    expect(
      await screen.findByRole("button", { name: /^分组：全部$/ }),
    ).toBeInTheDocument();
    popover = await openFilter(/^分组：全部$/);
    const boxes = within(popover)
      .getAllByRole("checkbox")
      .map((el) => el.parentElement?.textContent);
    expect(boxes).toEqual(["全部", "Anthropic / Claude 默认"]);
    await closeFilter();

    await waitFor(() =>
      expect(queriesTo(mockInvoke, "monitor.v2Snapshot")).toContainEqual({
        range: "90m",
        platform: "anthropic",
      }),
    );
    expect(
      queriesTo(mockInvoke, "monitor.v2Snapshot").some(
        (q) => q.platform === "anthropic" && "group_id" in q,
      ),
    ).toBe(false);
  });

  it("resets to the plain range and keeps filters when the range changes", async () => {
    renderStatusPage();
    await screen.findByText("实时分组");
    const popover = await openFilter(/^模型：全部$/);
    fireEvent.click(
      within(popover).getByRole("checkbox", { name: "OpenAI / gpt-5.2-codex" }),
    );
    expect(within(popover).getByText("OpenAI / 其他模型")).toBeInTheDocument();
    await closeFilter();

    fireEvent.click(screen.getByRole("button", { name: "24 小时" }));
    await waitFor(() =>
      expect(queriesTo(mockInvoke, "monitor.v2Dimensions")).toContainEqual({
        range: "24h",
      }),
    );
    await waitFor(() =>
      expect(queriesTo(mockInvoke, "monitor.v2Snapshot")).toContainEqual({
        range: "24h",
        model: "gpt-5.2-codex",
      }),
    );
    expect(
      screen.getByRole("button", { name: /^模型：OpenAI \/ gpt-5\.2-codex$/ }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重置" }));
    // 回到只带范围的汇总（这份可能在防抖前已取过，直接用缓存）
    expect(
      await screen.findByRole("region", { name: "近 24 小时整体指标" }),
    ).toBeInTheDocument();
    expect(queriesTo(mockInvoke, "monitor.v2Snapshot")).toContainEqual({
      range: "24h",
    });
    expect(
      screen.getByRole("button", { name: /^模型：全部$/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重置" })).toBeNull();
  });

  it("disables the three triggers when the catalog fails but keeps the data", async () => {
    mockInvoke.mockImplementation(
      createGateway({
        overrides: {
          "monitor.v2Dimensions": () => {
            throw { kind: "forbidden", status: 403, message: "no access" };
          },
        },
      }),
    );
    renderStatusPage();
    expect(await screen.findByText("实时分组")).toBeInTheDocument();
    for (const name of [/^平台：全部$/, /^分组：全部$/, /^模型：全部$/]) {
      const trigger = await screen.findByRole("button", { name });
      await waitFor(() => expect(trigger).toBeDisabled());
      expect(trigger).toHaveAttribute(
        "title",
        expect.stringMatching(/^筛选项读取失败：/),
      );
    }
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^筛选项读取失败：/,
    );
    expect(await screen.findByText("55.0%")).toBeInTheDocument();
  });

  it("blocks further choices once the joined models would pass 1024 chars", async () => {
    const long = (n: number) =>
      `${String(n).padStart(2, "0")}-${"m".repeat(500)}`;
    mockInvoke.mockImplementation(
      createGateway({
        overrides: {
          "monitor.v2Dimensions": () => ({
            platforms: [],
            groups: [],
            models: [1, 2, 3].map((n) => ({ value: long(n), label: long(n) })),
          }),
        },
      }),
    );
    renderStatusPage();
    await screen.findByText("实时分组");
    const popover = await openFilter(/^模型：全部$/);
    const boxes = within(popover).getAllByRole("checkbox");
    fireEvent.click(boxes[1]);
    fireEvent.click(boxes[2]);
    expect(within(popover).getAllByRole("checkbox")[3]).toBeDisabled();
    expect(within(popover).getAllByRole("checkbox")[3]).toHaveAttribute(
      "title",
      "已选太多，请先取消一些",
    );
    expect(
      within(popover).getByText("已选太多，请先取消一些"),
    ).toBeInTheDocument();
  });

  it("does not flash stale debounced filters after applyNow followed by setFilters (P1-38)", () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useV2Filters(undefined, false));

      // 先防抖生效一个旧筛选 openai
      act(() => {
        result.current.setFilters({
          platforms: ["openai"],
          groupIds: [],
          models: [],
        });
      });
      act(() => {
        vi.advanceTimersByTime(FILTER_DEBOUNCE_MS);
      });
      expect(result.current.settled.platforms).toEqual(["openai"]);

      // 立即重置（applyNow），随后在防抖窗口内发起新筛选 anthropic：settled 不能闪回 openai
      act(() => {
        result.current.reset();
      });
      expect(result.current.settled.platforms).toEqual([]);

      act(() => {
        vi.advanceTimersByTime(100);
        result.current.setFilters({
          platforms: ["anthropic"],
          groupIds: [],
          models: [],
        });
      });
      expect(result.current.settled.platforms).toEqual([]);

      act(() => {
        vi.advanceTimersByTime(FILTER_DEBOUNCE_MS);
      });
      expect(result.current.settled.platforms).toEqual(["anthropic"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not clear selected group or blame deleted groups on unrelated 400 errors (P1-42)", async () => {
    mockInvoke.mockImplementation(
      createGateway({
        overrides: {
          "monitor.v2Snapshot": (q) => {
            if (q.group_id) {
              throw {
                kind: "invalidRequest",
                status: 400,
                message: "invalid range parameter",
              };
            }
            return {
              config: { refresh_interval_seconds: 300 },
              coverage: {
                requested_start: "2026-12-03T08:30:00Z",
                requested_end: "2026-12-03T10:00:00Z",
                coverage_start: "2026-12-03T08:30:00Z",
                data_through: "2026-12-03T10:05:00Z",
                coverage_complete: true,
                bucket_seconds: 300,
              },
              metrics: {
                has_samples: true,
                error_rate: 0.01,
                success_rate: 0.99,
                cache_rate: 0.55,
              },
              health: {
                overall: "healthy",
                error_rate: "healthy",
                ttft: "healthy",
                cache: "healthy",
                minimum_sample: 1,
              },
              trend: [],
            };
          },
        },
      }),
    );
    renderStatusPage();
    await screen.findByText("实时分组");
    const popover = await openFilter(/^分组：全部$/);
    fireEvent.click(
      within(popover).getByRole("checkbox", {
        name: "Anthropic / Claude 默认",
      }),
    );
    await closeFilter();

    await waitFor(() =>
      expect(queriesTo(mockInvoke, "monitor.v2Snapshot")).toContainEqual({
        range: "90m",
        group_id: "3",
      }),
    );
    expect(screen.queryByText("所选分组已不可用，已清除")).toBeNull();
    expect(
      screen.getByRole("button", { name: /^分组：Anthropic \/ Claude 默认$/ }),
    ).toBeInTheDocument();
  });
});
