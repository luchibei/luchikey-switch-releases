import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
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

import type { UsageLogsQuery } from "@/components/luchikey/usage/UsageLogList";
import { UsageLogTable } from "@/components/luchikey/usage/UsageLogTable";

const sampleLog: UsageLog = {
  id: 1,
  requestId: "req-table-1",
  apiKeyId: 5,
  apiKeyName: "我的电脑",
  groupId: 3,
  groupName: "Claude 标准",
  model: "claude-sonnet-4-6",
  responseModel: null,
  reasoningEffort: "high",
  serviceTier: null,
  billingTier: null,
  endpoint: "/v1/messages",
  requestType: "stream",
  stream: true,
  nativeCompaction: false,
  billingMode: "token",
  billingType: 0,
  inputTokens: 1000,
  outputTokens: 200,
  cacheCreationTokens: 0,
  cacheReadTokens: 0,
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
  inputCost: 0.003,
  outputCost: 0.003,
  cacheCreationCost: 0,
  cacheReadCost: 0,
  imageInputCost: 0,
  imageOutputCost: 0,
  totalCost: 0.006,
  actualCost: 0.006,
  netActualCost: null,
  refundedAmount: null,
  refundStatus: null,
  rateMultiplier: 1,
  longContext: false,
  customerCostDetails: null,
  durationMs: 1200,
  firstTokenMs: 400,
  firstFrameMs: null,
  queueTiming: null,
  ipAddress: "1.2.3.4",
  userAgent: "ua",
  createdAt: "2026-12-01T10:00:00Z",
  upstreamResponseModel: null,
};

const logsQuery = {
  data: {
    pages: [{ items: [sampleLog], total: 1, page: 1, pageSize: 50, pages: 1 }],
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

afterEach(() => localStorage.clear());

describe("UsageLogTable", () => {
  it("renders default 9 columns + expand, persists hidden columns, toggles sort, and expands detail", async () => {
    const user = userEvent.setup();
    const onSortChange = vi.fn();
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <UsageLogTable
          logs={logsQuery}
          sort={{ by: "created_at", order: "desc" }}
          onSortChange={onSortChange}
        />
      </QueryClientProvider>,
    );

    expect(screen.getAllByRole("columnheader")).toHaveLength(10);
    const timeHeader = screen.getByRole("columnheader", { name: "时间" });
    expect(timeHeader).toHaveAttribute("aria-sort", "descending");
    await user.click(screen.getByRole("button", { name: "时间" }));
    expect(onSortChange).toHaveBeenCalledWith({
      by: "created_at",
      order: "asc",
    });

    await user.click(screen.getByRole("button", { name: "列" }));
    await user.click(screen.getByLabelText("分组"));
    expect(localStorage.getItem("luchikey-usage-table-columns")).toContain(
      "group",
    );

    await user.click(screen.getByRole("button", { name: "查看详情" }));
    expect(screen.getByText("req-table-1")).toBeInTheDocument();
  });

  it("toggles row detail with Enter and Space keys on the focused table row", async () => {
    const user = userEvent.setup();
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <UsageLogTable
          logs={logsQuery}
          sort={{ by: "created_at", order: "desc" }}
          onSortChange={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const dataRow = screen.getByText("claude-sonnet-4-6").closest("tr")!;
    expect(dataRow).toHaveAttribute("tabindex", "0");
    expect(dataRow).toHaveAttribute("aria-expanded", "false");
    dataRow.focus();
    await user.keyboard("{Enter}");
    expect(dataRow).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("req-table-1")).toBeInTheDocument();

    const detailViewport = screen.getByTestId("lk-usage-table-detail-viewport");
    expect(detailViewport).toHaveClass("sticky", "left-0", "max-w-full");
    expect(detailViewport.style.width).toBe("var(--lk-table-viewport-w, 100%)");

    dataRow.focus();
    await user.keyboard(" ");
    expect(dataRow).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("req-table-1")).toBeNull();
  });

  it("uses .ui-checkbox without undefined --lk-accent on column visibility toggles", async () => {
    const user = userEvent.setup();
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <UsageLogTable
          logs={logsQuery}
          sort={{ by: "created_at", order: "desc" }}
          onSortChange={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "列" }));
    const groupCheckbox = screen.getByLabelText("分组");
    expect(groupCheckbox).toHaveClass("ui-checkbox");
    expect(groupCheckbox.className).not.toContain("--lk-accent");
  });

  it("falls back to default columns on invalid localStorage JSON", () => {
    localStorage.setItem("luchikey-usage-table-columns", "{bad");
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <UsageLogTable
          logs={logsQuery}
          sort={{ by: "created_at", order: "desc" }}
          onSortChange={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.getAllByRole("columnheader")).toHaveLength(10);
  });

  it("does not trap vertical scroll with max-h-[70vh] and keeps horizontal overflow-x-auto (A5)", () => {
    const qc = createTestQueryClient();
    const { container } = render(
      <QueryClientProvider client={qc}>
        <UsageLogTable
          logs={logsQuery}
          sort={{ by: "created_at", order: "desc" }}
          onSortChange={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const tableWrapper = container.querySelector("table")?.parentElement;
    expect(tableWrapper?.className).toContain("overflow-x-auto");
    expect(tableWrapper?.className).not.toContain("max-h-[70vh]");
  });

  it("B-02: virtualizes large log tables inside .lk-page-scroll while preserving A5 scroll invariants", async () => {
    const user = userEvent.setup();
    const qc = createTestQueryClient();
    const manyItems = Array.from({ length: 120 }, (_, index) => ({
      ...sampleLog,
      id: index + 1,
      requestId: `req-table-virt-${index + 1}`,
      model: `claude-model-${index + 1}`,
    }));
    const largeLogsQuery = {
      ...logsQuery,
      data: {
        pages: [
          {
            items: manyItems,
            total: manyItems.length,
            page: 1,
            pageSize: 50,
            pages: 3,
          },
        ],
        pageParams: [1],
      },
    } as unknown as UsageLogsQuery;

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
          <UsageLogTable
            logs={largeLogsQuery}
            sort={{ by: "created_at", order: "desc" }}
            onSortChange={vi.fn()}
          />
        </QueryClientProvider>,
        { container: scrollBox },
      );

      const tableWrapper = container.querySelector("table")?.parentElement;
      expect(tableWrapper?.className).toContain("overflow-x-auto");
      expect(tableWrapper?.className).not.toContain("max-h-[70vh]");

      const dataRows = container.querySelectorAll(
        "tbody tr:not([data-virtual-spacer])",
      );
      expect(dataRows.length).toBeGreaterThan(0);
      expect(dataRows.length).toBeLessThan(60);
      expect(
        container.querySelector('tbody tr[data-virtual-spacer="bottom"]'),
      ).not.toBeNull();

      const firstExpandBtn = dataRows[0].querySelector("button")!;
      await user.click(firstExpandBtn);
      expect(firstExpandBtn).toHaveAttribute("aria-expanded", "true");
    } finally {
      scrollBox.remove();
    }
  });
});
