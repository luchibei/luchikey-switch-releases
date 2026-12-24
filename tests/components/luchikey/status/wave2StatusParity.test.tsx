import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { provideAppNavigation } from "@/components/luchikey/appNavigation";
import { V1DegradationDialog } from "@/components/luchikey/status/V1DegradationDialog";
import { V2MatrixView } from "@/components/luchikey/status/V2MatrixView";
import {
  buildGroupImpactMap,
  ChannelImpactStrip,
} from "@/components/luchikey/status/statusImpact";
import { effectiveAvailability } from "@/components/luchikey/status/v2Health";
import type { V2MatrixData } from "@/lib/api/relayStatus";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  mockInvoke.mockReset();
});

describe("Service Status V1/V2/V3 Wave 2 parity (P0-3, P1-14, P1-15, P1-16)", () => {
  it("P0-3: V2MatrixView displays effective availability (1 - errorRate) with raw successRate tooltip", () => {
    expect(effectiveAvailability(0.01)).toBeCloseTo(0.99);
    const data: V2MatrixData = {
      groupBy: "platform_group",
      coverage: {
        requestedStart: "2026-12-20T09:00:00Z",
        requestedEnd: "2026-12-20T09:10:00Z",
        coverageStart: "2026-12-20T09:00:00Z",
        dataThrough: "2026-12-20T09:10:00Z",
        coverageComplete: true,
        bucketSeconds: 300,
        bootstrap: null,
      },
      items: [
        {
          platform: "anthropic",
          groupId: 3,
          groupName: "Claude 标准",
          groupRateMultiplier: 1,
          model: null,
          metrics: {
            hasSamples: true,
            errorRate: 0.01, // effective availability = 99.0%
            successRate: 0.823, // raw success rate dragged down by 499s
            cacheRate: 0.5,
            rpm: 10,
            tpm: 1000,
            ttft: { p50Ms: 600, p90Ms: 900, p95Ms: 1100, avgMs: 650 },
            duration: null,
          },
          health: {
            health: "ok",
            errorRateHealth: "ok",
            ttftHealth: "ok",
            cacheHealth: "ok",
            score: 96,
            errorRateScore: 98,
            ttftScore: 95,
            cacheScore: 90,
            minimumSample: 1,
          },
          buckets: [
            {
              bucketStart: "2026-12-20T09:00:00Z",
              metrics: {
                hasSamples: true,
                errorRate: 0.01,
                successRate: 0.823,
                cacheRate: 0.5,
                rpm: 10,
                tpm: 1000,
                ttft: { p50Ms: 600, p90Ms: null, p95Ms: null, avgMs: null },
                duration: null,
              },
              health: {
                health: "ok",
                errorRateHealth: "ok",
                ttftHealth: "ok",
                cacheHealth: "ok",
                score: 96,
                errorRateScore: 98,
                ttftScore: 95,
                cacheScore: 90,
                minimumSample: 1,
              },
            },
          ],
          sampleBuckets: [],
          candyChecks: [
            {
              model: "claude-sonnet-4-6",
              reasoningEffort: "high",
              intervalMinutes: 30,
              historyLimit: 100,
              results: [
                {
                  checkedAt: "2026-12-20T08:30:00Z",
                  verdict: "incorrect",
                  latencyMs: 1200,
                  reason: "Missed constraint",
                  answerPreview: "Wrong answer sample",
                },
                {
                  checkedAt: "2026-12-20T09:00:00Z",
                  verdict: "correct",
                  latencyMs: 700,
                  answerPreview: "Correct answer sample",
                },
              ],
            },
          ],
        },
      ],
    };

    render(<V2MatrixView data={data} range="90m" locale="zh" />);
    const availEl = screen.getByText("可用率 99.0%");
    expect(availEl).toBeInTheDocument();
    expect(availEl).toHaveAttribute("title", "原始成功率 82.3%");
    expect(screen.queryByText("可用率 82.3%")).toBeNull();
  });

  it("P1-15: CandyPill opens multi-slot history popover showing reason and answerPreview", async () => {
    const user = userEvent.setup();
    const data: V2MatrixData = {
      groupBy: "platform_group",
      coverage: {
        requestedStart: "2026-12-20T09:00:00Z",
        requestedEnd: "2026-12-20T09:10:00Z",
        coverageStart: "2026-12-20T09:00:00Z",
        dataThrough: "2026-12-20T09:10:00Z",
        coverageComplete: true,
        bucketSeconds: 300,
        bootstrap: null,
      },
      items: [
        {
          platform: "anthropic",
          groupId: 3,
          groupName: "Claude 标准",
          groupRateMultiplier: 1,
          model: null,
          metrics: {
            hasSamples: true,
            errorRate: 0,
            successRate: 1,
            cacheRate: 0.5,
            rpm: 10,
            tpm: 1000,
            ttft: { p50Ms: 500, p90Ms: null, p95Ms: null, avgMs: null },
            duration: null,
          },
          health: {
            health: "ok",
            errorRateHealth: "ok",
            ttftHealth: "ok",
            cacheHealth: "ok",
            score: 98,
            errorRateScore: 100,
            ttftScore: 95,
            cacheScore: 90,
            minimumSample: 1,
          },
          buckets: [],
          sampleBuckets: [],
          candyChecks: [
            {
              model: "claude-sonnet-4-6",
              reasoningEffort: "high",
              intervalMinutes: 30,
              historyLimit: 100,
              results: [
                {
                  checkedAt: "2026-12-20T08:30:00Z",
                  verdict: "incorrect",
                  latencyMs: 1200,
                  reason: "Missed constraint",
                  answerPreview: "Wrong answer sample",
                },
                {
                  checkedAt: "2026-12-20T09:00:00Z",
                  verdict: "correct",
                  latencyMs: 700,
                  answerPreview: "Correct answer sample",
                },
              ],
            },
          ],
        },
      ],
    };

    render(<V2MatrixView data={data} range="90m" locale="zh" />);
    await user.click(
      screen.getByRole("button", { name: /测智 claude-sonnet-4-6 正常/ }),
    );
    expect(await screen.findByText("Missed constraint")).toBeInTheDocument();
    expect(screen.getByText("Wrong answer sample")).toBeInTheDocument();
    expect(screen.getByText("Correct answer sample")).toBeInTheDocument();
  });

  it("P1-14: V1DegradationDialog toggles full mode (summary=0) and renders sandboxed HTML iframe preview vs raw toggle", async () => {
    const user = userEvent.setup();
    mockInvoke.mockImplementation(
      async (
        cmd: string,
        args?: { endpoint?: string; args?: { query?: Record<string, string> } },
      ) => {
        if (
          cmd === "relay_call" &&
          args?.endpoint === "monitor.v1DegradationChecks"
        ) {
          const isFull = args?.args?.query?.summary === "0";
          return {
            items: [
              {
                id: 501,
                model: "claude-sonnet-4-6",
                status: "succeeded",
                latency_ms: 900,
                checked_at: "2026-12-20T10:00:00Z",
                output_truncated: isFull,
                question: {
                  id: 1,
                  title: "Pelican SVG",
                  prompt: "Draw a pelican riding a bicycle",
                },
                response_text: isFull
                  ? '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="20"/></svg>'
                  : null,
              },
            ],
            total: 1,
          };
        }
        return null;
      },
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "u@e.com", username: "" },
    });

    render(
      <QueryClientProvider client={client}>
        <V1DegradationDialog
          open
          locale="zh"
          onOpenChange={vi.fn()}
          item={{
            id: 12,
            name: "Claude V1",
            provider: "anthropic",
            groupName: "Claude 标准",
            primaryModel: "claude-sonnet-4-6",
            health: "ok",
            primaryLatencyMs: 800,
            primaryPingLatencyMs: null,
            availability7d: 99.8,
            healthReason: null,
            extraModels: [],
            timeline: [],
            todayCacheRate: null,
            degradationCheckEnabled: true,
            degradationLastCheckedAt: null,
            degradationCheckModels: ["claude-sonnet-4-6", "claude-opus-4-6"],
          }}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Pelican SVG")).toBeInTheDocument();
    // Toggle full mode -> requests summary=0
    await user.click(
      screen.getByRole("button", { name: "加载完整回答 / 预览" }),
    );
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("relay_call", {
        endpoint: "monitor.v1DegradationChecks",
        args: { path: { id: "12" }, query: { summary: "0" } },
      }),
    );
    const dialog = screen.getByRole("dialog");
    expect(await within(dialog).findByText("输出已截断")).toBeInTheDocument();
    // Sandboxed iframe rendered with empty sandbox attribute
    const iframe = dialog.querySelector("iframe");
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute("sandbox")).toBe("");
    // Switch to raw response text
    await user.click(within(dialog).getByRole("button", { name: "原始回答" }));
    expect(within(dialog).getByText(/<circle cx="50"/)).toBeInTheDocument();
  });

  it("P1-16: buildGroupImpactMap + ChannelImpactStrip highlights affected local tools/keys and wires 1-click actions", async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    const unsub = provideAppNavigation(onNavigate);
    try {
      const impactMap = buildGroupImpactMap(
        [
          {
            id: 88,
            key: "sk-active-claude",
            name: "Work Claude",
            groupId: 3,
            groupIds: [3],
            status: "active",
            quota: 0,
            quotaUsed: 0,
            expiresAt: null,
            rateLimit5h: 0,
            usage5h: 0,
            reset5hAt: null,
            rateLimit1d: 0,
            usage1d: 0,
            rateLimit7d: 0,
            usage7d: 0,
            group: null,
          },
        ],
        {
          "claude-desktop": { status: "ready", key: undefined, active: false },
          claude: { status: "ready", key: "sk-active-claude", active: true },
          codex: { status: "ready", key: undefined, active: false },
          gemini: { status: "ready", key: undefined, active: false },
        },
      );

      const impact = impactMap.get(3);
      expect(impact?.keys).toHaveLength(1);
      expect(impact?.tools).toEqual(["claude"]);

      render(
        <ChannelImpactStrip
          health="down"
          groupId={3}
          platform="anthropic"
          impact={impact}
        />,
      );
      expect(screen.getByText(/影响你的 1 张 Key/)).toBeInTheDocument();
      expect(screen.getByText(/Claude/)).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "切换分组" }));
      expect(onNavigate).toHaveBeenCalledWith("lkKeys");

      await user.click(screen.getByRole("button", { name: "查看同平台渠道" }));
      expect(onNavigate).toHaveBeenCalledWith("lkPrices");

      await user.click(screen.getByRole("button", { name: "查看错误日志" }));
      expect(onNavigate).toHaveBeenCalledWith("usage");
    } finally {
      unsub();
    }
  });
});
