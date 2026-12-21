import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { usageApi, type UsageQuery } from "@/lib/api/relayUsage";
import {
  ExportTooLarge,
  buildErrorRequestsExport,
  buildUsageExport,
  errorExportRow,
  exportHeader,
  formatCacheRate,
  type ExportColumns,
} from "@/components/luchikey/usage/usageExportCsv";
import { FALLBACK_UPSTREAM_MSG } from "@/components/luchikey/usage/usageText";
import {
  formatTps,
  outputTps,
} from "@/components/luchikey/usage/usageRowMetrics";

const QUERY: UsageQuery = {
  startDate: "2026-11-01",
  endDate: "2026-11-30",
  timezone: "Asia/Shanghai",
  apiKeyId: null,
  groupId: null,
  model: null,
  requestType: null,
  billingMode: null,
  nativeCompaction: false,
};

const LABELS = {
  billingMode: (mode: string) => `mode:${mode}`,
  imageSizeNotRecorded: "未记录",
  imageSizeLegacy: "历史非标准",
};

/** 网关明细一条（字段名照网关，数值都是虚构的） */
const rawLog = (id: number, patch: Record<string, unknown> = {}) => ({
  id,
  request_id: `req-${id}`,
  api_key_id: 5,
  api_key: { id: 5, name: "我的电脑" },
  group_id: 3,
  group: { id: 3, name: "Claude 标准" },
  model: "claude-sonnet-4-5",
  reasoning_effort: "high",
  inbound_endpoint: "/v1/messages",
  request_type: "stream",
  stream: true,
  billing_mode: "token",
  billing_type: 0,
  input_tokens: 200,
  output_tokens: 300,
  cache_creation_tokens: 0,
  cache_read_tokens: 800,
  image_count: 0,
  total_cost: 0.01,
  actual_cost: 0.008,
  rate_multiplier: 0.8,
  duration_ms: 2000,
  first_token_ms: 640,
  ip_address: "203.0.113.8",
  created_at: `2026-11-2${id}T07:30:00Z`,
  ...patch,
});

const envelope = (items: unknown[], page: number, pages: number) => ({
  items,
  total: items.length * pages,
  page,
  page_size: 100,
  pages,
});

const fetchFromGateway = (page: number) =>
  usageApi.list(QUERY, page, 100, { by: "created_at", order: "asc" });

const ALL: ExportColumns = { cacheRate: true, upstreamModel: true };
const NONE: ExportColumns = { cacheRate: false, upstreamModel: false };

beforeEach(() => invoke.mockReset());

describe("exportHeader", () => {
  it("matches the web console order with both optional columns and all 12 extended columns (P1-10)", () => {
    expect(exportHeader(ALL)).toEqual([
      "Time",
      "API Key Name",
      "Model",
      "Upstream Response Model",
      "Reasoning Effort",
      "Inbound Endpoint",
      "IP Address",
      "Type",
      "Billing Mode",
      "Input Tokens",
      "Output Tokens",
      "Cache Read Tokens",
      "Cache Creation Tokens",
      "Cache Creation 5m Tokens",
      "Cache Creation 1h Tokens",
      "Cache Rate",
      "Service Tier",
      "Rate Multiplier",
      "Billed Cost",
      "Original Cost",
      "First Token (ms)",
      "Duration (ms)",
      "Image Count",
      "Image Size",
      "Refund Status",
      "Refunded Amount",
      "Net Billed Cost",
      "Image Size Source",
      "Image Size Breakdown",
      "Image Input Tokens",
      "Image Output Tokens",
      "Image Minimum Charge",
      "Usage ID",
      "Request ID",
      "API Key ID",
      "Group ID",
    ]);
  });

  it("leaves out the optional columns when the site hides them", () => {
    const header = exportHeader(NONE);
    expect(header).toHaveLength(34);
    expect(header).not.toContain("Cache Rate");
    expect(header).not.toContain("Upstream Response Model");
  });
});

