import { act, fireEvent, screen, within } from "@testing-library/react";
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
  bucket,
  coverage,
  createGateway,
  renderStatusPage,
  snapshot,
} from "./v2Gateway";

const relayCalls = () =>
  mockInvoke.mock.calls.filter(([cmd]) => cmd === "relay_call").length;

const TREND = [
  bucket("2026-12-03T08:00:00Z", { error_rate: 0.01 }),
  bucket("2026-12-03T09:00:00Z", { ttft: { p50_ms: null } }),
  bucket("2026-12-03T10:00:00Z", { has_samples: false }),
  bucket("2026-12-03T11:00:00Z", { error_rate: 0.02 }),
  bucket("2026-12-03T12:00:00Z", { error_rate: 0.03 }),
];

function snapshotFor(range: string) {
  const seconds = range === "7d" ? 43_200 : range === "24h" ? 3600 : 300;
  return snapshot({ coverage: coverage(seconds), trend: TREND });
}

async function openTrend(
  snap: (query: Record<string, string>) => unknown = (q) =>
    snapshotFor(q.range),
) {
  mockInvoke.mockImplementation(
    createGateway({ overrides: { "monitor.v2Snapshot": snap } }),
  );
  renderStatusPage();
  await screen.findByText("实时分组");
  await screen.findByText("55.0%");
  fireEvent.click(screen.getByRole("tab", { name: "趋势" }));
  return screen.findByRole("region", { name: "错误率趋势" });
}

describe("V2 trend view", () => {
  it("draws from the snapshot already polled without a new request", async () => {
    await openTrend();
    const before = relayCalls();
    await act(() => new Promise((resolve) => window.setTimeout(resolve, 50)));
    expect(relayCalls()).toBe(before);
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain(
      "错误率趋势",
    );
  });

  it("labels the bucket size for 24 hours and 7 days", async () => {
    const region = await openTrend();
    expect(within(region).getByText("5 分钟粒度")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "24 小时" }));
    expect(await within(region).findByText("1 小时粒度")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "7 天" }));
    expect(await within(region).findByText("12 小时粒度")).toBeInTheDocument();
  });

  it("says so when no bucket has samples", async () => {
    await openTrend(() =>
      snapshot({
        trend: [bucket("2026-12-03T08:00:00Z", { has_samples: false })],
      }),
    );
    expect(
      await screen.findByText("当前筛选窗口没有趋势数据"),
    ).toBeInTheDocument();
  });

  it("switches to TTFT with time ticks and breaks the line at missing first-token buckets", async () => {
    const region = await openTrend();
    const errorPaths = region.querySelectorAll(
      "[data-testid='lk-line-segment']",
    ).length;
    expect(errorPaths).toBe(2);
    fireEvent.click(within(region).getByRole("button", { name: "首字 P50" }));
    expect(within(region).getByText("1.0 s")).toBeInTheDocument();
    expect(
      region.querySelectorAll("[data-testid='lk-line-segment']"),
    ).toHaveLength(1);
    expect(region.querySelectorAll("[data-testid='lk-line-dot']")).toHaveLength(
      1,
    );
  });

  it("shows a proper empty state instead of a blank chart for TTFT on non-streaming traffic (P1-39)", async () => {
    const region = await openTrend(() =>
      snapshot({
        trend: [
          bucket("2026-12-03T08:00:00Z", {
            has_samples: true,
            error_rate: 0.02,
            ttft: { p50_ms: null, p90_ms: null, avg_ms: null },
          }),
          bucket("2026-12-03T09:00:00Z", {
            has_samples: true,
            error_rate: 0.01,
            ttft: { p50_ms: null, p90_ms: null, avg_ms: null },
          }),
        ],
      }),
    );
    // 错误率有折线，切到首字 P50 后显示空态而不是空白坐标轴
    expect(within(region).getByRole("img")).toBeInTheDocument();
    fireEvent.click(within(region).getByRole("button", { name: "首字 P50" }));
    expect(
      within(region).getByText("当前窗口暂无首字耗时数据"),
    ).toBeInTheDocument();
    expect(within(region).queryByRole("img")).toBeNull();
  });

  it("includes a working Reset button on filtered empty state (P1-39)", async () => {
    const region = await openTrend((q) =>
      q.platform
        ? snapshot({
            trend: [bucket("2026-12-03T08:00:00Z", { has_samples: false })],
          })
        : snapshot({ trend: TREND }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^平台：全部$/ }));
    const popover = await screen.findByRole("dialog");
    fireEvent.click(
      within(popover).getByRole("checkbox", { name: "Anthropic" }),
    );
    expect(
      await within(region).findByText(
        "当前筛选窗口没有趋势数据",
        {},
        { timeout: 3000 },
      ),
    ).toBeInTheDocument();
    const resetBtn = within(region).getByRole("button", { name: "重置" });
    fireEvent.click(resetBtn);
    expect(await within(region).findByRole("img")).toBeInTheDocument();
  });
});
