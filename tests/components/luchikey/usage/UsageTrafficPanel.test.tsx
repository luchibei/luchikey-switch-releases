import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const trafficApi = vi.hoisted(() => ({
  report: vi.fn(),
  keys: vi.fn(),
}));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));

vi.mock("@/lib/api/relayTraffic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayTraffic")>()),
  trafficApi,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));
vi.mock("recharts", async () => {
  const actual = await vi.importActual<typeof import("recharts")>("recharts");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactNode }) => (
      <div style={{ width: 600, height: 180 }}>{children}</div>
    ),
  };
});

import { UsageTrafficPanel } from "@/components/luchikey/usage/UsageTrafficPanel";

const sampleReport = (patch: Record<string, unknown> = {}) => ({
  uploadBytes: 1024,
  downloadBytes: 2048,
  totalBytes: 3072,
  requests: 1,
  items: [
    {
      eventId: "evt-1",
      apiKeyId: 5,
      requestId: "req-1",
      endpoint: "/v1/messages",
      method: "POST",
      startedAt: "2026-12-01T10:00:00Z",
      uploadBytes: 1024,
      downloadBytes: 2048,
      statusCode: 200,
      outcome: "completed",
      requestComplete: false,
    },
  ],
  trend: [
    {
      bucket: "2026-12-01",
      uploadBytes: 1024,
      downloadBytes: 2048,
      totalBytes: 3072,
      requests: 1,
    },
  ],
  hasMore: true,
  nextCursor: "cur-2",
  period: "month",
  start: "2026-11-30T16:00:00Z",
  end: "2026-12-31T16:00:00Z",
  timezone: "Asia/Shanghai",
  recordedSince: "2026-12-01T00:00:00Z",
  ...patch,
});

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  await i18n.changeLanguage("zh");
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue({ signedIn: true });
  trafficApi.report.mockReset();
  trafficApi.keys
    .mockReset()
    .mockResolvedValue([{ id: 5, name: "主密钥", deleted: false }]);
});

describe("UsageTrafficPanel", () => {
  it("renders totals, partial read, cursor pagination, and resets once on Invalid cursor", async () => {
    trafficApi.report.mockImplementation(async (q) => {
      if (q.view === "summary") return sampleReport();
      if (q.cursor === "cur-2") {
        throw { kind: "invalidRequest", message: "Invalid cursor" };
      }
      return sampleReport();
    });

    const user = userEvent.setup();
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <UsageTrafficPanel />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText(/2026-12-01 — 2026-12-31 · Asia\/Shanghai/),
    ).toBeInTheDocument();
    expect(screen.getByText("请求体未完整读取")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "下一页" }));
    await waitFor(() => {
      expect(screen.getByText("第 1 页")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "年" }));
    expect(
      await screen.findByText(/每柱为该月上传与下载流量之和/),
    ).toBeInTheDocument();
  });

  it("keeps table key names and selected key label across remote search, and resets page on refreshNonce", async () => {
    trafficApi.keys.mockImplementation(async (q: string) => {
      if (q === "prod") {
        return [{ id: 7, name: "prod-key", deleted: false }];
      }
      return [{ id: 5, name: "主密钥", deleted: false }];
    });
    trafficApi.report.mockImplementation(async (q) => {
      if (q.cursor === "cur-2") {
        return sampleReport({ hasMore: false, nextCursor: null });
      }
      return sampleReport();
    });

    const user = userEvent.setup();
    const qc = createTestQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <UsageTrafficPanel refreshNonce={0} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("主密钥")).toBeInTheDocument();

    // Open remote key combobox and search for "prod"
    const keyTrigger = screen.getByRole("combobox", { name: "API Key" });
    await user.click(keyTrigger);
    await user.type(screen.getByPlaceholderText("搜索 Key"), "prod");
    const prodOption = await screen.findByRole("option", { name: "prod-key" });
    // Table row for key #5 must NOT degrade to "#5" during remote search
    expect(screen.getByText("主密钥")).toBeInTheDocument();

    // Select prod-key (#7); after >300ms debounce resets search to "", trigger label must stay "prod-key"
    await user.click(prodOption);
    expect(keyTrigger).toHaveTextContent("prod-key");
    await new Promise((resolve) => setTimeout(resolve, 380));
    expect(keyTrigger).toHaveTextContent("prod-key");

    // Advance to page 2, then bump refreshNonce -> must reset back to page 1
    await user.click(screen.getByRole("button", { name: "下一页" }));
    expect(await screen.findByText("第 2 页")).toBeInTheDocument();

    rerender(
      <QueryClientProvider client={qc}>
        <UsageTrafficPanel refreshNonce={1} />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText("第 1 页")).toBeInTheDocument();
    });
  });

  it("caps future-period stepping by server timezone and keeps table/pager on paging error", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // 2026-12-20T22:00:00Z is 2026-12-20 in UTC but 2026-12-21 in Asia/Shanghai (UTC+8)
      vi.setSystemTime(new Date("2026-12-20T22:00:00.000Z"));
      trafficApi.report.mockImplementation(async (q) => {
        if (q.view === "summary") {
          return q.date?.startsWith("2026-11")
            ? sampleReport({
                start: "2026-10-31T16:00:00Z",
                end: "2026-11-30T16:00:00Z",
              })
            : sampleReport();
        }
        if (q.cursor === "cur-2") {
          throw new Error("temporary 503");
        }
        return q.date?.startsWith("2026-11")
          ? sampleReport({
              start: "2026-10-31T16:00:00Z",
              end: "2026-11-30T16:00:00Z",
            })
          : sampleReport();
      });

      const user = userEvent.setup();
      const qc = createTestQueryClient();
      render(
        <QueryClientProvider client={qc}>
          <UsageTrafficPanel />
        </QueryClientProvider>,
      );

      expect(
        await screen.findByText(/2026-12-01 — 2026-12-31 · Asia\/Shanghai/),
      ).toBeInTheDocument();

      // Date input max uses server timezone (Asia/Shanghai -> 2026-12-21), not UTC (2026-12-20)
      expect(screen.getByLabelText("周期内日期")).toHaveAttribute(
        "max",
        "2026-12-21",
      );

      const nextPeriodBtn = screen.getByRole("button", { name: "下一周期" });
      expect(nextPeriodBtn).toBeDisabled();

      // Clicking next page errors with 503: inline error appears, existing table row & Previous button remain mounted
      await user.click(screen.getByRole("button", { name: "下一页" }));
      expect(await screen.findByText(/请求明细没加载出来/)).toBeInTheDocument();
      expect(screen.getByText("POST /v1/messages")).toBeInTheDocument();
      const prevPageBtn = screen.getByRole("button", { name: "上一页" });
      expect(prevPageBtn).toBeEnabled();
      await user.click(prevPageBtn);
      await waitFor(() => {
        expect(screen.getByText("第 1 页")).toBeInTheDocument();
      });

      // Step to previous period (Nov 2026) -> nextPeriodBtn becomes enabled
      await user.click(screen.getByRole("button", { name: "上一周期" }));
      expect(
        await screen.findByText(/2026-11-01 — 2026-11-30 · Asia\/Shanghai/),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "下一周期" })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });
});
