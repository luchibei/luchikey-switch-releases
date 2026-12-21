import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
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

import { UsageLogDetail } from "@/components/luchikey/usage/UsageLogDetail";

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
  inputCost: 0.0036,
  outputCost: 0.0051,
  cacheCreationCost: 0,
  cacheReadCost: 0,
  imageInputCost: 0,
  imageOutputCost: 0,
  totalCost: 0.0087,
  actualCost: 0.0087,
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

describe("UsageLogDetail", () => {
  it("shows per-million input price, requested/billed tiers, and legacy timing labels", () => {
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <UsageLogDetail
          id="d1"
          log={baseLog({
            serviceTier: "priority",
            billingTier: "default",
          })}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByText("$3.0000 / 百万 tokens")).toBeInTheDocument();
    expect(screen.getByText("请求档位")).toBeInTheDocument();
    expect(screen.getByText("Fast")).toBeInTheDocument();
    expect(screen.getByText("计费档位")).toBeInTheDocument();
    expect(screen.getByText("Standard")).toBeInTheDocument();
    expect(screen.getByText("首字（旧口径）")).toBeInTheDocument();
  });

  it("shows server timing labels, image breakdown, probe penalty, and unknown cost dashes", () => {
    const qc = createTestQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <UsageLogDetail
          id="d2"
          log={baseLog({
            billingMode: "image",
            imageCount: 2,
            imageSize: "mixed",
            imageSizeSource: "output",
            imageSizeBreakdown: { "1K": 2, "2K": 1 },
            totalCost: 0.1,
            actualCost: 0.1,
            queueTiming: {
              measured: true,
              serverFirstTokenMs: 500,
              serverDurationMs: 2500,
            },
          })}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByText("服务端首字")).toBeInTheDocument();
    expect(screen.getByText("上游输出")).toBeInTheDocument();
    expect(screen.getByText("1K × 2, 2K × 1")).toBeInTheDocument();
    expect(screen.getByText("$0.05000000")).toBeInTheDocument();

    rerender(
      <QueryClientProvider client={qc}>
        <UsageLogDetail
          id="d3"
          log={baseLog({
            customerCostDetails: {
              version: 99,
              free_fast: false,
              free_ultrafast: false,
              input_cost: 0,
              output_cost: 0,
              image_input_cost: 0,
              image_output_cost: 0,
              cache_creation_cost: 0,
              cache_read_cost: 0,
              total_cost: 0.01,
              actual_cost: 0,
              multiplier: 1,
              image_minimum_charge: null,
              image_minimum_charge_adjustment: null,
              probe_penalty: null,
            },
          })}
        />
      </QueryClientProvider>,
    );
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  it("masks image unitPrice and totalPrice with dashes when customerCostsUnknown is true", () => {
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <UsageLogDetail
          id="d4"
          log={baseLog({
            billingMode: "image",
            imageCount: 2,
            imageSize: "2K",
            totalCost: 0.12,
            actualCost: 0.12,
            customerCostDetails: {
              version: 99,
              free_fast: false,
              free_ultrafast: false,
              input_cost: 0,
              output_cost: 0,
              image_input_cost: 0,
              image_output_cost: 0,
              cache_creation_cost: 0,
              cache_read_cost: 0,
              total_cost: 0.01,
              actual_cost: 0,
              multiplier: 1,
              image_minimum_charge: null,
              image_minimum_charge_adjustment: null,
              probe_penalty: null,
            },
          })}
        />
      </QueryClientProvider>,
    );

    expect(screen.queryByText("$0.06000000")).toBeNull();
    expect(screen.getByText("单张价格").nextSibling).toHaveTextContent("—");
    expect(screen.getByText("图片总价").nextSibling).toHaveTextContent("—");
  });
});
