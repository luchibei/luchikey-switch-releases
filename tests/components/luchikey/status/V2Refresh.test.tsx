import { act, fireEvent, screen, waitFor } from "@testing-library/react";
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

import { formatDayClock } from "@/components/luchikey/status/statusFormat";
import {
  coverage,
  createGateway,
  queriesTo,
  renderStatusPage,
  snapshot,
} from "./v2Gateway";

let hidden = false;
Object.defineProperty(document, "hidden", {
  configurable: true,
  get: () => hidden,
});

afterEach(() => {
  hidden = false;
  vi.useRealTimers();
  vi.clearAllMocks();
});

const at24h = "2026-12-02T23:00:00Z";
const snapshotFor = (range: string) =>
  range === "24h"
    ? snapshot({ coverage: coverage(3600, { data_through: at24h }) })
    : snapshot();

function setup(
  snap: (q: Record<string, string>) => unknown = (q) => snapshotFor(q.range),
) {
  mockInvoke.mockImplementation(
    createGateway({ overrides: { "monitor.v2Snapshot": snap } }),
  );
  return renderStatusPage();
}

describe("V2 status line", () => {
  it("shows the data time of the chosen range", async () => {
    setup();
    const lang = i18n.language;
    expect(
      await screen.findByText(
        `数据更新至 ${formatDayClock("2026-12-03T10:05:00Z", lang)}`,
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "24 小时" }));
    expect(
      await screen.findByText(`数据更新至 ${formatDayClock(at24h, lang)}`),
    ).toBeInTheDocument();
  });

  it("counts down every second and stops while the window is hidden", async () => {
    setup();
    expect(await screen.findByText(/^(60|59) 秒后刷新$/)).toBeInTheDocument();
    await waitFor(
      () => expect(screen.getByText(/^(58|57) 秒后刷新$/)).toBeInTheDocument(),
      {
        timeout: 3500,
      },
    );
    hidden = true;
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const frozen = screen.getByText(/秒后刷新$/).textContent;
    await act(() => new Promise((resolve) => window.setTimeout(resolve, 1500)));
    expect(screen.getByText(/秒后刷新$/).textContent).toBe(frozen);
  });

  it("flags partial history only when no backfill is running", async () => {
    setup(() =>
      snapshot({ coverage: coverage(300, { coverage_complete: false }) }),
    );
    expect(await screen.findByText("部分历史覆盖")).toBeInTheDocument();
  });

  it("shows the backfill banner with progress instead of the old one-liner", async () => {
    setup(() =>
      snapshot({
        coverage: coverage(300, {
          coverage_complete: false,
          bootstrap: { active: true, progress_percent: 41.6 },
        }),
      }),
    );
    expect(await screen.findByText("正在补齐历史监控数据")).toBeInTheDocument();
    expect(screen.getByText("进度 42%")).toBeInTheDocument();
    expect(
      screen.getByRole("progressbar", { name: "后台聚合中…" }),
    ).toHaveAttribute("aria-valuenow", "42");
    expect(screen.queryByText("部分历史覆盖")).toBeNull();
    expect(screen.queryByText(/正在汇总最新时段数据/)).toBeNull();
  });

  it("spins the header refresh button while another range loads", async () => {
    setup((q) => (q.range === "24h" ? new Promise(() => {}) : snapshot()));
    await screen.findByText("55.0%");
    fireEvent.click(screen.getByRole("button", { name: "24 小时" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "刷新" })).toHaveAttribute(
        "aria-busy",
        "true",
      ),
    );
    expect(screen.getByText("正在更新数据…")).toBeInTheDocument();
  });

  it("polls only the snapshot every 15 s during a backfill", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setup(() =>
      snapshot({
        coverage: coverage(300, {
          bootstrap: { active: true, progress_percent: 10 },
        }),
      }),
    );
    expect(await screen.findByText("进度 10%")).toBeInTheDocument();
    const snaps = queriesTo(mockInvoke, "monitor.v2Snapshot").length;
    const matrices = queriesTo(mockInvoke, "monitor.v2Matrix").length;
    await act(() => vi.advanceTimersByTimeAsync(15_500));
    await waitFor(() =>
      expect(
        queriesTo(mockInvoke, "monitor.v2Snapshot").length,
      ).toBeGreaterThan(snaps),
    );
    expect(queriesTo(mockInvoke, "monitor.v2Matrix").length).toBe(matrices);
  });

  it("hides countdown instead of freezing at 0s on terminal errors and uses full nextPollMs on 429 for long ranges (P1-37)", async () => {
    let failKind: "none" | "terminal" | "rateLimited" = "none";
    const { client } = setup((q) => {
      if (failKind === "terminal") {
        throw {
          kind: "forbidden",
          status: 403,
          reason: "CHANNEL_MONITOR_DISABLED",
          message: "disabled",
        };
      }
      if (failKind === "rateLimited") {
        throw {
          kind: "rateLimited",
          status: 429,
          retryAfter: 60,
          message: "slow down",
        };
      }
      return snapshotFor(q.range);
    });

    // 切到 24h（基础轮询 300s），先成功拿到数据
    await screen.findByText("55.0%");
    fireEvent.click(screen.getByRole("button", { name: "24 小时" }));
    expect(
      await screen.findByText(/^(300|299) 秒后刷新$/),
    ).toBeInTheDocument();

    // 429（retryAfter=60）在 24h 长范围下实际下次轮询是 max(300s, 60s) = 300s，不会倒数 60s 后卡在 0 秒
    failKind = "rateLimited";
    await act(() =>
      client.invalidateQueries({
        queryKey: ["luchikey-relay", "channel-status", "v2-snapshot"],
      }),
    );
    expect(
      await screen.findByText(/^(300|299) 秒后重试$/),
    ).toBeInTheDocument();

    // 终止性错误（403 / CHANNEL_MONITOR_DISABLED）停止轮询，隐藏倒计时，不卡在 0 秒
    failKind = "terminal";
    await act(() =>
      client.invalidateQueries({
        queryKey: ["luchikey-relay", "channel-status", "v2-snapshot"],
      }),
    );
    await waitFor(() => {
      expect(screen.queryByText(/秒后刷新$/)).toBeNull();
      expect(screen.queryByText(/秒后重试$/)).toBeNull();
    });
  });
});
