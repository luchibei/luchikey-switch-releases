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

import {
  UsageTimingWaterfall,
  buildWaterfallSegments,
} from "@/components/luchikey/usage/UsageTimingWaterfall";

function renderWaterfall(logId: number, signedIn = true) {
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

  it("renders waterfall bars when usage.timing returns stage data", async () => {
    usageLogApi.timing.mockResolvedValue({
      totalMs: 1800,
      ttftMs: 600,
      queueMs: 150,
      upstreamWaitMs: 450,
      streamMs: 1200,
      attempts: 1,
      stages: [],
    });
    renderWaterfall(42);

    const box = await screen.findByTestId("lk-usage-timing-waterfall");
    expect(box).toHaveTextContent("耗时拆解");
    expect(box).toHaveTextContent("网关排队");
    expect(box).toHaveTextContent("上游等待");
    expect(box).toHaveTextContent("流式生成");
  });

  it("hides gracefully when gateway does not support usage.timing", async () => {
    usageLogApi.timing.mockRejectedValue({
      kind: "notFound",
      status: 404,
      message: "not found",
    });
    renderWaterfall(99);

    await vi.waitFor(() => expect(usageLogApi.timing).toHaveBeenCalledWith(99));
    expect(screen.queryByTestId("lk-usage-timing-waterfall")).toBeNull();
  });
});
