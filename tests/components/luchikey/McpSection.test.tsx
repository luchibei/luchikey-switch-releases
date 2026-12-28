import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { McpSection } from "@/components/luchikey/accountPage/mcp/McpSection";
import { validateMcpResourceUrl } from "@/lib/api/relayMcp";
import { createTestQueryClient } from "../../utils/testQueryClient";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

const { toast } = vi.hoisted(() => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke,
}));

vi.mock("@/lib/toast", () => ({ toast }));

vi.mock("@/components/luchikey/account/RelayAccountProvider", () => ({
  useRelayAccount: () => ({
    signedIn: true,
    openLogin: vi.fn(),
    reportError: vi.fn(),
  }),
  useRelayAccountActions: () => ({
    signedIn: true,
    openLogin: vi.fn(),
    reportError: vi.fn(),
  }),
  useRelayErrorReporter: () =>
    (() => ({
      signedIn: true,
      openLogin: vi.fn(),
      reportError: vi.fn(),
    }))().reportError ?? (() => {}),
}));

const VALID_GRANT_ID = "A".repeat(43);

function setupInvokeMocks({
  mcpEnabled = true,
  decideResult = {
    approved: true,
    delivery: "direct",
    grantRevoked: false,
  },
  grants = [
    {
      id: VALID_GRANT_ID,
      client_id: "client_1",
      client_name: "Claude Code CLI",
      scope: "user",
      read_only: false,
      created_at: "2026-11-26T00:00:00Z",
      expires_at: null,
      last_used_at: null,
      revoked_at: null,
      invalidated: false,
    },
  ],
}: {
  mcpEnabled?: boolean;
  decideResult?: {
    approved: boolean;
    delivery: "direct" | "toolError" | "toolGone";
    grantRevoked: boolean;
  };
  grants?: Array<Record<string, unknown>>;
} = {}) {
  let currentGrants = [...grants];
  mockInvoke.mockImplementation(
    async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "relay_account_status") {
        return {
          signedIn: true,
          remembered: true,
          twoFactorPending: false,
          host: "sub2api.luchikey.com",
          user: { id: 1, email: "alice@example.com", username: "" },
        };
      }
      if (cmd === "relay_call") {
        const endpoint = args?.endpoint;
        if (endpoint === "settings.public") {
          return { mcp_enabled: mcpEnabled };
        }
        if (endpoint === "mcp.config") {
          return { resource: "https://sub2api.luchikey.com/api/v1/mcp" };
        }
        if (endpoint === "mcp.grants") {
          return currentGrants;
        }
        if (endpoint === "mcp.revokeGrant") {
          currentGrants = [];
          return { revoked: true };
        }
      }
      if (cmd === "get_mcp_servers") {
        return {};
      }
      if (cmd === "get_tool_versions") {
        return [
          {
            name: "claude",
            version: "2.1.0",
            latest_version: null,
            error: null,
            installed_but_broken: false,
            env_type: "windows",
            wsl_distro: null,
            update_blocked_by_node: null,
          },
          {
            name: "codex",
            version: "0.42.0",
            latest_version: null,
            error: null,
            installed_but_broken: false,
            env_type: "windows",
            wsl_distro: null,
            update_blocked_by_node: null,
          },
          {
            name: "gemini",
            version: null,
            latest_version: null,
            error: null,
            installed_but_broken: false,
            env_type: "windows",
            wsl_distro: null,
            update_blocked_by_node: null,
          },
        ];
      }
      if (cmd === "upsert_mcp_server") {
        return undefined;
      }
      if (cmd === "relay_mcp_consent_open") {
        return {
          handle: "handle_1",
          clientName: "Claude Code CLI",
          clientIdShort: "mcp_cl...123",
          redirectUri: "http://127.0.0.1:54321/callback",
          redirectOrigin: "http://127.0.0.1:54321",
          loopback: true,
          resource: "https://sub2api.luchikey.com/api/v1/mcp",
          email: "alice@example.com",
        };
      }
      if (cmd === "relay_mcp_consent_decide") {
        return decideResult;
      }
      return null;
    },
  );
}

describe("validateMcpResourceUrl", () => {
  it("accepts gateway https resource and loopback test resource, rejects foreign or query URLs", () => {
    expect(
      validateMcpResourceUrl("https://sub2api.luchikey.com/api/v1/mcp"),
    ).toBe("https://sub2api.luchikey.com/api/v1/mcp");
    expect(validateMcpResourceUrl("http://127.0.0.1:18591/api/v1/mcp")).toBe(
      "http://127.0.0.1:18591/api/v1/mcp",
    );
    expect(() =>
      validateMcpResourceUrl("https://evil.example/api/v1/mcp"),
    ).toThrow();
    expect(() =>
      validateMcpResourceUrl("http://sub2api.luchikey.com/api/v1/mcp"),
    ).toThrow();
    expect(() =>
      validateMcpResourceUrl("https://sub2api.luchikey.com/api/v1/mcp?x=1"),
    ).toThrow();
  });
});

