import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const { mockInvoke, accountState, openLoginMock, listeners } = vi.hoisted(
  () => ({
    mockInvoke: vi.fn(),
    accountState: { signedIn: true },
    openLoginMock: vi.fn(),
    listeners: new Map<string, (payload: unknown) => void | Promise<void>>(),
  }),
);

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke,
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("@/hooks/useTauriEvent", () => ({
  useTauriEvent: (
    eventName: string,
    handler: (payload: unknown) => void | Promise<void>,
  ) => {
    listeners.set(eventName, handler);
  },
}));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: accountState.signedIn,
    openLogin: openLoginMock,
    reportError: vi.fn(),
  }),
  useRelayAccountActions: () => ({
    signedIn: accountState.signedIn,
    openLogin: openLoginMock,
    reportError: vi.fn(),
  }),
  useRelayTransientState: () => ({
    loginOpen: false,
    loginNotice: null,
    gatewayError: null,
  }),
  useRelayErrorReporter: () =>
    (() => ({
      signedIn: accountState.signedIn,
      openLogin: openLoginMock,
      reportError: vi.fn(),
    }))().reportError ?? (() => {}),
}));

import { McpDeepLinkDialog } from "@/components/luchikey/accountPage/mcp/McpDeepLinkDialog";
import { createTestQueryClient } from "../../utils/testQueryClient";

const SAMPLE_LINK =
  "https://sub2api.luchikey.com/oauth/mcp/authorize?client_id=mcp_client_a.b.c&redirect_uri=http%3A%2F%2F127.0.0.1%3A54321%2Fcallback";

describe("McpDeepLinkDialog", () => {
  beforeEach(() => {
    accountState.signedIn = true;
    listeners.clear();
    mockInvoke.mockReset();
    openLoginMock.mockReset();
  });

  it("pulls pending deep link on mount and auto-inspects it into the consent dialog", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "relay_take_pending_mcp_authorize_link") {
        return SAMPLE_LINK;
      }
      if (cmd === "relay_mcp_consent_open") {
        return {
          handle: "h-startup",
          clientName: "Claude Code CLI",
          clientIdShort: "mcp_cl...c",
          redirectUri: "http://127.0.0.1:54321/callback",
          redirectOrigin: "http://127.0.0.1:54321",
          loopback: true,
          resource: "https://sub2api.luchikey.com/api/v1/mcp",
          email: "deep@example.com",
        };
      }
      return null;
    });

    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <McpDeepLinkDialog />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith(
        "relay_mcp_consent_open",
        expect.objectContaining({ link: SAMPLE_LINK }),
      );
    });
    expect(await screen.findByText("deep@example.com")).toBeInTheDocument();
  });

  it("opens the consent dialog when luchikey-mcp-authorize-link event fires later", async () => {
    let pending: string | null = null;
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "relay_take_pending_mcp_authorize_link") {
        const next = pending;
        pending = null;
        return next;
      }
      if (cmd === "relay_mcp_consent_open") {
        return {
          handle: "h-event",
          clientName: "Codex CLI",
          clientIdShort: "mcp_cl...c",
          redirectUri: "http://127.0.0.1:54321/callback",
          redirectOrigin: "http://127.0.0.1:54321",
          loopback: true,
          resource: "https://sub2api.luchikey.com/api/v1/mcp",
          email: "event@example.com",
        };
      }
      return null;
    });

    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <McpDeepLinkDialog />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith(
        "relay_take_pending_mcp_authorize_link",
      );
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    pending = SAMPLE_LINK;
    await act(async () => {
      await listeners.get("luchikey-mcp-authorize-link")?.(null);
    });

    await waitFor(() => {
      expect(screen.getByText("event@example.com")).toBeInTheDocument();
    });
  });

  it("opens login without consuming the pending link when signed out, then resumes after sign-in", async () => {
    accountState.signedIn = false;
    let pending: string | null = SAMPLE_LINK;
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "relay_take_pending_mcp_authorize_link") {
        const next = pending;
        pending = null;
        return next;
      }
      if (cmd === "relay_mcp_consent_open") {
        return {
          handle: "h-resumed",
          clientName: "Claude Code CLI",
          clientIdShort: "mcp_cl...c",
          redirectUri: "http://127.0.0.1:54321/callback",
          redirectOrigin: "http://127.0.0.1:54321",
          loopback: true,
          resource: "https://sub2api.luchikey.com/api/v1/mcp",
          email: "resumed@example.com",
        };
      }
      return null;
    });

    const client = createTestQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <McpDeepLinkDialog />
      </QueryClientProvider>,
    );

    await act(async () => {
      await listeners.get("luchikey-mcp-authorize-link")?.(null);
    });

    expect(openLoginMock).toHaveBeenCalledTimes(1);
    expect(mockInvoke).not.toHaveBeenCalledWith(
      "relay_take_pending_mcp_authorize_link",
    );

    accountState.signedIn = true;
    rerender(
      <QueryClientProvider client={client}>
        <McpDeepLinkDialog />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("resumed@example.com")).toBeInTheDocument();
  });

  it("opens login on cold start when hasPendingAuthLink returns true while signed out", async () => {
    accountState.signedIn = false;
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "relay_has_pending_mcp_authorize_link") {
        return true;
      }
      return null;
    });

    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <McpDeepLinkDialog />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith(
        "relay_has_pending_mcp_authorize_link",
      );
      expect(openLoginMock).toHaveBeenCalledTimes(1);
    });
    expect(mockInvoke).not.toHaveBeenCalledWith(
      "relay_take_pending_mcp_authorize_link",
    );
  });
});
