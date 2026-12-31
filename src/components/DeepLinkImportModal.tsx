import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Monitor, Terminal } from "lucide-react";
import {
  CODING_PLAN_PROVIDERS,
  codingPlanEnabledByDefault,
  detectCodingPlanProvider,
} from "@/config/codingPlanProviders";
import { getAppLabel } from "@/config/appConfig";
import { appHas } from "@/config/appSpecs";
import { providersApi, type AppId } from "@/lib/api";
import { DeepLinkImportRequest, deeplinkApi } from "@/lib/api/deeplink";
import {
  formatAppList,
  skipClaudeOnboarding,
  syncClaudePlugin,
} from "@/lib/luchikey/relay";
import { refreshAdditiveLiveState } from "@/lib/query/additiveLiveState";
import { proxyKeys } from "@/lib/query/proxy";
import { CLAUDE_DESKTOP_STATUS_QUERY_KEY } from "@/lib/query/queries";
import { providerUsageKeys } from "@/lib/query/usage";
import { toast } from "@/lib/toast";
import { decodeBase64Utf8 } from "@/lib/utils/base64";
import { localizeDeeplinkError } from "@/utils/deeplinkError";
import { showDesktopRestartableToast } from "@/utils/desktopRestartToast";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { normalizeIconDataUri } from "@/utils/customIcon";
import {
  agyLinkModels,
  codexLinkModels,
  parseDeepLinkConfigPreview,
} from "@/utils/deepLinkConfigPreview";
import {
  classifyEndpoint,
  classifyEnvKey,
  decodeDeeplinkPayload,
  maskValue,
  riskI18nKey,
} from "@/utils/deeplinkRisk";
import { ProviderIcon } from "./ProviderIcon";
import { McpConfirmation } from "./deeplink/McpConfirmation";
import { PromptConfirmation } from "./deeplink/PromptConfirmation";
import { SkillConfirmation } from "./deeplink/SkillConfirmation";

function previewEndpoint(raw: string, app?: string): string {
  const trimmed = raw.trim();
  if (app !== "codex" || !trimmed) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname === "/" && !parsed.search && !parsed.hash) {
      return `${parsed.origin}/v1`;
    }
  } catch {
    // 非法 URL 原样展示
  }
  return trimmed;
}

const API_FORMAT_LABELS: Record<
  NonNullable<DeepLinkImportRequest["apiFormat"]>,
  string
> = {
  anthropic: "Anthropic Messages",
  openai_chat: "OpenAI Chat Completions",
  openai_responses: "OpenAI Responses",
  gemini_native: "Gemini",
};

/**
 * 下载链接里的 `iconUrl`，按上传图标的流程重新编码成 96×96 PNG。
 * 任何一步失败都返回 undefined，确认框退回链接里的内置图标或首字母，不提示用户。
 */
async function loadLinkIcon(url: string): Promise<string | undefined> {
  try {
    const dataUri = await deeplinkApi.fetchDeeplinkIcon(url);
    return dataUri ? await normalizeIconDataUri(dataUri) : undefined;
  } catch (error) {
    console.warn("Failed to load the deep link icon", error);
    return undefined;
  }
}

export type ClaudeImportTarget = "claude-desktop" | "claude" | "both";

function hasAnyClaudeModel(request: DeepLinkImportRequest): boolean {
  return [
    request.model,
    request.sonnetModel,
    request.opusModel,
    request.haikuModel,
    request.fableModel,
  ].some((value) => typeof value === "string" && value.trim().length > 0);
}

/**
 * Claude 供应商深链接的默认导入目标：默认导到 Claude Desktop（桌面端），
 * 仅在非 Anthropic 格式且未带任何模型名（后端 `fill_claude_desktop_card` 会拒收）时回落到终端 Claude Code。
 */
export function defaultClaudeImportTarget(
  request: DeepLinkImportRequest,
): ClaudeImportTarget {
  if (
    request.apiFormat &&
    request.apiFormat !== "anthropic" &&
    !hasAnyClaudeModel(request)
  ) {
    return "claude";
  }
  return "claude-desktop";
}

export interface DeepLinkImportModalProps {
  request: DeepLinkImportRequest;
  activateAfterImport: boolean;
  onActivateAfterImportChange: (checked: boolean) => void;
  isImporting: boolean;
  onImportingChange: (importing: boolean) => void;
  onImported: (request: DeepLinkImportRequest) => void;
  onCancel: () => void;
}

