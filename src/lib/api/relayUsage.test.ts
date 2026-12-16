import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { usageApi } from "@/lib/api/relayUsage";

beforeEach(() => invoke.mockReset());

describe("relayUsage", () => {
  it("parses errorDetail reset_reason, request_type, stream with defaults", async () => {
    invoke.mockResolvedValueOnce({
      id: 1,
      created_at: "2026-12-01T00:00:00Z",
      model: "claude-sonnet-4-6",
      status_code: 200,
      category: "transport_error",
      message: "reset",
      error_body: "",
      reset_reason: "CANCEL",
      request_type: 2,
      stream: true,
    });
    const full = await usageApi.errorDetail(1);
    expect(full.resetReason).toBe("CANCEL");
    expect(full.requestType).toBe(2);
    expect(full.stream).toBe(true);

    invoke.mockResolvedValueOnce({
      id: 2,
      created_at: "2026-12-01T00:00:00Z",
      model: "claude-sonnet-4-6",
      status_code: 500,
      category: "upstream",
      message: "err",
      error_body: "",
    });
    const minimal = await usageApi.errorDetail(2);
    expect(minimal.resetReason).toBeNull();
    expect(minimal.requestType).toBeNull();
    expect(minimal.stream).toBe(false);
  });

  it("sends sort_by, sort_order, and page_size on errors()", async () => {
    invoke.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 1,
      pages: 0,
    });
    await usageApi.errors(
      {
        startDate: "2026-12-01",
        endDate: "2026-12-02",
        timezone: "UTC",
        apiKeyId: null,
        model: null,
        category: null,
        statusCode: 200,
        sort: { by: "status_code", order: "asc" },
      },
      1,
      1,
    );
    expect(invoke).toHaveBeenCalledWith("relay_call", {
      endpoint: "usage.errors",
      args: {
        query: expect.objectContaining({
          status_code: "200",
          page_size: "1",
          sort_by: "status_code",
          sort_order: "asc",
        }),
      },
    });
  });

  it("parses response_model trimmed and displaySettings long_context_badge default true", async () => {
    invoke.mockResolvedValueOnce({
      items: [
        {
          id: 1,
          request_id: "req-1",
          model: "claude-sonnet-4-6",
          response_model: "  claude-sonnet-4-6-20260101  ",
          created_at: "2026-12-01T00:00:00Z",
        },
      ],
      total: 1,
      page: 1,
      page_size: 50,
      pages: 1,
    });
    const page = await usageApi.list(
      {
        startDate: "2026-12-01",
        endDate: "2026-12-02",
        timezone: "UTC",
        apiKeyId: null,
        groupId: null,
        model: null,
        requestType: null,
        billingMode: null,
        nativeCompaction: false,
      },
      1,
      50,
      { by: "model", order: "asc" },
    );
    expect(page.items[0]?.responseModel).toBe("claude-sonnet-4-6-20260101");
    expect(invoke).toHaveBeenCalledWith("relay_call", {
      endpoint: "usage.list",
      args: {
        query: expect.objectContaining({
          sort_by: "model",
          sort_order: "asc",
        }),
      },
    });

    invoke.mockResolvedValueOnce({});
    const ds = await usageApi.displaySettings();
    expect(ds.showLongContextBadge).toBe(true);
  });

  it("parses stats endpoints[].cost as standardCost", async () => {
    invoke.mockResolvedValueOnce({
      total_requests: 1,
      endpoints: [
        {
          endpoint: "/v1/messages",
          requests: 1,
          total_tokens: 100,
          cost: 0.02,
          actual_cost: 0.01,
        },
      ],
    });
    const stats = await usageApi.stats({
      startDate: "2026-12-01",
      endDate: "2026-12-02",
      timezone: "UTC",
      apiKeyId: null,
      groupId: null,
      model: null,
      requestType: null,
      billingMode: null,
      nativeCompaction: false,
    });
    expect(stats.endpoints[0]?.standardCost).toBe(0.02);
  });
});
