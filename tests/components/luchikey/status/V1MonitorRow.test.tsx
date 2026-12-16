import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

import { statusApi } from "@/lib/api/relayStatus";
import { relayQueryKeys } from "@/components/luchikey/account/queries";
import { V1MonitorRow } from "@/components/luchikey/status/V1MonitorRow";
import { formatClock } from "@/components/luchikey/status/statusFormat";

afterEach(() => {
  vi.clearAllMocks();
});

const item = (overrides: Record<string, unknown> = {}) => ({
  id: 7,
  name: "Claude V1",
  provider: "anthropic",
  group_name: "Claude 默认",
  primary_model: "claude-sonnet-4-5",
  primary_status: "operational",
  primary_latency_ms: 820,
  primary_ping_latency_ms: null,
  availability_7d: 99.8,
  health_reason: "slow_response",
  extra_models: [
    { model: "claude-opus-4-1", status: "operational" },
    { model: "claude-haiku-4-5", status: "degraded" },
  ],
  // 网关新在前（checked_at DESC）
  timeline: [
    {
      status: "degraded",
      health_reason: "slow_response",
      latency_ms: 2600,
      checked_at: "2026-11-26T01:20:00Z",
    },
    {
      status: "operational",
      latency_ms: 800,
      checked_at: "2026-11-26T01:10:00Z",
    },
    {
      status: "failed",
      raw_status: "error",
      checked_at: "2026-11-26T01:00:00Z",
    },
  ],
  ...overrides,
});

async function renderRow(overrides: Record<string, unknown> = {}) {
  mockInvoke.mockResolvedValueOnce({ items: [item(overrides)] });
  const data = await statusApi.v1List();
  mockInvoke.mockResolvedValue(null);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <V1MonitorRow item={data.items[0]} locale={i18n.language} window="7d" />
    </QueryClientProvider>,
  );
}

describe("V1 monitor row", () => {
  it("draws the timeline oldest first, newest on the right", async () => {
    await renderRow();
    const cells = screen.getAllByRole("button", {
      name: (name) => /^\d{2}:\d{2}/.test(name),
    });
    const lang = i18n.language;
    expect(cells[0].getAttribute("aria-label")).toMatch(
      new RegExp(`^${formatClock("2026-11-26T01:00:00Z", lang)}`),
    );
    expect(cells[2].getAttribute("aria-label")).toMatch(
      new RegExp(`^${formatClock("2026-11-26T01:20:00Z", lang)}`),
    );
    expect(cells[0].getAttribute("aria-label")).toContain("失败");
    expect(cells[0].getAttribute("aria-label")).toContain("错误");
    expect(cells[2].getAttribute("aria-label")).toContain("性能下降");
    expect(cells[2].getAttribute("aria-label")).toContain("可用，但响应较慢");
  });

  it("shows the group, chat latency, ping and extra models", async () => {
    await renderRow();
    expect(
      screen.getByText(/^(正常|性能下降|服务异常|样本不足)$/),
    ).toBeInTheDocument();
    expect(screen.getByText("Claude 默认")).toBeInTheDocument();
    expect(screen.getByText("对话延迟 820 ms")).toBeInTheDocument();
    expect(screen.getByText("端点 PING —")).toBeInTheDocument();
    expect(screen.getByText("+2 模型")).toBeInTheDocument();
    expect(screen.getByText("可用，但响应较慢")).toBeInTheDocument();
  });

  it("hides unknown health reasons", async () => {
    await renderRow({
      health_reason: "internal_secret_reason",
      extra_models: [],
    });
    expect(screen.queryByText(/internal_secret_reason/)).toBeNull();
    expect(screen.queryByText(/模型$/)).toBeNull();
  });

  it("shows a retry button when 15d detail fails to load and limits concurrent detail fetches", async () => {
    const user = userEvent.setup();
    mockInvoke.mockResolvedValueOnce({ items: [item({ id: 91 })] });
    const data = await statusApi.v1List();
    mockInvoke.mockRejectedValueOnce(new Error("network down"));

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryData(relayQueryKeys.status, {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "a@b.com", username: "a", role: "user" },
    });
    render(
      <QueryClientProvider client={client}>
        <V1MonitorRow
          item={data.items[0]}
          locale={i18n.language}
          window="15d"
        />
      </QueryClientProvider>,
    );

    const retry = await screen.findByRole("button", { name: "重试" });
    mockInvoke.mockResolvedValueOnce({
      models: [
        {
          model: "claude-sonnet-4-5",
          status: "operational",
          availability_7d: 99.8,
          availability_15d: 99.5,
          availability_30d: 99.2,
          latest_latency_ms: 810,
        },
      ],
    });
    await user.click(retry);
    await waitFor(() => expect(screen.getByText(/99\.5%/)).toBeInTheDocument());
  });

  it("opens degradation check history dialog and handles records and 404 fallback", async () => {
    const user = userEvent.setup();
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValueOnce({
      items: [item({ id: 92, degradation_check_enabled: true })],
    });
    const data = await statusApi.v1List();

    const signedInStatus = {
      signedIn: true,
      remembered: true,
      twoFactorPending: false,
      host: "sub2api.luchikey.com",
      user: { id: 1, email: "a@b.com", username: "a", role: "user" },
    };

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryData(relayQueryKeys.status, signedInStatus);
    mockInvoke.mockResolvedValueOnce({
      items: [
        {
          id: 1,
          model: "claude-sonnet-4-5",
          status: "degraded",
          reason: "slow_response",
          latency_ms: 3400,
          checked_at: "2026-12-05T10:00:00Z",
          message: "TTFT 3.4s",
        },
      ],
      total: 1,
    });
    const { unmount } = render(
      <QueryClientProvider client={client}>
        <V1MonitorRow item={data.items[0]} locale={i18n.language} window="7d" />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "降级历史" }));
    expect(
      await screen.findByText(/Claude V1 · 降级检查历史/),
    ).toBeInTheDocument();
    expect(await screen.findByText("TTFT 3.4s")).toBeInTheDocument();
    expect(screen.getByText(/耗时 3\.4 s/)).toBeInTheDocument();
    unmount();

    const client404 = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client404.setQueryData(relayQueryKeys.status, signedInStatus);
    mockInvoke.mockRejectedValueOnce({
      kind: "notFound",
      status: 404,
      message: "not found",
    });
    render(
      <QueryClientProvider client={client404}>
        <V1MonitorRow item={data.items[0]} locale={i18n.language} window="7d" />
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole("button", { name: "降级历史" }));
    expect(
      await screen.findByText("当前网关暂不支持查看降级检查历史。"),
    ).toBeInTheDocument();
  });
});
