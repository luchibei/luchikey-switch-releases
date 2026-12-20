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

import { V2ModelsTable } from "@/components/luchikey/status/V2ModelsTable";
import { V2UsersTable } from "@/components/luchikey/status/V2UsersTable";
import {
  coverage,
  createGateway,
  health,
  metric,
  queriesTo,
  renderStatusPage,
} from "./v2Gateway";

const MODELS = {
  coverage: coverage(300),
  items: [
    {
      platform: "openai",
      model: "gpt-5.2-codex",
      metrics: metric({ error_rate: 0.0035, tpm: 600, rpm: 12 }),
      health: health({ score: 92 }),
    },
    {
      platform: "anthropic",
      model: "claude-sonnet-4-5",
      metrics: metric({ ttft: { p50_ms: null, p90_ms: null } }),
      health: health(),
    },
    {
      platform: "openai",
      model: "__other__",
      metrics: metric(),
      health: health(),
    },
  ],
};

async function openModels(settings: Record<string, unknown> = {}) {
  mockInvoke.mockImplementation(
    createGateway({
      settings,
      overrides: { "monitor.v2Models": () => MODELS },
    }),
  );
  renderStatusPage();
  await screen.findByText("实时分组");
  fireEvent.click(screen.getByRole("tab", { name: "按模型" }));
  return screen.findByRole("table");
}

describe("V2 per-model table", () => {
  it("shows four metric columns by default with error-rate and latency detail lines", async () => {
    const table = await openModels();
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((th) => th.textContent)
      .filter(Boolean);
    // 最后一列是下钻按钮（表头只给读屏）
    expect(headers).toEqual([
      "平台 / 模型",
      "成功率",
      "首字 P50",
      "缓存命中率",
      "操作",
    ]);
    expect(within(table).getByText("错误率 0.35%")).toBeInTheDocument();
    expect(
      within(table).getAllByText("AVG 1.2 s · P90 2.4 s").length,
    ).toBeGreaterThan(0);
    const claudeRow = within(table)
      .getByText("claude-sonnet-4-5")
      .closest("tr")!;
    expect(within(claudeRow).getByText("—")).toBeInTheDocument();
    expect(within(claudeRow).getByText("正常")).toBeInTheDocument();
    expect(within(table).getByText("其他模型")).toBeInTheDocument();
  });

  it("adds tokens per second and RPM only when the site shows throughput", async () => {
    const table = await openModels({ channel_monitor_hide_throughput: false });
    await waitFor(() =>
      expect(
        within(table).getByRole("columnheader", { name: "每秒 Token" }),
      ).toBeInTheDocument(),
    );
    expect(
      within(table).getByRole("columnheader", { name: "RPM" }),
    ).toBeInTheDocument();
    const row = within(table).getByText("gpt-5.2-codex").closest("tr")!;
    expect(within(row).getByText("10")).toBeInTheDocument();
    expect(within(row).getByText("12")).toBeInTheDocument();
  });

  it("drills into a model: switches to groups and filters the matrix", async () => {
    await openModels();
    fireEvent.click(screen.getByRole("button", { name: "只看 gpt-5.2-codex" }));
    expect(screen.getByRole("tab", { name: "状态条" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await waitFor(() =>
      expect(queriesTo(mockInvoke, "monitor.v2Matrix")).toContainEqual({
        range: "90m",
        platform: "openai",
        model: "gpt-5.2-codex",
        group_by: "platform_group",
      }),
    );
    expect(
      await screen.findByRole("button", {
        name: /^模型：OpenAI \/ gpt-5\.2-codex$/,
      }),
    ).toBeInTheDocument();
  });

  it("drills into the long-tail row with the __other__ value", async () => {
    await openModels();
    fireEvent.click(screen.getByRole("button", { name: "只看 其他模型" }));
    await waitFor(() =>
      expect(queriesTo(mockInvoke, "monitor.v2Matrix")).toContainEqual(
        expect.objectContaining({ model: "__other__", platform: "openai" }),
      ),
    );
  });

  it("hides drill button for comma-containing models (P0-32) and memoizes tables (HV-P1-7)", async () => {
    mockInvoke.mockImplementation(
      createGateway({
        overrides: {
          "monitor.v2Models": () => ({
            coverage: coverage(300),
            items: [
              {
                platform: "openai",
                model: "model,with,comma",
                metrics: metric(),
                health: health(),
              },
              {
                platform: "openai",
                model: "gpt-5.2-codex",
                metrics: metric(),
                health: health(),
              },
            ],
          }),
        },
      }),
    );
    renderStatusPage();
    await screen.findByText("实时分组");
    fireEvent.click(screen.getByRole("tab", { name: "按模型" }));
    const table = await screen.findByRole("table");
    expect(within(table).getByText("model,with,comma")).toBeInTheDocument();
    expect(
      within(table).queryByRole("button", { name: "只看 model,with,comma" }),
    ).toBeNull();
    expect(
      within(table).getByRole("button", { name: "只看 gpt-5.2-codex" }),
    ).toBeInTheDocument();

    expect((V2ModelsTable as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for("react.memo"),
    );
    expect((V2UsersTable as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for("react.memo"),
    );
  });
});
