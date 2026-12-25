import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAllMcpServers } from "@/hooks/useMcp";
import { useMountedRef } from "@/hooks/useMountedRef";
import {
  Check,
  Copy,
  KeyRound,
  Link2,
  PlugZap,
  RotateCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  FormErrorAlert,
  PillButton,
  StatusPill,
  useCopyFeedback,
} from "@/components/luchikey/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { mcpApi } from "@/lib/api/mcp";
import { isRelayError } from "@/lib/api/relayAccount";
import { mcpGatewayApi, type RelayMcpGrant } from "@/lib/api/relayMcp";
import { settingsApi } from "@/lib/api/settings";
import { formatDateTime } from "@/lib/luchikey/format";
import { relayErrorMessage } from "@/lib/luchikey/relayErrors";
import { toast } from "@/lib/toast";
import { extractErrorMessage } from "@/utils/errorUtils";
import type { McpApps, McpServer } from "@/types";
import {
  relayQueryKeys,
  retryTransient,
  usePublicSettings,
} from "../../account/queries";
import { useRelayAccount } from "../../account/RelayAccountProvider";
import {
  captureProfileTarget,
  isSameSessionTarget,
} from "../../account/accountQueries";
import { AccountRow, AccountSection } from "../parts";
import { McpConsentDialog } from "./McpConsentDialog";

const MCP_SERVER_ID = "luchikey-mcp";
const MCP_SERVER_NAME = "LuchiKey";
const SUPPORTED_TOOLS = ["claude", "codex", "gemini"] as const;
type ManagedMcpTool = (typeof SUPPORTED_TOOLS)[number];

const DEFAULT_APPS: McpApps = {
  claude: false,
  codex: false,
  gemini: false,
  opencode: false,
  openclaw: false,
  hermes: false,
};

/**
 * 账号与安全页：LuchiKey MCP 服务地址、一键写入本机工具、手动 OAuth 授权确认、已授权客户端列表。
 * 网关未启用 `mcp_enabled` 时不渲染。
 */