describe("buildUsageExport", () => {
  it("asks the gateway oldest-first and writes the new columns newest-first", async () => {
    invoke
      .mockResolvedValueOnce(
        envelope(
          [
            rawLog(1, {
              upstream_response_model: " claude-sonnet-4-5-20250929 ",
              refund_status: "reconciled",
              refunded_amount: 0.003,
              net_actual_cost: 0.005,
            }),
          ],
          1,
          2,
        ),
      )
      .mockResolvedValueOnce(
        envelope(
          [
            rawLog(2, {
              billing_mode: null,
              image_count: 2,
              image_size: "2K",
              input_tokens: 0,
              output_tokens: 0,
              cache_read_tokens: 0,
            }),
          ],
          2,
          2,
        ),
      );

    const result = await buildUsageExport(fetchFromGateway, {
      columns: ALL,
      labels: LABELS,
    });

    expect(invoke).toHaveBeenNthCalledWith(1, "relay_call", {
      endpoint: "usage.list",
      args: {
        query: expect.objectContaining({
          page: "1",
          page_size: "100",
          sort_order: "asc",
        }),
      },
    });
    expect(result.rows).toBe(2);
    expect(result.truncated).toBe(false);
    const lines = result.csv.replace(/^﻿/, "").trimEnd().split("\r\n");
    expect(lines).toHaveLength(3);
    // 图片记录（较新）在前
    expect(lines[1]).toBe(
      [
        "2026-11-22T07:30:00Z",
        "我的电脑",
        "claude-sonnet-4-5",
        "",
        "high",
        "/v1/messages",
        "203.0.113.8",
        "Stream",
        "mode:image",
        "0",
        "0",
        "0",
        "0",
        "",
        "",
        "",
        "",
        "0.8",
        "0.00800000",
        "0.01000000",
        "640",
        "2000",
        "2",
        "2K",
        "",
        "",
        "0.00800000",
        "",
        "",
        "",
        "",
        "",
        "2",
        "req-2",
        "5",
        "3",
      ].join(","),
    );
    expect(lines[2]).toBe(
      [
        "2026-11-21T07:30:00Z",
        "我的电脑",
        "claude-sonnet-4-5",
        "claude-sonnet-4-5-20250929",
        "high",
        "/v1/messages",
        "203.0.113.8",
        "Stream",
        "mode:token",
        "200",
        "300",
        "800",
        "0",
        "",
        "",
        "80.0%",
        "",
        "0.8",
        "0.00800000",
        "0.01000000",
        "640",
        "2000",
        "",
        "",
        "reconciled",
        "0.00300000",
        "0.00500000",
        "",
        "",
        "",
        "",
        "",
        "1",
        "req-1",
        "5",
        "3",
      ].join(","),
    );
  });

  it("writes legacy image sizes and not-charged rows like the web export", async () => {
    invoke.mockResolvedValueOnce(
      envelope(
        [
          rawLog(1, {
            billing_mode: "image",
            image_count: 1,
            image_size: "1024x1024",
            refund_status: "not_charged",
          }),
          rawLog(2, {
            billing_mode: "image",
            image_count: 1,
            image_size: null,
          }),
        ],
        1,
        1,
      ),
    );
    const result = await buildUsageExport(fetchFromGateway, {
      columns: NONE,
      labels: LABELS,
    });
    const lines = result.csv.trimEnd().split("\r\n");
    const header = lines[0].replace(/^\uFEFF/, "").split(",");
    const imgCountIdx = header.indexOf("Image Count");
    expect(lines[1].split(",").slice(imgCountIdx, imgCountIdx + 5)).toEqual([
      "1",
      "未记录",
      "",
      "",
      "0.00800000",
    ]);
    expect(lines[2].split(",").slice(imgCountIdx, imgCountIdx + 5)).toEqual([
      "1",
      "历史非标准: 1024x1024",
      "not_charged",
      "",
      "0.00000000",
    ]);
  });

  it("supports stable cursor export_by_id / export_before_id and error CSV export with sanitization (P1-10)", async () => {
    const fetchCursor = vi.fn(
      (
        page: number,
        cursor?: { exportById?: boolean; exportBeforeId?: number | null },
      ) =>
        usageApi.list(
          QUERY,
          page,
          2,
          { by: "created_at", order: "desc" },
          cursor,
        ),
    );
    invoke
      .mockResolvedValueOnce(
        envelope(
          [
            rawLog(20, {
              service_tier: "priority",
              cache_creation_5m_tokens: 50,
              cache_creation_1h_tokens: 10,
              total_cost: 0.025,
              actual_cost: 0.02,
              customer_cost_details: {
                version: 1,
                input_cost: 0.01,
                output_cost: 0.015,
                image_input_cost: 0,
                image_output_cost: 0,
                cache_creation_cost: 0,
                cache_read_cost: 0,
                total_cost: 0.025,
                actual_cost: 0.02,
                multiplier: 0.8,
                image_minimum_charge: 0.004,
              },
            }),
            rawLog(15),
          ],
          1,
          2,
        ),
      )
      .mockResolvedValueOnce(envelope([rawLog(10)], 2, 2));

    const res = await buildUsageExport(fetchCursor, {
      columns: ALL,
      labels: LABELS,
      useCursor: true,
      pageSize: 2,
    });
    expect(res.rows).toBe(3);
    expect(invoke).toHaveBeenNthCalledWith(1, "relay_call", {
      endpoint: "usage.list",
      args: {
        query: expect.objectContaining({
          export_by_id: "true",
          sort_order: "desc",
        }),
      },
    });
    expect(invoke).toHaveBeenNthCalledWith(2, "relay_call", {
      endpoint: "usage.list",
      args: {
        query: expect.objectContaining({
          export_by_id: "true",
          export_before_id: "15",
        }),
      },
    });
    expect(res.csv).toContain("priority");
    expect(res.csv).toContain("0.02500000");
    expect(res.csv).toContain("0.00400000");

    const errCsv = await buildErrorRequestsExport(async () => ({
      items: [
        {
          id: 99,
          createdAt: "2026-12-20T10:00:00Z",
          model: "claude-sonnet-4-6",
          statusCode: 502,
          category: "upstream",
          message: "upstream https://secret-vendor.example.com/v1 failed",
          keyName: "My Key",
          keyDeleted: false,
          groupName: "Claude 标准",
          requestId: "req-err-99",
          endpoint: "/v1/messages",
          durationMs: 1200,
          platform: "antigravity",
          clientIp: "198.51.100.1",
          userAgent: "claude-code/1.0",
          requestType: 2,
          stream: true,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 100,
      pages: 1,
    }));
    expect(errCsv.rows).toBe(1);
    expect(errCsv.csv).toContain("claude-sonnet-4-6");
    expect(errCsv.csv).toContain("My Key");
    expect(errCsv.csv).toContain("502");
    expect(errCsv.csv).not.toContain("secret-vendor.example.com");
    expect(errCsv.csv).not.toContain("antigravity");
  });

  it("never exports raw transport_error messages into error CSV while preserving user quota balance messages", async () => {
    const baseRow = {
      id: 101,
      createdAt: "2026-12-20T11:00:00Z",
      model: "gpt-6.2-sol",
      statusCode: 502,
      category: "transport_error",
      message:
        'Post "https://relay.packycode.com/v1/responses": openrouter http2: GOAWAY',
      keyName: "Work Key",
      keyDeleted: false,
      groupName: "OpenAI",
      endpoint: "/v1/responses",
      platform: "openai",
      clientIp: null,
      userAgent: null,
      requestType: 2,
      stream: true,
    };

    const transportWithUrl = errorExportRow(baseRow);
    expect(transportWithUrl).toContain(FALLBACK_UPSTREAM_MSG);
    expect(transportWithUrl).not.toContain("packycode");
    expect(transportWithUrl).not.toContain("openrouter");
    expect(transportWithUrl).not.toContain("https://");

    // Bare internal dial/socket detail without scheme must also never leak
    const transportDial = errorExportRow({
      ...baseRow,
      id: 102,
      message: "dial tcp 10.24.0.8:443: read: connection reset by peer",
    });
    expect(transportDial).toContain(FALLBACK_UPSTREAM_MSG);
    expect(transportDial).not.toContain("10.24.0.8");
    expect(transportDial).not.toContain("dial tcp");

    // 499 transport_error emits safe client-disconnected summary without raw message
    const transport499 = errorExportRow({
      ...baseRow,
      id: 103,
      statusCode: 499,
      message: "context canceled on https://secret-vendor.example/v1",
    });
    expect(transport499).toContain("Client disconnected");
    expect(transport499).not.toContain("secret-vendor");

    // Real user 402 quota balance message stays visible in CSV
    const quota402 = errorExportRow({
      ...baseRow,
      id: 104,
      statusCode: 402,
      category: "quota",
      message: "Insufficient account balance",
    });
    expect(quota402).toContain("Insufficient account balance");
  });

  it("stops early when the file would exceed the byte limit", async () => {
    invoke.mockResolvedValue(envelope([rawLog(1), rawLog(2)], 1, 50));
    await expect(
      buildUsageExport(fetchFromGateway, {
        columns: ALL,
        labels: LABELS,
        maxBytes: 600,
      }),
    ).rejects.toBeInstanceOf(ExportTooLarge);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("marks the export truncated at the row limit", async () => {
    invoke.mockResolvedValue(envelope([rawLog(1), rawLog(2)], 1, 3));
    const result = await buildUsageExport(fetchFromGateway, {
      columns: NONE,
      labels: LABELS,
      maxRows: 2,
    });
    expect(result.rows).toBe(2);
    expect(result.truncated).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("returns no rows for an empty period", async () => {
    invoke.mockResolvedValueOnce(envelope([], 1, 0));
    const result = await buildUsageExport(fetchFromGateway, {
      columns: NONE,
      labels: LABELS,
    });
    expect(result).toEqual({ csv: "", rows: 0, truncated: false });
  });
});

describe("row metrics", () => {
  it("formats cache rate like the web console", () => {
    const counts = (input: number, read: number, write: number) => ({
      inputTokens: input,
      cacheReadTokens: read,
      cacheCreationTokens: write,
    });
    expect(formatCacheRate(counts(0, 0, 0))).toBe("");
    expect(formatCacheRate(counts(100, 0, 0))).toBe("0%");
    expect(formatCacheRate(counts(1, 837, 162))).toBe("83.7%");
    expect(formatCacheRate(counts(0, 10, 0))).toBe("100%");
    expect(formatCacheRate(counts(100000, 1, 0))).toBe("<0.1%");
  });

  it("computes output speed over the whole duration and skips images", () => {
    const base = {
      outputTokens: 300,
      durationMs: 2000,
      imageCount: 0,
      imageOutputTokens: 0,
      billingMode: "token" as string | null,
    };
    expect(outputTps(base)).toBe(150);
    expect(formatTps(150)).toBe("150");
    expect(formatTps(30.84)).toBe("30.8");
    expect(outputTps({ ...base, outputTokens: 1 })).toBeNull();
    expect(outputTps({ ...base, durationMs: null })).toBeNull();
    expect(outputTps({ ...base, imageCount: 1 })).toBeNull();
    expect(outputTps({ ...base, billingMode: "video" })).toBeNull();
  });
});