export function DeepLinkImportModal({
  request,
  activateAfterImport,
  onActivateAfterImportChange,
  isImporting,
  onImportingChange,
  onImported,
  onCancel,
}: DeepLinkImportModalProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();

  const isClaudeProviderLink =
    (request.resource === "provider" || !request.resource) &&
    (request.app === "claude" || request.app === "claude-desktop");
  const claudeDesktopNeedsModel =
    isClaudeProviderLink &&
    Boolean(request.apiFormat && request.apiFormat !== "anthropic") &&
    !hasAnyClaudeModel(request);

  const [claudeTarget, setClaudeTarget] = useState<ClaudeImportTarget>(() =>
    defaultClaudeImportTarget(request),
  );
  const importedTargetsRef = useRef<Set<string>>(new Set());
  const desktopNeedsRoutingSkippedRef = useRef(false);

  const claudeTargetApps: ("claude-desktop" | "claude")[] =
    claudeTarget === "both" ? ["claude-desktop", "claude"] : [claudeTarget];
  const targetApps: NonNullable<DeepLinkImportRequest["app"]>[] =
    isClaudeProviderLink ? claudeTargetApps : request.app ? [request.app] : [];

  // 链接带 iconUrl 时，确认框一打开就下载图标并直接预览，不再单独询问；
  // 导入时等这次下载结束（最多几秒），拿到的图标随请求交给后端，后端保存时再完整校验
  const [linkIcon, setLinkIcon] = useState<string>();
  const [importError, setImportError] = useState<string | null>(null);
  const linkIconTaskRef = useRef<Promise<string | undefined>>();
  useEffect(() => {
    setImportError(null);
    setLinkIcon(undefined);
    setClaudeTarget(defaultClaudeImportTarget(request));
    importedTargetsRef.current = new Set();
    desktopNeedsRoutingSkippedRef.current = false;
    const url = request.resource === "provider" ? request.iconUrl : undefined;
    if (!url) {
      linkIconTaskRef.current = undefined;
      return;
    }
    let stale = false;
    linkIconTaskRef.current = loadLinkIcon(url).then((icon) => {
      if (!stale) setLinkIcon(icon);
      return icon;
    });
    return () => {
      stale = true;
    };
  }, [request]);

  // 托盘列出供应商和当前项，导入（以及打开开关时的切换）后要重建
  const refreshTrayMenu = async () => {
    try {
      await providersApi.updateTrayMenu();
    } catch (trayError) {
      console.error(
        "Failed to update tray menu after deep link import",
        trayError,
      );
    }
  };

  const importingRef = useRef(false);
  const requestRef = useRef(request);
  requestRef.current = request;

  const handleImport = async () => {
    if (importingRef.current || isImporting) return;
    if (claudeDesktopNeedsModel && claudeTarget !== "claude") return;
    importingRef.current = true;
    setImportError(null);
    const importingRequest = request;
    const targetsToImport = [...targetApps];
    let anyTargetSucceeded = false;
    let failingTarget: AppId | undefined;
    onImportingChange(true);

    try {
      // 供应商和提示词的「立即生效」由用户在确认框里决定，覆盖链接里的值
      let basePayload: DeepLinkImportRequest =
        importingRequest.resource === "provider" ||
        importingRequest.resource === "prompt"
          ? { ...importingRequest, enabled: activateAfterImport }
          : importingRequest;
      if (
        importingRequest.resource === "provider" &&
        importingRequest.iconUrl
      ) {
        const icon = await linkIconTaskRef.current;
        basePayload = {
          ...basePayload,
          icon: icon ?? importingRequest.icon,
          iconUrl: undefined,
        };
      }
      if (isClaudeProviderLink) {
        const targetErrors: Array<{ app: AppId; error: unknown }> = [];
        const activationErrors: string[] = [];
        for (const targetApp of claudeTargetApps) {
          if (importedTargetsRef.current.has(targetApp)) continue;
          try {
            const result = await deeplinkApi.importFromDeeplink({
              ...basePayload,
              app: targetApp,
              enabled: activateAfterImport,
            });
            if (result.type === "provider") {
              importedTargetsRef.current.add(targetApp);
              anyTargetSucceeded = true;
              if (
                targetApp === "claude-desktop" &&
                result.skippedReason === "desktop_needs_routing"
              ) {
                desktopNeedsRoutingSkippedRef.current = true;
              }
              if (result.activationError) {
                activationErrors.push(result.activationError);
              }
              if (targetApp === "claude" && activateAfterImport) {
                await skipClaudeOnboarding();
                await syncClaudePlugin(false);
              }
              await Promise.all([
                queryClient.invalidateQueries({
                  queryKey: ["providers", targetApp],
                }),
                queryClient.invalidateQueries({
                  queryKey: providerUsageKeys.script(result.id, targetApp),
                }),
                queryClient.invalidateQueries({ queryKey: ["settings"] }),
                ...(targetApp === "claude-desktop"
                  ? [
                      queryClient.invalidateQueries({
                        queryKey: CLAUDE_DESKTOP_STATUS_QUERY_KEY,
                      }),
                    ]
                  : [
                      queryClient.invalidateQueries({
                        queryKey: ["managed-auth-status", "claude_official"],
                      }),
                    ]),
              ]);
            }
          } catch (targetError) {
            targetErrors.push({ app: targetApp, error: targetError });
          }
        }
        if (targetErrors.length > 0) {
          failingTarget = targetErrors[0].app;
          throw targetErrors[0].error;
        }
        await refreshTrayMenu();
        const targetsText = formatAppList(
          targetsToImport.map((app) => getAppLabel(app)),
          i18n.language,
        );
        const description =
          targetsToImport.length > 1
            ? t("deeplink.targetBothSuccessDescription", {
                name: importingRequest.name,
                apps: targetsText,
                defaultValue: `已将 ${importingRequest.name} 导入到 ${targetsText}`,
              })
            : t("deeplink.importSuccessDescription", {
                name: importingRequest.name,
              });
        if (desktopNeedsRoutingSkippedRef.current) {
          toast.warning(t("deeplink.importSavedNeedsRouting"), {
            description: t("deeplink.importSavedNeedsRoutingDescription", {
              description,
            }),
            closeButton: true,
          });
        } else if (activationErrors.length > 0) {
          toast.warning(t("deeplink.importedNotSwitched"), {
            description: activationErrors.join("；"),
            closeButton: true,
          });
        } else if (
          targetsToImport.includes("claude-desktop") &&
          activateAfterImport
        ) {
          showDesktopRestartableToast({
            app: "claude-desktop",
            message: t("deeplink.importSuccess"),
            t,
            options: { description, closeButton: true },
            queryClient,
          });
        } else {
          toast.success(t("deeplink.importSuccess"), {
            description,
            closeButton: true,
          });
        }
      } else {
        const result = await deeplinkApi.importFromDeeplink(basePayload);
        // Handle different result types
        if (result.type === "provider") {
          if (importingRequest.app === "claude" && activateAfterImport) {
            await skipClaudeOnboarding();
            await syncClaudePlugin(false);
          }
          await Promise.all([
            queryClient.invalidateQueries({
              queryKey: ["providers", importingRequest.app],
            }),
            ...(importingRequest.app
              ? [
                  queryClient.invalidateQueries({
                    queryKey: providerUsageKeys.script(
                      result.id,
                      importingRequest.app,
                    ),
                  }),
                ]
              : []),
            queryClient.invalidateQueries({ queryKey: ["settings"] }),
            ...(importingRequest.app === "claude-desktop"
              ? [
                  queryClient.invalidateQueries({
                    queryKey: CLAUDE_DESKTOP_STATUS_QUERY_KEY,
                  }),
                ]
              : []),
            ...(importingRequest.app === "claude"
              ? [
                  queryClient.invalidateQueries({
                    queryKey: ["managed-auth-status", "claude_official"],
                  }),
                ]
              : []),
            ...(importingRequest.app === "codex"
              ? [
                  queryClient.invalidateQueries({
                    queryKey: proxyKeys.codexWebSocket,
                  }),
                ]
              : []),
          ]);
          // 累加式应用导入时可能直接写进了客户端文件：「已添加」分组要跟着重读
          if (
            importingRequest.app &&
            appHas(importingRequest.app, "additive")
          ) {
            await refreshAdditiveLiveState(queryClient, importingRequest.app);
          }
          if (importingRequest.app === "opencode") {
            await queryClient.invalidateQueries({
              queryKey: ["opencode", "runtime-models"],
            });
          }
          await refreshTrayMenu();
          const successDescription = t("deeplink.importSuccessDescription", {
            name: importingRequest.name,
          });
          if (result.skippedReason === "desktop_needs_routing") {
            toast.warning(t("deeplink.importSavedNeedsRouting"), {
              description: t("deeplink.importSavedNeedsRoutingDescription", {
                description: successDescription,
              }),
              closeButton: true,
            });
          } else if (result.activationError) {
            toast.warning(t("deeplink.importedNotSwitched"), {
              description: result.activationError,
              closeButton: true,
            });
          } else if (
            activateAfterImport &&
            importingRequest.app &&
            appHas(importingRequest.app, "desktopApp")
          ) {
            showDesktopRestartableToast({
              app: importingRequest.app,
              message: t("deeplink.importSuccess"),
              t,
              options: { description: successDescription, closeButton: true },
              queryClient,
            });
          } else {
            toast.success(t("deeplink.importSuccess"), {
              description: successDescription,
              closeButton: true,
            });
          }
        } else if (result.type === "prompt") {
          // Prompts don't use React Query, trigger a custom event for refresh
          window.dispatchEvent(
            new CustomEvent("prompt-imported", {
              detail: { app: importingRequest.app },
            }),
          );
          if (result.activationError) {
            toast.warning(t("deeplink.promptImportedNotEnabled"), {
              description: result.activationError,
              closeButton: true,
            });
          } else {
            toast.success(t("deeplink.promptImportSuccess"), {
              description: t("deeplink.promptImportSuccessDescription", {
                name: importingRequest.name,
              }),
              closeButton: true,
            });
          }
        } else if (result.type === "mcp") {
          // 强制刷新 MCP 相关缓存，确保管理页重新从数据库加载
          await queryClient.invalidateQueries({
            queryKey: ["mcp", "all"],
            refetchType: "all",
          });
          await queryClient.refetchQueries({
            queryKey: ["mcp", "all"],
            type: "all",
          });

          if (result.failed.length > 0) {
            const baseDescription = t("deeplink.mcpPartialSuccessDescription", {
              success: result.importedCount,
              failed: result.failed.length,
            });
            const summary =
              result.failureSummary?.trim() ||
              result.failed
                .map((item) => `${item.id}: ${item.error}`)
                .join("; ");
            toast.warning(t("deeplink.mcpPartialSuccess"), {
              description: summary
                ? `${baseDescription} (${summary})`
                : baseDescription,
            });
          } else {
            toast.success(t("deeplink.mcpImportSuccess"), {
              description: t("deeplink.mcpImportSuccessDescription", {
                count: result.importedCount,
              }),
              closeButton: true,
            });
          }
        } else if (result.type === "skill") {
          // Refresh Skills with aggressive strategy
          queryClient.invalidateQueries({
            queryKey: ["skills"],
            refetchType: "all",
          });
          await queryClient.refetchQueries({
            queryKey: ["skills"],
            type: "all",
          });
          toast.success(t("deeplink.skillImportSuccess"), {
            description: t("deeplink.skillImportSuccessDescription", {
              repo: importingRequest.repo,
            }),
            closeButton: true,
          });
        }
      }

      // Close dialog after all refreshes complete, unless a newer link replaced it meanwhile
      onImported(importingRequest);
    } catch (error) {
      console.error("Failed to import from deep link:", error);
      const rawMessage = localizeDeeplinkError(t, error);
      const message =
        anyTargetSucceeded && failingTarget
          ? t("deeplink.targetPartialError", {
              app: getAppLabel(failingTarget),
              error: rawMessage,
              defaultValue: `部分导入完成，但 ${getAppLabel(failingTarget)} 失败：${rawMessage}`,
            })
          : rawMessage;
      if (anyTargetSucceeded) {
        await refreshTrayMenu();
      }
      if (requestRef.current === importingRequest) {
        setImportError(message);
      }
      toast.error(t("deeplink.importError"), {
        description: message,
      });
    } finally {
      importingRef.current = false;
      onImportingChange(false);
    }
  };

  // Mask API key for display (show first 4 chars + ***)
  const maskedApiKey =
    request.apiKey && request.apiKey.length > 4
      ? `${request.apiKey.substring(0, 4)}${"*".repeat(20)}`
      : "****";

  // 主地址是套餐地址且链接没带脚本时，按套餐额度查询（与后端 `link_coding_plan_provider`
  // 一致：所有应用都认，只有 ZenMux 限 Claude）
  const detectedCodingPlan = detectCodingPlanProvider(
    request.endpoint?.split(",")[0]?.trim(),
  );
  const codingPlan =
    !request.usageScript &&
    detectedCodingPlan &&
    (detectedCodingPlan !== "zenmux" || targetApps.includes("claude"))
      ? CODING_PLAN_PROVIDERS.find((cp) => cp.id === detectedCodingPlan)
      : undefined;

  // 导入后用量查询是否启用：链接写了 usageEnabled 就照办；没写时带脚本或是套餐地址即启用
  // （火山要另填 AccessKey，套餐地址也不启用；与后端一致）
  const usageWillBeEnabled =
    request.usageEnabled ??
    (Boolean(request.usageScript) ||
      (codingPlan ? codingPlanEnabledByDefault(codingPlan.id) : false));

  // Check if config file is present
  const hasConfigFile = !!(request.config || request.configUrl);
  const configSource = request.config
    ? "base64"
    : request.configUrl
      ? "url"
      : null;

  const parsedConfig = useMemo(
    () => parseDeepLinkConfigPreview(request),
    [request],
  );

  const agyModels = useMemo(
    () => (request.app === "agy" ? agyLinkModels(request) : []),
    [request],
  );

  const codexModels = useMemo(
    () => (request.app === "codex" ? codexLinkModels(request) : []),
    [request],
  );

  /**
   * env 行：值经 `maskValue` 脱敏，键命中加载器控制变量时标记。
   *
   * `break-all` 而非 `truncate`——被截断的值等于没展示。
   */
  const EnvRow = ({ envKey, value }: { envKey: string; value: string }) => {
    const risk = classifyEnvKey(envKey);
    return (
      <div className="grid grid-cols-2 gap-2 text-xs">
        <span
          className={`font-mono break-all ${
            risk ? "text-warning-text font-semibold" : "text-fg-2"
          }`}
        >
          {risk && <span aria-hidden="true">⚠ </span>}
          {envKey}
        </span>
        <span className="font-mono break-all">{maskValue(envKey, value)}</span>
      </div>
    );
  };

  const getTitle = () => {
    switch (request.resource) {
      case "prompt":
        return t("deeplink.importPrompt");
      case "mcp":
        return t("deeplink.importMcp");
      case "skill":
        return t("deeplink.importSkill");
      default:
        return t("deeplink.confirmImport");
    }
  };

  const getDescription = () => {
    switch (request.resource) {
      case "prompt":
        return t("deeplink.importPromptDescription");
      case "mcp":
        return t("deeplink.importMcpDescription");
      case "skill":
        return t("deeplink.importSkillDescription");
      default:
        return t("deeplink.confirmImportDescription");
    }
  };

  return (
    <DialogContent className="sm:max-w-[500px]" zIndex="top">
      {/* 标题显式左对齐，避免默认居中样式影响 */}
      <DialogHeader className="text-left sm:text-left">
        <DialogTitle>{getTitle()}</DialogTitle>
        <DialogDescription>{getDescription()}</DialogDescription>
      </DialogHeader>

      {/* 主体内容整体右移，略大于标题内边距，让内容看起来不贴边 */}
      <div className="min-h-0 flex-auto space-y-4 overflow-y-auto px-8 py-4 [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar]:block [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-subtle">
        {request.resource === "prompt" && (
          <PromptConfirmation
            request={request}
            enableAfterImport={activateAfterImport}
            onEnableAfterImportChange={onActivateAfterImportChange}
            disabled={isImporting}
          />
        )}
        {request.resource === "mcp" && <McpConfirmation request={request} />}
        {request.resource === "skill" && (
          <SkillConfirmation request={request} />
        )}

        {/* Legacy Provider View */}
        {(request.resource === "provider" || !request.resource) && (
          <>
            {/* Provider Icon - enlarge and center near the top */}
            {(request.icon || request.iconUrl) && (
              <div className="flex justify-center pt-2 pb-1">
                {/* 下载中或下载失败时显示内置图标或首字母 */}
                <ProviderIcon
                  icon={linkIcon ?? request.icon}
                  name={request.name || request.icon || ""}
                  size={80}
                  className="drop-shadow-sm"
                />
              </div>
            )}

            {/* App Type */}
            <div className="grid grid-cols-3 items-start gap-4">
              <div className="font-medium text-sm text-fg-2 pt-1.5">
                {t("deeplink.app")}
              </div>
              <div className="col-span-2 text-sm font-medium">
                {isClaudeProviderLink ? (
                  <div className="space-y-1.5">
                    <div
                      role="radiogroup"
                      aria-label={t("deeplink.app")}
                      data-testid="deeplink-claude-target-selector"
                      className="flex flex-col gap-1.5"
                    >
                      {(
                        [
                          {
                            value: "claude-desktop" as const,
                            label: t("deeplink.targetDesktop", {
                              defaultValue: "Claude Desktop",
                            }),
                            tag: t("deeplink.targetDesktopTag", {
                              defaultValue: "桌面端",
                            }),
                            icon: Monitor,
                          },
                          {
                            value: "claude" as const,
                            label: t("deeplink.targetTerminal", {
                              defaultValue: "Claude Code",
                            }),
                            tag: t("deeplink.targetTerminalTag", {
                              defaultValue: "终端",
                            }),
                            icon: Terminal,
                          },
                          {
                            value: "both" as const,
                            label: t("deeplink.targetBoth", {
                              defaultValue: "同时导入两者",
                            }),
                            tag: null,
                            icon: null,
                          },
                        ] as const
                      ).map((option) => {
                        const selected = claudeTarget === option.value;
                        const Icon = option.icon;
                        return (
                          <button
                            key={option.value}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            disabled={isImporting}
                            data-testid={`deeplink-target-${option.value}`}
                            onClick={() => setClaudeTarget(option.value)}
                            className={cn(
                              "flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors disabled:opacity-50",
                              selected
                                ? "border-action bg-action-soft text-fg-1 font-semibold"
                                : "border-border bg-surface text-fg-2 hover:text-fg-1",
                            )}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              {Icon && (
                                <Icon
                                  aria-hidden="true"
                                  className="h-4 w-4 shrink-0"
                                />
                              )}
                              <span className="truncate">{option.label}</span>
                            </span>
                            {option.tag && (
                              <span
                                className={cn(
                                  "shrink-0 rounded px-1.5 py-0.5 text-xs font-medium leading-none",
                                  selected
                                    ? "bg-surface text-action-text"
                                    : "bg-subtle text-fg-2",
                                )}
                              >
                                {option.tag}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-xs font-normal leading-relaxed text-fg-2">
                      {claudeTarget === "claude-desktop"
                        ? t("deeplink.targetDesktopHint", {
                            defaultValue:
                              "默认导入到 Claude 桌面端（3P 配置）。如需终端 CLI 请选择 Claude Code。",
                          })
                        : claudeTarget === "claude"
                          ? t("deeplink.targetTerminalHint", {
                              defaultValue: "导入到 Claude Code 终端 CLI。",
                            })
                          : t("deeplink.targetBothHint", {
                              defaultValue:
                                "同时写入 Claude Desktop 与 Claude Code，各自保留独立配置。",
                            })}
                    </p>
                    {claudeDesktopNeedsModel && claudeTarget !== "claude" && (
                      <p className="text-xs font-normal leading-relaxed text-warning-text">
                        {t("deeplink.targetDesktopNeedsModelHint", {
                          defaultValue:
                            "此链接为非 Anthropic 格式且未指定模型，Claude Desktop 需要模型名才能导入。",
                        })}
                      </p>
                    )}
                  </div>
                ) : (
                  <span className="inline-block pt-1.5">
                    {request.app ? getAppLabel(request.app) : null}
                  </span>
                )}
              </div>
            </div>

            {/* Provider Name */}
            <div className="grid grid-cols-3 items-center gap-4">
              <div className="font-medium text-sm text-fg-2">
                {t("deeplink.providerName")}
              </div>
              <div className="col-span-2 text-sm font-medium">
                {request.name}
              </div>
            </div>

            {/* Homepage */}
            <div className="grid grid-cols-3 items-center gap-4">
              <div className="font-medium text-sm text-fg-2">
                {t("deeplink.homepage")}
              </div>
              <div className="col-span-2 text-sm break-all text-fg-1">
                {request.homepage}
              </div>
            </div>

            {/* API Endpoint */}
            <div className="grid grid-cols-3 items-start gap-4">
              <div className="font-medium text-sm text-fg-2 pt-0.5">
                {t("deeplink.endpoint")}
              </div>
              <div className="col-span-2 text-sm break-all space-y-1">
                {request.endpoint?.split(",").map((ep, idx) => {
                  const endpointRisk = classifyEndpoint(ep.trim());
                  return (
                    <div
                      key={idx}
                      className={
                        endpointRisk
                          ? "text-warning-text font-semibold"
                          : idx === 0
                            ? "font-medium"
                            : "text-fg-2"
                      }
                    >
                      {idx === 0 ? "🔹 " : "└ "}
                      {endpointRisk && <span aria-hidden="true">⚠ </span>}
                      {previewEndpoint(ep, request.app)}
                      {idx === 0 && request.endpoint?.includes(",") && (
                        <span className="text-xs text-fg-2 ml-2">
                          ({t("deeplink.primaryEndpoint")})
                        </span>
                      )}
                      {endpointRisk && (
                        <div className="text-xs font-normal mt-0.5">
                          {t(riskI18nKey(endpointRisk))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* API Key (masked) */}
            <div className="grid grid-cols-3 items-center gap-4">
              <div className="font-medium text-sm text-fg-2">
                {t("deeplink.apiKey")}
              </div>
              <div className="col-span-2 text-sm font-mono text-fg-2">
                {maskedApiKey}
              </div>
            </div>

            {/* Model Fields - 根据应用类型显示不同的模型字段 */}
            {request.app === "claude" || request.app === "claude-desktop" ? (
              <>
                {/* Claude 五种模型字段 */}
                {request.haikuModel && (
                  <div className="grid grid-cols-3 items-center gap-4">
                    <div className="font-medium text-sm text-fg-2">
                      {t("deeplink.haikuModel")}
                    </div>
                    <div className="col-span-2 text-sm font-mono">
                      {request.haikuModel}
                    </div>
                  </div>
                )}
                {request.sonnetModel && (
                  <div className="grid grid-cols-3 items-center gap-4">
                    <div className="font-medium text-sm text-fg-2">
                      {t("deeplink.sonnetModel")}
                    </div>
                    <div className="col-span-2 text-sm font-mono">
                      {request.sonnetModel}
                    </div>
                  </div>
                )}
                {request.opusModel && (
                  <div className="grid grid-cols-3 items-center gap-4">
                    <div className="font-medium text-sm text-fg-2">
                      {t("deeplink.opusModel")}
                    </div>
                    <div className="col-span-2 text-sm font-mono">
                      {request.opusModel}
                    </div>
                  </div>
                )}
                {request.fableModel && (
                  <div className="grid grid-cols-3 items-center gap-4">
                    <div className="font-medium text-sm text-fg-2">
                      {t("deeplink.fableModel")}
                    </div>
                    <div className="col-span-2 text-sm font-mono">
                      {request.fableModel}
                    </div>
                  </div>
                )}
                {request.model && (
                  <div className="grid grid-cols-3 items-center gap-4">
                    <div className="font-medium text-sm text-fg-2">
                      {t("deeplink.multiModel")}
                    </div>
                    <div className="col-span-2 text-sm font-mono">
                      {request.model}
                    </div>
                  </div>
                )}
              </>
            ) : agyModels.length > 0 ? (
              // Antigravity 的链接可以带多个模型，第一个是默认模型
              <div className="grid grid-cols-3 items-start gap-4">
                <div className="font-medium text-sm text-fg-2">
                  {t("deeplink.model")}
                </div>
                <ul className="col-span-2 space-y-2 text-sm">
                  {agyModels.map((model) => (
                    <li key={model.id}>
                      <div className="font-mono break-all">{model.id}</div>
                      {model.displayName && (
                        <div className="text-xs text-fg-2 break-all">
                          {model.displayName}
                        </div>
                      )}
                      {model.levels.length > 0 && (
                        <div className="text-xs text-fg-2">
                          {t("provider.form.agy.effortVariants")}:{" "}
                          {model.levels.join(" / ")}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ) : codexModels.length > 0 ? (
              // Codex 的链接可以通过 config.modelCatalog 带模型列表，第一个是默认模型
              <div className="grid grid-cols-3 items-start gap-4">
                <div className="font-medium text-sm text-fg-2">
                  {t("deeplink.model")}
                </div>
                <ul className="col-span-2 space-y-2 text-sm">
                  {codexModels.map((model) => (
                    <li key={model.id}>
                      <div className="font-mono break-all">{model.id}</div>
                      {model.displayName && (
                        <div className="text-xs text-fg-2 break-all">
                          {model.displayName}
                        </div>
                      )}
                      {model.levels.length > 0 && (
                        <div className="text-xs text-fg-2">
                          {t("codexConfig.catalogColumnReasoning")}:{" "}
                          {model.levels.join(" / ")}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <>
                {/* Codex 和 Gemini 使用通用 model 字段 */}
                {request.model && (
                  <div className="grid grid-cols-3 items-center gap-4">
                    <div className="font-medium text-sm text-fg-2">
                      {t("deeplink.model")}
                    </div>
                    <div className="col-span-2 text-sm font-mono">
                      {request.model}
                    </div>
                  </div>
                )}
              </>
            )}

            {request.apiFormat && (
              <div className="grid grid-cols-3 items-center gap-4">
                <div className="font-medium text-sm text-fg-2">
                  {t("deeplink.apiFormat")}
                </div>
                <div className="col-span-2 text-sm">
                  {API_FORMAT_LABELS[request.apiFormat] ?? request.apiFormat}
                </div>
              </div>
            )}

            {/* Notes (if present) */}
            {request.notes && (
              <div className="grid grid-cols-3 items-start gap-4">
                <div className="font-medium text-sm text-fg-2">
                  {t("deeplink.notes")}
                </div>
                <div className="col-span-2 text-sm text-fg-2">
                  {request.notes}
                </div>
              </div>
            )}

            {/* Config File Details (v3.8+) */}
            {hasConfigFile && (
              <div className="space-y-3 pt-2 border-t border-border">
                <div className="grid grid-cols-3 items-center gap-4">
                  <div className="font-medium text-sm text-fg-2">
                    {t("deeplink.configSource")}
                  </div>
                  <div className="col-span-2 text-sm">
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-subtle text-fg-1 text-xs font-medium">
                      {configSource === "base64"
                        ? t("deeplink.configEmbedded")
                        : t("deeplink.configRemote")}
                    </span>
                    {request.configFormat && (
                      <span className="ml-2 text-xs text-fg-2 uppercase">
                        {request.configFormat}
                      </span>
                    )}
                  </div>
                </div>

                {/* Parsed Config Details */}
                {parsedConfig && (
                  <div className="rounded-lg bg-subtle p-3 space-y-2">
                    <div className="text-xs font-medium text-fg-2 uppercase tracking-wide">
                      {t("deeplink.configDetails")}
                    </div>

                    {/* Claude config */}
                    {parsedConfig.type === "claude" && parsedConfig.env && (
                      <div className="space-y-1.5">
                        {Object.entries(parsedConfig.env).map(
                          ([key, value]) => (
                            <EnvRow
                              key={key}
                              envKey={key}
                              value={String(value)}
                            />
                          ),
                        )}
                      </div>
                    )}

                    {/* Codex config */}
                    {(parsedConfig.type === "codex" ||
                      parsedConfig.type === "grokbuild") && (
                      <div className="space-y-2">
                        {parsedConfig.type === "codex" &&
                          parsedConfig.auth &&
                          Object.keys(parsedConfig.auth).length > 0 && (
                            <div className="space-y-1.5">
                              <div className="text-xs text-fg-2">
                                {t("deeplink.codexAuthLabel")}
                              </div>
                              <div className="pl-2 space-y-1.5">
                                {Object.entries(parsedConfig.auth).map(
                                  ([key, value]) => (
                                    <EnvRow
                                      key={key}
                                      envKey={key}
                                      value={String(value)}
                                    />
                                  ),
                                )}
                              </div>
                            </div>
                          )}
                        {parsedConfig.tomlConfig && (
                          <div className="space-y-1">
                            <div className="text-xs text-fg-2">
                              {t("deeplink.codexTomlLabel")}
                            </div>
                            <pre className="text-xs font-mono bg-surface p-2 rounded overflow-auto max-h-24 whitespace-pre-wrap break-all">
                              {parsedConfig.tomlConfig}
                            </pre>
                            {/* 后端按白名单收（deeplink/codex_link.rs、grok_link.rs），原文不会整份导入 */}
                            <p className="text-xs text-fg-2">
                              {parsedConfig.type === "codex"
                                ? t("deeplink.codexConfigScopeHint")
                                : t("deeplink.grokConfigScopeHint")}
                            </p>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Gemini config */}
                    {(parsedConfig.type === "gemini" ||
                      parsedConfig.type === "agy" ||
                      parsedConfig.type === "copilot") &&
                      parsedConfig.env && (
                        <div className="space-y-1.5">
                          {parsedConfig.model && (
                            <EnvRow envKey="model" value={parsedConfig.model} />
                          )}
                          {Object.entries(parsedConfig.env).map(
                            ([key, value]) => (
                              <EnvRow
                                key={key}
                                envKey={key}
                                value={String(value)}
                              />
                            ),
                          )}
                        </div>
                      )}
                  </div>
                )}

                {/* Config URL (if remote) */}
                {request.configUrl && (
                  <div className="grid grid-cols-3 items-center gap-4">
                    <div className="font-medium text-sm text-fg-2">
                      {t("deeplink.configUrl")}
                    </div>
                    <div className="col-span-2 text-sm font-mono text-fg-2 break-all">
                      {request.configUrl}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/*
              Usage Script Configuration (v3.9+)
              区块门槛必须与后端 `build_provider_meta` 的持久化条件对齐：
              任一 usage 字段存在即落库。若只按 usageScript 开门，一条仅携带
              usageAccessToken/usageUserId 等字段的链接会在对话框毫无展示的
              情况下把凭据写进供应商配置——展示是用户同意机制的承重部分。
            */}
            {(request.usageScript ||
              codingPlan ||
              request.usageEnabled !== undefined ||
              request.usageApiKey ||
              request.usageBaseUrl ||
              request.usageAccessToken ||
              request.usageUserId ||
              request.usageAutoInterval !== undefined) && (
              <div className="space-y-3 pt-2 border-t border-border">
                {(request.usageScript ||
                  codingPlan ||
                  request.usageEnabled !== undefined) && (
                  <div className="grid grid-cols-3 items-center gap-4">
                    <div className="font-medium text-sm text-fg-2">
                      {t("deeplink.usageScript", {
                        defaultValue: "用量查询",
                      })}
                    </div>
                    <div className="col-span-2 text-sm">
                      {/*
                      与后端 `build_provider_meta` 严格对齐：链接写了就照办，
                      没写时带脚本或是套餐地址即启用。徽章必须显示实际会发生
                      的事，不能比后端更乐观，也不能更保守。
                    */}
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium ${
                          usageWillBeEnabled
                            ? "bg-success-soft text-success-text"
                            : "bg-subtle text-fg-2"
                        }`}
                      >
                        {usageWillBeEnabled
                          ? t("deeplink.usageScriptEnabled", {
                              defaultValue: "已启用",
                            })
                          : t("deeplink.usageScriptDisabled", {
                              defaultValue: "未启用",
                            })}
                      </span>
                      {codingPlan && (
                        <span className="ml-2 text-xs text-fg-2">
                          {t("deeplink.usageCodingPlan", {
                            name: codingPlan.label,
                            defaultValue: "套餐额度：{{name}}",
                          })}
                          {detectedCodingPlan === "zenmux" &&
                            targetApps.length > 1 &&
                            ` (${getAppLabel("claude")})`}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {request.usageScript && (
                  <>
                    {/*
                  脚本正文必须完整展示。这段是会执行的 JavaScript，而 payload
                  常常整条藏在中间——`whitespace-pre-wrap break-all` + 可滚动容器，
                  不用 truncate，任何字符都不得被 CSS 藏起来。
                */}
                    <div className="space-y-1">
                      <div className="font-medium text-sm text-fg-2">
                        {t("deeplink.usageScriptCode")}
                      </div>
                      <pre className="max-h-48 overflow-auto rounded border border-border bg-subtle p-2 text-xs font-mono whitespace-pre-wrap break-all">
                        {decodeDeeplinkPayload(
                          request.usageScript,
                          decodeBase64Utf8,
                        )}
                      </pre>
                    </div>

                    {/*
                  无条件显示，不看 `usageEnabled`：代码无论启用与否都会被写入供应商
                  配置，用户之后在应用内一键即可开启。挂条件等于让攻击者省略参数就能
                  关掉这条警告。
                */}
                    <div className="text-warning-text text-sm flex items-start gap-2">
                      <span aria-hidden="true">⚠️</span>
                      <span>{t("deeplink.usageScriptWarning")}</span>
                    </div>
                  </>
                )}

                {/* Usage API Key (if different from provider) */}
                {request.usageApiKey &&
                  request.usageApiKey !== request.apiKey && (
                    <div className="grid grid-cols-3 items-center gap-4">
                      <div className="font-medium text-sm text-fg-2">
                        {t("deeplink.usageApiKey", {
                          defaultValue: "用量 API Key",
                        })}
                      </div>
                      <div className="col-span-2 text-sm font-mono text-fg-2">
                        {request.usageApiKey.length > 4
                          ? `${request.usageApiKey.substring(0, 4)}${"*".repeat(12)}`
                          : "****"}
                      </div>
                    </div>
                  )}

                {/* Usage Base URL (if different from provider) */}
                {request.usageBaseUrl &&
                  request.usageBaseUrl.trim() !== request.endpoint?.trim() &&
                  (() => {
                    const trimmedUsageBaseUrl = request.usageBaseUrl.trim();
                    const usageBaseUrlRisk =
                      classifyEndpoint(trimmedUsageBaseUrl);
                    return (
                      <div className="grid grid-cols-3 items-start gap-4">
                        <div className="font-medium text-sm text-fg-2 pt-0.5">
                          {t("deeplink.usageBaseUrl", {
                            defaultValue: "用量查询地址",
                          })}
                        </div>
                        <div
                          className={`col-span-2 text-sm break-all ${
                            usageBaseUrlRisk
                              ? "text-warning-text font-semibold"
                              : ""
                          }`}
                        >
                          {usageBaseUrlRisk && (
                            <span aria-hidden="true">⚠ </span>
                          )}
                          {trimmedUsageBaseUrl}
                          {usageBaseUrlRisk && (
                            <div className="text-xs font-normal mt-0.5">
                              {t(riskI18nKey(usageBaseUrlRisk))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                {/* Usage Access Token (if present) */}
                {request.usageAccessToken && (
                  <div className="grid grid-cols-3 items-center gap-4">
                    <div className="font-medium text-sm text-fg-2">
                      {t("deeplink.usageAccessToken", {
                        defaultValue: "用量访问令牌",
                      })}
                    </div>
                    <div className="col-span-2 text-sm font-mono text-fg-2">
                      {request.usageAccessToken.length > 4
                        ? `${request.usageAccessToken.substring(0, 4)}${"*".repeat(12)}`
                        : "****"}
                    </div>
                  </div>
                )}

                {/* Usage User ID (if present) */}
                {request.usageUserId && (
                  <div className="grid grid-cols-3 items-center gap-4">
                    <div className="font-medium text-sm text-fg-2">
                      {t("deeplink.usageUserId", {
                        defaultValue: "用量用户 ID",
                      })}
                    </div>
                    <div className="col-span-2 text-sm font-mono break-all">
                      {request.usageUserId}
                    </div>
                  </div>
                )}

                {/* Auto Query Interval */}
                {request.usageAutoInterval && request.usageAutoInterval > 0 && (
                  <div className="grid grid-cols-3 items-center gap-4">
                    <div className="font-medium text-sm text-fg-2">
                      {t("deeplink.usageAutoInterval", {
                        defaultValue: "自动查询",
                      })}
                    </div>
                    <div className="col-span-2 text-sm">
                      {t("deeplink.usageAutoIntervalValue", {
                        defaultValue: "每 {{minutes}} 分钟",
                        minutes: request.usageAutoInterval,
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/*
              导入后是否立即生效由用户决定，链接里的 enabled 只是初始值。切换式应用打开后
              会立即切到这家，客户端流量随之改走链接里的地址，所以打开时要给出提示。
            */}
            <div className="flex items-center justify-between gap-4 pt-2 border-t border-border">
              <label
                htmlFor="deeplink-activate-after-import"
                className="text-sm font-medium"
              >
                {request.app && appHas(request.app, "additive")
                  ? request.app === "pi"
                    ? t("deeplink.enableInPiAfterImport")
                    : t("deeplink.addToAppAfterImport", {
                        app: getAppLabel(request.app),
                      })
                  : t("deeplink.switchAfterImport")}
              </label>
              <Switch
                id="deeplink-activate-after-import"
                checked={activateAfterImport}
                onCheckedChange={onActivateAfterImportChange}
                disabled={isImporting}
              />
            </div>
            {activateAfterImport &&
              !(request.app && appHas(request.app, "additive")) && (
                <div className="text-warning-text text-sm flex items-start gap-2">
                  <span aria-hidden="true">⚠️</span>
                  <span>{t("deeplink.providerEnabledWarning")}</span>
                </div>
              )}
          </>
        )}
      </div>

      {importError && (
        <div
          role="alert"
          data-testid="deeplink-import-error"
          className="mx-8 mb-2 rounded-lg border border-[color-mix(in_srgb,var(--danger-text)_30%,transparent)] bg-danger-soft px-3 py-2 text-sm text-danger-text"
        >
          {importError}
        </div>
      )}

      <DialogFooter>
        <Button variant="outline" onClick={onCancel} disabled={isImporting}>
          {t("common.cancel")}
        </Button>
        <Button
          onClick={handleImport}
          disabled={
            isImporting ||
            (claudeDesktopNeedsModel && claudeTarget !== "claude")
          }
        >
          {isImporting
            ? t("deeplink.importing")
            : importError
              ? t("common.retry", { defaultValue: "重试" })
              : t("deeplink.import")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
