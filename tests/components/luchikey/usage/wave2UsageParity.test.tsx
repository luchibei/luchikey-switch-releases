import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import type { TFunction } from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

const { mockInvoke, mockCopyText } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  mockCopyText: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@/lib/clipboard", () => ({ copyText: mockCopyText }));

import { ErrorDetailDialog } from "@/components/luchikey/usage/ErrorDetailDialog";
import {
  buildFullDiagnostics,
  buildSafeDiagnosticsSummary,
  errorDiagnosisKey,
  errorSelfHealAction,
  formatErrorMessageForStatus,
  formatErrorStatusLabel,
} from "@/components/luchikey/usage/usageText";
import { provideAppNavigation } from "@/components/luchikey/appNavigation";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  mockInvoke.mockReset();
  mockCopyText.mockClear();
});

const fakeT = ((key: string) => key) as unknown as TFunction;

describe("usageText v2.30.5 diagnosis and 499 parity (P1-1 / P1-9)", () => {
  it("prioritizes 499 client disconnected before transport_error and formats empty 499 messages", () => {
    expect(
      errorDiagnosisKey({
        category: "transport_error",
        statusCode: 499,
        message: "context canceled",
        errorBody: "",
      }),
    ).toBe("luchikey.usageErrors.diagnosis.clientCancelled");
    expect(formatErrorStatusLabel(499, fakeT)).toBe(
      "luchikey.usageErrors.status499Badge",
    );
    expect(formatErrorMessageForStatus(499, "context canceled", fakeT)).toBe(
      "luchikey.usageErrors.status499Label",
    );
  });

  it("maps extended error diagnosis branches and contextual 1-click self-heal CTAs", () => {
    expect(
      errorDiagnosisKey({
        category: "invalid_request",
        statusCode: 400,
        message: "maximum context length exceeded: 200000 tokens",
        errorBody: "",
      }),
    ).toBe("luchikey.usageErrors.diagnosis.contextLength");

    expect(
      errorDiagnosisKey({
        category: "invalid_request",
        statusCode: 400,
        message: "blocked by content safety policy",
        errorBody: "",
      }),
    ).toBe("luchikey.usageErrors.diagnosis.contentPolicy");

    expect(
      errorDiagnosisKey({
        category: "auth",
        statusCode: 403,
        message: "IP address not in whitelist",
        errorBody: "",
      }),
    ).toBe("luchikey.usageErrors.diagnosis.ipRestriction");

    expect(
      errorDiagnosisKey({
        category: "auth",
        statusCode: 403,
        message: "model not allowed for this api key",
        errorBody: "",
      }),
    ).toBe("luchikey.usageErrors.diagnosis.groupRestricted");

    expect(
      errorSelfHealAction(
        {
          category: "quota",
          statusCode: 402,
        },
        "luchikey.usageErrors.diagnosis.balance",
      ),
    ).toMatchObject({ kind: "topUp" });

    expect(
      errorSelfHealAction(
        {
          category: "upstream",
          statusCode: 503,
        },
        "luchikey.usageErrors.diagnosis.upstream",
      ),
    ).toMatchObject({ kind: "viewStatus" });
  });

  it("builds safe diagnostics without vendor leaks and supports full preview copy in ErrorDetailDialog", async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    const unsub = provideAppNavigation(onNavigate);
    try {
      mockInvoke.mockImplementation(
        async (cmd: string, args?: { endpoint?: string }) => {
          if (cmd === "relay_account_status") {
            return {
              signedIn: true,
              remembered: true,
              twoFactorPending: false,
              host: "sub2api.luchikey.com",
              user: { id: 1, email: "u@e.com", username: "" },
            };
          }
          if (cmd === "relay_call" && args?.endpoint === "usage.errorDetail") {
            return {
              id: 77,
              created_at: "2026-12-20T10:00:00Z",
              model: "claude-sonnet-4-6",
              status_code: 402,
              category: "auth",
              message: "insufficient account balance",
              error_body: '{"error":"insufficient balance"}',
              request_id: "req-77",
              group_name: "Claude 标准",
              platform: "antigravity",
            };
          }
          return null;
        },
      );

      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={client}>
          <ErrorDetailDialog id={77} onClose={vi.fn()} />
        </QueryClientProvider>,
      );

      expect(
        await screen.findByTestId("lk-error-billing-note"),
      ).toBeInTheDocument();

      const safeBtn = await screen.findByTestId("lk-copy-safe-diagnostics");
      await user.click(safeBtn);
      await waitFor(() => expect(mockCopyText).toHaveBeenCalledTimes(1));
      const copiedSafe = String(mockCopyText.mock.calls[0][0]);
      expect(copiedSafe).toContain("req-77");
      expect(copiedSafe).not.toContain("vendor-secret.internal");

      // Expand full diagnostics preview and copy
      await user.click(screen.getByTestId("lk-toggle-diagnostic-preview"));
      await user.click(screen.getByTestId("lk-copy-full-diagnostics"));
      await waitFor(() => expect(mockCopyText).toHaveBeenCalledTimes(2));
      expect(String(mockCopyText.mock.calls[1][0])).not.toContain(
        "vendor-secret.internal",
      );

      // 402 self-heal button navigates to wallet / topUp
      const healBtn = screen.getByTestId("lk-error-self-heal");
      await user.click(healBtn);
      expect(onNavigate).toHaveBeenCalledWith("lkWallet");

      // Direct pure helper check
      const summary = buildSafeDiagnosticsSummary({
        id: 77,
        requestId: "req-77",
        statusCode: 402,
        upstreamStatusCode: null,
        category: "quota",
        model: "claude-sonnet-4-6",
        groupName: "Claude 标准",
        createdAt: "2026-12-20T10:00:00Z",
      });
      expect(summary).toContain("req-77");
      const full = buildFullDiagnostics(
        {
          id: 77,
          requestId: "req-77",
          statusCode: 402,
          upstreamStatusCode: null,
          category: "quota",
          model: "claude-sonnet-4-6",
          createdAt: "2026-12-20T10:00:00Z",
          endpoint: "/v1/messages",
          platform: "anthropic",
          groupName: "Claude 标准",
          keyName: "Main",
          keyDeleted: false,
          message: "clean message",
          errorBody: "clean body",
          resetReason: null,
          clientIp: "198.51.100.1",
          userAgent: "claude-code/1.0",
          requestType: 2,
          stream: true,
        },
        "clean message",
        "clean body",
      );
      expect(full).toContain("clean message");
    } finally {
      unsub();
    }
  });

  it("renders real 402 category=quota balance error with balance message and topUp CTA instead of upstream fallback", async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    const unsub = provideAppNavigation(onNavigate);
    try {
      mockInvoke.mockImplementation(
        async (cmd: string, args?: { endpoint?: string }) => {
          if (cmd === "relay_account_status") {
            return {
              signedIn: true,
              remembered: true,
              twoFactorPending: false,
              host: "sub2api.luchikey.com",
              user: { id: 1, email: "u@e.com", username: "" },
            };
          }
          if (cmd === "relay_call" && args?.endpoint === "usage.errorDetail") {
            return {
              id: 78,
              created_at: "2026-12-20T10:05:00Z",
              model: "gpt-6.2-sol",
              status_code: 402,
              category: "quota",
              message: "Insufficient account balance",
              error_body:
                '{"error":{"message":"Insufficient account balance"}}',
              request_id: "req-78",
              group_name: "OpenAI",
              platform: "openai",
            };
          }
          return null;
        },
      );

      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={client}>
          <ErrorDetailDialog id={78} onClose={vi.fn()} />
        </QueryClientProvider>,
      );

      const healBtn = await screen.findByTestId("lk-error-self-heal");
      expect(healBtn).toHaveTextContent("去充值");
      expect(
        screen.getAllByText(/Insufficient account balance/).length,
      ).toBeGreaterThan(0);
      expect(
        screen.queryByText("Upstream service temporarily unavailable"),
      ).toBeNull();
      await user.click(healBtn);
      expect(onNavigate).toHaveBeenCalledWith("lkWallet");
    } finally {
      unsub();
    }
  });
});
