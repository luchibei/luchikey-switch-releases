import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import { EDITION } from "@/config/edition";
import { bool, list, optionalStr, relayCall, str } from "./relayGateway";

const BASE64URL_GRANT_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * 校验网关返回的 MCP resource 地址：
 * 仅允许 HTTPS（测试回环场景允许 http://127.0.0.1 或 http://localhost），
 * 路径固定为 `/api/v1/mcp`，不含 userinfo / query / hash。
 */
export function validateMcpResourceUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("INVALID_MCP_RESOURCE_URL");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("INVALID_MCP_RESOURCE_URL");
  }
  if (parsed.pathname !== "/api/v1/mcp") {
    throw new Error("INVALID_MCP_RESOURCE_PATH");
  }
  const expectedHost = new URL(EDITION.relayBaseUrl).host.toLowerCase();
  const allowedHosts = new Set([
    expectedHost,
    expectedHost.replace(/\.com$/, ".cn"),
  ]);
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === "127.0.0.1" || host === "localhost";
  if (parsed.protocol === "https:") {
    if (!isLoopback && !allowedHosts.has(parsed.host.toLowerCase())) {
      throw new Error("MCP_RESOURCE_HOST_MISMATCH");
    }
  } else if (!(parsed.protocol === "http:" && isLoopback)) {
    throw new Error("MCP_RESOURCE_INSECURE");
  }
  return `${parsed.origin}${parsed.pathname}`;
}

const McpConfigSchema = z
  .object({
    resource: str(),
  })
  .superRefine((d, ctx) => {
    try {
      validateMcpResourceUrl(d.resource);
    } catch (error) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["resource"],
        message:
          error instanceof Error ? error.message : "INVALID_MCP_RESOURCE_URL",
      });
    }
  })
  .transform((d) => ({
    resource: validateMcpResourceUrl(d.resource),
  }));

const McpGrantItemSchema = z
  .object({
    id: str().refine((v) => BASE64URL_GRANT_RE.test(v), "Invalid grant id"),
    client_id: str(),
    client_name: optionalStr(),
    scope: str("user"),
    read_only: bool(),
    created_at: str(),
    expires_at: optionalStr(),
    last_used_at: optionalStr(),
    revoked_at: optionalStr(),
    invalidated: bool(),
  })
  .transform((g) => ({
    id: g.id,
    clientId: g.client_id,
    clientName: g.client_name?.trim() || g.client_id,
    scope: g.scope,
    readOnly: g.read_only,
    createdAt: g.created_at,
    expiresAt: g.expires_at,
    lastUsedAt: g.last_used_at,
    revokedAt: g.revoked_at,
    invalidated: g.invalidated,
  }));

const McpGrantListSchema = list(McpGrantItemSchema);

const McpRevokeSchema = z
  .object({
    revoked: bool(),
  })
  .transform((r) => ({ revoked: r.revoked }));

export type RelayMcpConfig = z.output<typeof McpConfigSchema>;
export type RelayMcpGrant = z.output<typeof McpGrantItemSchema>;

export interface McpConsentPreview {
  handle: string;
  clientName: string;
  clientIdShort: string;
  redirectUri: string;
  redirectOrigin: string;
  loopback: boolean;
  resource: string;
  email: string;
}

export interface McpConsentDecisionResult {
  approved: boolean;
  delivery: "direct" | "toolError" | "toolGone";
  grantRevoked: boolean;
}

export const mcpGatewayApi = {
  config: (): Promise<RelayMcpConfig> =>
    relayCall("mcp.config", McpConfigSchema),

  grants: (): Promise<RelayMcpGrant[]> =>
    relayCall("mcp.grants", McpGrantListSchema),

  revokeGrant: (grantId: string): Promise<{ revoked: boolean }> =>
    relayCall("mcp.revokeGrant", McpRevokeSchema, {
      path: { grant: grantId },
    }),

  openConsent: (link: string): Promise<McpConsentPreview> =>
    invoke("relay_mcp_consent_open", { link }),

  decideConsent: (input: {
    handle: string;
    approved: boolean;
    readOnly: boolean;
  }): Promise<McpConsentDecisionResult> =>
    invoke("relay_mcp_consent_decide", { input }),

  takePendingAuthLink: (): Promise<string | null> =>
    invoke("relay_take_pending_mcp_authorize_link"),

  hasPendingAuthLink: (): Promise<boolean> =>
    invoke("relay_has_pending_mcp_authorize_link"),
};