export function McpSection({ isAdmin }: { isAdmin?: boolean } = {}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const queryClient = useQueryClient();
  const { signedIn, reportError } = useRelayAccount();
  const settings = usePublicSettings();
  const mcpEnabled = signedIn && Boolean(settings.data?.mcpEnabled);

  const [consentOpen, setConsentOpen] = useState(false);
  const [revoking, setRevoking] = useState<RelayMcpGrant | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const revokeInFlightRef = useRef(false);
  const [savingTools, setSavingTools] = useState(false);
  const saveToolsInFlightRef = useRef(false);
  const [toolsDirty, setToolsDirty] = useState(false);
  const mountedRef = useMountedRef();
  const { copied: copiedResource, copy: copyResource } = useCopyFeedback();
  const [selectedTools, setSelectedTools] = useState<
    Record<ManagedMcpTool, boolean>
  >({
    claude: true,
    codex: true,
    gemini: true,
  });

  const configQuery = useQuery({
    queryKey: relayQueryKeys.mcpConfig,
    queryFn: () => mcpGatewayApi.config(),
    enabled: mcpEnabled,
    staleTime: 5 * 60_000,
    retry: retryTransient,
  });

  const grantsQuery = useQuery({
    queryKey: relayQueryKeys.mcpGrants,
    queryFn: () => mcpGatewayApi.grants(),
    enabled: mcpEnabled,
    staleTime: 30_000,
    retry: retryTransient,
  });

  const localServersQuery = useAllMcpServers();

  const toolVersionsQuery = useQuery({
    queryKey: relayQueryKeys.mcpToolVersions,
    queryFn: async () => {
      try {
        return await settingsApi.getToolVersions(
          [...SUPPORTED_TOOLS],
          undefined,
          { localOnly: true },
        );
      } catch {
        return [];
      }
    },
    enabled: mcpEnabled,
    staleTime: 5 * 60_000,
  });

  const resourceUrl = configQuery.data?.resource ?? "";
  const existingServer = localServersQuery.data?.[MCP_SERVER_ID];

  useEffect(() => {
    if (!existingServer || toolsDirty) return;
    setSelectedTools({
      claude: Boolean(existingServer.apps?.claude),
      codex: Boolean(existingServer.apps?.codex),
      gemini: Boolean(existingServer.apps?.gemini),
    });
  }, [existingServer, toolsDirty]);

  if (!settings.data?.mcpEnabled) return null;

  const versionsByTool = new Map(
    (toolVersionsQuery.data ?? []).map((item) => [item.name, item.version]),
  );

  const handleCopyResource = async () => {
    if (!resourceUrl) return;
    await copyResource(resourceUrl, {
      successMessage: t("luchikey.mcp.copiedResource"),
    });
  };

  const handleApplyToTools = async () => {
    if (!resourceUrl || saveToolsInFlightRef.current || savingTools) return;
    saveToolsInFlightRef.current = true;
    setSavingTools(true);
    const target = captureProfileTarget(queryClient);
    try {
      const server: McpServer = {
        ...(existingServer ?? {}),
        id: MCP_SERVER_ID,
        name: existingServer?.name || MCP_SERVER_NAME,
        server: {
          type: "http",
          url: resourceUrl,
        },
        apps: {
          ...(existingServer?.apps ?? DEFAULT_APPS),
          claude: selectedTools.claude,
          codex: selectedTools.codex,
          gemini: selectedTools.gemini,
        },
      };
      await mcpApi.upsertUnifiedServer(server);
      if (!isSameSessionTarget(queryClient, target)) return;
      if (mountedRef.current) setToolsDirty(false);
      toast.success(t("luchikey.mcp.configuredSuccess"));
    } catch (err) {
      if (!isSameSessionTarget(queryClient, target)) return;
      reportError(err);
      const detail = isRelayError(err)
        ? relayErrorMessage(t, err)
        : extractErrorMessage(err) || relayErrorMessage(t, err);
      toast.error(t("luchikey.mcp.configureFailed", { error: detail }));
    } finally {
      if (isSameSessionTarget(queryClient, target)) {
        await queryClient.invalidateQueries({ queryKey: ["mcp", "all"] });
      }
      saveToolsInFlightRef.current = false;
      if (mountedRef.current) setSavingTools(false);
    }
  };

  const confirmRevoke = async () => {
    if (!revoking || revokeInFlightRef.current || revokeBusy) return;
    revokeInFlightRef.current = true;
    setRevokeBusy(true);
    const target = captureProfileTarget(queryClient);
    try {
      await mcpGatewayApi.revokeGrant(revoking.id);
      if (!isSameSessionTarget(queryClient, target)) return;
      toast.success(
        t("luchikey.mcp.revokedSuccess", { name: revoking.clientName }),
      );
      if (mountedRef.current) setRevoking(null);
      await queryClient.invalidateQueries({
        queryKey: relayQueryKeys.mcpGrants,
      });
    } catch (err) {
      if (!isSameSessionTarget(queryClient, target)) return;
      reportError(err);
      toast.error(
        t("luchikey.mcp.revokeFailed", { error: relayErrorMessage(t, err) }),
      );
    } finally {
      revokeInFlightRef.current = false;
      if (mountedRef.current) setRevokeBusy(false);
    }
  };

  const activeError = configQuery.error ?? grantsQuery.error;
  const grants = grantsQuery.data ?? [];

  return (
    <AccountSection
      id="lk-account-mcp"
      title={t("luchikey.mcp.sectionTitle")}
      description={t("luchikey.mcp.sectionSubtitle")}
    >
      {Boolean(activeError) && (
        <FormErrorAlert>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {t("luchikey.mcp.loadFailed", {
                error: relayErrorMessage(t, activeError),
              })}
            </span>
            <PillButton
              size="sm"
              variant="outline"
              icon={RotateCw}
              loading={configQuery.isFetching || grantsQuery.isFetching}
              onClick={() => {
                void configQuery.refetch();
                void grantsQuery.refetch();
              }}
            >
              {t("luchikey.accountPage.retry")}
            </PillButton>
          </div>
        </FormErrorAlert>
      )}

      <AccountRow
        icon={Link2}
        tone="blue"
        title={t("luchikey.mcp.resourceLabel")}
        hint={
          <span className="lk-num break-all font-mono text-[12px]">
            {resourceUrl || (configQuery.isLoading ? "…" : "-")}
          </span>
        }
        trailing={
          <PillButton
            size="sm"
            variant="soft"
            icon={copiedResource ? Check : Copy}
            disabled={!resourceUrl}
            onClick={() => void handleCopyResource()}
          >
            {t("luchikey.mcp.copyResource")}
          </PillButton>
        }
      />

      <AccountRow
        icon={PlugZap}
        tone="green"
        title={t("luchikey.mcp.configureToolsTitle")}
        hint={t("luchikey.mcp.configureToolsHint")}
        trailing={
          <PillButton
            size="sm"
            loading={savingTools}
            disabled={!resourceUrl || savingTools}
            onClick={() => void handleApplyToTools()}
          >
            {savingTools
              ? t("luchikey.mcp.applyingToolConfig")
              : t("luchikey.mcp.applyToolConfig")}
          </PillButton>
        }
      >
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,230px),1fr))] gap-2">
          {SUPPORTED_TOOLS.map((tool) => {
            const version = versionsByTool.get(tool) ?? null;
            const versionText = version
              ? t("luchikey.mcp.toolInstalled", { version })
              : t("luchikey.mcp.toolNotDetected");
            const configured =
              Boolean(existingServer?.apps?.[tool]) &&
              existingServer?.server?.url === resourceUrl;
            const checkboxId = `lk-mcp-tool-${tool}`;
            return (
              <div
                key={tool}
                className="flex min-w-0 items-center justify-between gap-2 rounded-[14px] border border-[var(--lk-line)] bg-[var(--lk-page)] px-3 py-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Checkbox
                    id={checkboxId}
                    checked={selectedTools[tool]}
                    onCheckedChange={(checked) => {
                      setToolsDirty(true);
                      setSelectedTools((prev) => ({
                        ...prev,
                        [tool]: checked === true,
                      }));
                    }}
                  />
                  <div className="min-w-0">
                    <Label
                      htmlFor={checkboxId}
                      title={APP_DISPLAY_NAME[tool]}
                      className="block truncate text-[12.5px] font-bold text-[var(--lk-ink-1)]"
                    >
                      {APP_DISPLAY_NAME[tool]}
                    </Label>
                    <span
                      title={versionText}
                      className="lk-num block truncate text-[11px] text-[var(--lk-ink-3)]"
                    >
                      {versionText}
                    </span>
                  </div>
                </div>
                <StatusPill
                  tone={configured ? "ok" : "off"}
                  icon={configured ? Check : undefined}
                >
                  {configured
                    ? t("luchikey.mcp.configuredBadge")
                    : t("luchikey.mcp.notConfiguredBadge")}
                </StatusPill>
              </div>
            );
          })}
        </div>
      </AccountRow>

      <AccountRow
        icon={KeyRound}
        tone="amber"
        title={t("luchikey.mcp.authorizeTitle")}
        hint={t("luchikey.mcp.authorizeHint")}
        trailing={
          <PillButton
            size="sm"
            variant="soft"
            onClick={() => setConsentOpen(true)}
          >
            {t("luchikey.mcp.openConsentButton")}
          </PillButton>
        }
      />

      <AccountRow
        icon={ShieldCheck}
        tone="slate"
        title={t("luchikey.mcp.grantsTitle")}
        hint={grants.length === 0 ? t("luchikey.mcp.grantsEmpty") : undefined}
      >
        {grants.length > 0 && (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {grants.map((grant) => {
              const inactive = Boolean(grant.revokedAt) || grant.invalidated;
              return (
                <li
                  key={grant.id}
                  data-testid={`lk-mcp-grant-${grant.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[var(--lk-line)] bg-[var(--lk-page)] px-3 py-2"
                >
                  <div className="min-w-0 flex-[1_1_200px]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        title={grant.clientName}
                        className="truncate text-[13px] font-bold text-[var(--lk-ink-1)]"
                      >
                        {grant.clientName}
                      </span>
                      <StatusPill tone={grant.readOnly ? "info" : "ok"}>
                        {grant.readOnly
                          ? t("luchikey.mcp.scopeReadOnly")
                          : t("luchikey.mcp.scopeReadWrite")}
                      </StatusPill>
                      {grant.revokedAt && (
                        <StatusPill tone="off">
                          {t("luchikey.mcp.grantRevoked")}
                        </StatusPill>
                      )}
                      {!grant.revokedAt && grant.invalidated && (
                        <StatusPill tone="warn">
                          {t("luchikey.mcp.grantInvalidated")}
                        </StatusPill>
                      )}
                    </div>
                    <p className="lk-num m-0 mt-0.5 text-[11.5px] leading-4 text-[var(--lk-ink-3)]">
                      {t("luchikey.mcp.grantCreatedAt", {
                        time: formatDateTime(grant.createdAt, locale),
                      })}
                      {" · "}
                      {grant.lastUsedAt
                        ? t("luchikey.mcp.grantLastUsedAt", {
                            time: formatDateTime(grant.lastUsedAt, locale),
                          })
                        : t("luchikey.mcp.grantNeverUsed")}
                    </p>
                  </div>
                  {!inactive && (
                    <PillButton
                      size="sm"
                      variant="muted"
                      icon={Trash2}
                      onClick={() => setRevoking(grant)}
                    >
                      {t("luchikey.mcp.revokeAction")}
                    </PillButton>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </AccountRow>

      <McpConsentDialog
        open={consentOpen}
        onOpenChange={setConsentOpen}
        isAdmin={isAdmin}
        onCompleted={() =>
          void queryClient.invalidateQueries({
            queryKey: relayQueryKeys.mcpGrants,
          })
        }
      />

      <ConfirmDialog
        isOpen={Boolean(revoking)}
        title={t("luchikey.mcp.revokeConfirmTitle", {
          name: revoking?.clientName ?? "",
        })}
        message={t("luchikey.mcp.revokeConfirmDesc")}
        confirmText={t("luchikey.mcp.revokeConfirmButton")}
        variant="destructive"
        pending={revokeBusy}
        onConfirm={() => void confirmRevoke()}
        onCancel={() => {
          if (!revokeBusy) setRevoking(null);
        }}
      />
    </AccountSection>
  );
}