describe("McpSection", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    toast.success.mockReset();
    toast.error.mockReset();
    toast.info.mockReset();
    toast.warning.mockReset();
  });

  it("hides entire section when mcp_enabled is false", async () => {
    setupInvokeMocks({ mcpEnabled: false });
    const client = createTestQueryClient();
    const { container } = render(
      <QueryClientProvider client={client}>
        <McpSection />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith(
        "relay_call",
        expect.objectContaining({ endpoint: "settings.public" }),
      );
    });
    expect(container.querySelector("#lk-account-mcp")).toBeNull();
  });

  it("writes unified MCP config, completes OAuth consent direct delivery, and handles toolGone orphan revoke", async () => {
    setupInvokeMocks({ mcpEnabled: true });
    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <McpSection />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByText("https://sub2api.luchikey.com/api/v1/mcp"),
      ).toBeTruthy();
    });
    expect(screen.getByText("Claude Code CLI")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: /写入配置|Write config/ }),
    );
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith(
        "upsert_mcp_server",
        expect.objectContaining({
          server: expect.objectContaining({
            id: "luchikey-mcp",
            server: {
              type: "http",
              url: "https://sub2api.luchikey.com/api/v1/mcp",
            },
          }),
        }),
      );
    });

    // 打开授权弹窗：默认勾选只读权限（P2-2 最小权限）
    fireEvent.click(
      screen.getByRole("button", {
        name: /粘贴工具授权链接|Paste authorization link/,
      }),
    );
    const linkInput = screen.getByPlaceholderText(/\/oauth\/mcp\/authorize/);
    fireEvent.change(linkInput, {
      target: {
        value:
          "https://sub2api.luchikey.com/oauth/mcp/authorize?client_id=c1&redirect_uri=http%3A%2F%2F127.0.0.1%3A54321%2Fcallback",
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /解析授权请求|Inspect request/ }),
    );

    await waitFor(() => {
      expect(screen.getByText("alice@example.com")).toBeTruthy();
    });

    const readOnlyBox = screen.getByRole("checkbox", {
      name: /仅授予只读权限|Read-only access/,
    });
    expect(readOnlyBox).toBeChecked();
    expect(screen.queryByText(/账户的读写权限/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /允许授权|Authorize/ }));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("relay_mcp_consent_decide", {
        input: { handle: "handle_1", approved: true, readOnly: true },
      });
    });
    expect(toast.success).toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    // 模拟取消勾选只读切换为读写（展示警示）+ toolGone 且自动撤销成功
    setupInvokeMocks({
      mcpEnabled: true,
      decideResult: {
        approved: true,
        delivery: "toolGone",
        grantRevoked: true,
      },
    });
    fireEvent.click(
      screen.getByRole("button", {
        name: /粘贴工具授权链接|Paste authorization link/,
      }),
    );
    fireEvent.change(screen.getByPlaceholderText(/\/oauth\/mcp\/authorize/), {
      target: {
        value:
          "https://sub2api.luchikey.com/oauth/mcp/authorize?client_id=c1&redirect_uri=http%3A%2F%2F127.0.0.1%3A54321%2Fcallback",
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /解析授权请求|Inspect request/ }),
    );
    await waitFor(() => {
      expect(screen.getByText("alice@example.com")).toBeTruthy();
    });
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /仅授予只读权限|Read-only access/,
      }),
    );
    expect(screen.getByText(/账户的读写权限/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /允许授权|Authorize/ }));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("relay_mcp_consent_decide", {
        input: { handle: "handle_1", approved: true, readOnly: false },
      });
    });
    await waitFor(() => {
      expect(toast.warning).toHaveBeenCalled();
    });
  });

  it("shows admin scope guidance note in McpConsentDialog when isAdmin is true (P2-2)", async () => {
    setupInvokeMocks({ mcpEnabled: true });
    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <McpSection isAdmin />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(
        screen.getByRole("button", {
          name: /粘贴工具授权链接|Paste authorization link/,
        }),
      ).toBeTruthy();
    });
    fireEvent.click(
      screen.getByRole("button", {
        name: /粘贴工具授权链接|Paste authorization link/,
      }),
    );
    fireEvent.change(screen.getByPlaceholderText(/\/oauth\/mcp\/authorize/), {
      target: {
        value:
          "https://sub2api.luchikey.com/oauth/mcp/authorize?client_id=c1&redirect_uri=http%3A%2F%2F127.0.0.1%3A54321%2Fcallback",
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /解析授权请求|Inspect request/ }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("lk-mcp-admin-scope-note")).toHaveTextContent(
        /admin scope/,
      );
    });
  });

  it("revokes an authorized grant after confirmation", async () => {
    setupInvokeMocks({ mcpEnabled: true });
    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <McpSection />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId(`lk-mcp-grant-${VALID_GRANT_ID}`)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /撤销|Revoke/ }));
    const confirmButtons = screen.getAllByRole("button", {
      name: /确认撤销|Revoke/,
    });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("relay_call", {
        endpoint: "mcp.revokeGrant",
        args: { path: { grant: VALID_GRANT_ID } },
      });
    });
    expect(toast.success).toHaveBeenCalled();
  });

  it("formats RelayError via relayErrorMessage instead of raw err.message when applying tool config fails", async () => {
    setupInvokeMocks({ mcpEnabled: true });
    const baseImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(
      async (cmd: string, args?: Record<string, unknown>) => {
        if (cmd === "upsert_mcp_server") {
          throw {
            kind: "rateLimited",
            message: "raw English upstream rate limit detail",
            retryAfter: 30,
          };
        }
        return baseImpl(cmd, args);
      },
    );

    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <McpSection />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByText("https://sub2api.luchikey.com/api/v1/mcp"),
      ).toBeTruthy();
    });

    fireEvent.click(
      screen.getByRole("button", { name: /写入配置|Write config/ }),
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledTimes(1);
    });
    const shown = String(toast.error.mock.calls[0]?.[0] ?? "");
    expect(shown).not.toContain("raw English upstream rate limit detail");
    expect(shown).toMatch(/频繁|Too many|30/);
  });
});
