import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { UsageLog } from "@/lib/api/relayUsage";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const usageApi = vi.hoisted(() => ({ displaySettings: vi.fn() }));
vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));

import {
  UsageLogList,
  type UsageLogsQuery,
} from "@/components/luchikey/usage/UsageLogList";

const baseLog = (patch: Partial<UsageLog> = {}): UsageLog => ({
  id: 1,
  requestId: "req-1",
  apiKeyId: 5,
  apiKeyName: "我的电脑",
  groupId: 3,
  groupName: "Claude",
  model: "claude-sonnet-4-6",
  responseModel: null,
  reasoningEffort: null,
  serviceTier: null,
  billingTier: null,
  endpoint: "/v1/messages",
  requestType: "stream",
  stream: true,
  nativeCompaction: false,
  billingMode: "token",
  billingType: 0,
  inputTokens: 1200,
  outputTokens: 340,
  cacheCreationTokens: 0,
  cacheReadTokens: 800,
  cacheCreation: { m5: 0, h1: 0, m30: 0, h12: 0 },
  cacheTtlOverridden: false,
  imageCount: 0,
  imageSize: null,
  imageInputSize: null,
  imageOutputSize: null,
  imageSizeSource: null,
  imageSizeBreakdown: null,
  imageInputTokens: 0,
  imageOutputTokens: 0,
  inputCost: 0.0036,
  outputCost: 0.0051,
  cacheCreationCost: 0,
  cacheReadCost: 0.00024,
  imageInputCost: 0,
  imageOutputCost: 0,
  totalCost: 0.00894,
  actualCost: 0.00894,
  netActualCost: null,
  refundedAmount: null,
  refundStatus: null,
  rateMultiplier: 1,
  longContext: false,
  customerCostDetails: null,
  durationMs: 2100,
  firstTokenMs: 640,
  firstFrameMs: null,
  queueTiming: null,
  ipAddress: null,
  userAgent: null,
  createdAt: "2026-12-01T10:00:00Z",
  upstreamResponseModel: null,
  ...patch,
});

function makeQuery(items: UsageLog[]): UsageLogsQuery {
  return {
    data: {
      pages: [{ items, total: items.length, page: 1, pageSize: 50, pages: 1 }],
      pageParams: [1],
    },
    isError: false,
    isFetching: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    error: null,
    refetch: vi.fn(),
    fetchNextPage: vi.fn(),
  } as unknown as UsageLogsQuery;
}

beforeAll(async () => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  await i18n.changeLanguage("zh");
});

beforeEach(() => {
  usageApi.displaySettings.mockReset().mockResolvedValue({
    showCacheRate: true,
    showUpstreamResponseModel: false,
    showLongContextBadge: true,
  });
});

