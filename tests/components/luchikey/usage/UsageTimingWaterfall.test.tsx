import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import i18n from "i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { relayQueryKeys } from "@/components/luchikey/account/queries";

const usageLogApi = vi.hoisted(() => ({
  timing: vi.fn(),
}));

vi.mock("@/lib/api/relayUsageLog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsageLog")>()),
  usageLogApi,
}));

import { UsageTimingSchema } from "@/lib/api/relayUsageLog";
import {
  UsageTimingWaterfall,
  buildWaterfallSegments,
} from "@/components/luchikey/usage/UsageTimingWaterfall";

function renderWaterfall(
  logId: number,
  options: { signedIn?: boolean; role?: string } = {},
) {
  const { signedIn = true, role = "observer" } = options;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (signedIn) {
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "u@example.com", username: "" },
    });
    client.setQueryData(relayQueryKeys.profile, {
      id: 1,
      email: "u@example.com",
      username: "",
      role,
      status: "active",
      balance: 0,
      concurrency: 5,
      createdAt: null,
      avatarUrl: null,
      balanceNotify: {
        enabled: true,
        thresholdType: "fixed",
        threshold: null,
        extraEmails: [],
      },
      totalRecharged: 0,
      emailBound: true,
      thirdParty: {
        linuxdo: false,
        oidc: false,
        wechat: false,
        dingtalk: false,
      },
    });
  }
  return render(
    <QueryClientProvider client={client}>
      <UsageTimingWaterfall logId={logId} fallbackTotalMs={2000} />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  usageLogApi.timing.mockReset();
});

describe("UsageTimingWaterfall", () => {
  it("parses live sub2api observer traces[] + end_to_end_ms schema cleanly (P1-1)", () => {
    const parsed = UsageTimingSchema.parse({
      retention_days: 30,
      end_to_end_ms: 1950,
      end_to_end_status: "collected",
      traces: [
        {
          trace_id: "tr-1",
          total_ms: 1900,
          body_read_ms: 25,
          downstream_write_ms: 15,
          events: { first_token_ms: 520 },
          spans: [
            { name: "auth", start_ms: 0, end_ms: 20 },
            { name: "upstream_headers", start_ms: 20, end_ms: 520, attempt: 1 },
            { name: "stream", start_ms: 520, end_ms: 1900, attempt: 1 },
          ],
          attempts: [{ number: 1, start_ms: 20, end_ms: 1900, status: 200 }],
        },
      ],
    });
    expect(parsed.totalMs).toBe(1950);
    expect(parsed.ttftMs).toBe(520);
    expect(parsed.attempts).toBe(1);
    expect(parsed.stages).toHaveLength(3);
    expect(parsed.stages[1]).toMatchObject({
      name: "upstream_headers",
      startMs: 20,
      durationMs: 500,
    });
  });

  it("builds ordered waterfall segments from queue, upstream wait, and stream timings", () => {
    const built = buildWaterfallSegments(
      {
        totalMs: 2000,
        ttftMs: 700,
        queueMs: 200,
        upstreamWaitMs: 500,
        streamMs: 1300,
        attempts: 1,
        stages: [],
      },
      {
        queue: "网关排队",
        upstream: "上游等待",
        ttft: "首字响应",
        stream: "流式生成",
      },
    );
    expect(built.totalMs).toBe(2000);
    expect(built.segments.map((s) => [s.key, s.startMs, s.durationMs])).toEqual(
      [
        ["queue", 0, 200],
        ["upstream", 200, 500],
        ["stream", 700, 1300],
      ],
    );
  });

  it("does NOT fetch /usage/:id/timing for regular users or admins (eliminates 403 noise, P1-1)", async () => {
    for (const role of ["user", "admin"]) {
      usageLogApi.timing.mockReset();
      renderWaterfall(42, { role });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(usageLogApi.timing).not.toHaveBeenCalled();
      expect(screen.queryByTestId("lk-usage-timing-waterfall")).toBeNull();
    }
  });

  it("renders waterfall bars for observer role when usage.timing returns data", async () => {
    usageLogApi.timing.mockResolvedValue({
      totalMs: 1800,
      ttftMs: 600,
      queueMs: 150,
      upstreamWaitMs: 450,
      streamMs: 1200,
      attempts: 1,
      stages: [],
    });
    renderWaterfall(42, { role: "observer" });

    const box = await screen.findByTestId("lk-usage-timing-waterfall");
    expect(box).toHaveTextContent("耗时拆解");
    expect(box).toHaveTextContent("网关排队");
    expect(box).toHaveTextContent("上游等待");
    expect(box).toHaveTextContent("流式生成");
  });

  it("hides gracefully when gateway does not support usage.timing for observer", async () => {
    usageLogApi.timing.mockRejectedValue({
      kind: "notFound",
      status: 404,
      message: "not found",
    });
    renderWaterfall(99, { role: "observer" });

    await vi.waitFor(() => expect(usageLogApi.timing).toHaveBeenCalledWith(99));
    expect(screen.queryByTestId("lk-usage-timing-waterfall")).toBeNull();
  });
});
