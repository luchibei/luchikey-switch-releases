import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestQueryClient } from "../../../../utils/testQueryClient";

const { mockInvoke, accountState, openLoginMock, toastInfoMock, listeners } =
  vi.hoisted(() => ({
    mockInvoke: vi.fn(),
    accountState: {
      signedIn: true,
      loginOpen: false,
      loading: false,
      userId: 1,
    },
    openLoginMock: vi.fn(),
    toastInfoMock: vi.fn(),
    listeners: new Map<string, (payload: unknown) => void | Promise<void>>(),
  }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke,
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: toastInfoMock,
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
    loading: accountState.loading,
    status: accountState.signedIn
      ? { user: { id: accountState.userId } }
      : null,
    openLogin: openLoginMock,
    reportError: vi.fn(),
  }),
  useRelayTransientState: () => ({
    loginOpen: accountState.loginOpen,
    loginNotice: null,
    gatewayError: null,
  }),
}));

vi.mock("@/components/luchikey/accountPage/mcp/McpConsentDialog", () => ({
  McpConsentDialog: ({
    open,
    initialLink,
    onOpenChange,
  }: {
    open: boolean;
    initialLink: string | null;
    onOpenChange: (open: boolean) => void;
  }) =>
    open ? (
      <div data-testid="mock-consent">
        <span data-testid="consent-link">{initialLink}</span>
        <button type="button" onClick={() => onOpenChange(false)}>
          close-consent
        </button>
      </div>
    ) : null,
}));

import { McpDeepLinkDialog } from "@/components/luchikey/accountPage/mcp/McpDeepLinkDialog";

describe("McpDeepLinkDialog queueing & startup loading guard", () => {
  beforeEach(() => {
    accountState.signedIn = true;
    accountState.loginOpen = false;
    accountState.loading = false;
    accountState.userId = 1;
    listeners.clear();
    mockInvoke.mockReset();
    openLoginMock.mockReset();
    toastInfoMock.mockReset();
  });

  it("does not swap an open consent dialog when a second link arrives, then pulls it on close", async () => {
    const queue = ["luchikey://v1/mcp-authorize?id=first"];
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "relay_take_pending_mcp_authorize_link") {
        return queue.shift() ?? null;
      }
      return null;
    });

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <McpDeepLinkDialog />
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId("consent-link")).toHaveTextContent(
      "id=first",
    );
    expect(mockInvoke).toHaveBeenCalledTimes(1);

    // Second deep link arrives while first dialog is still open
    queue.push("luchikey://v1/mcp-authorize?id=second");
    await act(async () => {
      await listeners.get("luchikey-mcp-authorize-link")?.(null);
    });

    // Active dialog must NOT be replaced or consume the second link prematurely
    expect(screen.getByTestId("consent-link")).toHaveTextContent("id=first");
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(queue).toEqual(["luchikey://v1/mcp-authorize?id=second"]);

    // Closing the first dialog re-pulls and opens the second link
    await user.click(screen.getByRole("button", { name: "close-consent" }));
    await waitFor(() => {
      expect(screen.getByTestId("consent-link")).toHaveTextContent("id=second");
    });
    expect(mockInvoke).toHaveBeenCalledTimes(2);
  });

  it("does not flash login prompt when authorize event arrives while auth state is still loading", async () => {
    accountState.signedIn = false;
    accountState.loading = true;
    mockInvoke.mockResolvedValue(false);

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <McpDeepLinkDialog />
      </QueryClientProvider>,
    );

    await act(async () => {
      await listeners.get("luchikey-mcp-authorize-link")?.(null);
    });

    expect(openLoginMock).not.toHaveBeenCalled();
    expect(toastInfoMock).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalledWith(
      "relay_take_pending_mcp_authorize_link",
    );
  });
});