describe("UsageLogList", () => {
  it("renders read cache, both firstToken and duration, compaction, responseModel, and image row", async () => {
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <UsageLogList
          logs={makeQuery([
            baseLog({
              id: 1,
              cacheReadTokens: 800,
              cacheCreationTokens: 0,
              firstTokenMs: 640,
              durationMs: 2100,
              nativeCompaction: true,
              responseModel: "gpt-x",
              longContext: true,
            }),
            baseLog({
              id: 2,
              billingMode: "image",
              imageCount: 2,
              imageSize: "2K",
              imageSizeSource: "content_rejected",
              cacheReadTokens: 0,
              firstTokenMs: 300,
              durationMs: 900,
            }),
          ])}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(/读 800/)).toBeInTheDocument();
    expect(screen.queryByText(/写 /)).not.toBeInTheDocument();
    expect(
      screen.getByText(/首字 640 ms · 总耗时 2\.10 s/),
    ).toBeInTheDocument();
    expect(screen.getByText("压缩")).toBeInTheDocument();
    expect(screen.getByText("↳ gpt-x")).toBeInTheDocument();
    expect(screen.getByText("长上下文")).toBeInTheDocument();
    expect(screen.getByText("2 张图 · 2K")).toBeInTheDocument();
    expect(screen.getByText("内容拦截")).toBeInTheDocument();
  });

  it("hides long context badge when site setting disables it", async () => {
    usageApi.displaySettings.mockResolvedValue({
      showCacheRate: false,
      showUpstreamResponseModel: true,
      showLongContextBadge: false,
    });
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <UsageLogList
          logs={makeQuery([
            baseLog({
              longContext: true,
              responseModel: "gpt-x",
              upstreamResponseModel: "claude-real",
            }),
          ])}
        />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText("↳ 上游响应：claude-real"),
    ).toBeInTheDocument();
    expect(screen.queryByText("长上下文")).not.toBeInTheDocument();
  });

  it("retries load-more via fetchNextPage when isFetchNextPageError is true, else refetch", async () => {
    const user = userEvent.setup();
    const qc = createTestQueryClient();
    const nextPageQuery = {
      ...makeQuery([baseLog({ id: 1 })]),
      isError: true,
      isFetchNextPageError: true,
      error: new Error("next page failed"),
    } as unknown as UsageLogsQuery;

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <UsageLogList logs={nextPageQuery} />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(nextPageQuery.fetchNextPage).toHaveBeenCalledTimes(1);
    expect(nextPageQuery.refetch).not.toHaveBeenCalled();

    const refetchQuery = {
      ...makeQuery([baseLog({ id: 1 })]),
      isError: true,
      isFetchNextPageError: false,
      error: new Error("refetch failed"),
    } as unknown as UsageLogsQuery;

    rerender(
      <QueryClientProvider client={qc}>
        <UsageLogList logs={refetchQuery} />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(refetchQuery.refetch).toHaveBeenCalledTimes(1);
    expect(refetchQuery.fetchNextPage).not.toHaveBeenCalled();
  });

  it("B3-3: deduplicates log rows across pages and toggles row details independently", async () => {
    const user = userEvent.setup();
    const qc = createTestQueryClient();
    const query = {
      data: {
        pages: [
          {
            items: [
              baseLog({ id: 10, requestId: "req-10", model: "claude-a" }),
              baseLog({ id: 11, requestId: "req-11", model: "claude-b" }),
            ],
            total: 2,
            page: 1,
            pageSize: 50,
            pages: 2,
          },
          {
            items: [
              baseLog({ id: 11, requestId: "req-11-dup", model: "claude-b" }),
              baseLog({ id: 12, requestId: "req-12", model: "claude-c" }),
            ],
            total: 3,
            page: 2,
            pageSize: 50,
            pages: 2,
          },
        ],
        pageParams: [1, 2],
      },
      isError: false,
      isFetching: false,
      isFetchingNextPage: false,
      hasNextPage: false,
      error: null,
      refetch: vi.fn(),
      fetchNextPage: vi.fn(),
    } as unknown as UsageLogsQuery;

    render(
      <QueryClientProvider client={qc}>
        <UsageLogList logs={query} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("claude-a")).toBeInTheDocument();
    expect(screen.getAllByText("claude-b")).toHaveLength(1);
    expect(screen.getByText("claude-c")).toBeInTheDocument();

    const rowButtons = screen.getAllByRole("button");
    expect(rowButtons).toHaveLength(3);
    await user.click(rowButtons[0]);
    expect(rowButtons[0]).toHaveAttribute("aria-expanded", "true");
    expect(rowButtons[1]).toHaveAttribute("aria-expanded", "false");

    await user.click(rowButtons[1]);
    expect(rowButtons[0]).toHaveAttribute("aria-expanded", "false");
    expect(rowButtons[1]).toHaveAttribute("aria-expanded", "true");

    await user.click(rowButtons[1]);
    expect(rowButtons[1]).toHaveAttribute("aria-expanded", "false");
  });

  it("B-02: virtualizes large log lists inside .lk-page-scroll while keeping row expansion functional", async () => {
    const user = userEvent.setup();
    const qc = createTestQueryClient();
    const items = Array.from({ length: 120 }, (_, index) =>
      baseLog({
        id: index + 1,
        requestId: `req-virt-${index + 1}`,
        model: `claude-model-${index + 1}`,
      }),
    );

    const scrollBox = document.createElement("div");
    scrollBox.className = "lk-page-scroll";
    Object.defineProperties(scrollBox, {
      offsetWidth: { value: 1000, configurable: true },
      offsetHeight: { value: 720, configurable: true },
      clientWidth: { value: 1000, configurable: true },
      clientHeight: { value: 720, configurable: true },
    });
    document.body.appendChild(scrollBox);

    try {
      const { container } = render(
        <QueryClientProvider client={qc}>
          <UsageLogList logs={makeQuery(items)} />
        </QueryClientProvider>,
        { container: scrollBox },
      );

      const list = container.querySelector("ul");
      expect(list).toHaveAttribute("data-virtualized", "true");
      const renderedRows = list?.querySelectorAll(":scope > li") ?? [];
      expect(renderedRows.length).toBeGreaterThan(0);
      expect(renderedRows.length).toBeLessThan(60);

      const firstButton = renderedRows[0].querySelector("button")!;
      await user.click(firstButton);
      expect(firstButton).toHaveAttribute("aria-expanded", "true");
    } finally {
      scrollBox.remove();
    }
  });
});
