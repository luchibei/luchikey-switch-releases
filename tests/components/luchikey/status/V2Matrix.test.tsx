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

import {
  bucket,
  coverage,
  createGateway,
  matrixRow,
  queriesTo,
  renderStatusPage,
} from "./v2Gateway";

afterEach(() => {
  vi.clearAllMocks();
});

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
});

const modelRows = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    matrixRow({
      platform: "openai",
      group_id: null,
      group_name: "",
      model: `model-${i + 1}`,
    }),
  );

function setup(
  rows: (q: Record<string, string>) => unknown[],
  settings: Record<string, unknown> = {},
) {
  mockInvoke.mockImplementation(
    createGateway({
      settings,
      overrides: {
        "monitor.v2Matrix": (q) => ({
          group_by: q.group_by,
          coverage: coverage(300),
          items: rows(q),
        }),
      },
    }),
  );
  return renderStatusPage();
}

async function chooseGroupBy(label: string) {
  const trigger = await screen.findByRole("combobox", { name: "展示维度" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const option = await screen.findByRole("option", { name: label });
  fireEvent.keyDown(option, { key: "Enter" });
}

describe("V2 matrix rows and health mode", () => {
  it("keeps the default request and drops rows without a group", async () => {
    setup(() => [
      matrixRow(),
      matrixRow({ group_id: null, group_name: "无分组行" }),
    ]);
    expect(await screen.findByText("实时分组")).toBeInTheDocument();
    expect(screen.queryByText("无分组行")).toBeNull();
    expect(queriesTo(mockInvoke, "monitor.v2Matrix")).toContainEqual({
      range: "90m",
      group_by: "platform_group",
    });
  });

  it("requests platform / model rows without recent_samples and names the long tail", async () => {
    setup((q) =>
      q.group_by === "platform_model"
        ? [
            matrixRow({
              platform: "openai",
              group_id: null,
              group_name: "",
              model: "gpt-5.2-codex",
            }),
            matrixRow({
              platform: "openai",
              group_id: null,
              group_name: "",
              model: "__other__",
            }),
          ]
        : [matrixRow()],
    );
    await screen.findByText("实时分组");
    await chooseGroupBy("平台 / 模型");
    expect(await screen.findByText("gpt-5.2-codex")).toBeInTheDocument();
    expect(screen.getByText("其他模型")).toBeInTheDocument();
    expect(queriesTo(mockInvoke, "monitor.v2Matrix")).toContainEqual({
      range: "90m",
      group_by: "platform_model",
    });
  });

  it("collapses more than ten rows per platform", async () => {
    setup((q) =>
      q.group_by === "platform_model" ? modelRows(13) : [matrixRow()],
    );
    await screen.findByText("实时分组");
    await chooseGroupBy("平台 / 模型");
    expect(await screen.findByText("model-10")).toBeInTheDocument();
    expect(screen.queryByText("model-11")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开其余 3 个" }));
    expect(screen.getByText("model-13")).toBeInTheDocument();
  });

  it("colours cells by the chosen score and shows the score in the detail", async () => {
    setup(() => [
      matrixRow({
        buckets: [
          bucket("2026-12-03T09:00:00Z", {}, { score: 85, ttft_score: null }),
          bucket("2026-12-03T09:05:00Z", {}, { score: 60 }),
          bucket("2026-12-03T09:10:00Z", {}, { score: 30 }),
        ],
      }),
    ]);
    const strip = await screen.findByRole("group", { name: "实时分组" });
    const cells = within(strip).getAllByRole("button");
    // coverage(300) 为 08:30–10:00 共 18 个 5 分钟槽，09:00 起对应下标 6/7/8，前 6 槽对齐补齐为 unknown (P1-15)
    expect(cells).toHaveLength(18);
    expect(cells[0]).toHaveAttribute("data-state", "unknown");
    expect(cells[6]).toHaveAttribute("data-state", "ok");
    expect(cells[7]).toHaveAttribute("data-state", "degraded");
    expect(cells[8]).toHaveAttribute("data-state", "down");
    expect(cells[6].getAttribute("aria-label")).toContain("健康分 85");

    fireEvent.click(screen.getByRole("button", { name: "首字" }));
    await waitFor(() =>
      expect(within(strip).getAllByRole("button")[6]).toHaveAttribute(
        "data-state",
        "unknown",
      ),
    );
  });

  it("shows the four legend entries", async () => {
    setup(() => [matrixRow()]);
    const legend = await screen.findByRole("list", { name: "图例" });
    expect(
      within(legend)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([
      "正常 (≥80)",
      "性能下降 (50–79)",
      "服务异常 (<50)",
      "无流量 / 样本不足",
    ]);
  });

  it("updates V2GroupCard header StatusPill when switching health mode (P0-29)", async () => {
    setup(() => [
      matrixRow({
        health: {
          overall: "healthy",
          error_rate: "healthy",
          ttft: "down",
          cache: "warning",
          score: 92,
          error_rate_score: 95,
          ttft_score: 30,
          cache_score: 65,
          minimum_sample: 1,
        },
      }),
    ]);
    const card = await screen.findByTestId("lk-status-group-3");
    expect(within(card).getByText("正常")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "首字" }));
    await waitFor(() =>
      expect(within(card).getByText("服务异常")).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole("button", { name: "缓存率" }));
    await waitFor(() =>
      expect(within(card).getByText("性能下降")).toBeInTheDocument(),
    );
  });

  it("resets CompactList expanded state when groupBy or range changes (P2)", async () => {
    setup((q) =>
      q.group_by === "platform_model" || q.group_by === "platform_group_model"
        ? modelRows(13)
        : [matrixRow()],
    );
    await screen.findByText("实时分组");
    await chooseGroupBy("平台 / 模型");
    expect(await screen.findByText("model-10")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "展开其余 3 个" }));
    expect(screen.getByText("model-13")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "24 小时" }));
    await waitFor(() =>
      expect(screen.queryByText("model-13")).not.toBeInTheDocument(),
    );
    expect(
      screen.getByRole("button", { name: "展开其余 3 个" }),
    ).toBeInTheDocument();
  });

  it("formats TTFT P50 consistently with formatLatency (s vs ms) and aligns report-issue CTA with active mode (P2-7 / P2-8)", async () => {
    setup(
      () => [
        matrixRow({
          metrics: {
            has_samples: true,
            request_count: 10,
            success_requests: 10,
            error_requests: 0,
            error_rate: 0,
            success_rate: 1,
            cache_rate: 0.7,
            rpm: 1,
            tpm: 100,
            ttft: {
              sample_count: 10,
              p50_ms: 11200,
              p90_ms: 15000,
              p95_ms: 16000,
              avg_ms: 11500,
            },
            duration: {
              p50_ms: 18000,
              p90_ms: 25000,
              p95_ms: 28000,
              avg_ms: 19000,
            },
          },
          health: {
            overall: "healthy",
            error_rate: "healthy",
            ttft: "down",
            cache: "healthy",
            score: 92,
            error_rate_score: 95,
            ttft_score: 30,
            cache_score: 90,
            minimum_sample: 1,
          },
        }),
      ],
      { support_ticket_enabled: true },
    );
    const card = await screen.findByTestId("lk-status-group-3");
    // Consistent seconds formatting (never raw "11200 ms")
    expect(card).toHaveTextContent("首字 P50 11.2 s");
    expect(card).not.toHaveTextContent("11200 ms");
    // Overall is healthy -> no report issue button
    expect(
      within(card).queryByRole("button", { name: "提交状态工单" }),
    ).toBeNull();
    // Switch to TTFT mode where state is down -> report issue button appears matching pill
    fireEvent.click(screen.getByRole("button", { name: "首字" }));
    await waitFor(() =>
      expect(within(card).getByText("服务异常")).toBeInTheDocument(),
    );
    expect(
      within(card).getByRole("button", { name: "提交状态工单" }),
    ).toBeInTheDocument();
  });
});
