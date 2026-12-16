import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { trafficApi } from "@/lib/api/relayTraffic";

beforeEach(() => invoke.mockReset());

describe("relayTraffic", () => {
  it("sends only period/view/page_size when optional fields are omitted and never sends page", async () => {
    invoke.mockResolvedValueOnce({
      upload_bytes: 100,
      download_bytes: 200,
      total_bytes: 300,
      requests: 1,
      items: [],
      trend: [],
      has_more: false,
      next_cursor: null,
      period: "month",
      start: "2026-12-01T00:00:00Z",
      end: "2027-01-01T00:00:00Z",
      timezone: "Asia/Shanghai",
      recorded_since: "2026-12-01T00:00:00Z",
    });

    const report = await trafficApi.report({
      period: "month",
      view: "summary",
    });
    expect(report.recordedSince).toBe("2026-12-01T00:00:00Z");
    const callArgs = invoke.mock.calls[0]?.[1] as {
      args: { query: Record<string, string> };
    };
    expect(callArgs.args.query).toEqual({
      period: "month",
      view: "summary",
      page_size: "20",
    });
    expect(callArgs.args.query).not.toHaveProperty("page");
  });

  it("truncates traffic keys query to 256 characters", async () => {
    invoke.mockResolvedValueOnce([]);
    const longQuery = "a".repeat(300);
    await trafficApi.keys(`  ${longQuery}  `);
    expect(invoke).toHaveBeenCalledWith("relay_call", {
      endpoint: "usage.trafficKeys",
      args: { query: { q: "a".repeat(256) } },
    });
  });
});
