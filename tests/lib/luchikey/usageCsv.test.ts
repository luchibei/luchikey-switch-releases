import { afterEach, describe, expect, it, vi } from "vitest";
import type { Page } from "@/lib/api/relayGateway";
import type { UsageLog } from "@/lib/api/relayUsage";
import {
  ExportCancelled,
  buildUsageCsv,
  collectUsage,
  csvCell,
  usageCsvName,
} from "@/lib/luchikey/usageCsv";

const log = (id: number, patch: Partial<UsageLog> = {}): UsageLog => ({
  id,
  requestId: `req-${id}`,
  apiKeyId: 5,
  apiKeyName: "我的电脑",
  groupId: 3,
  groupName: "Claude 标准",
  model: "claude-sonnet-4-5",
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
  ipAddress: "203.0.113.8",
  userAgent: "claude-cli/2.0",
  createdAt: "2026-11-24T07:30:00Z",
  ...patch,
});

const pageOf = (
  items: UsageLog[],
  page: number,
  pages: number,
): Page<UsageLog> => ({
  items,
  total: items.length * pages,
  page,
  pageSize: 1000,
  pages,
});

afterEach(() => vi.useRealTimers());

describe("usage CSV", () => {
  it("quotes cells and guards against formulas", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(12.5)).toBe("12.5");
    expect(csvCell(Number.NaN)).toBe("");
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvCell("-1+2")).toBe("'-1+2");
    expect(csvCell(" =SUM(A1)")).toBe("' =SUM(A1)");
    expect(csvCell("\n=1+1")).toBe('"\'\n=1+1"');
    expect(csvCell("\t+cmd")).toBe("'\t+cmd");
    expect(csvCell("line\nbreak")).toBe('"line\nbreak"');
  });

  it("builds a BOM-prefixed file with the console's columns", () => {
    const csv = buildUsageCsv([log(1, { apiKeyName: "=evil" })]);
    expect(csv.startsWith("\uFEFFTime,API Key Name,Model,")).toBe(true);
    const [, row] = csv.trim().split("\r\n");
    expect(row).toBe(
      "2026-11-24T07:30:00Z,'=evil,claude-sonnet-4-5,,/v1/messages,203.0.113.8,Stream,token,1200,340,800,0,1,0.00894000,0.00894000,640,2100",
    );
    expect(
      usageCsvName({ startDate: "2026-11-18", endDate: "2026-11-24" }),
    ).toBe("usage_2026-11-18_to_2026-11-24.csv");
    // RFC3339 24h 时间戳转成无冒号的跨平台安全文件名
    const rfcName = usageCsvName({
      startDate: "2026-11-23T07:30:00.000Z",
      endDate: "2026-11-24T07:30:00.000Z",
    });
    expect(rfcName).not.toContain(":");
    expect(rfcName).toMatch(
      /^usage_\d{4}-\d{2}-\d{2}_to_\d{4}-\d{2}-\d{2}\.csv$/,
    );
  });

  it("writes the type like the console and localizes the billing mode", () => {
    const csv = buildUsageCsv(
      [
        log(1, { requestType: "ws_v2", billingMode: null }),
        log(2, {
          requestType: null,
          stream: false,
          billingMode: "per_request",
        }),
        log(3, { requestType: "mystery" }),
      ],
      (mode) => `[${mode}]`,
    );
    const rows = csv.trim().split("\r\n").slice(1);
    expect(rows[0]).toContain(",WS,[token],");
    expect(rows[1]).toContain(",Sync,[per_request],");
    expect(rows[2]).toContain(",Unknown,[token],");
  });

  it("drops rows a later page repeats", async () => {
    // 分页按偏移量：翻页之间有新记录，第 2 页开头又是第 1 页最后那条
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce(pageOf([log(1), log(2)], 1, 2))
      .mockResolvedValueOnce(pageOf([log(2), log(3)], 2, 2));
    const result = await collectUsage(fetchPage);
    expect(result.logs.map((item) => item.id)).toEqual([1, 2, 3]);
  });

  it("stops when cancelled while a page is loading", async () => {
    const controller = new AbortController();
    const fetchPage = vi.fn().mockImplementation(async () => {
      controller.abort();
      return pageOf([log(1)], 1, 3);
    });
    await expect(
      collectUsage(fetchPage, { signal: controller.signal }),
    ).rejects.toBeInstanceOf(ExportCancelled);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("fetches every page in order and reports progress", async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce(pageOf([log(1), log(2)], 1, 2))
      .mockResolvedValueOnce(pageOf([log(3)], 2, 2));
    const progress = vi.fn();
    const result = await collectUsage(fetchPage, { onProgress: progress });
    expect(fetchPage.mock.calls).toEqual([[1], [2]]);
    expect(result.logs.map((item) => item.id)).toEqual([1, 2, 3]);
    expect(result.truncated).toBe(false);
    expect(progress).toHaveBeenLastCalledWith({ page: 2, pages: 2 });
  });

  it("stops at the row limit and says so", async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValue(pageOf([log(1), log(2), log(3)], 1, 5));
    const result = await collectUsage(fetchPage, { maxRows: 2 });
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(result.logs).toHaveLength(2);
    expect(result.truncated).toBe(true);
  });

  it("waits out rate limits, then gives up after three retries", async () => {
    vi.useFakeTimers();
    const limited = {
      kind: "rateLimited",
      retryAfter: 2,
      message: "slow down",
    };
    const fetchPage = vi
      .fn()
      .mockRejectedValueOnce(limited)
      .mockResolvedValueOnce(pageOf([log(1)], 1, 1));
    const done = collectUsage(fetchPage);
    await vi.advanceTimersByTimeAsync(2000);
    await expect(done).resolves.toMatchObject({ truncated: false });
    expect(fetchPage).toHaveBeenCalledTimes(2);

    const always = vi.fn().mockRejectedValue(limited);
    const failing = collectUsage(always);
    const caught = failing.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await caught).toBe(limited);
    expect(always).toHaveBeenCalledTimes(4);
  });

  it("can be cancelled while waiting", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fetchPage = vi
      .fn()
      .mockRejectedValue({ kind: "rateLimited", retryAfter: 30, message: "" });
    const run = collectUsage(fetchPage, { signal: controller.signal });
    const caught = run.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    expect(await caught).toBeInstanceOf(ExportCancelled);
  });
});
