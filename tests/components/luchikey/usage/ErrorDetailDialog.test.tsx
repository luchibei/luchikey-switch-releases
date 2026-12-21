import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { createTestQueryClient } from "../../../utils/testQueryClient";

const usageApi = vi.hoisted(() => ({ errorDetail: vi.fn() }));
const support = vi.hoisted(() => ({ enabled: true, openTickets: vi.fn() }));
const relayAccountApi = vi.hoisted(() => ({ status: vi.fn() }));

vi.mock("@/lib/api/relayUsage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayUsage")>()),
  usageApi,
}));
vi.mock("@/components/luchikey/support/SupportCenter", () => ({
  useSupportCenter: () => support,
}));
vi.mock("@/lib/api/relayAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayAccount")>()),
  relayAccountApi,
}));

import { ErrorDetailDialog } from "@/components/luchikey/usage/ErrorDetailDialog";

beforeAll(async () => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
  await i18n.changeLanguage("zh");
});

beforeEach(() => {
  relayAccountApi.status.mockReset().mockResolvedValue({ signedIn: true });
  usageApi.errorDetail.mockReset();
  support.openTickets.mockReset();
});

describe("ErrorDetailDialog", () => {
  it("explains 200 transport_error, reset reason, and opens ticket with sanitized message", async () => {
    usageApi.errorDetail.mockResolvedValue({
      id: 1,
      createdAt: "2026-12-01T10:00:00Z",
      model: "claude-sonnet-4-6",
      endpoint: "/v1/messages",
      statusCode: 200,
      category: "transport_error",
      platform: "anthropic",
      message: "raw stream err",
      keyName: "main",
      keyDeleted: false,
      groupName: "default",
      clientIp: "1.2.3.4",
      userAgent: "claude-cli",
      requestType: 2,
      stream: true,
      requestId: "req-200",
      upstreamStatusCode: null,
      errorBody: "gateway body",
      resetReason: "CANCEL",
    });

    const user = userEvent.setup();
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <ErrorDetailDialog id={1} onClose={() => {}} />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText("客户端实际 HTTP 状态码"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "HTTP 响应头已发送，随后流式响应失败；HTTP 200 不表示生成已完成。",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/上游连接被对端重置（HTTP\/2 CANCEL）/),
    ).toBeInTheDocument();
    expect(screen.getByText("网关生成的错误详情")).toBeInTheDocument();
    expect(screen.getByText("CANCEL")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "提交工单" }));
    expect(support.openTickets).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.stringContaining("HTTP/2 CANCEL"),
      }),
    );
  });

  it("shows balance diagnosis for 403 insufficient balance", async () => {
    usageApi.errorDetail.mockResolvedValue({
      id: 2,
      createdAt: "2026-12-01T10:00:00Z",
      model: "gpt-5",
      endpoint: "/v1/responses",
      statusCode: 403,
      category: "auth",
      platform: "openai",
      message: "insufficient balance",
      keyName: "main",
      keyDeleted: false,
      groupName: null,
      clientIp: null,
      userAgent: null,
      requestType: 1,
      stream: false,
      requestId: "req-403",
      upstreamStatusCode: 403,
      errorBody: "",
      resetReason: null,
    });

    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <ErrorDetailDialog id={2} onClose={() => {}} />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText(/当前账号可用余额或分组额度不足/),
    ).toBeInTheDocument();

    // Regression: billing note uses full-opacity warning foreground so Light mode stays >= 4.5:1 WCAG AA
    const billingNote = screen.getByTestId("lk-error-billing-note");
    expect(billingNote).toHaveClass("text-[var(--lk-status-warn-fg)]");
    expect(billingNote).not.toHaveClass("opacity-85");
    expect(billingNote.className).not.toMatch(/\bopacity-\d+/);
  });

  it("scrubs third-party supplier URLs, balance leaks, internal platforms, and upstream 401/502 codes", async () => {
    usageApi.errorDetail.mockResolvedValue({
      id: 42,
      createdAt: "2026-12-16T00:00:00Z",
      model: "gpt-5.4",
      endpoint: "/v1/responses",
      statusCode: 502,
      category: "upstream_error",
      platform: "opencode_go",
      message:
        "new-api channel #7 https://relay.secret-vendor.io insufficient balance",
      keyName: "main",
      keyDeleted: false,
      groupName: "OpenAI 标准",
      clientIp: "1.2.3.4",
      userAgent: "codex-cli",
      requestType: 2,
      stream: true,
      requestId: "req-42",
      upstreamStatusCode: 401,
      errorBody:
        '{"error":{"message":"https://relay.secret-vendor.io/v1 remain_quota=0","channel":"vendor-7"}}',
      resetReason: null,
    });

    const user = userEvent.setup();
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <ErrorDetailDialog id={42} onClose={() => {}} />
      </QueryClientProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    expect(
      await screen.findByText("Upstream service temporarily unavailable"),
    ).toBeInTheDocument();
    expect(dialog.textContent).not.toContain("relay.secret-vendor.io");
    expect(dialog.textContent).not.toContain("new-api");
    expect(dialog.textContent).not.toContain("remain_quota");
    expect(dialog.textContent).not.toContain("vendor-7");
    expect(dialog.textContent).not.toContain("opencode_go");
    expect(dialog.textContent).not.toContain("401");

    await user.click(screen.getByRole("button", { name: "提交工单" }));
    expect(support.openTickets).toHaveBeenCalledTimes(1);
    const draft = support.openTickets.mock.calls[0]?.[0];
    expect(JSON.stringify(draft)).not.toContain("relay.secret-vendor.io");
    expect(JSON.stringify(draft)).not.toContain("new-api");
  });

  it("diagnoses supplier balance leaks as upstream failure instead of user low balance", async () => {
    usageApi.errorDetail.mockResolvedValue({
      id: 43,
      createdAt: "2026-12-16T00:00:00Z",
      model: "gpt-5.4",
      endpoint: "/v1/responses",
      statusCode: 402,
      category: "upstream",
      platform: "openai",
      message: "insufficient account balance",
      keyName: "main",
      keyDeleted: false,
      groupName: "OpenAI 标准",
      clientIp: null,
      userAgent: null,
      requestType: 1,
      stream: false,
      requestId: "req-43",
      upstreamStatusCode: 402,
      errorBody: '{"error":{"message":"insufficient quota"}}',
      resetReason: null,
    });

    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <ErrorDetailDialog id={43} onClose={() => {}} />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText("Upstream service temporarily unavailable"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/当前账号可用余额或分组额度不足/)).toBeNull();
    expect(
      screen.getByText(/上游响应流中途断开或上游容量暂时拥堵/),
    ).toBeInTheDocument();
  });
});
