import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: true,
    openLogin: vi.fn(),
    reportError: vi.fn(),
  }),
  useOptionalRelayAccount: () => ({
    signedIn: true,
    status: {
      signedIn: true,
      host: "sub2api.luchikey.com",
      effectiveOrigin: "https://sub2api.luchikey.com",
    },
  }),
}));

afterEach(() => {
  vi.clearAllMocks();
});

import {
  createGateway,
  health,
  metric,
  renderStatusPage,
  snapshot,
} from "./v2Gateway";

function setup(
  snap: Record<string, unknown>,
  settings: Record<string, unknown> = {},
) {
  mockInvoke.mockImplementation(
    createGateway({
      settings,
      overrides: { "monitor.v2Snapshot": () => snap },
    }),
  );
  renderStatusPage();
  return screen.findByRole("region", { name: "近 90 分钟整体指标" });
}

describe("V2 overall metrics", () => {
  it("shows AVG · P90 under the TTFT and falls back to P95", async () => {
    const region = await setup(snapshot());
    expect(
      within(region).getByText("AVG 1.2 s · P90 2.4 s"),
    ).toBeInTheDocument();
  });

  it("uses P95 when P90 is missing and a dash when P50 is missing", async () => {
    const region = await setup(
      snapshot({
        metrics: metric({
          ttft: { p50_ms: null, p90_ms: null, p95_ms: 3100, avg_ms: 1200 },
        }),
      }),
    );
    expect(
      within(region).getByText("AVG 1.2 s · P95 3.1 s"),
    ).toBeInTheDocument();
    expect(within(region).getByText("—")).toBeInTheDocument();
  });

  it("marks a warning error rate with a degraded pill", async () => {
    const region = await setup(
      snapshot({ health: health({ error_rate: "warning" }) }),
    );
    expect(within(region).getByText("性能下降")).toBeInTheDocument();
  });

  it("shows three tiles by default and five when throughput is allowed", async () => {
    const region = await setup(snapshot());
    expect(within(region).queryByText("每秒 Token")).toBeNull();
    expect(within(region).getByText("55.0%")).toBeInTheDocument();
  });

  it("converts TPM to tokens per second when the site shows throughput", async () => {
    const region = await setup(
      snapshot({ metrics: metric({ tpm: 1200, rpm: 7 }) }),
      { channel_monitor_hide_throughput: false },
    );
    await waitFor(() =>
      expect(within(region).getByText("每秒 Token")).toBeInTheDocument(),
    );
    expect(within(region).getByText("20")).toBeInTheDocument();
    expect(within(region).getByText("RPM")).toBeInTheDocument();
    // 5 格 KPI 使用 2/3/5 列响应式网格，消除 900px 下 4+1 孤卡（C3-P2-5）
    expect(region.className).toContain("sm:grid-cols-3");
    expect(region.className).toContain("xl:grid-cols-5");
  });

  it("names the summary for the filtered scope once a filter applies", async () => {
    await setup(snapshot());
    fireEvent.click(
      await screen.findByRole("button", { name: /^平台：全部$/ }),
    );
    fireEvent.click(await screen.findByRole("checkbox", { name: "OpenAI" }));
    expect(
      await screen.findByRole(
        "region",
        { name: "筛选范围整体汇总" },
        { timeout: 3000 },
      ),
    ).toBeInTheDocument();
  });

  it("shows explicit unfiltered 90m scope label on top summary banner in V2 mode (P1-41)", async () => {
    await setup(snapshot());
    expect(
      screen.getByText("全部可见分组 · 近 90 分钟（不受下方筛选影响）"),
    ).toBeInTheDocument();
  });

  it("respects explicit cacheHealth === unknown instead of overriding with overall health (P2)", async () => {
    const region = await setup(
      snapshot({
        health: health({
          overall: "down",
          error_rate: "healthy",
          ttft: "healthy",
          cache: "unknown",
        }),
      }),
    );
    expect(within(region).getByText("样本不足")).toBeInTheDocument();
    expect(within(region).queryByText("服务异常")).toBeNull();
  });
});
